import "server-only";
import { validBranchName } from "../lib/collaboration.ts";
import {
  isEntityKind,
  isPrototypeShareTarget,
  isPrototypeViewport,
  type ShareTarget,
} from "../lib/share-link.ts";
import { AppError } from "./errors.ts";
import { repositoryKey } from "./providers/types.ts";
import type { ReadContext, Repositories } from "./repositories.ts";

const TRAIL_REF_RE =
  /^(?:\d{4}-\d{2}-\d{2}-)?[a-z0-9]+(?:-[a-z0-9]+)*$/;

const unavailable = () =>
  new AppError("SHARE_UNAVAILABLE", "内容不存在或暂不可读。", 404);

const invalid = (message = "请提供有效的分享目标参数。") =>
  new AppError("INVALID_PARAMETER", message, 400);

const lostSource = new Set([
  "SESSION_REQUIRED",
  "TOKEN_INVALID",
  "IDENTITY_CHANGED",
  "READ_DENIED",
  "FORBIDDEN",
  "REPOSITORY_MISMATCH",
  "PROVIDER_MISMATCH",
  "REPOSITORY_NOT_TRACKED",
]);

export function validateShareRepository(
  repository: string,
  integrationBranch?: string,
): URL {
  if (
    integrationBranch !== undefined &&
    !validBranchName(integrationBranch)
  ) {
    throw invalid("集成分支参数不合法。");
  }
  let url: URL;
  try {
    url = new URL(repository);
  } catch {
    throw invalid("仓库地址格式不合法。");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  ) {
    throw invalid("仓库地址仅支持无凭据的标准 HTTPS 路径。");
  }
  return url;
}

export function validateShareTargetInput(target: ShareTarget): URL {
  if (isPrototypeShareTarget(target)) {
    if (target.location?.p !== undefined && target.location.p.length > 200) {
      throw invalid("原型节点参数不合法。");
    }
    if (
      target.location?.vp !== undefined &&
      !isPrototypeViewport(target.location.vp)
    ) {
      throw invalid("原型视口参数不合法。");
    }
    return validateShareRepository(target.repository, target.integrationBranch);
  }
  if (
    !isEntityKind(target.kind) ||
    !target.trail ||
    target.trail.length > 200 ||
    !TRAIL_REF_RE.test(target.trail)
  ) {
    throw invalid("请提供有效的仓库、Trail 类型与标识。");
  }
  return validateShareRepository(target.repository, target.integrationBranch);
}

export async function readSharedTarget<T>(
  repos: Repositories,
  target: ShareTarget,
  signal: AbortSignal,
  operation: (context: ReadContext) => Promise<T>,
): Promise<T> {
  const url = validateShareTargetInput(target);
  const parsed = repos.sessions.registry.parseRepositoryUrl(url.href);
  if (!parsed.length) throw invalid();

  const bindings = (await repos.sessions.repositoryBindings()).sort((a, b) =>
    a.workspaceId.localeCompare(b.workspaceId),
  );
  const candidates: Array<{
    binding: (typeof bindings)[number];
    found: Awaited<ReturnType<typeof repos.discoveries.knownRepositories>>[number];
    fullName: string;
  }> = [];

  for (const binding of bindings) {
    signal.throwIfAborted();
    const source = parsed.find(
      (item) =>
        item.providerId === binding.providerId &&
        item.instanceId === binding.instanceId,
    );
    if (!source) continue;
    const known = await repos.discoveries.knownRepositories(binding.workspaceId);
    for (const found of known) {
      const r = found.repository;
      if (r.archived) continue;
      if (binding.untrackedRepositories?.[found.key]) continue;
      if (
        r.providerId === binding.providerId &&
        r.instanceId === binding.instanceId &&
        r.fullName.toLowerCase() === source.fullName &&
        repositoryKey(r) === found.key &&
        (!target.integrationBranch ||
          found.integrationBranch === target.integrationBranch)
      ) {
        candidates.push({ binding, found, fullName: source.fullName });
      }
    }
  }

  if (new Set(candidates.map((c) => c.found.integrationBranch)).size > 1) {
    throw new AppError(
      "SHARE_BRANCH_REQUIRED",
      "此仓库有多个集成分支来源，请在链接中指定 integrationBranch。",
      400,
    );
  }

  for (const { binding, found, fullName } of candidates) {
    signal.throwIfAborted();
    try {
      return await repos.readShared(
        binding.accountId,
        binding.workspaceId,
        found.key,
        found.repository,
        found.integrationBranch,
        async (ctx) => {
          if (ctx.repository.fullName.toLowerCase() !== fullName) {
            throw new AppError("REPOSITORY_MISMATCH", "仓库地址已变化。", 403);
          }
          return operation(ctx);
        },
        signal,
      );
    } catch (error) {
      signal.throwIfAborted();
      try {
        const lease = await repos.sessions.credentialLease(
          binding.accountId,
          binding.workspaceId,
          signal,
        );
        lease.release();
      } catch (current) {
        error = current;
      }
      if (!(error instanceof AppError) || !lostSource.has(error.code)) {
        throw error;
      }
    }
  }
  throw unavailable();
}
