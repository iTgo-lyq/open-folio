import "server-only";
import { createHash } from "node:crypto";
import { inspect } from "node:util";
import type { PullRequestInfo } from "../../lib/model.ts";
import { AppError } from "../errors.ts";

export class SecretHandle {
  #value: string;
  constructor(value: string) {
    const token = value.trim();
    if (!token || token.length > 4096 || /[\x00-\x20\x7f]/.test(token)) {
      throw new AppError("INVALID_TOKEN", "请输入有效的个人访问令牌。", 400);
    }
    this.#value = token;
  }
  use<T>(operation: (value: string) => T): T {
    return operation(this.#value);
  }
  toJSON(): never {
    throw new Error("Secrets cannot be serialized");
  }
  [inspect.custom]() {
    return "SecretHandle [redacted]";
  }
}

export interface ProviderIdentity {
  providerId: string;
  instanceId: string;
  subjectId: string;
  login: string;
  displayName: string;
}

export interface RepositoryIdentity {
  providerId: string;
  instanceId: string;
  repositoryId: string;
  fullName: string;
  displayName: string;
  webUrl: string;
  cloneUrl: string;
  defaultBranch: string | null;
  archived?: boolean;
}

export interface ProviderContext {
  identity: ProviderIdentity;
  gitUsername?: string;
  secret: SecretHandle;
  signal: AbortSignal;
}

export interface GitTransport {
  url: string;
  username: string;
  secret: SecretHandle;
}

export interface ConnectionDescriptor {
  id: string;
  name: string;
  instance: string;
  tokenUrl: string;
  permissions: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type RepositorySelector = { fullName: string; repositoryId?: string };

export type ProbeResult =
  | { kind: "file"; commit: string; bytes: Uint8Array }
  | { kind: "missing"; commit: string }
  | { kind: "branch-missing" }
  | { kind: "empty-repository" }
  | { kind: "unavailable"; reason: string; retryAfter?: string };

export type BranchHeadResult =
  | { status: "not-modified"; etag?: string }
  | { status: "ok"; commit: string; etag?: string };

export type CompareCommitInfo = {
  sha: string;
  isMerge: boolean;
  authorName: string;
  authorEmail: string;
  authorDate: string;
};

export type CompareFileEntry = {
  filename: string;
  previousFilename?: string;
  status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed";
  sha: string;
  patch?: string;
};

export type BranchCompareResult =
  | { status: "identical"; commit: string; etag?: string }
  | {
      status: "ahead";
      commit: string;
      truncated: boolean;
      commits: CompareCommitInfo[];
      files: CompareFileEntry[];
    }
  | {
      status: "fallback";
      reason: "diverged" | "behind" | "not-found" | "unsupported";
    };

export interface RepositoryProvider {
  id: string;
  describeConnection(): ConnectionDescriptor;
  parseRepositoryUrl(
    input: string,
    options?: { gitRemote?: boolean },
  ): RepositorySelector;
  authenticate(
    secret: SecretHandle,
    signal: AbortSignal,
    knownIdentity?: ProviderIdentity,
  ): Promise<ProviderIdentity & { gitUsername?: string }>;
  listRepositories(
    context: ProviderContext,
    cursor: string | null,
  ): Promise<Page<RepositoryIdentity>>;
  resolveRepository(
    context: ProviderContext,
    selector: RepositorySelector,
  ): Promise<RepositoryIdentity>;
  assertRead(
    context: ProviderContext,
    repo: RepositoryIdentity,
    integrationBranch?: string,
  ): Promise<void>;
  probeWorkflow(
    context: ProviderContext,
    repo: RepositoryIdentity,
    integrationBranch: string,
  ): Promise<ProbeResult>;
  gitTransport(
    context: ProviderContext,
    repo: RepositoryIdentity,
  ): Promise<GitTransport>;
  /**
   * Optional 1-RTT branch HEAD check with conditional ETag (`304 Not Modified`).
   */
  checkBranchHead?(
    context: ProviderContext,
    repo: RepositoryIdentity,
    branch: string,
    ifNoneMatch?: string,
  ): Promise<BranchHeadResult>;
  /**
   * Optional 1-RTT incremental branch comparison (`baseCommit...branch`) with conditional ETag.
   */
  compareBranch?(
    context: ProviderContext,
    repo: RepositoryIdentity,
    baseCommit: string,
    branch: string,
    ifNoneMatch?: string,
  ): Promise<BranchCompareResult>;
  /**
   * Resolve PR metadata & optional embeddable iframe URL for registered PR URLs.
   * Adapters for platforms allowing iframe embedding should populate `embedUrl`.
   */
  resolvePullRequests?(
    context: ProviderContext,
    repo: RepositoryIdentity,
    urls: string[],
  ): Promise<Map<string, PullRequestInfo>>;
}

class ProviderErrorClass extends AppError {
  retryAfter?: string;
  constructor(
    code: string,
    message: string,
    status = 503,
    retryAfter?: string,
  ) {
    super(code, message, status);
    this.retryAfter = retryAfter;
  }
}

const errorGlobals = globalThis as typeof globalThis & {
  folioProviderErrorClass?: typeof ProviderErrorClass;
};

export const ProviderError = (errorGlobals.folioProviderErrorClass ??=
  ProviderErrorClass);
export type ProviderError = ProviderErrorClass;

export function repositoryKey(repo: {
  providerId: string;
  instanceId: string;
  repositoryId: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([repo.providerId, repo.instanceId, repo.repositoryId]),
    )
    .digest("hex");
}

export function assertProviderContext(
  context: ProviderContext,
  id: string,
  instance: string,
) {
  context.signal.throwIfAborted();
  if (
    context.identity.providerId !== id ||
    context.identity.instanceId !== instance
  ) {
    throw new ProviderError(
      "PROVIDER_MISMATCH",
      "连接与代码托管服务不匹配。",
      400,
    );
  }
}
