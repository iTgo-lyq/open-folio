import "server-only";
import { dirname } from "node:path";
import { z } from "zod";
import {
  agentSharePath,
  isSafeWorkbenchDocName,
  sharePath,
  workbenchShortPath,
  type TrailShareTarget,
} from "../lib/share-link.ts";
import { AppError } from "./errors.ts";
import {
  personalError,
  privateHeaders,
  readPersonalBody,
} from "./personal-http.ts";
import { repositories, type Repositories } from "./repositories.ts";
import { ShareLinks } from "./share-links.ts";
import { validateShareTargetInput } from "./shared-source.ts";
import { findTrackedRepositories } from "./tracked-repositories.ts";

const CLI_LINKS_BODY_MAX_BYTES = 4 * 1024;
const REQUEST_WINDOW_MS = 1_000;
const GLOBAL_MAX_REQ_PER_SEC = 60;
const REPO_MAX_REQ_PER_SEC = 30;
const REPO_CREATE_BURST = 25;
const REPO_CREATE_RATE_PER_MS = 60 / 60_000; // 60 new files/min sustained per repo
const GLOBAL_CREATE_BURST = 50;
const GLOBAL_CREATE_RATE_PER_MS = 200 / 60_000; // 200 new files/min sustained globally
const MAX_TRACKED_KEYS = 1_024;

const cliLinkRequestSchema = z
  .object({
    mode: z.enum(["workbench", "share"]).optional(),
    repository: z.string().min(1).max(512),
    kind: z.enum(["topic", "change", "spike"]),
    trail: z.string().min(1).max(200),
    integrationBranch: z.string().min(1).max(256),
    tdoc: z.string().min(1).max(256).optional(),
  })
  .strict();

const CLI_LINK_RESPONSE_HEADERS = {
  ...privateHeaders,
  "X-Frame-Options": "DENY",
};

type TokenBucket = {
  tokens: number;
  lastRefill: number;
};

