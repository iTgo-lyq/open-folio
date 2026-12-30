import "server-only";
import { dirname } from "node:path";
import { z } from "zod";
import { trailKey, type EntityKind } from "../lib/model.ts";
import {
  isSafeWorkbenchDocName,
  type TrailShareTarget,
} from "../lib/share-link.ts";
import type { DiscoveredRepository } from "./discovery.ts";
import { AppError } from "./errors.ts";
import {
  personalError,
  personalJson,
  readPersonalBody,
  requirePersonalOrigin,
  requestRevision,
  sessionCookie,
} from "./personal-http.ts";
import type { ConnectionSummary } from "./personal-sessions.ts";
import { repositoryKey } from "./providers/types.ts";
import { repositories, type Repositories } from "./repositories.ts";
import { ShareLinks } from "./share-links.ts";
import { validateShareTargetInput } from "./shared-source.ts";

const ARCHIVE_DIR_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type WorkbenchLinkTarget = {
  repository: string;
  kind: EntityKind;
  trail: string;
  integrationBranch: string;
  tdoc?: string;
};

export type WorkbenchLinkResolution =
  | { status: "unauthenticated" }
  | { status: "invalid"; message: string }
  | { status: "resolved"; url: string }
  | {
      status: "switch_connection";
      sessionEpoch: string;
      connection: {
        id: string;
        label: string;
        login: string;
        providerId: string;
      };
      repositoryFullName: string;
    }
  | {
      status: "unavailable";
      sessionEpoch: string;
      repositoryFullName?: string;
    };

const queryTargetSchema = z
  .object({
    repository: z.string().min(1).max(512),
    kind: z.enum(["topic", "change", "spike"]),
    trail: z.string().min(1).max(200),
    integrationBranch: z.string().min(1).max(256),
    tdoc: z.string().min(1).max(256).optional(),
  })
  .strict();

const resolveRequestSchema = z.union([
  z.object({ shortId: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict(),
  queryTargetSchema,
]);

export function parseWorkbenchLinkTarget(
  raw: Record<string, string | undefined>,
): WorkbenchLinkTarget {
  const cleaned: Record<string, string> = {};
  for (const key of [
    "repository",
    "kind",
    "trail",
    "integrationBranch",
    "tdoc",
  ] as const) {
    const val = raw[key]?.trim();
    if (val) cleaned[key] = val;
  }

  const parsed = queryTargetSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_PARAMETER",
      "工作台链接参数不完整或格式不合法（需包含有效的 repository、kind、trail 与 integrationBranch）。",
      400,
    );
  }
  const data = parsed.data;
  if (data.tdoc !== undefined && !isSafeWorkbenchDocName(data.tdoc)) {
    throw new AppError("INVALID_PARAMETER", "工作台链接中的文档名称不合法。", 400);
  }
  validateShareTargetInput({
    repository: data.repository,
    kind: data.kind,
    trail: data.trail,
    integrationBranch: data.integrationBranch,
  });
  return data;
}

export function buildWorkbenchTargetUrl(
  found: DiscoveredRepository,
  target: WorkbenchLinkTarget,
): string {
  const trailRef = ARCHIVE_DIR_RE.test(target.trail)
    ? trailKey(target.kind, true, target.trail)
    : trailKey(target.kind, false, target.trail);
  const params = new URLSearchParams({
    repo: found.key,
    repositoryId: found.repository.repositoryId,
    fullName: found.repository.fullName,
    integrationBranch: found.integrationBranch,
    m: "trails",
    trail: trailRef,
  });
  if (target.tdoc) {
    params.set("tdoc", target.tdoc);
  }
  return `/?${params}`;
}

export function toWorkbenchLinkTarget(
  stored: TrailShareTarget & { integrationBranch?: string },
): WorkbenchLinkTarget {
  return parseWorkbenchLinkTarget({
    repository: stored.repository,
    kind: stored.kind,
    trail: stored.trail,
    integrationBranch: stored.integrationBranch,
    tdoc: stored.location?.tdoc,
  });
}

