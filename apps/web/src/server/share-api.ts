import "server-only";
import { dirname } from "node:path";
import { z } from "zod";
import type { Limits, Snapshot } from "../lib/model.ts";
import {
  SHARE_READING_KEYS,
  agentSharePath,
  isEntityKind,
  shareParams,
  sharePath,
  sharedTextDocument,
  type ShareTarget,
} from "../lib/share-link.ts";
import { renderAgentShare } from "./agent-share.ts";
import { noteRepositoryActivity } from "./background-refresh.ts";
import { limitsFor, readConfig } from "./config.ts";
import { AppError, publicError } from "./errors.ts";
import {
  personalError,
  personalJson,
  readPersonalBody,
  requirePersonalOrigin,
  requestOrigin,
  requestRevision,
  sessionCookie,
} from "./personal-http.ts";
import { repositoryKey } from "./providers/types.ts";
import { repositories, type ReadContext, type Repositories } from "./repositories.ts";
import { ShareLinks } from "./share-links.ts";
import { readSharedTarget, validateShareTargetInput } from "./shared-source.ts";
import { projectTrail } from "./shared-trail.ts";
import { mimeForTrailFile, validateTrailFileSegments } from "./trail-files.ts";

const PUBLIC_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

const TRAIL_FILE_TARGET_SCHEMA = z
  .object({
    r: z.string().url().max(2048),
    k: z.enum(["topic", "change", "spike"]),
    t: z.string().min(1).max(200),
    b: z.string().min(1).max(256).optional(),
  })
  .strict();

const CREATE_SHARE_LINK_SCHEMA = z
  .object({
    connectionId: z.string().uuid(),
    repositoryKey: z.string().regex(/^[a-f0-9]{64}$/),
    repository: z.string().url().max(2048),
    kind: z.enum(["topic", "change", "spike"]),
    trail: z.string().min(1).max(200),
    integrationBranch: z.string().min(1).max(256).optional(),
    selector: z
      .object({
        repositoryId: z.string().min(1).max(128),
        fullName: z.string().min(1).max(256),
      })
      .strict()
      .optional(),
    location: z
      .record(z.enum(SHARE_READING_KEYS), z.string().min(1).max(4096))
      .optional(),
  })
  .strict();

const versionChanged = () =>
  new AppError("SHARE_VERSION_CHANGED", "内容已更新，请重新读取最新版本。", 409);

async function loadAuthorizedSnapshot(
  ctx: ReadContext,
  limits: Limits,
  options: { snapshotId?: string; forceRefresh?: boolean },
): Promise<Snapshot> {
  if (options.forceRefresh) {
    const outcome = await ctx.refresh(limits, true);
    if (outcome.docStatus !== "refreshed") {
      throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
    }
    await ctx.store.assertDocumentsAccess(outcome.snapshot);
    return outcome.snapshot;
  }

  if (options.snapshotId) {
    try {
      const existing = await ctx.store.snapshotWithDocuments(options.snapshotId);
      if (existing) return existing;
    } catch (error) {
      if (error instanceof AppError && error.code === "SNAPSHOT_EXPIRED") {
        throw versionChanged();
      }
      throw error;
    }
    throw versionChanged();
  }

  const cached = await ctx.store.loadSnapshot();
  if (cached && !cached.documentStorage.message && cached.documentStorage.commit) {
    await ctx.store.assertDocumentsAccess(cached);
    return cached;
  }

  const outcome = await ctx.refresh(limits, true);
  if (outcome.docStatus !== "refreshed") {
    throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
  }
  await ctx.store.assertDocumentsAccess(outcome.snapshot);
  return outcome.snapshot;
}

