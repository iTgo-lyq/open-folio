import "server-only";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  SUGGESTED_INTEGRATION_BRANCH,
  validBranchName,
} from "../lib/collaboration.ts";
import type {
  DiscoveryState,
  DiscoverySummary,
  RepositoryState,
} from "../lib/personal.ts";
import { AppError, publicError } from "./errors.ts";
import { dataDirectory } from "./config.ts";
import { parseWorkflowV2 } from "./schema.ts";
import { repositoryPermissions } from "./repository-permissions.ts";
import {
  personalSessions,
  type PersonalSessions,
  type WorkspaceLease,
} from "./personal-sessions.ts";
import {
  ProviderError,
  repositoryKey,
  type ProviderContext,
  type RepositoryIdentity,
  type RepositoryProvider,
} from "./providers/types.ts";

export interface DiscoveredRepository {
  key: string;
  repository: RepositoryIdentity;
  state: RepositoryState;
  message?: string;
  integrationBranch: string;
}

interface Job {
  sourceVersion: 2;
  selections: Record<string, string>;
  manualRepos?: Record<string, RepositoryIdentity>;
  revision: number;
  state: DiscoveryState;
  cursor: string | null;
  pending: RepositoryIdentity[];
  started: boolean;
  results: DiscoveredRepository[];
  message?: string;
  retryAfter?: string;
  updatedAt: string;
}

const repoSchema = z.object({
  providerId: z.string(),
  instanceId: z.string(),
  repositoryId: z.string(),
  fullName: z.string(),
  displayName: z.string(),
  webUrl: z.string(),
  cloneUrl: z.string(),
  defaultBranch: z.string().nullable(),
  archived: z.boolean().optional(),
});

const discoveryJobSchema = z.object({
  sourceVersion: z.literal(2),
  selections: z.record(
    z.string().regex(/^[a-f0-9]{64}$/),
    z.string().refine(validBranchName),
  ),
  manualRepos: z
    .record(z.string().regex(/^[a-f0-9]{64}$/), repoSchema)
    .optional(),
  revision: z.number().int().positive(),
  state: z.enum(["running", "complete", "partial", "interrupted"]),
  cursor: z.string().nullable(),
  pending: z.array(repoSchema),
  started: z.boolean(),
  results: z.array(
    z.object({
      key: z.string().regex(/^[a-f0-9]{64}$/),
      repository: repoSchema,
      state: z.enum(["ready", "attention", "not-integrated", "unavailable"]),
      message: z.string().optional(),
      integrationBranch: z.string().refine(validBranchName),
    }),
  ),
  message: z.string().optional(),
  retryAfter: z.string().optional(),
  updatedAt: z.string(),
});

const PAGE_SIZE = 30;
const PROBE_CONCURRENCY = 4;

async function atomicWrite(path: string, data: string) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

function emptyJob(
  selections: Record<string, string> = {},
  manualRepos: Record<string, RepositoryIdentity> = {},
): Job {
  return {
    sourceVersion: 2,
    selections,
    manualRepos,
    revision: 1,
    state: "running",
    cursor: null,
    pending: [],
    started: false,
    results: [],
    updatedAt: new Date().toISOString(),
  };
}

function summarize(job: Job, untracked: Record<string, unknown> = {}): DiscoverySummary {
  const visible = job.results.filter(
    (r) => !r.repository.archived && !untracked[r.key],
  );
  return {
    state: job.state,
    checked: visible.length,
    found: visible.filter((r) => ["ready", "attention"].includes(r.state)).length,
    failed: visible.filter((r) => r.state === "unavailable").length,
    hasMore: job.cursor !== null || job.pending.length > 0,
    message: job.message,
    retryAfter: job.retryAfter,
    updatedAt: job.updatedAt,
  };
}

const globals = globalThis as typeof globalThis & {
  folioDiscoveryServices?: Map<string, Discovery>;
};

export class Discovery {
  readonly root: string;
  readonly sessions: PersonalSessions;
  private running = new Map<string, Promise<void>>();
  private jobs = new Map<string, Job>();

  constructor(root: string, sessions: PersonalSessions) {
    this.root = root;
    this.sessions = sessions;
  }

  private jobPath(workspaceId: string) {
    return join(this.root, workspaceId, "state.json");
  }

