import "server-only";
import { mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  MAX_TRAIL_FILE_BYTES,
  type Diagnostic,
  type DocumentRef,
  type DocumentStorageSource,
  type Limits,
  type ProjectConfig,
  type PullRequestInfo,
  type Snapshot,
} from "../lib/model.ts";
import { AppError, isCallerScopedError, publicError } from "./errors.ts";
import {
  GitReader,
  readBareBlob,
  runBareAutoGc,
  scanFingerprint,
  type TrailHistoryCache,
  type TrailHistoryInfo,
} from "./git.ts";
import type {
  BranchCompareResult,
  BranchHeadResult,
} from "./providers/types.ts";
import {
  logSyncEvent,
  type SyncMode,
  type SyncStageTimings,
  type SyncTrigger,
} from "./sync-log.ts";
import { collectSnapshotPrUrls, indexSpecs } from "./trails.ts";
import {
  accountReusedBudget,
  applyPrMapToSnapshot,
  atomicWrite,
  hasReadableBlobsInSet,
  loadPresentBlobs,
  resolvePullRequestsIncremental,
  runGitFullRefresh,
  runGitIncrementalRefresh,
  sanitizeEmbedUrl,
  tryCompareFastRefresh,
  type EtagCacheEntry,
  type RefreshStoreCallbacks,
} from "./store-refresh.ts";

export { sanitizeEmbedUrl };

const snapshotPattern = /^[a-f0-9-]{36}$/;
const MAX_CACHED_SNAPSHOTS_PER_STORE = 3;
const MAX_MEMORY_SNAPSHOTS_PER_STORE = 8;
const DOCS_GC_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type DocRefreshStatus = "refreshed" | "preserved-denied" | "unavailable";

export type RefreshOutcome = {
  snapshot: Snapshot;
  docStatus: DocRefreshStatus;
  executedByWorkspaceId?: string;
};

type SettledRefresh =
  | { ok: true; outcome: RefreshOutcome }
  | { ok: false; error: unknown };

export type FastCompareHooks = {
  checkCodeHead: (
    prevCommit: string,
    ifNoneMatch?: string,
  ) => Promise<BranchHeadResult>;
  compareDocs: (
    prevDocCommit: string,
    docBranch: string,
    ifNoneMatch?: string,
  ) => Promise<BranchCompareResult>;
  onCodeVerified?: () => void;
  onDocVerified?: () => void;
  onDocDenied?: (error: unknown) => void;
  scheduleBackgroundDocsSync?: (targetCommit: string) => void;
};

export type RefreshContext = {
  signal: AbortSignal;
  beforePublish: () => Promise<void>;
  resolvePullRequests?: (urls: string[]) => Promise<Map<string, PullRequestInfo>>;
  trigger?: SyncTrigger;
  permMs?: number;
  workspaceId?: string;
  fastCompare?: FastCompareHooks;
  ensureCodeAuth?: () => Promise<void>;
};

type DocsBgSyncRunner = (commit: string) => Promise<string | undefined>;

type DocsBgSyncEntry = {
  running: Promise<void>;
  pending?: {
    commit: string;
    runner: DocsBgSyncRunner;
  };
};

const trailAuthorSchema = z
  .object({
    name: z.string(),
    login: z.string().optional(),
    subjectId: z.string().optional(),
  })
  .strict();

const trailHistoryInfoSchema: z.ZodType<TrailHistoryInfo> = z
  .object({
    createdAt: z.string().optional(),
    creator: trailAuthorSchema.optional(),
    collaborators: z.array(trailAuthorSchema),
  })
  .strict();

const trailHistoryCacheSchema: z.ZodType<TrailHistoryCache> = z
  .object({
    schemaVersion: z.literal(1),
    repository: z.string().min(1),
    branch: z.string().min(1),
    commit: z.string().regex(/^[a-f0-9]{40,64}$/),
    entries: z.record(z.string(), trailHistoryInfoSchema),
  })
  .strict();

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

function withoutDocuments(
  snapshot: Snapshot,
  storage: DocumentStorageSource,
): Snapshot {
  const message =
    "独立文档仓库暂不可读取，请检查当前 Token 权限或重新读取项目。";
  return {
    ...snapshot,
    documentStorage: {
      repository: storage.repository,
      branch: storage.branch,
      message,
    },
    documents: snapshot.documents.filter((d) => d.source === "code"),
    topics: [],
    changes: [],
    spikes: [],
    specRelatedTrails: {},
    prototypes: undefined,
    diagnostics: [
      ...snapshot.diagnostics.filter((row) => row.code !== "DOCUMENT_STORAGE"),
      {
        code: "DOCUMENT_STORAGE",
        severity: "warning",
        message,
      },
    ],
  };
}

