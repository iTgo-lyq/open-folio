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
  Snapshot,
} from "../lib/model.ts";
import { dataDirectory } from "./config.ts";
import { discovery, type Discovery } from "./discovery.ts";
import {
  personalSessions,
  type PersonalSessions,
  type WorkspaceLease,
} from "./personal-sessions.ts";
import { GitReader, hash } from "./git.ts";
import { SnapshotStore } from "./store.ts";
import { AppError } from "./errors.ts";
import { repositoryPermissions } from "./repository-permissions.ts";
import {
  repositoryKey,
  type GitTransport,
  type RepositoryIdentity,
  type RepositorySelector,
} from "./providers/types.ts";

export interface ReadContext {
  lease: WorkspaceLease;
  repository: RepositoryIdentity;
  project: ProjectConfig;
  store: SnapshotStore;
  assertRead(force?: boolean): Promise<void>;
  refresh(limits: Limits, automatic?: boolean): Promise<Snapshot>;
}

type ReaderFactory = (directory: string, transport: GitTransport) => GitReader;

const globals = globalThis as typeof globalThis & {
  folioRepositoriesV2?: Map<string, Repositories>;
  folioStoresV2?: Map<string, SnapshotStore>;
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

    const resolveDocRepo = async (
      docRepoUrl: string,
      docBranch: string,
      force = false,
    ): Promise<{ identity: RepositoryIdentity; docKey: string }> => {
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
        { force, integrationBranch: docBranch },
      );
      this.docRepoCache.set(cacheKey, verified);
      return { identity: verified, docKey };
    };

    const sourceKey = hash(JSON.stringify([key, integrationBranch]));
    const cacheIdentity = join(lease.workspaceId, sourceKey);

    const project: ProjectConfig = {
      id: key,
      name: repository.fullName,
      repositoryUrl: repository.webUrl,
      integrationBranch,
    };

    const codeTransport = await provider.gitTransport(lease.context, repository);

    const makeReader = (directory: string): GitReader => {
      const reader = this.readerFactory(directory, codeTransport);
      reader.signal = lease.context.signal;
      reader.openDocuments = async (docConfig, signal) => {
        const { identity: docIdentity, docKey } = await resolveDocRepo(
          docConfig.repository,
          docConfig.branch,
        );
        const docTransport = await provider.gitTransport(
          lease.context,
          docIdentity,
        );
        const docDir = join(
          this.root,
          lease.workspaceId,
          sourceKey,
          "docs.git",
        );
        const docReader = this.readerFactory(docDir, docTransport);
        docReader.signal = signal;
        return {
          reader: docReader,
          repositoryKey: docKey,
          reauthorize: async () => {
            await resolveDocRepo(docConfig.repository, docConfig.branch, true);
          },
        };
      };
      return reader;
    };

    const authorizeDocuments = async (source: DocumentStorageSource) => {
      await resolveDocRepo(source.repository, source.branch);
    };

    const store = this.createStore(
      cacheIdentity,
      (directory) => makeReader(directory),
      authorizeDocuments,
    );

    const refresh = async (limits: Limits): Promise<Snapshot> => {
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
          cacheIdentity,
          (directory) => {
            const reader = this.readerFactory(directory, ownerTransport);
            reader.signal = owner.context.signal;
            reader.openDocuments = async (docConfig, signal) => {
              const parsed = provider.parseRepositoryUrl(docConfig.repository, {
                gitRemote: true,
              });
              const cacheKey = `${owner.workspaceId}:${parsed.fullName.toLowerCase()}`;
              let docIdentity = this.docRepoCache.get(cacheKey);
              if (!docIdentity) {
                docIdentity = await provider.resolveRepository(
                  owner.context,
                  parsed,
                );
                this.docRepoCache.set(cacheKey, docIdentity);
              }
              const docKey = repositoryKey(docIdentity);
              const verified = await permissions.checkWorkspace(
                owner,
                docKey,
                docIdentity,
                { integrationBranch: docConfig.branch, workspaceOwned: true },
              );
              this.docRepoCache.set(cacheKey, verified);
              const docTransport = await provider.gitTransport(
                owner.context,
                verified,
              );
              const docDir = join(
                this.root,
                owner.workspaceId,
                sourceKey,
                "docs.git",
              );
              const docReader = this.readerFactory(docDir, docTransport);
              docReader.signal = signal;
              return { reader: docReader, repositoryKey: docKey };
            };
            return reader;
          },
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
        return outcome.snapshot;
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
  const root = join(dataDirectory(), "repositories-v2");
  const all = (globals.folioRepositoriesV2 ??= new Map());
  let service = all.get(root);
  if (!service) {
    service = new Repositories(root, personalSessions(), discovery());
    all.set(root, service);
  }
  return service;
}