  private async load(workspaceId: string): Promise<Job | null> {
    const cached = this.jobs.get(workspaceId);
    if (cached) return cached;
    try {
      const raw = JSON.parse(
        await readFile(this.jobPath(workspaceId), "utf8"),
      );
      const parsed = discoveryJobSchema.safeParse(raw);
      if (!parsed.success) return null;
      const job: Job = parsed.data;
      if (job.state === "running" && !this.running.has(workspaceId)) {
        job.state = "interrupted";
      }
      this.jobs.set(workspaceId, job);
      return job;
    } catch {
      return null;
    }
  }

  private async save(workspaceId: string, job: Job) {
    job.updatedAt = new Date().toISOString();
    this.jobs.set(workspaceId, job);
    await atomicWrite(this.jobPath(workspaceId), JSON.stringify(job));
  }

  async diagnose(
    provider: RepositoryProvider,
    context: ProviderContext,
    repository: RepositoryIdentity,
    integrationBranch: string,
  ): Promise<DiscoveredRepository> {
    const key = repositoryKey(repository);
    if (repository.archived) {
      return {
        key,
        repository,
        state: "not-integrated",
        integrationBranch,
        message: "仓库已归档。",
      };
    }
    try {
      const probe = await provider.probeWorkflow(
        context,
        repository,
        integrationBranch,
      );
      if (probe.kind === "branch-missing") {
        return {
          key,
          repository,
          state: "not-integrated",
          integrationBranch,
          message: `分支 ${integrationBranch} 不存在。`,
        };
      }
      if (probe.kind === "empty-repository") {
        return {
          key,
          repository,
          state: "not-integrated",
          integrationBranch,
          message: "仓库尚无提交。",
        };
      }
      if (probe.kind === "missing") {
        return {
          key,
          repository,
          state: "not-integrated",
          integrationBranch,
          message: `分支 ${integrationBranch} 未找到 .spectrail/workflow.json。`,
        };
      }
      if (probe.kind === "unavailable") {
        return {
          key,
          repository,
          state: "attention",
          integrationBranch,
          message: "工作流配置文件无效，请检查 .spectrail/workflow.json。",
        };
      }
      let json: unknown;
      try {
        json = JSON.parse(Buffer.from(probe.bytes).toString("utf8"));
      } catch {
        return {
          key,
          repository,
          state: "attention",
          integrationBranch,
          message: ".spectrail/workflow.json 不是合法的 JSON。",
        };
      }
      const wf = parseWorkflowV2(json);
      if (!wf) {
        return {
          key,
          repository,
          state: "attention",
          integrationBranch,
          message: "仅支持 SpecTrail v2 (schemaVersion: 2) 配置。",
        };
      }
      if (wf.integrationBranch !== integrationBranch) {
        return {
          key,
          repository,
          state: "attention",
          integrationBranch,
          message: `workflow.json 声明集成分支为 ${wf.integrationBranch}，与所选 ${integrationBranch} 不一致。`,
        };
      }
      return {
        key,
        repository,
        state: "ready",
        integrationBranch,
      };
    } catch (e) {
      if (
        e instanceof ProviderError &&
        ["TOKEN_INVALID", "RATE_LIMITED", "OPERATION_CANCELLED"].includes(e.code)
      ) {
        throw e;
      }
      return {
        key,
        repository,
        state: "unavailable",
        integrationBranch,
        message:
          e instanceof AppError ? e.message : "检查失败，请稍后重试。",
      };
    }
  }

