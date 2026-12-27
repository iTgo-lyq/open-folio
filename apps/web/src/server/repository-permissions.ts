import "server-only";
import { AppError } from "./errors.ts";
import type { WorkspaceLease, PersonalSessions } from "./personal-sessions.ts";
import {
  repositoryKey,
  type RepositoryIdentity,
  type RepositorySelector,
} from "./providers/types.ts";

export const PERMISSION_CHECK_MS = 5 * 60_000;
export const IDENTITY_CHECK_MS = 30 * 60_000;

type Entry = {
  checkedAt: number;
  identityCheckedAt: number;
  version: number;
  repository?: RepositoryIdentity;
  denied?: AppError;
  pending?: Promise<RepositoryIdentity>;
};

export class RepositoryPermissions {
  private entries = new Map<string, Entry>();
  private sessions: PersonalSessions;
  now = () => Date.now();

  constructor(sessions: PersonalSessions) {
    this.sessions = sessions;
  }

  private key(lease: WorkspaceLease, key: string) {
    return `${lease.workspaceId}/${key}`;
  }

  assertAllowed(lease: WorkspaceLease, key: string) {
    const denied = this.entries.get(this.key(lease, key))?.denied;
    if (denied) throw denied;
  }

  cachedWithinIdentityWindow(
    lease: WorkspaceLease,
    key: string,
  ): RepositoryIdentity | null {
    const entry = this.entries.get(this.key(lease, key));
    if (!entry || entry.denied || !entry.repository) return null;
    const age = this.now() - entry.identityCheckedAt;
    return age >= 0 && age < IDENTITY_CHECK_MS ? entry.repository : null;
  }

  isFresh(lease: WorkspaceLease, key: string): boolean {
    const entry = this.entries.get(this.key(lease, key));
    if (!entry || entry.denied || !entry.repository) return false;
    const age = this.now() - entry.checkedAt;
    return age >= 0 && age < PERMISSION_CHECK_MS;
  }

  /**
   * Renews read-permission freshness strictly for the workspace whose own token
   * received a 200/304 from the hosting provider, without extending `identityCheckedAt`.
   */
  markReadVerified(
    lease: WorkspaceLease,
    key: string,
    repository: RepositoryIdentity,
  ) {
    const id = this.key(lease, key);
    const now = this.now();
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { checkedAt: now, identityCheckedAt: 0, version: 0 };
      this.entries.set(id, entry);
    }
    entry.repository = repository;
    entry.checkedAt = now;
    entry.denied = undefined;
  }

  reject(lease: WorkspaceLease, key: string | undefined, error: unknown) {
    if (!(error instanceof AppError)) return;
    const wholeWorkspace = ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(
      error.code,
    );
    if (
      !wholeWorkspace &&
      !["READ_DENIED", "REPOSITORY_MISMATCH"].includes(error.code)
    ) {
      return;
    }
    for (const [id, entry] of this.entries) {
      if (
        wholeWorkspace
          ? id.startsWith(`${lease.workspaceId}/`)
          : id === this.key(lease, key!)
      ) {
        entry.version++;
        entry.repository = undefined;
        entry.denied = error;
      }
    }
  }

  async checkWorkspace(
    lease: WorkspaceLease,
    key: string,
    target: RepositorySelector,
    options: {
      force?: boolean;
      workspaceOwned?: boolean;
      integrationBranch?: string;
    } = {},
  ): Promise<RepositoryIdentity> {
    await lease.assertCurrent();
    const id = this.key(lease, key);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { checkedAt: 0, identityCheckedAt: 0, version: 0 };
      this.entries.set(id, entry);
    }
    const age = this.now() - entry.checkedAt;
    if (
      !options.force &&
      entry.repository &&
      age >= 0 &&
      age < PERMISSION_CHECK_MS
    ) {
      return entry.repository;
    }
    if (!entry.pending) {
      const current = entry;
      const version = current.version;
      current.pending = (async () => {
        const owner = options.workspaceOwned
          ? lease
          : await this.sessions.credentialLease(
              lease.accountId,
              lease.workspaceId,
            );
        try {
          const provider = this.sessions.registry.get(
            owner.context.identity.providerId,
          );
          const repository = await provider.resolveRepository(
            owner.context,
            target,
          );
          if (repositoryKey(repository) !== key) {
            throw new AppError("REPOSITORY_MISMATCH", "仓库身份已变化。", 403);
          }
          await provider.assertRead(
            owner.context,
            repository,
            options.integrationBranch,
          );
          await owner.assertCurrent();
          if (current.version !== version) throw current.denied;
          current.repository = repository;
          const now = this.now();
          current.checkedAt = now;
          current.identityCheckedAt = now;
          current.denied = undefined;
          return repository;
        } catch (error) {
          this.reject(lease, key, error);
          throw error;
        } finally {
          if (!options.workspaceOwned) owner.release();
        }
      })().finally(() => {
        current.pending = undefined;
      });
    }
    const repository = await entry.pending!;
    await lease.assertCurrent();
    this.assertAllowed(lease, key);
    return repository;
  }
}

const state = globalThis as typeof globalThis & {
  folioPermissions?: WeakMap<PersonalSessions, RepositoryPermissions>;
};

export function repositoryPermissions(sessions: PersonalSessions) {
  const all = (state.folioPermissions ??= new WeakMap());
  let checks = all.get(sessions);
  if (!checks) {
    checks = new RepositoryPermissions(sessions);
    all.set(sessions, checks);
  }
  return checks;
}
