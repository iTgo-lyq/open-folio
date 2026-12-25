import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { repositories, type Repositories } from "./repositories.ts";
import { readConfig, limitsFor } from "./config.ts";
import { AppError } from "./errors.ts";
import { diffSnapshots } from "./incremental.ts";
import type { SnapshotDeltaPayload } from "../lib/snapshot-delta.ts";
import {
  sessionCookie,
  requirePersonalOrigin,
  personalJson,
  personalError,
  privateHeaders,
  renewPersonalResponse,
} from "./personal-http.ts";
import {
  decodeTrailScope,
  type Limits,
} from "../lib/model.ts";
import { validBranchName } from "../lib/collaboration.ts";
import { noteRepositoryActivity } from "./background-refresh.ts";
import {
  mimeForTrailFile,
  validateTrailFileSegments,
} from "./trail-files.ts";

const TRAIL_FILE_CTX_SCHEMA = z
  .object({
    c: z.string().uuid(),
    b: z.string().refine(validBranchName).optional(),
    r: z.string().min(1).max(128).optional(),
    f: z.string().min(1).max(256).optional(),
  })
  .strict()
  .refine((v) => (v.r === undefined) === (v.f === undefined), {
    message: "仓库选择参数 r 与 f 必须成对出现。",
  });

function parseTrailFileRequest(segments: string[]) {
  if (segments.length < 5) {
    throw new AppError("INVALID_PARAMETER", "静态文件路径参数不完整。", 400);
  }
  const ctxToken = segments[1];
  const snapshotId = segments[2];
  const trailScope = segments[3];
  const fileSegments = segments.slice(4);

  if (
    !ctxToken ||
    ctxToken.length > 1024 ||
    !/^[A-Za-z0-9_-]+$/.test(ctxToken)
  ) {
    throw new AppError("INVALID_PARAMETER", "静态文件上下文令牌不合法。", 400);
  }
  let rawCtx: unknown;
  try {
    rawCtx = JSON.parse(Buffer.from(ctxToken, "base64url").toString("utf8"));
  } catch {
    throw new AppError("INVALID_PARAMETER", "静态文件上下文令牌无法解码。", 400);
  }
  const parsedCtx = TRAIL_FILE_CTX_SCHEMA.safeParse(rawCtx);
  if (!parsedCtx.success) {
    throw new AppError("INVALID_PARAMETER", "静态文件上下文参数校验失败。", 400);
  }

  if (!snapshotId || !z.string().uuid().safeParse(snapshotId).success) {
    throw new AppError("INVALID_PARAMETER", "快照 ID 不合法。", 400);
  }
  const trailRelDir = decodeTrailScope(trailScope ?? "");
  if (!trailRelDir) {
    throw new AppError("INVALID_PARAMETER", "Trail 范围参数不合法。", 400);
  }

  const relFilePath = validateTrailFileSegments(fileSegments);
  return {
    connectionId: parsedCtx.data.c,
    integrationBranch: parsedCtx.data.b,
    selector:
      parsedCtx.data.r && parsedCtx.data.f
        ? { repositoryId: parsedCtx.data.r, fullName: parsedCtx.data.f }
        : undefined,
    snapshotId,
    fullDocPath: `${trailRelDir}/${relFilePath}`,
  };
}

