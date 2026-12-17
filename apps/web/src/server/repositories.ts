import "server-only";
import { join } from "node:path";
import {
  SUGGESTED_INTEGRATION_BRANCH,
  validBranchName,
} from "../lib/collaboration.ts";
import type {
  DocumentStorageSource,
  Limits,
  ProjectConfig,
  PullRequestInfo,
} from "../lib/model.ts";
import { dataDirectory } from "./config.ts";
import { discovery, type Discovery } from "./discovery.ts";
import {
  personalSessions,
  type PersonalSessions,
  type WorkspaceLease,
} from "./personal-sessions.ts";
import { GitReader, hash } from "./git.ts";
import { SnapshotStore, type RefreshOutcome } from "./store.ts";
import { AppError } from "./errors.ts";
import { repositoryPermissions } from "./repository-permissions.ts";
import {
  repositoryKey,
  type GitTransport,
  type RepositoryIdentity,
  type RepositoryProvider,
  type RepositorySelector,
} from "./providers/types.ts";

export interface ReadContext {
  lease: WorkspaceLease;
  repository: RepositoryIdentity;
  project: ProjectConfig;
  store: SnapshotStore;
  assertRead(force?: boolean): Promise<void>;
  refresh(limits: Limits, automatic?: boolean): Promise<RefreshOutcome>;
}

type ReaderFactory = (directory: string, transport: GitTransport) => GitReader;

const globals = globalThis as typeof globalThis & {
  folioRepositoriesV3?: Map<string, Repositories>;
};

export class Repositories {
  readonly root: string;
  readonly sessions: PersonalSessions;
  readonly discoveries: Discovery;
  readonly readerFactory: ReaderFactory;
  private docRepoCache = new Map<string, RepositoryIdentity>();

  constructor(
    root: string,
    sessions: PersonalSessions,
    discoveries: Discovery,
    readerFactory: ReaderFactory = (dir, transport) =>
      new GitReader(dir, transport),
  ) {
    this.root = root;
    this.sessions = sessions;
    this.discoveries = discoveries;
    this.readerFactory = readerFactory;
  }

  private createStore(
    cacheIdentity: string,
    readerFactory: (directory: string, project: ProjectConfig) => GitReader,
    authorizeDocuments: (source: DocumentStorageSource) => Promise<void>,
  ): SnapshotStore {
    return new SnapshotStore(
      this.root,
      readerFactory,
      cacheIdentity,
      authorizeDocuments,
    );
  }

  private async resolveDocRepo(
    provider: RepositoryProvider,
    lease: WorkspaceLease,
    docRepoUrl: string,
    docBranch: string,
    options: { force?: boolean; workspaceOwned?: boolean } = {},
  ): Promise<{ identity: RepositoryIdentity; docKey: string }> {
    const permissions = repositoryPermissions(this.sessions);
    const parsed = provider.parseRepositoryUrl(docRepoUrl, {
      gitRemote: true,
    });
    const cacheKey = `${lease.workspaceId}:${parsed.fullName.toLowerCase()}`;
    let docIdentity = this.docRepoCache.get(cacheKey);
    if (!docIdentity) {
      docIdentity = await provider.resolveRepository(lease.context, parsed);
      this.docRepoCache.set(cacheKey, docIdentity);
    }
    const docKey = repositoryKey(docIdentity);
    const verified = await permissions.checkWorkspace(
      lease,
      docKey,
      docIdentity,
      {
        force: options.force,
        workspaceOwned: options.workspaceOwned,
        integrationBranch: docBranch,
      },
    );
    this.docRepoCache.set(cacheKey, verified);
    return { identity: verified, docKey };
  }

  private createRepositoryReader(
    directory: string,
    sourceKey: string,
    provider: RepositoryProvider,
    owner: WorkspaceLease,
    codeTransport: GitTransport,
  ): GitReader {
    const reader = this.readerFactory(directory, codeTransport);
    reader.signal = owner.context.signal;
    reader.openDocuments = async (docConfig, signal) => {
      const { identity: docIdentity, docKey } = await this.resolveDocRepo(
        provider,
        owner,
        docConfig.repository,
        docConfig.branch,
        { workspaceOwned: true },
      );
      const docTransport = await provider.gitTransport(
        owner.context,
        docIdentity,
      );
      const docDir = join(this.root, sourceKey, "docs.git");
      const docReader = this.readerFactory(docDir, docTransport);
      docReader.signal = signal;
      return {
        reader: docReader,
        repositoryKey: docKey,
        reauthorize: async () => {
          await this.resolveDocRepo(
            provider,
            owner,
            docConfig.repository,
            docConfig.branch,
            { force: true, workspaceOwned: true },
          );
        },
      };
    };
    return reader;
  }

