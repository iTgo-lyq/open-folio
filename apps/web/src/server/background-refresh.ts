import "server-only";
import { AUTO_REFRESH_MS, type Limits } from "../lib/model.ts";
import { limitsFor, readConfig } from "./config.ts";
import { AppError, isCallerScopedError, publicError } from "./errors.ts";
import { repositories, type Repositories } from "./repositories.ts";
import type { DiscoveredRepository } from "./discovery.ts";
import type { SyncTrigger } from "./sync-log.ts";

export type RefreshCandidate = {
  binding: Awaited<ReturnType<Repositories["sessions"]["repositoryBindings"]>>[number];
  repository: DiscoveredRepository;
};

export const IDLE_REFRESH_MS = 5 * AUTO_REFRESH_MS;
const ACTIVE_GRACE_MS = 2 * AUTO_REFRESH_MS;
const CONCURRENCY = 2;

const state = globalThis as typeof globalThis & {
  folioRepositoryActivityV3?: Map<string, Map<string, number>>;
  folioBackgroundRefreshV3?: RepositoryRefresher;
};

const activityFor = (root: string) => {
  const roots = (state.folioRepositoryActivityV3 ??= new Map());
  if (!roots.has(root)) roots.set(root, new Map());
  return roots.get(root)!;
};

const targetKey = (repository: string, branch: string) =>
  JSON.stringify([repository, branch]);

type RefreshOptions = {
  now?: () => number;
  limits?: () => Promise<Limits>;
  onError?: (error: unknown) => void;
};

export function noteRepositoryActivity(
  root: string,
  repository: string,
  branch: string,
  now = Date.now(),
) {
  activityFor(root).set(targetKey(repository, branch), now);
}

export class RepositoryRefresher {
  private repos: Repositories;
  private options: RefreshOptions;
  private completed = new Map<string, number>();
  private preferredWorkspace = new Map<string, string>();
  private running?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private started = false;
  private controller = new AbortController();