export async function repositoryResponse(
  request: Request,
  key: string,
  segments: string[],
  service: Repositories = repositories(),
  limits?: Limits,
) {
  try {
    if (["POST", "PUT", "PATCH"].includes(request.method)) {
      requirePersonalOrigin(request);
    }

    // Unified path-authenticated static file proxy for prototypes & Trail HTML/assets
    if (segments[0] === "trail-files") {
      if (!["GET", "HEAD"].includes(request.method)) {
        throw new AppError("METHOD_NOT_ALLOWED", "当前接口仅支持读取。", 405);
      }
      const parsed = parseTrailFileRequest(segments);
      const selection = await service.sessions.get(sessionCookie(request));
      const response = await service.read(
        sessionCookie(request),
        parsed.connectionId,
        key,
        async ({ store }) => {
          const { size, body } = await store.readTrailFile(
            parsed.snapshotId,
            parsed.fullDocPath,
            request.signal,
            { metadataOnly: request.method === "HEAD" },
          );
          return new Response(
            request.method === "HEAD" ? null : new Uint8Array(body),
            {
              headers: {
                ...privateHeaders,
                "Content-Type": mimeForTrailFile(parsed.fullDocPath),
                "Content-Length": String(size),
                "X-Frame-Options": "SAMEORIGIN",
                "Content-Security-Policy": "frame-ancestors 'self'",
              },
            },
          );
        },
        parsed.selector,
        request.signal,
        parsed.integrationBranch,
      );
      await renewPersonalResponse(request, response, service.sessions, selection);
      return response;
    }

    const url = new URL(request.url);
    const q = url.searchParams;
    const connectionId = q.get("connectionId");
    if (!connectionId || !z.string().uuid().safeParse(connectionId).success) {
      throw new AppError(
        "CONNECTION_REQUIRED",
        "请选择自己的连接以读取仓库。",
        401,
      );
    }
    const selector =
      q.has("repositoryId") && q.has("fullName")
        ? {
            repositoryId: q.get("repositoryId")!,
            fullName: q.get("fullName")!,
          }
        : undefined;
    if (
      selector &&
      (selector.repositoryId.length > 128 || selector.fullName.length > 256)
    ) {
      throw new AppError("INVALID_PARAMETER", "仓库参数不合法。", 400);
    }
    const selection = await service.sessions.get(sessionCookie(request));
    const response = await service.read(
      sessionCookie(request),
      connectionId,
      key,
      async (ctx) => {
        const { store } = ctx;
        const snapshot = q.get("snapshot") ?? undefined;

        if (
          segments.length === 1 &&
          segments[0] === "refresh" &&
          request.method === "POST"
        ) {
          if (request.body) {
            const reader = request.body.getReader();
            const first = await reader.read();
            await reader.cancel();
            if (!first.done || first.value?.length) {
              throw new AppError(
                "INVALID_PARAMETER",
                "刷新接口不接受请求体。",
                400,
              );
            }
          }
          noteRepositoryActivity(
            service.root,
            key,
            ctx.project.integrationBranch,
          );
          const { snapshot: refreshed, docStatus } = await ctx.refresh(
            limits ?? limitsFor(await readConfig()),
            q.get("automatic") === "1",
          );
          const sinceSnapshot = q.get("sinceSnapshot");
          if (!sinceSnapshot) {
            return personalJson({
              snapshotId: refreshed.id,
              capturedAt: refreshed.capturedAt,
            });
          }

          let delta: SnapshotDeltaPayload = { type: "full" };
          let hasDocAccess = false;
          if (docStatus !== "preserved-denied") {
            try {
              await store.assertDocumentsAccess(refreshed);
              hasDocAccess = true;
            } catch (e) {
              if (
                e instanceof AppError &&
                ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
              ) {
                throw e;
              }
            }
          }

          if (
            docStatus !== "preserved-denied" &&
            hasDocAccess &&
            z.string().uuid().safeParse(sinceSnapshot).success
          ) {
            try {
              const baseSnap = await store.loadSnapshot(sinceSnapshot);
              if (baseSnap) {
                const rawActive = q.get("activeDocIds") ?? "";
                const activeDocIds = rawActive
                  .split(",")
                  .map((s) => s.trim())
                  .filter((s) => /^[a-f0-9]{32}$/.test(s))
                  .slice(0, 16);
                const blobsDir = join(store.directory(), "blobs");
                delta = await diffSnapshots(baseSnap, refreshed, {
                  activeDocIds,
                  readBlob: (sha) =>
                    readFile(join(blobsDir, sha)).catch(() => null),
                });
              }
            } catch {
              // Expired/missing base snapshot degrades gracefully to full refresh.
              delta = { type: "full" };
            }
          }

          return personalJson({
            snapshotId: refreshed.id,
            capturedAt: refreshed.capturedAt,
            checkedAt: refreshed.checkedAt ?? refreshed.capturedAt,
            delta,
          });
        }

        if (!["GET", "HEAD"].includes(request.method)) {
          throw new AppError("METHOD_NOT_ALLOWED", "当前接口仅支持读取。", 405);
        }

        if (segments.length === 1 && segments[0] === "workbench") {
          noteRepositoryActivity(
            service.root,
            key,
            ctx.project.integrationBranch,
          );
          return personalJson({
            ...(await store.workbench(snapshot)),
            repository: ctx.repository,
          });
        }

        if (
          segments.length === 2 &&
          ["documents", "assets"].includes(segments[0])
        ) {
          if (!snapshot) {
            throw new AppError(
              "INVALID_PARAMETER",
              "读取正文时必须指定快照。",
              400,
            );
          }
          const { document, body } = await store.document(
            segments[1],
            snapshot,
          );
          if (segments[0] === "assets") {
            if (document.kind !== "image" || !document.mime) {
              throw new AppError(
                "ASSET_NOT_FOUND",
                "当前文档不是可预览图片。",
                404,
              );
            }
            return new Response(new Uint8Array(body), {
              headers: {
                ...privateHeaders,
                "Content-Type":
                  document.mime === "image/svg+xml"
                    ? "image/svg+xml; charset=utf-8"
                    : document.mime,
                "Content-Security-Policy":
                  document.mime === "image/svg+xml"
                    ? "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
                    : "default-src 'none'; sandbox",
              },
            });
          }
          if (!["markdown", "json"].includes(document.kind)) {
            throw new AppError(
              "DOCUMENT_UNREADABLE",
              "此格式请使用图片预览。",
              400,
            );
          }
          return personalJson({ document, body: body.toString("utf8") });
        }

        throw new AppError("NOT_FOUND", "接口不存在。", 404);
      },
      selector,
      request.signal,
      q.get("integrationBranch") ?? undefined,
      {
        deferPermissionCheckForRefresh:
          segments.length === 1 &&
          segments[0] === "refresh" &&
          request.method === "POST",
      },
    );

    await renewPersonalResponse(request, response, service.sessions, selection);
    return request.method === "HEAD"
      ? new Response(null, {
          status: response.status,
          headers: response.headers,
        })
      : response;
  } catch (e) {
    const response = personalError(e);
    return request.method === "HEAD"
      ? new Response(null, {
          status: response.status,
          headers: response.headers,
        })
      : response;
  }
}