const storeGlobals = globalThis as typeof globalThis & {
  folioStorePendingV3?: Map<string, Promise<SettledRefresh>>;
  folioStoreErrorsV3?: Map<string, { code: string; message: string; at: string }>;
  folioSnapshotCacheV3?: Map<string, Map<string, Snapshot>>;
  folioCurrentSnapshotIdV3?: Map<string, string>;
  folioDocsGitLockV3?: Map<string, Promise<void>>;
  folioDocsGitSyncedCommitV3?: Map<string, string>;
  folioDocsBgSyncV3?: Map<string, DocsBgSyncEntry>;
  folioAllDocBlobPathsV3?: Map<string, { commit: string; paths: Set<string> }>;
  folioLastDocsGcAtV3?: Map<string, number>;
  folioEtagCacheV3?: Map<string, EtagCacheEntry>;
};

export function getStoreDocsSyncedCommit(storeKey: string): string | undefined {
  return storeGlobals.folioDocsGitSyncedCommitV3?.get(storeKey);
}

export function setStoreDocsSyncedCommit(storeKey: string, commit: string): void {
  (storeGlobals.folioDocsGitSyncedCommitV3 ??= new Map()).set(storeKey, commit);
}

export function scheduleCoalescedDocsBgSync(
  storeKey: string,
  targetCommit: string,
  runner: DocsBgSyncRunner,
): void {
  if (getStoreDocsSyncedCommit(storeKey) === targetCommit) return;
  const map = (storeGlobals.folioDocsBgSyncV3 ??= new Map());
  const existing = map.get(storeKey);
  if (existing) {
    existing.pending = { commit: targetCommit, runner };
    return;
  }

  const entry: DocsBgSyncEntry = {
    running: Promise.resolve(),
    pending: { commit: targetCommit, runner },
  };
  const drain = async () => {
    try {
      while (entry.pending) {
        const next = entry.pending;
        entry.pending = undefined;
        if (getStoreDocsSyncedCommit(storeKey) === next.commit) continue;
        try {
          const synced = await withStoreDocsGitLock(storeKey, () =>
            next.runner(next.commit),
          );
          if (synced) setStoreDocsSyncedCommit(storeKey, synced);
        } catch {
          // Best-effort background catch-up; `readTrailFile` will sync on demand if needed.
        }
      }
    } finally {
      if (map.get(storeKey) === entry) map.delete(storeKey);
    }
  };
  entry.running = drain();
  map.set(storeKey, entry);
}