function parseSharedTrailFileSegments(segments: string[]) {
  if (segments.length < 4) {
    throw new AppError("INVALID_PARAMETER", "静态文件路径参数不完整。", 400);
  }
  const token = segments[1];
  const snapshotId = segments[2];
  const fileSegments = segments.slice(3);

  if (!token || token.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new AppError("INVALID_PARAMETER", "分享静态文件令牌不合法。", 400);
  }
  let rawTarget: unknown;
  try {
    rawTarget = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new AppError("INVALID_PARAMETER", "分享静态文件令牌无法解码。", 400);
  }
  const parsed = TRAIL_FILE_TARGET_SCHEMA.safeParse(rawTarget);
  if (!parsed.success) {
    throw new AppError("INVALID_PARAMETER", "分享静态文件令牌参数不合法。", 400);
  }
  if (!snapshotId || !z.string().uuid().safeParse(snapshotId).success) {
    throw new AppError("INVALID_PARAMETER", "快照 ID 不合法。", 400);
  }
  const relFilePath = validateTrailFileSegments(fileSegments);
  const target: ShareTarget = {
    repository: parsed.data.r,
    kind: parsed.data.k,
    trail: parsed.data.t,
    ...(parsed.data.b ? { integrationBranch: parsed.data.b } : {}),
  };
  validateShareTargetInput(target);
  return { target, snapshotId, relFilePath };
}

export async function createShareLinkResponse(
  request: Request,
  repos: Repositories = repositories(),
  limits?: Limits,
) {
  try {
    if (request.method !== "POST") {
      throw new AppError("METHOD_NOT_ALLOWED", "创建分享链接仅支持 POST。", 405);
    }
    requirePersonalOrigin(request);
    const cookie = sessionCookie(request);
    const current = await repos.sessions.get(cookie);
    if (!current.authenticated) {
      throw new AppError("SESSION_REQUIRED", "请先登录后再创建分享链接。", 401);
    }
    const rev = requestRevision(request);
    if (rev !== current.browserRevision) {
      throw new AppError("SESSION_CHANGED", "当前身份已改变，请刷新后重试。", 409);
    }

    const rawBody = await readPersonalBody(request, 16 * 1024);
    const parsed = CREATE_SHARE_LINK_SCHEMA.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError("INVALID_PARAMETER", "分享链接参数不合法。", 400);
    }
    const input = parsed.data;
    validateShareTargetInput({
      repository: input.repository,
      kind: input.kind,
      trail: input.trail,
      ...(input.integrationBranch
        ? { integrationBranch: input.integrationBranch }
        : {}),
    });

    const effectiveLimits = limits ?? limitsFor(await readConfig());
    const result = await repos.read(
      cookie,
      input.connectionId,
      input.repositoryKey,
      async (ctx) => {
        if (
          ctx.repository.webUrl.toLowerCase() !== input.repository.toLowerCase()
        ) {
          throw new AppError("REPOSITORY_MISMATCH", "仓库地址与绑定不一致。", 403);
        }
        const snapshot = await loadAuthorizedSnapshot(ctx, effectiveLimits, {});
        projectTrail(snapshot, input.kind, input.trail, ctx.project.name);
        await ctx.assertRead();
        await ctx.store.assertDocumentsAccess(snapshot);
        const short = await new ShareLinks(dirname(repos.root)).prepare(
          {
            repository: ctx.repository.webUrl,
            kind: input.kind,
            trail: input.trail,
            integrationBranch: ctx.project.integrationBranch,
          },
          input.location ?? {},
        );
        return {
          web: sharePath(short),
          agent: agentSharePath(short),
          shortId: short.shortId,
        };
      },
      input.selector,
      request.signal,
      input.integrationBranch,
    );

    return personalJson(result);
  } catch (error) {
    return personalError(error);
  }
}

