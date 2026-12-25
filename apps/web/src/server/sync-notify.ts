import "server-only";
import { z } from "zod";
import {
  startBackgroundRefresh,
  type RefreshCandidate,
} from "./background-refresh.ts";
import { AppError } from "./errors.ts";
import {
  personalError,
  privateHeaders,
  readPersonalBody,
} from "./personal-http.ts";
import { repositoryKey } from "./providers/types.ts";
import { repositories, type Repositories } from "./repositories.ts";
import { validateShareRepository } from "./shared-source.ts";

const NOTIFY_BODY_MAX_BYTES = 4 * 1024;
const TARGET_COOLDOWN_MS = 1_000; // 1 QPS per (repoKey, branch)
const GLOBAL_WINDOW_MS = 1_000;
const GLOBAL_MAX_PER_WINDOW = 10;
const MAX_TRACKED_LIMITER_KEYS = 1_024;

const notifySchema = z
  .object({
    repository: z.string().min(1).max(512),
    integrationBranch: z.string().min(1).max(256).optional(),
  })
  .strict();

const NOTIFY_RESPONSE_HEADERS = {
  ...privateHeaders,
  "X-Frame-Options": "DENY",
};

function acceptedSilentResponse(): Response {
  return Response.json(
    { ok: true },
    { status: 202, headers: NOTIFY_RESPONSE_HEADERS },
  );
}

export class NotifyRateLimiter {
  private lastByTarget = new Map<string, number>();
  private globalTimestamps: number[] = [];
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  allow(targetKey: string): boolean {
    const now = this.now();

    // Per-target 1 QPS check
    const last = this.lastByTarget.get(targetKey);
    if (last !== undefined && now >= last && now - last < TARGET_COOLDOWN_MS) {
      return false;
    }

    // Global 10 req/s sliding window on dispatched refreshes
    while (
      this.globalTimestamps.length > 0 &&
      now - this.globalTimestamps[0]! >= GLOBAL_WINDOW_MS
    ) {
      this.globalTimestamps.shift();
    }
    if (this.globalTimestamps.length >= GLOBAL_MAX_PER_WINDOW) {
      return false;
    }

    // Bounded LRU map to prevent unbounded memory growth
    this.lastByTarget.delete(targetKey);
    this.lastByTarget.set(targetKey, now);
    while (this.lastByTarget.size > MAX_TRACKED_LIMITER_KEYS) {
      const oldest = this.lastByTarget.keys().next().value;
      if (oldest === undefined) break;
      this.lastByTarget.delete(oldest);
    }

    this.globalTimestamps.push(now);
    return true;
  }
}

const notifyGlobals = globalThis as typeof globalThis & {
  folioSyncNotifyLimiterV1?: NotifyRateLimiter;
};

function defaultLimiter(): NotifyRateLimiter {
  return (notifyGlobals.folioSyncNotifyLimiterV1 ??= new NotifyRateLimiter());
}

export type SyncNotifyTrigger = (
  repoKey: string,
  branch: string,
  candidates: readonly RefreshCandidate[],
) => Promise<void>;

export async function syncNotifyResponse(
  request: Request,
  options: {
    repos?: Repositories;
    limiter?: NotifyRateLimiter;
    trigger?: SyncNotifyTrigger;
  } = {},
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      throw new AppError("METHOD_NOT_ALLOWED", "当前接口仅支持 POST 请求。", 405);
    }

    // Enforce Content-Type: application/json & 4 KiB cap (blocks cross-site simple form CSRF).
    const raw = await readPersonalBody(request, NOTIFY_BODY_MAX_BYTES);
    const parsedBody = notifySchema.safeParse(raw);
    if (!parsedBody.success) {
      throw new AppError("INVALID_PARAMETER", "刷新通知参数不合法。", 400);
    }

    const { repository, integrationBranch } = parsedBody.data;
    const url = validateShareRepository(repository, integrationBranch);

    const service: Repositories = options.repos ?? repositories();
    const parsedSources = service.sessions.registry.parseRepositoryUrl(url.href);
    if (!parsedSources.length) {
      // Unsupported hosting provider -> silently accept without probing external hosts.
      return acceptedSilentResponse();
    }

    const rawBindings = await service.sessions.repositoryBindings();
    const bindings = [...rawBindings].sort((a, b) =>
      a.workspaceId.localeCompare(b.workspaceId),
    );
    const matchedTargets = new Map<
      string,
      {
        repoKey: string;
        branch: string;
        candidates: RefreshCandidate[];
        seenWorkspaces: Set<string>;
      }
    >();

    for (const binding of bindings) {
      const source = parsedSources.find(
        (item: { providerId: string; instanceId: string; fullName: string }) =>
          item.providerId === binding.providerId &&
          item.instanceId === binding.instanceId,
      );
      if (!source) continue;
      const known = await service.discoveries.knownRepositories(
        binding.workspaceId,
      );
      for (const found of known) {
        const r = found.repository;
        if (r.archived || binding.untrackedRepositories?.[found.key]) continue;
        if (
          r.providerId === binding.providerId &&
          r.instanceId === binding.instanceId &&
          r.fullName.toLowerCase() === source.fullName &&
          repositoryKey(r) === found.key &&
          (!integrationBranch || found.integrationBranch === integrationBranch)
        ) {
          const targetId = `${found.key}\0${found.integrationBranch}`;
          let entry = matchedTargets.get(targetId);
          if (!entry) {
            entry = {
              repoKey: found.key,
              branch: found.integrationBranch,
              candidates: [],
              seenWorkspaces: new Set(),
            };
            matchedTargets.set(targetId, entry);
          }
          if (!entry.seenWorkspaces.has(binding.workspaceId)) {
            entry.seenWorkspaces.add(binding.workspaceId);
            entry.candidates.push({ binding, repository: found });
          }
        }
      }
    }

    if (!matchedTargets.size) {
      // Untracked repository -> silent 202 (no repo-existence oracle, no external probe).
      return acceptedSilentResponse();
    }

    const limiter = options.limiter ?? defaultLimiter();
    const trigger: SyncNotifyTrigger =
      options.trigger ??
      ((repoKey, branch, candidates) =>
        startBackgroundRefresh().triggerNow(repoKey, branch, candidates));

    for (const [targetId, target] of matchedTargets) {
      if (!limiter.allow(targetId)) continue;
      // Fire asynchronously without blocking the 202 response; attach .catch to avoid unhandled rejections.
      void trigger(target.repoKey, target.branch, target.candidates).catch(
        () => {},
      );
    }

    return acceptedSilentResponse();
  } catch (error) {
    return personalError(error);
  }
}
