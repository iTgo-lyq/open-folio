import "server-only";
import { dirname } from "node:path";
import { z } from "zod";
import type { Limits, Snapshot } from "../lib/model.ts";
import {
  SHARE_READING_KEYS,
  agentSharePath,
  isEntityKind,
  isPrototypeShareTarget,
  shareParams,
  sharePath,
  sharedTextDocument,
  type TrailShareTarget,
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
import {
  findPrototypeNode,
  projectPrototypes,
  resolveSharedPrototypeFile,
} from "./shared-prototypes.ts";
import { readSharedTarget, validateShareTargetInput } from "./shared-source.ts";
import { projectTrail } from "./shared-trail.ts";
import { mimeForTrailFile, validateTrailFileSegments } from "./trail-files.ts";

const PUBLIC_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

const DENIED_ERROR_CODES = new Set([
  "SESSION_REQUIRED",
  "TOKEN_INVALID",
  "IDENTITY_CHANGED",
  "READ_DENIED",
  "FORBIDDEN",
  "REPOSITORY_MISMATCH",
  "PROVIDER_MISMATCH",
  "REPOSITORY_NOT_TRACKED",
]);

const TRAIL_FILE_TARGET_SCHEMA = z
  .object({
    r: z.string().url().max(2048),
    k: z.enum(["topic", "change", "spike"]),
    t: z.string().min(1).max(200),
    b: z.string().min(1).max(256).optional(),
  })
  .strict();

const SELECTOR_SCHEMA = z
  .object({
    repositoryId: z.string().min(1).max(128),
    fullName: z.string().min(1).max(256),
  })
  .strict()
  .optional();

const CREATE_TRAIL_SHARE_SCHEMA = z
  .object({
    connectionId: z.string().uuid(),
    repositoryKey: z.string().regex(/^[a-f0-9]{64}$/),
    repository: z.string().url().max(2048),
    kind: z.enum(["topic", "change", "spike"]),
    trail: z.string().min(1).max(200),
    integrationBranch: z.string().min(1).max(256).optional(),
    selector: SELECTOR_SCHEMA,
    location: z
      .record(z.enum(SHARE_READING_KEYS), z.string().min(1).max(4096))
      .optional(),
  })
  .strict();

const CREATE_PROTOTYPE_SHARE_SCHEMA = z
  .object({
    connectionId: z.string().uuid(),
    repositoryKey: z.string().regex(/^[a-f0-9]{64}$/),
    repository: z.string().url().max(2048),
    kind: z.literal("prototypes"),
    integrationBranch: z.string().min(1).max(256).optional(),
    selector: SELECTOR_SCHEMA,
    location: z
      .object({
        p: z.string().min(1).max(200).optional(),
        vp: z.enum(["pc", "ipad", "mobile"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const CREATE_SHARE_LINK_SCHEMA = z.union([
  CREATE_TRAIL_SHARE_SCHEMA,
  CREATE_PROTOTYPE_SHARE_SCHEMA,
]);

const versionChanged = () =>
  new AppError("SHARE_VERSION_CHANGED", "内容已更新，请重新读取最新版本。", 409);

function withPublicHeaders(response: Response, method: string): Response {
  for (const [key, value] of Object.entries(PUBLIC_HEADERS)) {
    response.headers.set(key, value);
  }
  return method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

function formatPublicShareError(errorInput: unknown, asPlainText: boolean): Response {
  const error = publicError(errorInput);
  const denied = DENIED_ERROR_CODES.has(error.code);
  const status = denied ? 403 : error.status;
  const code = denied ? "SHARE_UNAVAILABLE" : error.code;
  const message = denied
    ? "内容不存在或暂不可读。"
    : error.status >= 500
      ? "内容暂时读取失败，请稍后重试。"
      : error.message;

  return asPlainText
    ? new Response(`${code}: ${message}\n`, {
        status,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    : Response.json({ error: { code, message } }, { status });
}

async function serveTrailFileResponse(options: {
  ctx: ReadContext;
  snapshot: Snapshot;
  snapshotId: string;
  fullDocPath: string;
  method: string;
  signal: AbortSignal;
}): Promise<Response> {
  let fileData;
  try {
    fileData = await options.ctx.store.readTrailFile(
      options.snapshotId,
      options.fullDocPath,
      options.signal,
      { metadataOnly: options.method === "HEAD" },
    );
  } catch (error) {
    if (error instanceof AppError) {
      if (error.code === "SNAPSHOT_EXPIRED" || error.code === "BLOB_MISSING") {
        throw versionChanged();
      }
      if (error.code === "LIMIT_EXCEEDED") {
        throw new AppError("LIMIT_EXCEEDED", "目标文件超过大小限制。", 422);
      }
    }
    throw error;
  }
  const { size, body } = fileData;
  await options.ctx.assertRead();
  await options.ctx.store.assertDocumentsAccess(options.snapshot);
  const contentType = mimeForTrailFile(options.fullDocPath);
  const csp = contentType.startsWith("text/html")
    ? "sandbox allow-scripts allow-forms allow-popups; frame-ancestors 'self'"
    : "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
  return new Response(
    options.method === "HEAD" ? null : new Uint8Array(body),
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
}

async function loadAuthorizedSnapshot(
  ctx: ReadContext,
  limits: Limits,
  options: { snapshotId?: string; forceRefresh?: boolean },
): Promise<{ snapshot: Snapshot; refreshed: boolean }> {
  if (options.forceRefresh) {
    const outcome = await ctx.refresh(limits, true, { trigger: "share" });
    if (outcome.docStatus !== "refreshed") {
      throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
    }
    await ctx.store.assertDocumentsAccess(outcome.snapshot);
    return { snapshot: outcome.snapshot, refreshed: true };
  }

  if (options.snapshotId) {
    try {
      const existing = await ctx.store.snapshotWithDocuments(options.snapshotId);
      if (existing) return { snapshot: existing, refreshed: false };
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
    return { snapshot: cached, refreshed: false };
  }

  const outcome = await ctx.refresh(limits, true, { trigger: "share" });
  if (outcome.docStatus !== "refreshed") {
    throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
  }
  await ctx.store.assertDocumentsAccess(outcome.snapshot);
  return { snapshot: outcome.snapshot, refreshed: true };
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
  const target: TrailShareTarget = {
    repository: parsed.data.r,
    kind: parsed.data.k,
    trail: parsed.data.t,
    ...(parsed.data.b ? { integrationBranch: parsed.data.b } : {}),
  };
  validateShareTargetInput(target);
  return { target, snapshotId, relFilePath };
}

function parseSharedPrototypeFileSegments(segments: string[]) {
  if (segments.length < 5) {
    throw new AppError("INVALID_PARAMETER", "原型静态文件路径参数不完整。", 400);
  }
  const shortId = segments[1];
  const snapshotId = segments[2];
  const rawLeafId = segments[3];
  const fileSegments = segments.slice(4);

  if (!shortId || !/^[A-Za-z0-9_-]{22}$/.test(shortId)) {
    throw new AppError("SHARE_LINK_NOT_FOUND", "分享链接不存在。", 404);
  }
  if (!snapshotId || !z.string().uuid().safeParse(snapshotId).success) {
    throw new AppError("INVALID_PARAMETER", "快照 ID 不合法。", 400);
  }
  let leafId: string;
  try {
    leafId = decodeURIComponent(rawLeafId ?? "");
  } catch {
    throw new AppError("INVALID_PARAMETER", "原型标识参数不合法。", 400);
  }
  if (!leafId || leafId.length > 200 || /[\u0000-\u001f/\\]/.test(leafId)) {
    throw new AppError("INVALID_PARAMETER", "原型标识参数不合法。", 400);
  }
  const relFilePath = validateTrailFileSegments(fileSegments);
  return { shortId, snapshotId, leafId, relFilePath };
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
    if (input.kind === "prototypes") {
      validateShareTargetInput({
        repository: input.repository,
        kind: "prototypes",
        ...(input.integrationBranch
          ? { integrationBranch: input.integrationBranch }
          : {}),
        ...(input.location ? { location: input.location } : {}),
      });
    } else {
      validateShareTargetInput({
        repository: input.repository,
        kind: input.kind,
        trail: input.trail,
        ...(input.integrationBranch
          ? { integrationBranch: input.integrationBranch }
          : {}),
      });
    }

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
        const { snapshot } = await loadAuthorizedSnapshot(ctx, effectiveLimits, {});
        if (input.kind === "prototypes") {
          if (!snapshot.prototypes || snapshot.prototypes.nodes.length === 0) {
            throw new AppError(
              "SHARE_SOURCE_UNAVAILABLE",
              "当前仓库暂未配置可分享的原型目录。",
              404,
            );
          }
          if (
            input.location?.p &&
            !findPrototypeNode(snapshot.prototypes.nodes, input.location.p)
          ) {
            throw new AppError(
              "SHARE_SOURCE_UNAVAILABLE",
              "目标原型节点不存在或已移除。",
              404,
            );
          }
          await ctx.assertRead();
          await ctx.store.assertDocumentsAccess(snapshot);
          const short = await new ShareLinks(dirname(repos.root)).prepare(
            {
              repository: ctx.repository.webUrl,
              kind: "prototypes",
              integrationBranch: ctx.project.integrationBranch,
            },
            input.location ?? {},
          );
          return {
            web: sharePath(short),
            shortId: short.shortId,
          };
        }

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
          const { snapshot } = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
            snapshotId: parsed.snapshotId,
          });
          const data = projectTrail(
            snapshot,
            parsed.target.kind,
            parsed.target.trail,
            ctx.project.name,
          );
          const fullDocPath = `${data.trail.relDir}/${parsed.relFilePath}`;
          return serveTrailFileResponse({
            ctx,
            snapshot,
            snapshotId: parsed.snapshotId,
            fullDocPath,
            method: request.method,
            signal: request.signal,
          });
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
        if (isPrototypeShareTarget(stored)) {
          throw new AppError(
            "SHARE_AGENT_UNSUPPORTED",
            "原型分享不提供 Agent 文本入口。",
            404,
          );
        }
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

      const target: TrailShareTarget = {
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

          let { snapshot, refreshed } = await loadAuthorizedSnapshot(
            ctx,
            effectiveLimits,
            {
              snapshotId: requestedSnapshot,
              forceRefresh: isDetail && q.get("refresh") === "1",
            },
          );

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
              refreshed ||
              !(error instanceof AppError) ||
              error.code !== "SHARE_SOURCE_UNAVAILABLE"
            ) {
              throw error;
            }
            const retried = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
              forceRefresh: true,
            });
            snapshot = retried.snapshot;
            refreshed = retried.refreshed;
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
            value = Response.json({
              ...data,
              spacePath: `/?${space}`,
              refreshed,
            });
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
    response = formatPublicShareError(e, isAgent);
  }

  return withPublicHeaders(response, request.method);
}

export async function sharedPrototypesResponse(
  request: Request,
  segments: string[],
  repos: Repositories = repositories(),
  limits?: Limits,
) {
  let response: Response;
  try {
    if (!["GET", "HEAD"].includes(request.method)) {
      throw new AppError("METHOD_NOT_ALLOWED", "分享仅支持读取。", 405);
    }

    const effectiveLimits = limits ?? limitsFor(await readConfig());
    const shareLinks = new ShareLinks(dirname(repos.root));

    if (segments[0] === "trail-files") {
      const parsed = parseSharedPrototypeFileSegments(segments);
      const target = await shareLinks.read(parsed.shortId);
      if (!isPrototypeShareTarget(target)) {
        throw new AppError("SHARE_LINK_NOT_FOUND", "分享链接不存在。", 404);
      }
      response = await readSharedTarget(
        repos,
        target,
        request.signal,
        async (ctx) => {
          const { snapshot } = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
            snapshotId: parsed.snapshotId,
          });
          const { fullDocPath } = resolveSharedPrototypeFile(
            snapshot,
            parsed.leafId,
            parsed.relFilePath,
          );
          return serveTrailFileResponse({
            ctx,
            snapshot,
            snapshotId: parsed.snapshotId,
            fullDocPath,
            method: request.method,
            signal: request.signal,
          });
        },
      );
    } else if (segments.length === 1 && segments[0] === "index") {
      const q = new URL(request.url).searchParams;
      const allowedParams = new Set(["shortId", "refresh"]);
      for (const k of q.keys()) {
        if (!allowedParams.has(k) || q.getAll(k).length !== 1) {
          throw new AppError("INVALID_PARAMETER", "分享读取参数不合法。", 400);
        }
      }
      if (q.has("refresh") && q.get("refresh") !== "1") {
        throw new AppError("INVALID_PARAMETER", "刷新参数不合法。", 400);
      }
      const shortId = q.get("shortId") ?? "";
      const target = await shareLinks.read(shortId);
      if (!isPrototypeShareTarget(target)) {
        throw new AppError("SHARE_LINK_NOT_FOUND", "分享链接不存在。", 404);
      }

      const forceRefresh = q.get("refresh") === "1";
      response = await readSharedTarget(
        repos,
        target,
        request.signal,
        async (ctx) => {
          noteRepositoryActivity(
            repos.root,
            ctx.project.id,
            ctx.project.integrationBranch,
          );
          let { snapshot, refreshed } = await loadAuthorizedSnapshot(
            ctx,
            effectiveLimits,
            {
              forceRefresh,
            },
          );
          let data;
          try {
            data = projectPrototypes(snapshot, ctx.project.name);
          } catch (error) {
            if (
              forceRefresh ||
              refreshed ||
              !(error instanceof AppError) ||
              error.code !== "SHARE_SOURCE_UNAVAILABLE"
            ) {
              throw error;
            }
            const retried = await loadAuthorizedSnapshot(ctx, effectiveLimits, {
              forceRefresh: true,
            });
            snapshot = retried.snapshot;
            refreshed = retried.refreshed;
            data = projectPrototypes(snapshot, ctx.project.name);
          }

          await ctx.assertRead();
          await ctx.store.assertDocumentsAccess(snapshot);
          const r = ctx.repository;
          const space = new URLSearchParams({
            repo: repositoryKey(r),
            fullName: r.fullName,
            integrationBranch: ctx.project.integrationBranch,
            m: "prototypes",
            ...(target.location?.p ? { p: target.location.p } : {}),
          });
          return Response.json({ ...data, spacePath: `/?${space}`, refreshed });
        },
      );
    } else {
      throw new AppError("NOT_FOUND", "接口不存在。", 404);
    }
  } catch (e) {
    response = formatPublicShareError(e, false);
  }

  return withPublicHeaders(response, request.method);
}