export async function sharedResponse(
  request: Request,
  segments: string[],
  repos: Repositories = repositories(),
  limits?: Limits,
) {
  const isAgent = segments[0] === "agent" && [1, 2].includes(segments.length);
  const isTrailFile = segments[0] === "trail-files";
  let response: Response;

  try {
    if (!["GET", "HEAD"].includes(request.method)) {
      throw new AppError("METHOD_NOT_ALLOWED", "分享仅支持读取。", 405);
    }

    if (isTrailFile) {
      const parsed = parseSharedTrailFileSegments(segments);
      const effectiveLimits = limits ?? limitsFor(await readConfig());
      response = await readSharedTarget(
        repos,
        parsed.target,
        request.signal,
        async (ctx) => {
          const snapshot = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
            snapshotId: parsed.snapshotId,
          });
          const data = projectTrail(
            snapshot,
            parsed.target.kind,
            parsed.target.trail,
            ctx.project.name,
          );
          const fullDocPath = `${data.trail.relDir}/${parsed.relFilePath}`;
          let fileData;
          try {
            fileData = await ctx.store.readTrailFile(
              parsed.snapshotId,
              fullDocPath,
              request.signal,
              { metadataOnly: request.method === "HEAD" },
            );
          } catch (error) {
            if (
              error instanceof AppError &&
              (error.code === "SNAPSHOT_EXPIRED" ||
                error.code === "BLOB_MISSING")
            ) {
              throw versionChanged();
            }
            throw error;
          }
          const { size, body } = fileData;
          await ctx.assertRead();
          await ctx.store.assertDocumentsAccess(snapshot);
          const contentType = mimeForTrailFile(fullDocPath);
          const csp = contentType.startsWith("image/svg+xml")
            ? "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
            : contentType.startsWith("text/html")
              ? "sandbox allow-scripts allow-forms allow-popups; frame-ancestors 'self'"
              : "frame-ancestors 'self'";
          return new Response(
            request.method === "HEAD" ? null : new Uint8Array(body),
            {
              headers: {
                "Content-Type": contentType,
                "Content-Length": String(size),
                "X-Frame-Options": "SAMEORIGIN",
                "Content-Security-Policy": csp,
                "Access-Control-Allow-Origin": "*",
              },
            },
          );
        },
      );
    } else {
      const q = new URL(request.url).searchParams;
      const shortId = isAgent && segments.length === 2 ? segments[1] : undefined;
      if (shortId) {
        for (const forbidden of [
          "repository",
          "kind",
          "trail",
          "integrationBranch",
        ]) {
          if (q.has(forbidden)) {
            throw new AppError(
              "INVALID_PARAMETER",
              "短链入口不支持覆盖分享目标参数。",
              400,
            );
          }
        }
        const stored = await new ShareLinks(dirname(repos.root)).read(shortId);
        for (const [key, value] of shareParams(stored)) q.append(key, value);
        const docFromLoc = sharedTextDocument(stored.location);
        if (docFromLoc && !q.has("document")) q.set("document", docFromLoc);
      }

      const allowedParams = new Set([
        "repository",
        "kind",
        "trail",
        "integrationBranch",
        "snapshot",
        "refresh",
        ...(isAgent ? ["document"] : []),
      ]);
      for (const k of q.keys()) {
        if (!allowedParams.has(k) || q.getAll(k).length !== 1) {
          throw new AppError("INVALID_PARAMETER", "分享读取参数不合法。", 400);
        }
      }

      const isDetail =
        isAgent || (segments.length === 1 && segments[0] === "trail");
      if (q.has("refresh") && (!isDetail || q.get("refresh") !== "1")) {
        throw new AppError(
          "INVALID_PARAMETER",
          "刷新参数仅适用于分享详情。",
          400,
        );
      }

      const rawKind = q.get("kind");
      if (!isEntityKind(rawKind)) {
        throw new AppError(
          "INVALID_PARAMETER",
          "请提供有效的 Trail 类型（topic | change | spike）。",
          400,
        );
      }

      const target: ShareTarget = {
        repository: q.get("repository") ?? "",
        kind: rawKind,
        trail: q.get("trail") ?? "",
        ...(shortId ? { shortId } : {}),
        ...(q.has("integrationBranch")
          ? { integrationBranch: q.get("integrationBranch")! }
          : {}),
      };

      const effectiveLimits = limits ?? limitsFor(await readConfig());
      response = await readSharedTarget(
        repos,
        target,
        request.signal,
        async (ctx) => {
          if (isDetail) {
            noteRepositoryActivity(
              repos.root,
              ctx.project.id,
              ctx.project.integrationBranch,
            );
          }

          const requestedSnapshot = q.get("snapshot") ?? undefined;
          if (!isDetail && !requestedSnapshot) {
            throw new AppError("INVALID_PARAMETER", "缺少快照版本参数。", 400);
          }

          let snapshot = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
            snapshotId: requestedSnapshot,
            forceRefresh: isDetail && q.get("refresh") === "1",
          });

          let data;
          try {
            data = projectTrail(
              snapshot,
              target.kind,
              target.trail,
              ctx.project.name,
            );
          } catch (error) {
            if (
              !isDetail ||
              requestedSnapshot ||
              q.get("refresh") === "1" ||
              !(error instanceof AppError) ||
              error.code !== "SHARE_SOURCE_UNAVAILABLE"
            ) {
              throw error;
            }
            snapshot = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
              forceRefresh: true,
            });
            data = projectTrail(
              snapshot,
              target.kind,
              target.trail,
              ctx.project.name,
            );
          }

          let value: Response;
          if (isAgent) {
            const body = await renderAgentShare({
              data,
              target: {
                ...target,
                integrationBranch: ctx.project.integrationBranch,
              },
              origin: requestOrigin(request),
              document: q.has("document") ? q.get("document")! : undefined,
              readDocument: async (id) => {
                try {
                  return (await ctx.store.document(id, snapshot.id)).body;
                } catch (error) {
                  if (
                    error instanceof AppError &&
                    (error.code === "SNAPSHOT_EXPIRED" ||
                      error.code === "BLOB_MISSING")
                  ) {
                    throw versionChanged();
                  }
                  throw error;
                }
              },
            });
            value = new Response(body, {
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            });
          } else if (isDetail) {
            const r = ctx.repository;
            const space = new URLSearchParams({
              repo: repositoryKey(r),
              fullName: r.fullName,
              integrationBranch: ctx.project.integrationBranch,
              m: "trails",
              trail: data.trail.key,
            });
            value = Response.json({ ...data, spacePath: `/?${space}` });
          } else if (
            segments.length === 2 &&
            (segments[0] === "documents" || segments[0] === "assets")
          ) {
            if (!data.documents.some((d) => d.id === segments[1])) {
              throw new AppError(
                "DOCUMENT_NOT_FOUND",
                "文档未包含在此分享中。",
                404,
              );
            }
            let docResult;
            try {
              docResult = await ctx.store.document(segments[1]!, snapshot.id);
            } catch (error) {
              if (
                error instanceof AppError &&
                (error.code === "SNAPSHOT_EXPIRED" ||
                  error.code === "BLOB_MISSING")
              ) {
                throw versionChanged();
              }
              throw error;
            }
            if (segments[0] === "assets") {
              if (docResult.document.kind !== "image" || !docResult.document.mime) {
                throw new AppError("ASSET_NOT_FOUND", "图片不存在。", 404);
              }
              value = new Response(new Uint8Array(docResult.body), {
                headers: {
                  "Content-Type": docResult.document.mime,
                  "Content-Security-Policy":
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                },
              });
            } else {
              if (
                docResult.document.kind !== "markdown" &&
                docResult.document.kind !== "json"
              ) {
                throw new AppError(
                  "DOCUMENT_UNREADABLE",
                  "此格式不支持正文阅读。",
                  400,
                );
              }
              value = Response.json({
                document: docResult.document,
                body: docResult.body.toString("utf8"),
              });
            }
          } else {
            throw new AppError("NOT_FOUND", "接口不存在。", 404);
          }

          await ctx.assertRead();
          await ctx.store.assertDocumentsAccess(snapshot);
          return value;
        },
      );
    }
  } catch (e) {
    const error = publicError(e);
    const denied = [
      "SESSION_REQUIRED",
      "TOKEN_INVALID",
      "IDENTITY_CHANGED",
      "READ_DENIED",
      "FORBIDDEN",
      "REPOSITORY_MISMATCH",
      "PROVIDER_MISMATCH",
      "REPOSITORY_NOT_TRACKED",
    ].includes(error.code);
    const status = denied ? 403 : error.status;
    const code = denied ? "SHARE_UNAVAILABLE" : error.code;
    const message = denied
      ? "内容不存在或暂不可读。"
      : error.status >= 500
        ? "内容暂时读取失败，请稍后重试。"
        : error.message;

    response = isAgent
      ? new Response(`${code}: ${message}\n`, {
          status,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        })
      : Response.json({ error: { code, message } }, { status });
  }

  for (const [key, value] of Object.entries(PUBLIC_HEADERS)) {
    response.headers.set(key, value);
  }
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}
