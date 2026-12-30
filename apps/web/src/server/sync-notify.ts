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
import { repositories, type Repositories } from "./repositories.ts";
import { validateShareRepository } from "./shared-source.ts";
import { findTrackedRepositories } from "./tracked-repositories.ts";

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
    const matchedTargets = await findTrackedRepositories(
      service,
      url,
      integrationBranch,
    );

    if (!matchedTargets.length) {
      // Untracked or unsupported repository -> silent 202 (no repo-existence oracle, no external probe).
      return acceptedSilentResponse();
    }

    const limiter = options.limiter ?? defaultLimiter();
    const trigger: SyncNotifyTrigger =
      options.trigger ??
      ((repoKey, branch, candidates) =>
        startBackgroundRefresh().triggerNow(repoKey, branch, candidates));

    for (const target of matchedTargets) {
      const targetId = `${target.repoKey}\0${target.branch}`;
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