  private launch(
    accountId: string,
    workspaceId: string,
    job: Job,
    retryOnly: boolean,
  ) {
    if (this.running.has(workspaceId)) return;
    let task!: Promise<void>;
    task = (async () => {
      const lease = await this.sessions.credentialLease(accountId, workspaceId);
      try {
        const provider = this.sessions.registry.get(
          lease.context.identity.providerId,
        );
        const permissions = repositoryPermissions(this.sessions);

        const upsert = (item: DiscoveredRepository) => {
          const idx = job.results.findIndex((r) => r.key === item.key);
          if (idx >= 0) job.results[idx] = item;
          else job.results.push(item);
        };

        const processBatch = async (batch: RepositoryIdentity[]) => {
          const remaining = new Map(
            batch.map((r) => [repositoryKey(r), r]),
          );
          let idx = 0;
          const worker = async () => {
            while (idx < batch.length) {
              const repo = batch[idx++];
              await lease.assertCurrent();
              const key = repositoryKey(repo);
              if (repo.archived) {
                remaining.delete(key);
                continue;
              }
              const branch = job.selections[key] ?? SUGGESTED_INTEGRATION_BRANCH;
              const diagnosed = await this.diagnose(
                provider,
                lease.context,
                repo,
                branch,
              );
              upsert(diagnosed);
              remaining.delete(key);
            }
          };
          try {
            await Promise.all(
              Array.from(
                { length: Math.min(PROBE_CONCURRENCY, batch.length) },
                () => worker(),
              ),
            );
            job.pending = [];
            await this.save(workspaceId, job);
          } catch (error) {
            job.pending = [...remaining.values()];
            throw error;
          }
        };

        if (retryOnly) {
          const failed = job.results
            .filter((r) => r.state === "unavailable")
            .map((r) => r.repository);
          if (failed.length) await processBatch(failed);
        }

        if (job.pending.length) {
          const pending = [...job.pending];
          await processBatch(pending);
        }

        while (!job.started || job.cursor !== null) {
          await lease.assertCurrent();
          const page = await provider.listRepositories(lease.context, job.cursor);
          job.started = true;
          job.cursor = page.nextCursor;
          const active = page.items.filter((r) => !r.archived);
          await processBatch(active);
        }

        // Re-check explicitly added repositories not returned in /user/repos
        const knownKeys = new Set(job.results.map((r) => r.key));
        for (const [k, manualRepo] of Object.entries(job.manualRepos ?? {})) {
          if (knownKeys.has(k)) continue;
          const branch = job.selections[k] ?? SUGGESTED_INTEGRATION_BRANCH;
          try {
            const repo = await permissions.checkWorkspace(lease, k, manualRepo, {
              integrationBranch: branch,
              workspaceOwned: true,
            });
            upsert(await this.diagnose(provider, lease.context, repo, branch));
          } catch (error) {
            if (
              error instanceof ProviderError &&
              ["TOKEN_INVALID", "RATE_LIMITED", "OPERATION_CANCELLED"].includes(
                error.code,
              )
            ) {
              throw error;
            }
            upsert({
              key: k,
              repository: manualRepo,
              state: "unavailable",
              integrationBranch: branch,
              message:
                error instanceof AppError ? error.message : "检查失败，请稍后重试。",
            });
          }
        }

        job.state = "complete";
        job.message = undefined;
        job.retryAfter = undefined;
        await this.save(workspaceId, job);
      } catch (e) {
        const pub = publicError(e);
        job.state = job.results.length > 0 ? "partial" : "interrupted";
        job.message = pub.message;
        job.retryAfter = pub.retryAfter;
        await this.save(workspaceId, job).catch(() => {});
      } finally {
        lease.release();
        if (this.running.get(workspaceId) === task) {
          this.running.delete(workspaceId);
        }
      }
    })();
    this.running.set(workspaceId, task);
  }

  async ensure(cookie: string, connectionId: string): Promise<DiscoverySummary> {
    const lease = await this.sessions.lease(cookie, connectionId);
    try {
      const prefs = await this.sessions.repositoryPreferences(lease);
      let job = await this.load(lease.workspaceId);
      if (!job) {
        job = emptyJob();
        await this.save(lease.workspaceId, job);
        this.launch(lease.accountId, lease.workspaceId, job, false);
      }
      return summarize(job, prefs.untrackedRepositories);
    } finally {
      lease.release();
    }
  }

  async status(cookie: string, connectionId: string): Promise<DiscoverySummary> {
    const lease = await this.sessions.lease(cookie, connectionId);
    try {
      const prefs = await this.sessions.repositoryPreferences(lease);
      const job = await this.load(lease.workspaceId);
      if (!job) {
        const fresh = emptyJob();
        await this.save(lease.workspaceId, fresh);
        this.launch(lease.accountId, lease.workspaceId, fresh, false);
        return summarize(fresh, prefs.untrackedRepositories);
      }
      return summarize(job, prefs.untrackedRepositories);
    } finally {
      lease.release();
    }
  }