export async function resolveWorkbenchLinkTarget(
  repos: Repositories,
  cookie: string,
  target: WorkbenchLinkTarget,
): Promise<WorkbenchLinkResolution> {
  const session = await repos.sessions.get(cookie);
  if (!session.authenticated || !session.account) {
    return { status: "unauthenticated" };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = validateShareTargetInput({
      repository: target.repository,
      kind: target.kind,
      trail: target.trail,
      integrationBranch: target.integrationBranch,
    });
  } catch (error) {
    return {
      status: "invalid",
      message:
        error instanceof AppError ? error.message : "工作台链接参数不合法。",
    };
  }

  const parsedSources = repos.sessions.registry.parseRepositoryUrl(
    parsedUrl.href,
  );
  if (!parsedSources.length) {
    return {
      status: "invalid",
      message: "工作台链接中的仓库托管地址不受支持。",
    };
  }

  const accountBindings = (await repos.sessions.repositoryBindings()).filter(
    (b) => b.accountId === session.account!.id,
  );
  const connectionsById = new Map<string, ConnectionSummary>(
    session.connections.map((c) => [c.id, c]),
  );

  const matchBinding = async (
    binding: (typeof accountBindings)[number],
  ): Promise<DiscoveredRepository | undefined> => {
    const source = parsedSources.find(
      (item) =>
        item.providerId === binding.providerId &&
        item.instanceId === binding.instanceId,
    );
    if (!source) return undefined;
    const known = await repos.discoveries.knownRepositories(binding.workspaceId);
    return known.find((found) => {
      const r = found.repository;
      if (r.archived || binding.untrackedRepositories?.[found.key]) return false;
      return (
        r.providerId === binding.providerId &&
        r.instanceId === binding.instanceId &&
        r.fullName.toLowerCase() === source.fullName &&
        repositoryKey(r) === found.key &&
        found.integrationBranch === target.integrationBranch
      );
    });
  };

  const sessionEpoch = `${session.deviceSessionId ?? ""}:${session.workspace?.id ?? ""}:${session.browserRevision ?? ""}`;

  const activeWorkspaceId = session.workspace?.id;
  if (activeWorkspaceId) {
    const activeBinding = accountBindings.find(
      (b) => b.workspaceId === activeWorkspaceId,
    );
    if (activeBinding) {
      const hit = await matchBinding(activeBinding);
      if (hit) {
        return {
          status: "resolved",
          url: buildWorkbenchTargetUrl(hit, target),
        };
      }
    }
  }

  const otherBindings = accountBindings
    .filter((b) => b.workspaceId !== activeWorkspaceId)
    .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));

  for (const binding of otherBindings) {
    const hit = await matchBinding(binding);
    if (hit) {
      const conn = connectionsById.get(binding.workspaceId);
      return {
        status: "switch_connection",
        sessionEpoch,
        connection: {
          id: binding.workspaceId,
          label: conn?.label || conn?.identity.login || binding.providerId,
          login: conn?.identity.login || "",
          providerId: binding.providerId,
        },
        repositoryFullName: hit.repository.fullName,
      };
    }
  }

  return {
    status: "unavailable",
    sessionEpoch,
    repositoryFullName: parsedSources[0]?.fullName,
  };
}

export async function workbenchLinkResolveResponse(
  request: Request,
  repos: Repositories = repositories(),
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      throw new AppError("METHOD_NOT_ALLOWED", "解析工作台链接仅支持 POST。", 405);
    }
    requirePersonalOrigin(request);
    const cookie = sessionCookie(request);
    const current = await repos.sessions.get(cookie);
    if (!current.authenticated) {
      throw new AppError("SESSION_REQUIRED", "请先登录账号。", 401);
    }
    const rev = requestRevision(request);
    if (rev !== current.browserRevision) {
      throw new AppError("SESSION_CHANGED", "当前身份已改变，请刷新后重试。", 409);
    }

    const rawBody = await readPersonalBody(request, 8 * 1024);
    const parsed = resolveRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError("INVALID_PARAMETER", "工作台链接解析参数不合法。", 400);
    }

    let target: WorkbenchLinkTarget;
    if ("shortId" in parsed.data) {
      const stored = await new ShareLinks(dirname(repos.root)).readWorkbench(
        parsed.data.shortId,
      );
      target = toWorkbenchLinkTarget(stored);
    } else {
      target = parseWorkbenchLinkTarget(parsed.data);
    }

    const result = await resolveWorkbenchLinkTarget(repos, cookie, target);
    return personalJson(result);
  } catch (error) {
    return personalError(error);
  }
}