async function awaitStoreDocsBgSync(
  storeKey: string,
  signal?: AbortSignal,
): Promise<void> {
  const active = storeGlobals.folioDocsBgSyncV3?.get(storeKey)?.running;
  if (!active) return;
  if (!signal) {
    await active;
    return;
  }
  if (signal.aborted) {
    throw new AppError("GIT_READ_FAILED", "读取文件已取消。", 503);
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () =>
      reject(new AppError("GIT_READ_FAILED", "读取文件已取消。", 503));
    signal.addEventListener("abort", onAbort, { once: true });
    active.finally(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

export async function withStoreDocsGitLock<T>(
  storeKey: string,
  task: () => Promise<T>,
): Promise<T> {
  const locks = (storeGlobals.folioDocsGitLockV3 ??= new Map());
  const prev = locks.get(storeKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  locks.set(storeKey, chained);
  await prev;
  try {
    return await task();
  } finally {
    release();
    if (locks.get(storeKey) === chained) {
      locks.delete(storeKey);
    }
  }
}

export class SnapshotStore {
  readonly root: string;
  readonly cacheIdentity: string;
  private readerFactory: (directory: string, project: ProjectConfig) => GitReader;
  private authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>;
  private ensureDocsCommit?: (
    source: DocumentStorageSource,
    signal?: AbortSignal,
  ) => Promise<void>;
  private lock?: Promise<void>;

  constructor(
    root: string,
    readerFactory: (directory: string, project: ProjectConfig) => GitReader,
    cacheIdentity: string,
    authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>,
    ensureDocsCommit?: (
      source: DocumentStorageSource,
      signal?: AbortSignal,
    ) => Promise<void>,
  ) {
    this.root = root;
    this.readerFactory = readerFactory;
    this.cacheIdentity = cacheIdentity;
    this.authorizeDocuments = authorizeDocuments;
    this.ensureDocsCommit = ensureDocsCommit;
  }

  private storeKey() {
    return `${this.root}/${this.cacheIdentity}`;
  }

  private pendingMap() {
    return (storeGlobals.folioStorePendingV3 ??= new Map());
  }

  private errorMap() {
    return (storeGlobals.folioStoreErrorsV3 ??= new Map());
  }

  private snapshotCache(): Map<string, Snapshot> {
    const all = (storeGlobals.folioSnapshotCacheV3 ??= new Map());
    const key = this.storeKey();
    let map = all.get(key);
    if (!map) {
      map = new Map();
      all.set(key, map);
    }
    return map;
  }

  private currentIdCache() {
    return (storeGlobals.folioCurrentSnapshotIdV3 ??= new Map());
  }

  private rememberSnapshot(snapshot: Snapshot) {
    const cache = this.snapshotCache();
    cache.delete(snapshot.id);
    cache.set(snapshot.id, snapshot);
    while (cache.size > MAX_MEMORY_SNAPSHOTS_PER_STORE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }

  protected syncedDocsCommitMap() {
    return (storeGlobals.folioDocsGitSyncedCommitV3 ??= new Map());
  }

  protected allDocBlobPathsMap() {
    return (storeGlobals.folioAllDocBlobPathsV3 ??= new Map());
  }

  protected lastDocsGcAtMap() {
    return (storeGlobals.folioLastDocsGcAtV3 ??= new Map());
  }

  protected etagCacheMap() {
    return (storeGlobals.folioEtagCacheV3 ??= new Map());
  }

  private scheduleDocsAutoGc(docsGitDir: string) {
    const key = this.storeKey();
    const now = Date.now();
    const last = this.lastDocsGcAtMap().get(key) ?? 0;
    if (now - last < DOCS_GC_INTERVAL_MS) return;
    this.lastDocsGcAtMap().set(key, now);
    void withStoreDocsGitLock(key, async () => {
      await runBareAutoGc(docsGitDir);
    }).catch(() => {});
  }

  directory() {
    return join(this.root, this.cacheIdentity);
  }

  private async acquire() {
    if (!this.lock) {
      this.lock = (async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        const path = join(this.root, "writer.lock");
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const f = await open(path, "wx", 0o600);
            await f.writeFile(String(process.pid));
            await f.close();
            return;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
            const pid = Number(await readFile(path, "utf8").catch(() => ""));
            if (pid === process.pid) return;
            if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) {
              throw new AppError(
                "STORE_LOCKED",
                "数据目录正由其他服务占用，请保持单实例运行。",
                503,
              );
            }
            await unlink(path).catch(() => {});
          }
        }
      })().catch((e) => {
        this.lock = undefined;
        throw e;
      });
    }
    await this.lock;
  }

  private async readCurrentIdFromDisk(): Promise<string | null> {
    try {
      const raw = JSON.parse(
        await readFile(join(this.directory(), "current.json"), "utf8"),
      ) as { id?: string };
      return raw.id && snapshotPattern.test(raw.id) ? raw.id : null;
    } catch {
      return null;
    }
  }

  async currentId(): Promise<string | null> {
    const cached = this.currentIdCache().get(this.storeKey());
    if (cached) return cached;
    const id = await this.readCurrentIdFromDisk();
    if (id) this.currentIdCache().set(this.storeKey(), id);
    return id;
  }

  async loadSnapshot(snapshotId?: string): Promise<Snapshot | null> {
    const key = this.storeKey();
    const hadCachedCurrent = !snapshotId && this.currentIdCache().has(key);
    let id = snapshotId ?? (await this.currentId());
    if (!id) return null;
    if (!snapshotPattern.test(id)) {
      throw new AppError("INVALID_SNAPSHOT", "快照标识不合法。", 400);
    }

    const cache = this.snapshotCache();
    const hit = cache.get(id);
    if (hit) {
      cache.delete(id);
      cache.set(id, hit);
      return hit;
    }

    const readFromDisk = async (targetId: string): Promise<Snapshot | null> => {
      try {
        const raw = await readFile(
          join(this.directory(), "snapshots", `${targetId}.json`),
          "utf8",
        );
        const parsed = JSON.parse(raw) as Snapshot;
        this.rememberSnapshot(parsed);
        return parsed;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          return null;
        }
        throw new AppError("SNAPSHOT_UNREADABLE", "无法读取已缓存快照。", 503);
      }
    };

    const loaded = await readFromDisk(id);
    if (loaded) return loaded;

    if (!snapshotId && hadCachedCurrent) {
      this.currentIdCache().delete(key);
      id = await this.readCurrentIdFromDisk();
      if (!id) return null;
      this.currentIdCache().set(key, id);
      const retryHit = cache.get(id);
      if (retryHit) return retryHit;
      return readFromDisk(id);
    }

    if (snapshotId) {
      throw new AppError(
        "SNAPSHOT_EXPIRED",
        "该快照已过期或被清理，请刷新读取最新版本。",
        410,
      );
    }
    return null;
  }

  private async loadTrailHistoryCache(): Promise<TrailHistoryCache | null> {
    try {
      const raw = JSON.parse(
        await readFile(join(this.directory(), "trail-history.json"), "utf8"),
      ) as unknown;
      const parsed = trailHistoryCacheSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async authorizedSnapshot(snapshot: Snapshot): Promise<Snapshot> {
    if (!this.authorizeDocuments || snapshot.documentStorage.message) {
      return snapshot;
    }
    try {
      await this.authorizeDocuments(snapshot.documentStorage);
      return snapshot;
    } catch (e) {
      if (
        e instanceof AppError &&
        ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
      ) {
        throw e;
      }
      return withoutDocuments(snapshot, snapshot.documentStorage);
    }
  }

  async assertDocumentsAccess(snapshot: Snapshot): Promise<void> {
    if (snapshot.documentStorage.message || !snapshot.documentStorage.commit) {
      throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
    }
    if (!this.authorizeDocuments) return;
    try {
      await this.authorizeDocuments(snapshot.documentStorage);
    } catch (e) {
      if (
        e instanceof AppError &&
        ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
      ) {
        throw e;
      }
      throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
    }
  }

  async snapshotWithDocuments(snapshotId?: string): Promise<Snapshot | null> {
    const raw = await this.loadSnapshot(snapshotId);
    if (!raw) return null;
    await this.assertDocumentsAccess(raw);
    return raw;
  }

  async workbench(snapshotId?: string) {
    const raw = await this.loadSnapshot(snapshotId);
    const snapshot = raw ? await this.authorizedSnapshot(raw) : null;
    const key = this.storeKey();
    const lastError = this.errorMap().get(key);
    return {
      snapshot,
      refresh: {
        refreshing: this.pendingMap().has(key),
        checkedAt: snapshot?.checkedAt ?? snapshot?.capturedAt,
        error: lastError?.message,
        errorCode: lastError?.code,
      },
    };
  }

  async document(
    docId: string,
    snapshotId: string,
  ): Promise<{ document: DocumentRef; body: Buffer }> {
    const raw = await this.loadSnapshot(snapshotId);
    if (!raw) {
      throw new AppError("SNAPSHOT_EXPIRED", "指定快照不存在，请刷新。", 410);
    }
    const snapshot = await this.authorizedSnapshot(raw);
    const doc = snapshot.documents.find((d) => d.id === docId);
    if (!doc) {
      throw new AppError("DOCUMENT_NOT_FOUND", "文档不存在或无权读取。", 404);
    }
    if (!doc.readable) {
      throw new AppError("DOCUMENT_UNREADABLE", "该文档不可读取。", 422);
    }
    if (doc.kind === "html" || doc.kind === "unsupported") {
      throw new AppError(
        "DOCUMENT_UNREADABLE",
        "该文档不通过文本正文接口读取，请使用静态文件代理预览。",
        400,
      );
    }
    const blobPath = join(this.directory(), "blobs", doc.blob);
    try {
      const body = await readFile(blobPath);
      return { document: doc, body };
    } catch {
      throw new AppError(
        "BLOB_MISSING",
        "文档缓存已失效，请刷新重新读取。",
        410,
      );
    }
  }

  async readTrailFile(
    snapshotId: string,
    fullDocPath: string,
    signal?: AbortSignal,
    options?: { metadataOnly?: boolean },
  ): Promise<{ size: number; body: Buffer }> {
    const raw = await this.loadSnapshot(snapshotId);
    if (!raw) {
      throw new AppError("SNAPSHOT_EXPIRED", "指定快照不存在，请刷新。", 410);
    }
    if (raw.documentStorage.message || !raw.documentStorage.commit) {
      throw new AppError("NOT_FOUND", "独立文档仓库暂不可读取。", 404);
    }
    if (this.authorizeDocuments) {
      try {
        await this.authorizeDocuments(raw.documentStorage);
      } catch (e) {
        if (
          e instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
        ) {
          throw e;
        }
        throw new AppError("FORBIDDEN", "当前身份无权读取文档仓库文件。", 403);
      }
    }
    const docsGitDir = join(this.directory(), "docs.git");
    const targetCommit = raw.documentStorage.commit;
    const key = this.storeKey();

    if (this.syncedDocsCommitMap().get(key) === targetCommit) {
      return readBareBlob(
        docsGitDir,
        targetCommit,
        fullDocPath,
        MAX_TRAIL_FILE_BYTES,
        signal,
        options,
      );
    }

    await awaitStoreDocsBgSync(key, signal);
    try {
      const result = await readBareBlob(
        docsGitDir,
        targetCommit,
        fullDocPath,
        MAX_TRAIL_FILE_BYTES,
        signal,
        options,
      );
      const currentSnapshotId = await this.currentId();
      if (
        !this.syncedDocsCommitMap().has(key) ||
        raw.id === currentSnapshotId
      ) {
        this.syncedDocsCommitMap().set(key, targetCommit);
      }
      return result;
    } catch (e) {
      if (
        !(e instanceof AppError) ||
        e.code !== "NOT_FOUND" ||
        !this.ensureDocsCommit
      ) {
        throw e;
      }
      await this.ensureDocsCommit(raw.documentStorage, signal);
      return readBareBlob(
        docsGitDir,
        targetCommit,
        fullDocPath,
        MAX_TRAIL_FILE_BYTES,
        signal,
        options,
      );
    }
  }

  async refresh(
    project: ProjectConfig,
    limits: Limits,
    context: RefreshContext,
  ): Promise<RefreshOutcome> {
    const key = this.storeKey();
    while (true) {
      const existing = this.pendingMap().get(key);
      if (existing) {
        const settled = await existing;
        if (settled.ok && settled.outcome.docStatus === "refreshed") {
          return settled.outcome;
        }
        if (context.signal.aborted) {
          throw new AppError("GIT_READ_FAILED", "Git 读取已取消。", 503);
        }
        continue;
      }

      let outcomeResult: RefreshOutcome | undefined;
      let errorResult: unknown;
      let succeeded = false;

      const task: Promise<SettledRefresh> = this.doRefresh(
        project,
        limits,
        context,
      )
        .then((outcome): SettledRefresh => {
          succeeded = true;
          outcomeResult = outcome;
          this.errorMap().delete(key);
          return { ok: true, outcome };
        })
        .catch((error): SettledRefresh => {
          errorResult = error;
          if (!isCallerScopedError(error)) {
            const pub = publicError(error);
            this.errorMap().set(key, {
              code: pub.code,
              message: pub.message,
              at: new Date().toISOString(),
            });
          }
          return { ok: false, error };
        })
        .finally(() => {
          if (this.pendingMap().get(key) === task) {
            this.pendingMap().delete(key);
          }
        });

      this.pendingMap().set(key, task);
      await task;
      if (succeeded) return outcomeResult!;
      throw errorResult;
    }
  }

  private async doRefresh(
    project: ProjectConfig,
    limits: Limits,
    context: RefreshContext,
  ): Promise<RefreshOutcome> {
    const startedAt = performance.now();
    const trigger: SyncTrigger = context.trigger ?? "manual";
    const stages: SyncStageTimings =
      context.permMs !== undefined ? { permMs: context.permMs } : {};
    let mode: SyncMode = "git-full";
    let changedFiles: number | undefined;

    try {
      const outcome = await this.doRefreshInner(
        project,
        limits,
        context,
        stages,
        (nextMode, nextChanged) => {
          mode = nextMode;
          if (nextChanged !== undefined) changedFiles = nextChanged;
        },
      );
      logSyncEvent({
        trigger,
        repo: project.name,
        branch: project.integrationBranch,
        mode,
        docStatus: outcome.docStatus,
        totalMs: performance.now() - startedAt,
        stages,
        changedFiles,
      });
      return outcome;
    } catch (error) {
      const pub = publicError(error);
      logSyncEvent({
        trigger,
        repo: project.name,
        branch: project.integrationBranch,
        mode: "failed",
        totalMs: performance.now() - startedAt,
        stages,
        errorCode: pub.code,
        detail:
          error instanceof AppError
            ? error.causeDetail ?? error.message
            : error instanceof Error
              ? error.message
              : undefined,
      });
      throw error;
    }
  }

  private async touchSnapshotCheckedAt(
    snapshotsDir: string,
    snapshot: Snapshot,
    checkedAt: string,
  ): Promise<Snapshot> {
    const checked: Snapshot = { ...snapshot, checkedAt };
    await atomicWrite(
      join(snapshotsDir, `${snapshot.id}.json`),
      JSON.stringify(checked),
    );
    this.rememberSnapshot(checked);
    return checked;
  }

  private async doRefreshInner(
    project: ProjectConfig,
    limits: Limits,
    context: RefreshContext,
    stages: SyncStageTimings,
    setMeta: (mode: SyncMode, changedFiles?: number) => void,
  ): Promise<RefreshOutcome> {
    await this.acquire();
    const key = this.storeKey();
    const dir = this.directory();
    const gitDir = join(dir, "repo.git");
    const blobsDir = join(dir, "blobs");
    const snapshotsDir = join(dir, "snapshots");
    await mkdir(blobsDir, { recursive: true, mode: 0o700 });
    await mkdir(snapshotsDir, { recursive: true, mode: 0o700 });

    const previous = await this.loadSnapshot();
    const previousHistory = await this.loadTrailHistoryCache();
    const codeReader = this.readerFactory(gitDir, project);
    const fp = scanFingerprint(limits);
    const executedByWorkspaceId = context.workspaceId;

    const previousCodeDocs = previous
      ? previous.documents.filter((d) => d.source === "code")
      : [];
    const previousDocDocs = previous
      ? previous.documents.filter((d) => d.source === "documents")
      : [];
    const presentBlobs = previous ? await loadPresentBlobs(blobsDir) : new Set<string>();
    const hasPrevCodeBlobs = previous
      ? hasReadableBlobsInSet(presentBlobs, previousCodeDocs)
      : false;
    const hasPrevDocBlobs = previous
      ? hasReadableBlobsInSet(presentBlobs, previousDocDocs)
      : false;

    const callbacks: RefreshStoreCallbacks = {
      publishSnapshot: (snapshot) =>
        this.publishSnapshot(dir, snapshotsDir, snapshot),
      touchCheckedAt: (snapshot, checkedAt) =>
        this.touchSnapshotCheckedAt(snapshotsDir, snapshot, checkedAt),
      etagCacheMap: () => this.etagCacheMap(),
      allDocBlobPathsMap: () => this.allDocBlobPathsMap(),
    };

    // 0. Optional 1-RTT Compare fast path
    let codeVerifiedByFastCompare = false;
    let forceDocAuthOnFallback = false;
    if (
      context.fastCompare &&
      previous &&
      !previous.documentStorage.message &&
      previous.documentStorage.commit &&
      previous.scanFingerprint === fp &&
      previousHistory &&
      previousHistory.repository === previous.documentStorage.repository &&
      previousHistory.branch === previous.documentStorage.branch &&
      previousHistory.commit === previous.documentStorage.commit &&
      hasPrevCodeBlobs &&
      hasPrevDocBlobs
    ) {
      const fastRes = await tryCompareFastRefresh({
        storeKey: key,
        dir,
        blobsDir,
        project,
        limits,
        context,
        fast: context.fastCompare,
        previous,
        previousHistory,
        previousCodeDocs,
        previousDocDocs,
        stages,
        setMeta,
        callbacks,
      });
      if (fastRes.handled) return fastRes.outcome;
      codeVerifiedByFastCompare = fastRes.codeVerified;
      forceDocAuthOnFallback = fastRes.forceDocAuthOnFallback;
    }

    // If caller deferred code permission check expecting fastCompare, verify before Git fetch.
    if (!codeVerifiedByFastCompare && context.ensureCodeAuth) {
      await context.ensureCodeAuth();
    }

    // 1. Shallow fetch code repo & read workflow.json
    const tCode0 = performance.now();
    const codeCommit = await codeReader.fetchBranch(project.integrationBranch, {
      shallow: true,
      signal: context.signal,
    });
    const workflow = await codeReader.readWorkflow(
      codeCommit,
      project.integrationBranch,
      limits.jsonBytes,
      context.signal,
    );
    stages.codeNetMs = performance.now() - tCode0;

    const codeUnchanged =
      previous !== null &&
      previous.scanFingerprint === fp &&
      previous.codeCommit === codeCommit &&
      previous.specsPath === workflow.specsPath &&
      hasPrevCodeBlobs;

    // 2. Open and fetch document repo with low-privilege preservation
    const diagnostics: Diagnostic[] = [];
    let docCommit: string | undefined;
    let docRepoKey: string | undefined;
    let docError: string | undefined;
    let docReader: GitReader | undefined;
    let docStatus: DocRefreshStatus = "unavailable";

    const canPreservePreviousDoc =
      previous !== null &&
      !previous.documentStorage.message &&
      Boolean(previous.documentStorage.commit) &&
      previous.documentStorage.repository === workflow.documentRepo.repository &&
      previous.documentStorage.branch === workflow.documentRepo.branch &&
      previousHistory !== null &&
      previousHistory.repository === workflow.documentRepo.repository &&
      previousHistory.branch === workflow.documentRepo.branch &&
      previousHistory.commit === previous.documentStorage.commit &&
      hasPrevDocBlobs;

    if (codeReader.openDocuments) {
      const tDoc0 = performance.now();
      try {
        const opened = await codeReader.openDocuments(
          workflow.documentRepo,
          context.signal,
          forceDocAuthOnFallback ? { forceAuth: true } : undefined,
        );
        docReader = opened.reader;
        docRepoKey = opened.repositoryKey;
        docCommit = await withStoreDocsGitLock(key, () =>
          docReader!.fetchBranch(workflow.documentRepo.branch, {
            shallow: false,
            signal: context.signal,
          }),
        );
        this.syncedDocsCommitMap().set(key, docCommit);
        this.scheduleDocsAutoGc(join(dir, "docs.git"));
        docStatus = "refreshed";
      } catch (e) {
        if (context.signal.aborted) throw e;
        if (
          e instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
        ) {
          throw e;
        }
        if (canPreservePreviousDoc) {
          docStatus = "preserved-denied";
          docCommit = previous!.documentStorage.commit;
          docRepoKey = previous!.documentStorage.repositoryKey;
        } else {
          docStatus = "unavailable";
          docError =
            e instanceof AppError
              ? e.message
              : "独立文档仓库暂不可读取，请检查 Token 权限或仓库地址。";
          diagnostics.push({
            code: "DOCUMENT_STORAGE",
            severity: "warning",
            message: docError,
          });
        }
      } finally {
        stages.docNetMs = performance.now() - tDoc0;
      }
    } else if (canPreservePreviousDoc) {
      docStatus = "preserved-denied";
      docCommit = previous!.documentStorage.commit;
      docRepoKey = previous!.documentStorage.repositoryKey;
    }

    const docUnchanged =
      docStatus === "preserved-denied" ||
      (docStatus === "refreshed" &&
        previous !== null &&
        !previous.documentStorage.message &&
        previous.scanFingerprint === fp &&
        previous.documentStorage.repository === workflow.documentRepo.repository &&
        previous.documentStorage.branch === workflow.documentRepo.branch &&
        previous.documentStorage.commit === docCommit &&
        previousHistory !== null &&
        previousHistory.repository === workflow.documentRepo.repository &&
        previousHistory.branch === workflow.documentRepo.branch &&
        previousHistory.commit === docCommit &&
        hasPrevDocBlobs);

    const now = new Date().toISOString();

    // 3. Fast path when neither repo changed
    if (codeUnchanged && docUnchanged && previous) {
      setMeta("unchanged", 0);
      if (docStatus === "preserved-denied") {
        return { snapshot: previous, docStatus, executedByWorkspaceId };
      }
      const prUrls = collectSnapshotPrUrls(previous);
      if (prUrls.size > 0 && context.resolvePullRequests) {
        const tPr0 = performance.now();
        const prMap = await resolvePullRequestsIncremental(
          [...prUrls],
          previous,
          context.resolvePullRequests,
        );
        stages.prMs = performance.now() - tPr0;
        const updated = applyPrMapToSnapshot(previous, prMap);
        if (updated.changed) {
          await context.beforePublish();
          const tDisk0 = performance.now();
          const nextSnap: Snapshot = {
            ...previous,
            id: randomUUID(),
            capturedAt: now,
            checkedAt: now,
            topics: updated.topics,
            changes: updated.changes,
          };
          await this.publishSnapshot(dir, snapshotsDir, nextSnap);
          stages.diskMs = performance.now() - tDisk0;
          return {
            snapshot: nextSnap,
            docStatus: "refreshed",
            executedByWorkspaceId,
          };
        }
      }
      const tDisk0 = performance.now();
      const checked = await this.touchSnapshotCheckedAt(snapshotsDir, previous, now);
      stages.diskMs = performance.now() - tDisk0;
      return {
        snapshot: checked,
        docStatus: "refreshed",
        executedByWorkspaceId,
      };
    }

    // Avoid publishing duplicate snapshots when code is unchanged and doc remains identically unavailable.
    if (
      codeUnchanged &&
      docStatus === "unavailable" &&
      previous &&
      previous.documentStorage.repository === workflow.documentRepo.repository &&
      previous.documentStorage.branch === workflow.documentRepo.branch &&
      previous.documentStorage.message === docError &&
      !previous.documentStorage.commit
    ) {
      setMeta("unchanged", 0);
      const tDisk0 = performance.now();
      const checked = await this.touchSnapshotCheckedAt(snapshotsDir, previous, now);
      stages.diskMs = performance.now() - tDisk0;
      return {
        snapshot: checked,
        docStatus: "unavailable",
        executedByWorkspaceId,
      };
    }

    // 4. Scan/reuse code repo with unified limits budget
    const tScan0 = performance.now();
    const budget = { count: 0, totalBytes: 0, seenBlobs: new Set<string>() };
    const newBlobs = new Map<string, Buffer>();
    const codeDocuments: DocumentRef[] = [];

    if (codeUnchanged) {
      accountReusedBudget(previousCodeDocs, limits, budget);
      codeDocuments.push(...previousCodeDocs);
    } else {
      const codeScan = await codeReader.scanTree(
        "code",
        project.integrationBranch,
        codeCommit,
        [workflow.specsPath],
        limits,
        context.signal,
        budget,
      );
      codeDocuments.push(...codeScan.documents);
      for (const [sha, buf] of codeScan.blobs) newBlobs.set(sha, buf);
      diagnostics.push(...codeScan.diagnostics);
    }

    const specs = indexSpecs(codeDocuments, workflow.specsPath);
    const specsChanged =
      !previous ||
      previous.specsPath !== workflow.specsPath ||
      previous.specs.length !== specs.length ||
      previous.specs.some(
        (s, idx) => s.id !== specs[idx]?.id || s.path !== specs[idx]?.path,
      );

    // 4b. O(changed files) Git incremental diff-tree when docs repo fast-forwarded
    const prevDocCommit = previous?.documentStorage.commit;
    const canTryGitIncremental =
      !docUnchanged &&
      docStatus === "refreshed" &&
      Boolean(docReader) &&
      Boolean(docCommit) &&
      previous !== null &&
      !previous.documentStorage.message &&
      Boolean(prevDocCommit) &&
      previous.scanFingerprint === fp &&
      previous.documentStorage.repository === workflow.documentRepo.repository &&
      previous.documentStorage.branch === workflow.documentRepo.branch &&
      previousHistory !== null &&
      previousHistory.repository === workflow.documentRepo.repository &&
      previousHistory.branch === workflow.documentRepo.branch &&
      previousHistory.commit === prevDocCommit &&
      hasPrevDocBlobs &&
      (await docReader!.isAncestor(prevDocCommit!, docCommit!, context.signal));

    if (
      canTryGitIncremental &&
      previous &&
      previousHistory &&
      docReader &&
      docCommit &&
      prevDocCommit
    ) {
      return runGitIncrementalRefresh({
        storeKey: key,
        dir,
        blobsDir,
        project,
        workflow,
        limits,
        fp,
        now,
        codeCommit,
        codeDocuments,
        specs,
        specsChanged,
        docReader,
        docCommit,
        docRepoKey,
        docStatus,
        previous,
        previousHistory,
        prevDocCommit,
        newBlobs,
        diagnostics,
        context,
        tScan0,
        stages,
        setMeta,
        callbacks,
      });
    }

    // 4c. Full scan path (cold start, force-push, docUnchanged with code change, or doc unavailable)
    return runGitFullRefresh({
      storeKey: key,
      dir,
      blobsDir,
      project,
      workflow,
      limits,
      fp,
      now,
      codeCommit,
      codeDocuments,
      specs,
      docReader,
      docCommit,
      docRepoKey,
      docError,
      docStatus,
      docUnchanged,
      previous,
      previousHistory,
      previousDocDocs,
      budget,
      newBlobs,
      diagnostics,
      context,
      tScan0,
      stages,
      setMeta,
      callbacks,
    });
  }

  private async publishSnapshot(
    dir: string,
    snapshotsDir: string,
    snapshot: Snapshot,
  ) {
    await atomicWrite(
      join(snapshotsDir, `${snapshot.id}.json`),
      JSON.stringify(snapshot),
    );
    await atomicWrite(
      join(dir, "current.json"),
      JSON.stringify({ id: snapshot.id }),
    );
    this.rememberSnapshot(snapshot);
    this.currentIdCache().set(this.storeKey(), snapshot.id);
    // Prune older disk snapshots asynchronously so response latency is not delayed.
    void this.pruneSnapshots(snapshotsDir, snapshot.id);
  }

  private async pruneSnapshots(snapshotsDir: string, keepCurrentId: string) {
    try {
      const files = (await readdir(snapshotsDir)).filter((f) =>
        f.endsWith(".json"),
      );
      if (files.length <= MAX_CACHED_SNAPSHOTS_PER_STORE) return;
      const entries: { file: string; id: string; capturedAt: string }[] = [];
      for (const file of files) {
        const id = file.slice(0, -5);
        try {
          const raw = JSON.parse(
            await readFile(join(snapshotsDir, file), "utf8"),
          ) as { capturedAt?: string };
          entries.push({ file, id, capturedAt: raw.capturedAt ?? "" });
        } catch {
          entries.push({ file, id, capturedAt: "" });
        }
      }
      entries.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
      const keep = new Set<string>([keepCurrentId]);
      for (const e of entries) {
        if (keep.size >= MAX_CACHED_SNAPSHOTS_PER_STORE) break;
        keep.add(e.id);
      }
      for (const e of entries) {
        if (!keep.has(e.id)) {
          await unlink(join(snapshotsDir, e.file)).catch(() => {});
        }
      }
    } catch {
      // Best-effort cleanup only.
    }
  }
}
