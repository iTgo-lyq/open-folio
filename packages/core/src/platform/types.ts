export type PrLifecycleState = "OPEN" | "MERGED" | "CLOSED";

export interface PrStateResult {
  state: PrLifecycleState;
  isDraft?: boolean;
  /** Optional PR head branch reported by platform; used to verify PR identity before auto-marking merged. */
  headBranch?: string;
  /** Optional PR base branch reported by platform. */
  baseBranch?: string;
  /** Optional merged commit SHA reported by platform (`mergeCommit.oid` on GitHub). */
  mergeCommit?: string;
}

export interface PlatformContext {
  /** Business code repository root directory. */
  cwd: string;
  /** Optional submodule working directory for platform CLIs that inspect local repo config. */
  repoCwd?: string;
}

/**
 * Extensible PR hosting platform adapter.
 *
 * Downstream forks targeting GitLab, Gerrit, or internal hosting infrastructure
 * only need to implement this interface and register it in `platform/registry.ts`.
 */
export interface PrPlatformAdapter {
  readonly id: string;
  /** Return true if this adapter owns the given PR URL. */
  matches(prUrl: string): boolean;
  /** Query the current remote lifecycle state (OPEN / MERGED / CLOSED) of a PR. */
  getPrState(prUrl: string, ctx: PlatformContext): Promise<PrStateResult>;
  /** Transition an open PR between Draft (`draft = true`) and Ready for review (`draft = false`). */
  setPrDraft(prUrl: string, draft: boolean, ctx: PlatformContext): Promise<void>;
}