  async read<T>(
    cookie: string,
    connectionId: string,
    key: string,
    operation: (context: ReadContext) => Promise<T>,
    selector?: RepositorySelector,
    signal?: AbortSignal,
    selectedBranch?: string,
  ): Promise<T> {
    if (!/^[a-f0-9]{64}$/.test(key)) {
      throw new AppError("REPOSITORY_NOT_FOUND", "仓库不存在。", 404);
    }
    const lease = await this.sessions.lease(cookie, connectionId, signal);
    try {
      const found = await this.discoveries.lookup(lease, key);
      const branch =
        selectedBranch ??
        found?.integrationBranch ??
        SUGGESTED_INTEGRATION_BRANCH;
      const target = found?.repository ?? selector;
      if (!target) {
        throw new AppError(
          "REPOSITORY_NOT_FOUND",
          "请先发现或检查这个仓库。",
          404,
        );
      }
      return await this.readLease(
        lease,
        key,
        target,
        branch,
        operation,
        !found || found.integrationBranch !== branch,
      );
    } finally {
      lease.release();
    }
  }

  async readShared<T>(
    accountId: string,
    workspaceId: string,
    key: string,
    target: RepositorySelector,
    branch: string,
    operation: (context: ReadContext) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const lease = await this.sessions.credentialLease(
      accountId,
      workspaceId,
      signal,
    );
    try {
      return await this.readLease(lease, key, target, branch, operation, false);
    } finally {
      lease.release();
    }
  }

  private async readLease<T>(
    lease: WorkspaceLease,
    key: string,
    target: RepositorySelector,
    integrationBranch: string,
    operation: (context: ReadContext) => Promise<T>,
    diagnose: boolean,
  ): Promise<T> {
    if (!validBranchName(integrationBranch)) {
      throw new AppError("INVALID_PARAMETER", "集成分支名称不合法。", 400);
    }
    const permissions = repositoryPermissions(this.sessions);
    const provider = this.sessions.registry.get(
      lease.context.identity.providerId,
    );
    const repository = await permissions.checkWorkspace(lease, key, target, {
      integrationBranch,
    });
    if (diagnose) {
      const result = await this.discoveries.diagnose(
        provider,
        lease.context,
        repository,
        integrationBranch,
      );
      if (!["ready", "attention"].includes(result.state)) {
        throw new AppError(
          "WORKFLOW_NOT_FOUND",
          result.message ?? "该仓库尚未接入 SpecTrail v2。",
          409,
        );
      }
    }

    const assertRead = async (force = false) => {
      await permissions.checkWorkspace(lease, key, repository, {
        force,
        integrationBranch,
      });
      await lease.assertCurrent();
    };

    const sourceKey = hash(JSON.stringify([key, integrationBranch]));

    const project: ProjectConfig = {
      id: key,
      name: repository.fullName,
      repositoryUrl: repository.webUrl,
      integrationBranch,
    };

    const authorizeDocuments = async (source: DocumentStorageSource) => {
      await this.resolveDocRepo(
        provider,
        lease,
        source.repository,
        source.branch,
      );
    };

    // Read-only store for hot /workbench & /documents reads: no eager gitTransport construction.
    const store = this.createStore(
      sourceKey,
      () => {
        throw new AppError(
          "INTERNAL_ERROR",
          "请通过刷新入口执行仓库抓取。",
          500,
        );
      },
      authorizeDocuments,
    );

    const refresh = async (limits: Limits): Promise<RefreshOutcome> => {
      await assertRead();
      const prefs = await this.sessions.repositoryPreferences(lease);
      if (prefs.untrackedRepositories?.[key]) {
        throw new AppError("REPOSITORY_NOT_TRACKED", "该仓库已停止追踪。", 409);
      }
      // Run shared refresh under a workspace-owned credential lease so a single tab
      // disconnecting cannot abort another caller's or background refresh's Git fetch.
      const owner = await this.sessions.credentialLease(
        lease.accountId,
        lease.workspaceId,
      );
      try {
        const ownerTransport = await provider.gitTransport(
          owner.context,
          repository,
        );
        const ownerStore = this.createStore(
          sourceKey,
          (directory) =>
            this.createRepositoryReader(
              directory,
              sourceKey,
              provider,
              owner,
              ownerTransport,
            ),
          authorizeDocuments,
        );
        const outcome = await ownerStore.refresh(project, limits, {
          signal: owner.context.signal,
          beforePublish: async () => {
            await permissions.checkWorkspace(owner, key, repository, {
              integrationBranch,
              workspaceOwned: true,
            });
            await owner.assertCurrent();
            const latestPrefs = await this.sessions.repositoryPreferences(owner);
            if (latestPrefs.untrackedRepositories?.[key]) {
              throw new AppError(
                "REPOSITORY_NOT_TRACKED",
                "该仓库已停止追踪。",
                409,
              );
            }
          },
          resolvePullRequests: provider.resolvePullRequests
            ? async (urls): Promise<Map<string, PullRequestInfo>> =>
                provider.resolvePullRequests!(owner.context, repository, urls)
            : undefined,
        });
        await lease.assertCurrent();
        return outcome;
      } finally {
        owner.release();
      }
    };

    return operation({
      lease,
      repository,
      project,
      store,
      assertRead,
      refresh,
    });
  }
}

export function repositories() {
  const root = join(dataDirectory(), "repositories-v3");
  const all = (globals.folioRepositoriesV3 ??= new Map());
  let service = all.get(root);
  if (!service) {
    service = new Repositories(root, personalSessions(), discovery());
    all.set(root, service);
  }
  return service;
}