export class CliLinksRateLimiter {
  private globalReqTimestamps: number[] = [];
  private repoReqTimestamps = new Map<string, number[]>();
  private globalCreateBucket: TokenBucket;
  private repoCreateBuckets = new Map<string, TokenBucket>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.globalCreateBucket = {
      tokens: GLOBAL_CREATE_BURST,
      lastRefill: now(),
    };
  }

  private pruneMap<V>(map: Map<string, V>) {
    while (map.size > MAX_TRACKED_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private consumeBucket(
    bucket: TokenBucket,
    capacity: number,
    ratePerMs: number,
    now: number,
  ): boolean {
    const elapsed = Math.max(0, now - bucket.lastRefill);
    const refilled = Math.min(capacity, bucket.tokens + elapsed * ratePerMs);
    bucket.lastRefill = now;
    if (refilled < 1) {
      bucket.tokens = refilled;
      return false;
    }
    bucket.tokens = refilled - 1;
    return true;
  }

  allowRequest(repoKey: string): boolean {
    const now = this.now();
    while (
      this.globalReqTimestamps.length > 0 &&
      now - this.globalReqTimestamps[0]! >= REQUEST_WINDOW_MS
    ) {
      this.globalReqTimestamps.shift();
    }
    if (this.globalReqTimestamps.length >= GLOBAL_MAX_REQ_PER_SEC) {
      return false;
    }

    const repoList = this.repoReqTimestamps.get(repoKey) ?? [];
    while (repoList.length > 0 && now - repoList[0]! >= REQUEST_WINDOW_MS) {
      repoList.shift();
    }
    if (repoList.length >= REPO_MAX_REQ_PER_SEC) {
      this.repoReqTimestamps.delete(repoKey);
      this.repoReqTimestamps.set(repoKey, repoList);
      return false;
    }

    repoList.push(now);
    this.repoReqTimestamps.delete(repoKey);
    this.repoReqTimestamps.set(repoKey, repoList);
    this.pruneMap(this.repoReqTimestamps);
    this.globalReqTimestamps.push(now);
    return true;
  }

  allowCreate(repoKey: string): boolean {
    const now = this.now();
    // Check both buckets before mutating to avoid leaking tokens on partial failure
    const globalElapsed = Math.max(0, now - this.globalCreateBucket.lastRefill);
    const globalNext = Math.min(
      GLOBAL_CREATE_BURST,
      this.globalCreateBucket.tokens + globalElapsed * GLOBAL_CREATE_RATE_PER_MS,
    );
    if (globalNext < 1) return false;

    let repoBucket = this.repoCreateBuckets.get(repoKey);
    if (!repoBucket) {
      repoBucket = { tokens: REPO_CREATE_BURST, lastRefill: now };
    }
    const repoElapsed = Math.max(0, now - repoBucket.lastRefill);
    const repoNext = Math.min(
      REPO_CREATE_BURST,
      repoBucket.tokens + repoElapsed * REPO_CREATE_RATE_PER_MS,
    );
    if (repoNext < 1) {
      repoBucket.tokens = repoNext;
      repoBucket.lastRefill = now;
      this.repoCreateBuckets.delete(repoKey);
      this.repoCreateBuckets.set(repoKey, repoBucket);
      this.pruneMap(this.repoCreateBuckets);
      return false;
    }

    this.consumeBucket(
      this.globalCreateBucket,
      GLOBAL_CREATE_BURST,
      GLOBAL_CREATE_RATE_PER_MS,
      now,
    );
    this.consumeBucket(
      repoBucket,
      REPO_CREATE_BURST,
      REPO_CREATE_RATE_PER_MS,
      now,
    );
    this.repoCreateBuckets.delete(repoKey);
    this.repoCreateBuckets.set(repoKey, repoBucket);
    this.pruneMap(this.repoCreateBuckets);
    return true;
  }
}

const cliLinksGlobals = globalThis as typeof globalThis & {
  folioCliLinksLimiterV1?: CliLinksRateLimiter;
};

function defaultLimiter(): CliLinksRateLimiter {
  return (cliLinksGlobals.folioCliLinksLimiterV1 ??= new CliLinksRateLimiter());
}

export async function cliLinksResponse(
  request: Request,
  options: {
    repos?: Repositories;
    limiter?: CliLinksRateLimiter;
  } = {},
): Promise<Response> {
  try {
    if (request.method !== "POST") {
      throw new AppError("METHOD_NOT_ALLOWED", "当前接口仅支持 POST 请求。", 405);
    }

    const raw = await readPersonalBody(request, CLI_LINKS_BODY_MAX_BYTES);
    const parsedBody = cliLinkRequestSchema.safeParse(raw);
    if (!parsedBody.success) {
      throw new AppError("INVALID_PARAMETER", "短链请求参数不合法。", 400);
    }

    const {
      mode = "workbench",
      repository,
      kind,
      trail,
      integrationBranch,
      tdoc,
    } = parsedBody.data;

    if (tdoc !== undefined && !isSafeWorkbenchDocName(tdoc)) {
      throw new AppError("INVALID_PARAMETER", "文档名称不合法。", 400);
    }

    const url = validateShareTargetInput({
      repository,
      kind,
      trail,
      integrationBranch,
    });

    const limiter = options.limiter ?? defaultLimiter();
    const requestRateKey = `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "")}`.toLowerCase();
    if (!limiter.allowRequest(requestRateKey)) {
      throw new AppError("RATE_LIMITED", "请求过于频繁，请稍后重试。", 429);
    }

    const service: Repositories = options.repos ?? repositories();
    const matchedTargets = await findTrackedRepositories(
      service,
      url,
      integrationBranch,
    );
    const firstMatch = matchedTargets[0];
    const firstCandidate = firstMatch?.candidates[0];
    if (!firstMatch || !firstCandidate) {
      throw new AppError(
        "REPOSITORY_NOT_TRACKED",
        "当前实例未跟踪目标仓库。",
        404,
      );
    }

    const canonicalTarget: TrailShareTarget = {
      repository: firstCandidate.repository.repository.webUrl,
      kind,
      trail,
      integrationBranch: firstCandidate.repository.integrationBranch,
    };
    const location = tdoc ? { tdoc } : undefined;
    const shareLinks = new ShareLinks(dirname(service.root));
    const expectedId = shareLinks.computeShortId(
      canonicalTarget,
      location,
      mode === "workbench" ? "workbench" : undefined,
    );

    if (!(await shareLinks.has(expectedId))) {
      if (!limiter.allowCreate(firstMatch.repoKey)) {
        throw new AppError(
          "RATE_LIMITED",
          "新建短链过于频繁，请稍后重试。",
          429,
        );
      }
    }

    if (mode === "workbench") {
      const saved = await shareLinks.prepareWorkbench(canonicalTarget, location);
      return Response.json(
        {
          mode: "workbench",
          shortId: saved.shortId,
          web: workbenchShortPath(saved.shortId),
        },
        { status: 200, headers: CLI_LINK_RESPONSE_HEADERS },
      );
    }

    const saved = await shareLinks.prepare(canonicalTarget, location);
    return Response.json(
      {
        mode: "share",
        shortId: saved.shortId,
        web: sharePath(saved),
        agent: agentSharePath(saved),
      },
      { status: 200, headers: CLI_LINK_RESPONSE_HEADERS },
    );
  } catch (error) {
    return personalError(error);
  }
}