  constructor(repos: Repositories, options: RefreshOptions = {}) {
    this.repos = repos;
    this.options = options;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  private report(error: unknown) {
    if (!this.controller.signal.aborted) {
      if (this.options.onError) this.options.onError(error);
      else {
        console.error("OpenFolio background refresh:", publicError(error).code);
      }
    }
  }

  start() {
    if (this.started || this.controller.signal.aborted) return;
    this.started = true;
    const tick = async () => {
      try {
        await this.scan();
      } catch (error) {
        this.report(error);
      } finally {
        if (!this.controller.signal.aborted) {
          this.timer = setTimeout(() => void tick(), AUTO_REFRESH_MS);
          this.timer.unref();
        }
      }
    };
    void tick();
  }

  stop() {
    this.controller.abort();
    clearTimeout(this.timer);
  }

  scan(): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    if (!this.running) {
      this.running = this.collect().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  /**
   * Immediately refreshes a specific `(repoKey, branch)` target (used by `POST /api/sync/notify`),
   * reusing `SnapshotStore.pendingMap` deduplication and `preferredWorkspace` failover.
   */
  async triggerNow(
    repoKey: string,
    branch: string,
    preloadedCandidates?: readonly RefreshCandidate[],
  ): Promise<void> {
    if (this.controller.signal.aborted) return;
    let candidates: RefreshCandidate[];
    if (preloadedCandidates) {
      candidates = [...preloadedCandidates];
    } else {
      const bindings = await this.repos.sessions.repositoryBindings();
      const seen = new Set<string>();
      candidates = [];
      for (const binding of bindings) {
        if (this.controller.signal.aborted) return;
        try {
          const found = await this.repos.discoveries.knownRepositories(
            binding.workspaceId,
          );
          for (const repository of found) {
            if (
              repository.repository.archived ||
              binding.untrackedRepositories?.[repository.key] ||
              repository.key !== repoKey ||
              repository.integrationBranch !== branch
            ) {
              continue;
            }
            if (!seen.has(binding.workspaceId)) {
              seen.add(binding.workspaceId);
              candidates.push({ binding, repository });
            }
          }
        } catch (error) {
          this.report(error);
        }
      }
    }
    if (!candidates.length || this.controller.signal.aborted) return;
    const limits = await (this.options.limits?.() ??
      readConfig().then(limitsFor));
    const id = targetKey(repoKey, branch);
    await this.refreshTarget(id, candidates, limits, "notify");
  }

  private async refreshTarget(
    id: string,
    candidates: readonly RefreshCandidate[],
    limits: Limits,
    trigger: SyncTrigger,
  ): Promise<void> {
    const preferred = this.preferredWorkspace.get(id);
    const ordered = preferred
      ? [
          ...candidates.filter((c) => c.binding.workspaceId === preferred),
          ...candidates.filter((c) => c.binding.workspaceId !== preferred),
        ]
      : candidates;

    let lastError: unknown;
    let succeededWithCode = false;

    try {
      for (const { binding, repository } of ordered) {
        if (this.controller.signal.aborted) break;
        try {
          const outcome = await this.repos.readShared(
            binding.accountId,
            binding.workspaceId,
            repository.key,
            repository.repository,
            repository.integrationBranch,
            (ctx) => ctx.refresh(limits, true, { trigger }),
            this.controller.signal,
            { deferPermissionCheckForRefresh: true },
          );
          succeededWithCode = true;
          if (outcome.docStatus === "refreshed") {
            this.preferredWorkspace.set(id, binding.workspaceId);
            lastError = undefined;
            break;
          }
          // Clear stale preference if this binding could not refresh documents
          if (this.preferredWorkspace.get(id) === binding.workspaceId) {
            this.preferredWorkspace.delete(id);
          }
        } catch (error) {
          if (this.preferredWorkspace.get(id) === binding.workspaceId) {
            this.preferredWorkspace.delete(id);
          }
          if (isCallerScopedError(error)) {
            if (
              !(
                error instanceof AppError &&
                error.code === "REPOSITORY_NOT_TRACKED"
              )
            ) {
              lastError = error;
            }
            continue;
          }
          lastError = error;
          break;
        }
      }
      if (!succeededWithCode && lastError !== undefined) {
        this.report(lastError);
      }
    } finally {
      this.completed.set(id, this.now());
    }
  }

  private async collect() {
    const bindings = await this.repos.sessions.repositoryBindings();
    const grouped = new Map<
      string,
      { id: string; candidates: RefreshCandidate[]; seenWorkspaces: Set<string> }
    >();
    const activity = activityFor(this.repos.root);

    for (const binding of bindings) {
      if (this.controller.signal.aborted) return;
      try {
        const found = await this.repos.discoveries.knownRepositories(
          binding.workspaceId,
        );
        for (const repository of found) {
          if (
            repository.repository.archived ||
            binding.untrackedRepositories?.[repository.key]
          ) {
            continue;
          }
          const id = targetKey(repository.key, repository.integrationBranch);
          let target = grouped.get(id);
          if (!target) {
            target = { id, candidates: [], seenWorkspaces: new Set() };
            grouped.set(id, target);
          }
          if (!target.seenWorkspaces.has(binding.workspaceId)) {
            target.seenWorkspaces.add(binding.workspaceId);
            target.candidates.push({ binding, repository });
          }
        }
      } catch (error) {
        this.report(error);
      }
    }

    for (const map of [this.completed, activity, this.preferredWorkspace]) {
      for (const id of map.keys()) if (!grouped.has(id)) map.delete(id);
    }

    const targets = [...grouped.values()];
    if (!targets.length || this.controller.signal.aborted) return;

    const limits = await (this.options.limits?.() ??
      readConfig().then(limitsFor));

    let index = 0;
    const worker = async () => {
      while (!this.controller.signal.aborted && index < targets.length) {
        const { id, candidates } = targets[index++];
        const now = this.now();
        const age = now - (activity.get(id) ?? -Infinity);
        const interval =
          age >= 0 && age < ACTIVE_GRACE_MS ? AUTO_REFRESH_MS : IDLE_REFRESH_MS;
        const completed = this.completed.get(id);
        if (
          completed !== undefined &&
          now >= completed &&
          now - completed < interval
        ) {
          continue;
        }
        await this.refreshTarget(id, candidates, limits, "background");
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () =>
        worker(),
      ),
    );
  }
}

export function startBackgroundRefresh() {
  if (!state.folioBackgroundRefreshV3) {
    state.folioBackgroundRefreshV3 = new RepositoryRefresher(repositories());
    state.folioBackgroundRefreshV3.start();
  }
  return state.folioBackgroundRefreshV3;
}