  async start(
    cookie: string,
    connectionId: string,
    retry = false,
  ): Promise<DiscoverySummary> {
    const lease = await this.sessions.lease(cookie, connectionId);
    try {
      const prefs = await this.sessions.repositoryPreferences(lease);
      const existing = await this.load(lease.workspaceId);
      if (this.running.has(lease.workspaceId) && existing) {
        return summarize(existing, prefs.untrackedRepositories);
      }
      const selections = existing?.selections ?? {};
      const manualRepos = existing?.manualRepos ?? {};
      const job: Job =
        retry && existing
          ? {
              ...existing,
              state: "running",
              message: undefined,
              retryAfter: undefined,
              revision: existing.revision + 1,
            }
          : {
              ...emptyJob(selections, manualRepos),
              revision: (existing?.revision ?? 0) + 1,
            };
      await this.save(lease.workspaceId, job);
      this.launch(lease.accountId, lease.workspaceId, job, retry && !!existing);
      return summarize(job, prefs.untrackedRepositories);
    } finally {
      lease.release();
    }
  }

  async check(
    cookie: string,
    connectionId: string,
    url: string,
    integrationBranch?: string,
  ): Promise<{ repository: DiscoveredRepository; discovery: DiscoverySummary }> {
    const lease = await this.sessions.lease(cookie, connectionId);
    try {
      const prefs = await this.sessions.repositoryPreferences(lease);
      const provider = this.sessions.registry.get(
        lease.context.identity.providerId,
      );
      const selector = provider.parseRepositoryUrl(url);
      const repo = await provider.resolveRepository(lease.context, selector);
      const key = repositoryKey(repo);
      const branch = integrationBranch ?? SUGGESTED_INTEGRATION_BRANCH;
      const diagnosed = await this.diagnose(
        provider,
        lease.context,
        repo,
        branch,
      );
      let job = (await this.load(lease.workspaceId)) ?? emptyJob();
      job.selections[key] = branch;
      job.manualRepos = { ...(job.manualRepos ?? {}), [key]: repo };
      const idx = job.results.findIndex((r) => r.key === key);
      if (idx >= 0) job.results[idx] = diagnosed;
      else job.results.unshift(diagnosed);
      if (job.state === "running" && !this.running.has(lease.workspaceId)) {
        job.state = "partial";
      }
      await this.save(lease.workspaceId, job);
      return {
        repository: diagnosed,
        discovery: summarize(job, prefs.untrackedRepositories),
      };
    } finally {
      lease.release();
    }
  }

  async list(cookie: string, connectionId: string, cursor = 0) {
    const lease = await this.sessions.lease(cookie, connectionId);
    try {
      const prefs = await this.sessions.repositoryPreferences(lease);
      const untracked = prefs.untrackedRepositories ?? {};
      let job = await this.load(lease.workspaceId);
      if (!job) {
        job = emptyJob();
        await this.save(lease.workspaceId, job);
        this.launch(lease.accountId, lease.workspaceId, job, false);
      }
      const active = job.results.filter(
        (r) => !r.repository.archived && !untracked[r.key],
      );
      const order: Record<RepositoryState, number> = {
        ready: 0,
        attention: 1,
        unavailable: 2,
        "not-integrated": 3,
      };
      const sorted = [...active].sort(
        (a, b) =>
          order[a.state] - order[b.state] ||
          a.repository.fullName.localeCompare(b.repository.fullName),
      );
      const slice = sorted.slice(cursor, cursor + PAGE_SIZE);
      const nextCursor =
        cursor + PAGE_SIZE < sorted.length ? String(cursor + PAGE_SIZE) : null;
      return {
        items: slice,
        nextCursor,
        total: sorted.length,
        discovery: summarize(job, untracked),
      };
    } finally {
      lease.release();
    }
  }

  async lookup(
    lease: WorkspaceLease,
    key: string,
  ): Promise<DiscoveredRepository | undefined> {
    const job = await this.load(lease.workspaceId);
    return job?.results.find((r) => r.key === key);
  }

  async knownRepositories(workspaceId: string): Promise<DiscoveredRepository[]> {
    const job = await this.load(workspaceId);
    if (!job) return [];
    return job.results.filter((r) => r.state === "ready");
  }
}

export function discovery() {
  const root = join(dataDirectory(), "discovery-v2");
  const services = (globals.folioDiscoveryServices ??= new Map());
  let service = services.get(root);
  if (!service) {
    service = new Discovery(root, personalSessions());
    services.set(root, service);
  }
  return service;
}
