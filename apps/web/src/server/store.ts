import "server-only";
import {
  access,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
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
  type PrototypesIndex,
  type PullRequestInfo,
  type Snapshot,
} from "../lib/model.ts";
import { AppError, isCallerScopedError, publicError } from "./errors.ts";
import {
  GitReader,
  classifyDocumentPath,
  hash,
  readBareBlob,
  scanFingerprint,
  type TrailHistoryCache,
  type TrailHistoryInfo,
} from "./git.ts";
import { readBlobs } from "./git-objects.ts";
import {
  applyIncrementalDocChanges,
  reconstructCompareDocUpdate,
  type IncrementalDocChange,
} from "./incremental.ts";
import type {
  BranchCompareResult,
  BranchHeadResult,
} from "./providers/types.ts";
import { indexPrototypes } from "./prototypes.ts";
import {
  logSyncEvent,
  type SyncMode,
  type SyncStageTimings,
  type SyncTrigger,
} from "./sync-log.ts";
import { collectRegisteredPrUrls, indexSpecs, indexTrails } from "./trails.ts";

const snapshotPattern = /^[a-f0-9-]{36}$/;
const MAX_CACHED_SNAPSHOTS_PER_STORE = 3;
const MAX_MEMORY_SNAPSHOTS_PER_STORE = 8;
const DOC_SCAN_PREFIXES = ["topics", "changes", "spikes", "archive", "prototypes.json"];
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

type RefreshContext = {
  signal: AbortSignal;
  beforePublish: () => Promise<void>;
  resolvePullRequests?: (urls: string[]) => Promise<Map<string, PullRequestInfo>>;
  trigger?: SyncTrigger;
  permMs?: number;
  workspaceId?: string;
  fastCompare?: FastCompareHooks;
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

async function atomic(path: string, data: string | Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export function sanitizeEmbedUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const u = new URL(input);
    if (u.username || u.password) return undefined;
    if (u.protocol === "https:") return u.href;
    if (
      u.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    ) {
      return u.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function sanitizePullMap(
  raw: Map<string, PullRequestInfo>,
): Map<string, PullRequestInfo> {
  const clean = new Map<string, PullRequestInfo>();
  for (const [k, pr] of raw) {
    const embedUrl = sanitizeEmbedUrl(pr.embedUrl);
    clean.set(k, {
      ...pr,
      embedUrl,
    });
  }
  return clean;
}

function isImmutableMergedPr(pr: PullRequestInfo): boolean {
  return (
    pr.state === "merged" &&
    pr.additions !== undefined &&
    pr.deletions !== undefined &&
    pr.changedFiles !== undefined
  );
}

function defaultPullDiffUrl(url: string): string {
  return `${url.replace(/\/+$/, "")}/files`;
}

function pullRequestsFromSnapshot(snapshot: Snapshot): Map<string, PullRequestInfo> {
  const map = new Map<string, PullRequestInfo>();
  for (const t of snapshot.topics) {
    const statePrs = t.state?.prs ?? [];
    for (let i = 0; i < t.prs.length; i++) {
      const pr = t.prs[i]!;
      map.set(pr.url, pr);
      const rawUrl = statePrs[i];
      if (rawUrl) map.set(rawUrl, pr);
    }
    if (t.submodulePrs) {
      for (const [subPath, list] of Object.entries(t.submodulePrs)) {
        const rawList = t.state?.submodulePrs?.[subPath] ?? [];
        for (let i = 0; i < list.length; i++) {
          const pr = list[i]!;
          map.set(pr.url, pr);
          const rawUrl = rawList[i];
          if (rawUrl) map.set(rawUrl, pr);
        }
      }
    }
  }
  for (const c of snapshot.changes) {
    if (c.pr) {
      map.set(c.pr.url, c.pr);
      if (c.state?.pr) map.set(c.state.pr, c.pr);
    }
    const statePrev = c.state?.previousPrs ?? [];
    for (let i = 0; i < c.previousPrs.length; i++) {
      const pr = c.previousPrs[i]!;
      map.set(pr.url, pr);
      const rawUrl = statePrev[i];
      if (rawUrl) map.set(rawUrl, pr);
    }
    if (c.submodulePrs) {
      for (const [subPath, subRec] of Object.entries(c.submodulePrs)) {
        const rawSub = c.state?.submodulePrs?.[subPath];
        map.set(subRec.pr.url, subRec.pr);
        if (rawSub?.pr) map.set(rawSub.pr, subRec.pr);
        const rawPrev = rawSub?.previousPrs ?? [];
        for (let i = 0; i < subRec.previousPrs.length; i++) {
          const pr = subRec.previousPrs[i]!;
          map.set(pr.url, pr);
          const rawUrl = rawPrev[i];
          if (rawUrl) map.set(rawUrl, pr);
        }
      }
    }
  }
  return map;
}

async function resolvePullRequestsIncremental(
  urls: string[],
  previous: Snapshot | null,
  resolvePullRequests: (urls: string[]) => Promise<Map<string, PullRequestInfo>>,
): Promise<Map<string, PullRequestInfo>> {
  const uniqueUrls = [...new Set(urls.filter(Boolean))];
  const result = new Map<string, PullRequestInfo>();
  if (!uniqueUrls.length) return result;

  const previousPrs = previous ? pullRequestsFromSnapshot(previous) : null;
  const toFetch: string[] = [];
  for (const url of uniqueUrls) {
    const cached = previousPrs?.get(url);
    if (cached && isImmutableMergedPr(cached)) {
      result.set(url, cached);
    } else {
      toFetch.push(url);
    }
  }

  if (toFetch.length > 0) {
    const fetched = sanitizePullMap(await resolvePullRequests(toFetch));
    for (const [url, pr] of fetched) {
      result.set(url, pr);
    }
  }
  return result;
}

function applyPrMapToSnapshot(
  previous: Snapshot,
  prMap: Map<string, PullRequestInfo>,
): { topics: Snapshot["topics"]; changes: Snapshot["changes"]; changed: boolean } {
  const updatedTopics = previous.topics.map((t) => {
    const nextSubPrs =
      t.state?.submodulePrs && Object.keys(t.state.submodulePrs).length > 0
        ? Object.fromEntries(
            Object.entries(t.state.submodulePrs)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([subPath, urls]) => [
                subPath,
                urls.map(
                  (url) =>
                    prMap.get(url) ??
                    t.submodulePrs?.[subPath]?.find((p) => p.url === url) ?? {
                      url,
                      diffUrl: defaultPullDiffUrl(url),
                      state: "unknown" as const,
                    },
                ),
              ]),
          )
        : undefined;
    return {
      ...t,
      prs: (t.state?.prs ?? []).map(
        (url) =>
          prMap.get(url) ??
          t.prs.find((p) => p.url === url) ?? {
            url,
            diffUrl: defaultPullDiffUrl(url),
            state: "unknown" as const,
          },
      ),
      ...(nextSubPrs ? { submodulePrs: nextSubPrs } : {}),
    };
  });
  const updatedChanges = previous.changes.map((c) => {
    const nextSubPrs =
      c.state?.submodulePrs && Object.keys(c.state.submodulePrs).length > 0
        ? Object.fromEntries(
            Object.entries(c.state.submodulePrs)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([subPath, entry]) => [
                subPath,
                {
                  pr:
                    prMap.get(entry.pr) ??
                    c.submodulePrs?.[subPath]?.pr ?? {
                      url: entry.pr,
                      diffUrl: defaultPullDiffUrl(entry.pr),
                      state: "unknown" as const,
                    },
                  previousPrs: (entry.previousPrs ?? []).map(
                    (url) =>
                      prMap.get(url) ??
                      c.submodulePrs?.[subPath]?.previousPrs.find(
                        (p) => p.url === url,
                      ) ?? {
                        url,
                        diffUrl: defaultPullDiffUrl(url),
                        state: "unknown" as const,
                      },
                  ),
                },
              ]),
          )
        : undefined;
    return {
      ...c,
      pr: c.state?.pr
        ? (prMap.get(c.state.pr) ??
          c.pr ?? {
            url: c.state.pr,
            diffUrl: `${c.state.pr}/files`,
            state: "unknown" as const,
          })
        : undefined,
      previousPrs: (c.state?.previousPrs ?? []).map(
        (url) =>
          prMap.get(url) ??
          c.previousPrs.find((p) => p.url === url) ?? {
            url,
            diffUrl: `${url}/files`,
            state: "unknown" as const,
          },
      ),
      ...(nextSubPrs ? { submodulePrs: nextSubPrs } : {}),
    };
  });
  const changed =
    hash(JSON.stringify([updatedTopics, updatedChanges])) !==
    hash(JSON.stringify([previous.topics, previous.changes]));
  return { topics: updatedTopics, changes: updatedChanges, changed };
}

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

function isBlobCachedDoc(doc: DocumentRef): boolean {
  return (
    doc.readable &&
    (doc.kind === "markdown" || doc.kind === "json" || doc.kind === "image")
  );
}

async function hasReadableBlobs(
  blobsDir: string,
  docs: readonly DocumentRef[],
): Promise<boolean> {
  const shas = new Set<string>();
  for (const doc of docs) {
    if (isBlobCachedDoc(doc)) shas.add(doc.blob);
  }
  for (const sha of shas) {
    try {
      await access(join(blobsDir, sha));
    } catch {
      return false;
    }
  }
  return true;
}

function accountReusedBudget(
  docs: readonly DocumentRef[],
  limits: Limits,
  budget: { count: number; totalBytes: number; seenBlobs: Set<string> },
) {
  for (const doc of docs) {
    if (++budget.count > limits.documents) {
      throw new AppError("LIMIT_EXCEEDED", "仓库文档数量超过读取上限。", 422);
    }
    if (isBlobCachedDoc(doc) && !budget.seenBlobs.has(doc.blob)) {
      budget.totalBytes += doc.bytes;
      if (budget.totalBytes > limits.totalBytes) {
        throw new AppError("LIMIT_EXCEEDED", "仓库文档总体积超过读取上限。", 422);
      }
      budget.seenBlobs.add(doc.blob);
    }
  }
}

const storeGlobals = globalThis as typeof globalThis & {
  folioStorePendingV3?: Map<string, Promise<SettledRefresh>>;
  folioStoreErrorsV3?: Map<string, { code: string; message: string; at: string }>;
  folioSnapshotCacheV3?: Map<string, Map<string, Snapshot>>;
  folioCurrentSnapshotIdV3?: Map<string, string>;
  folioDocsGitLockV3?: Map<string, Promise<void>>;
  folioDocsGitSyncedCommitV3?: Map<string, string>;
  folioDocsBgSyncV3?: Map<
    string,
    { running: Promise<void>; pendingCommit?: string }
  >;
  folioAllDocBlobPathsV3?: Map<string, { commit: string; paths: Set<string> }>;
  folioLastDocsGcAtV3?: Map<string, number>;
  folioEtagCacheV3?: Map<string, string>;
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
  runner: (commit: string) => Promise<string | undefined>,
): void {
  if (getStoreDocsSyncedCommit(storeKey) === targetCommit) return;
  const map = (storeGlobals.folioDocsBgSyncV3 ??= new Map());
  const existing = map.get(storeKey);
  if (existing) {
    existing.pendingCommit = targetCommit;
    return;
  }

  const entry: { running: Promise<void>; pendingCommit?: string } = {
    running: Promise.resolve(),
    pendingCommit: targetCommit,
  };
  const drain = async () => {
    try {
      while (entry.pendingCommit) {
        const nextTarget = entry.pendingCommit;
        entry.pendingCommit = undefined;
        if (getStoreDocsSyncedCommit(storeKey) === nextTarget) continue;
        try {
          const synced = await withStoreDocsGitLock(storeKey, () =>
            runner(nextTarget),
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

  private scheduleDocsAutoGc(docReader: GitReader) {
    const key = this.storeKey();
    const now = Date.now();
    const last = this.lastDocsGcAtMap().get(key) ?? 0;
    if (now - last < DOCS_GC_INTERVAL_MS) return;
    this.lastDocsGcAtMap().set(key, now);
    void withStoreDocsGitLock(key, async () => {
      await docReader.runAutoGc();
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
    const hadCachedCurrent =
      !snapshotId && this.currentIdCache().has(key);
    let id = snapshotId ?? (await this.currentId());
    if (!id) return null;
    if (!snapshotPattern.test(id)) {
      throw new AppError("INVALID_SNAPSHOT", "快照标识不合法。", 400);
    }

    const cache = this.snapshotCache();
    const hit = cache.get(id);
    if (hit) {
      // Touch for LRU ordering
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

    // Hot path: if docs.git already synced this commit, skip background-sync checks entirely.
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

    // Wait for any active background docs.git sync before attempting to read.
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
      this.syncedDocsCommitMap().set(key, targetCommit);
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

    // 0. Optional 1-RTT Compare fast path (when provider supports checkBranchHead + compareBranch)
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
      (await hasReadableBlobs(blobsDir, previousCodeDocs)) &&
      (await hasReadableBlobs(blobsDir, previousDocDocs))
    ) {
      const fast = context.fastCompare;
      const prevDocCommit = previous.documentStorage.commit;
      const prevDocBranch = previous.documentStorage.branch;
      const codeEtagKey = `${key}:code:${previous.codeCommit}:${project.integrationBranch}`;
      const docEtagKey = `${key}:doc:${prevDocCommit}:${prevDocBranch}`;
      const prevCodeEtag = this.etagCacheMap().get(codeEtagKey);
      const prevDocEtag = this.etagCacheMap().get(docEtagKey);

      const prevPrUrls = new Set<string>();
      for (const c of previous.changes) {
        if (c.state?.pr) prevPrUrls.add(c.state.pr);
        for (const u of c.state?.previousPrs ?? []) prevPrUrls.add(u);
        for (const sub of Object.values(c.state?.submodulePrs ?? {})) {
          prevPrUrls.add(sub.pr);
          for (const u of sub.previousPrs ?? []) prevPrUrls.add(u);
        }
      }
      for (const t of previous.topics) {
        for (const u of t.state?.prs ?? []) prevPrUrls.add(u);
        for (const list of Object.values(t.state?.submodulePrs ?? {})) {
          for (const u of list) prevPrUrls.add(u);
        }
      }

      let codeHeadRes: BranchHeadResult | undefined;
      let docCompareRes: BranchCompareResult | undefined;
      let docCompareDenied = false;
      let parallelPrMap: Map<string, PullRequestInfo> | undefined;

      const codePromise = (async () => {
        const t0 = performance.now();
        try {
          codeHeadRes = await fast.checkCodeHead(previous.codeCommit, prevCodeEtag);
        } finally {
          stages.codeNetMs = performance.now() - t0;
        }
      })();

      const docPromise = (async () => {
        const t0 = performance.now();
        try {
          docCompareRes = await fast.compareDocs(
            prevDocCommit,
            prevDocBranch,
            prevDocEtag,
          );
        } catch (err) {
          if (context.signal.aborted) throw err;
          if (
            err instanceof AppError &&
            ["TOKEN_INVALID", "IDENTITY_CHANGED", "RATE_LIMITED"].includes(err.code)
          ) {
            throw err;
          }
          if (err instanceof AppError && err.code === "READ_DENIED") {
            fast.onDocDenied?.(err);
            docCompareDenied = true;
            return;
          }
          docCompareRes = { status: "fallback", reason: "unsupported" };
        } finally {
          stages.docNetMs = performance.now() - t0;
        }
      })();

      const prPromise = (async () => {
        if (prevPrUrls.size === 0 || !context.resolvePullRequests) return;
        const t0 = performance.now();
        try {
          parallelPrMap = await resolvePullRequestsIncremental(
            [...prevPrUrls],
            previous,
            context.resolvePullRequests,
          );
        } catch (err) {
          if (context.signal.aborted) throw err;
          if (
            err instanceof AppError &&
            ["TOKEN_INVALID", "OPERATION_CANCELLED"].includes(err.code)
          ) {
            throw err;
          }
          parallelPrMap = pullRequestsFromSnapshot(previous);
        } finally {
          stages.prMs = performance.now() - t0;
        }
      })();

      await Promise.all([codePromise, docPromise, prPromise]);

      if (codeHeadRes) {
        const nextCodeCommit =
          codeHeadRes.status === "not-modified"
            ? previous.codeCommit
            : codeHeadRes.commit;
        if (codeHeadRes.etag) {
          this.etagCacheMap().set(
            `${key}:code:${nextCodeCommit}:${project.integrationBranch}`,
            codeHeadRes.etag,
          );
        }
        fast.onCodeVerified?.();
        const codeIsUnchanged =
          codeHeadRes.status === "not-modified" ||
          codeHeadRes.commit === previous.codeCommit;

        if (codeIsUnchanged) {
          const fastNow = new Date().toISOString();
          if (docCompareDenied) {
            setMeta("unchanged", 0);
            return {
              snapshot: previous,
              docStatus: "preserved-denied",
              executedByWorkspaceId,
            };
          }

          if (docCompareRes?.status === "identical") {
            if (docCompareRes.etag) {
              this.etagCacheMap().set(docEtagKey, docCompareRes.etag);
            }
            fast.onDocVerified?.();
            setMeta("unchanged", 0);
            if (parallelPrMap && prevPrUrls.size > 0) {
              const updated = applyPrMapToSnapshot(previous, parallelPrMap);
              if (updated.changed) {
                await context.beforePublish();
                const tDisk0 = performance.now();
                const nextSnap: Snapshot = {
                  ...previous,
                  id: randomUUID(),
                  capturedAt: fastNow,
                  checkedAt: fastNow,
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
            const checked: Snapshot = { ...previous, checkedAt: fastNow };
            await atomic(
              join(snapshotsDir, `${previous.id}.json`),
              JSON.stringify(checked),
            );
            this.rememberSnapshot(checked);
            stages.diskMs = performance.now() - tDisk0;
            return {
              snapshot: checked,
              docStatus: "refreshed",
              executedByWorkspaceId,
            };
          }

          if (docCompareRes?.status === "ahead") {
            fast.onDocVerified?.();
            const tScanFast0 = performance.now();
            const reconstructed = await reconstructCompareDocUpdate({
              previous,
              previousHistory,
              blobsDir,
              compare: docCompareRes,
            });
            if (reconstructed) {
              const needsAllPaths =
                Boolean(previous.prototypes) ||
                reconstructed.changes.some((c) => c.path === "prototypes.json");
              let allDocBlobPaths: Set<string> | null = null;
              const cachedPaths = this.allDocBlobPathsMap().get(key);
              if (cachedPaths && cachedPaths.commit === prevDocCommit) {
                allDocBlobPaths = new Set(cachedPaths.paths);
              } else if (!needsAllPaths) {
                allDocBlobPaths = new Set(previousDocDocs.map((d) => d.path));
              } else {
                const localDocsReader = new GitReader(
                  join(dir, "docs.git"),
                  `file://${join(dir, "docs.git")}`,
                  context.signal,
                );
                if (await localDocsReader.hasCommit(prevDocCommit, context.signal)) {
                  allDocBlobPaths = await localDocsReader.listBlobPaths(
                    prevDocCommit,
                    DOC_SCAN_PREFIXES,
                    context.signal,
                  );
                }
              }

              if (allDocBlobPaths) {
                stages.scanMs = performance.now() - tScanFast0;

                const prMap = new Map<string, PullRequestInfo>(
                  parallelPrMap ?? pullRequestsFromSnapshot(previous),
                );
                const newPrUrls: string[] = [];
                for (const ch of reconstructed.changes) {
                  if (
                    ch.status !== "removed" &&
                    ch.content &&
                    (ch.path.endsWith("/change.json") ||
                      ch.path.endsWith("/topic.json"))
                  ) {
                    try {
                      const raw = JSON.parse(ch.content.toString("utf8")) as Record<
                        string,
                        unknown
                      >;
                      const candidates: string[] = [];
                      if (typeof raw.pr === "string") candidates.push(raw.pr);
                      if (Array.isArray(raw.previousPrs)) {
                        for (const u of raw.previousPrs) {
                          if (typeof u === "string") candidates.push(u);
                        }
                      }
                      if (Array.isArray(raw.prs)) {
                        for (const u of raw.prs) {
                          if (typeof u === "string") candidates.push(u);
                        }
                      }
                      if (
                        raw.submodulePrs &&
                        typeof raw.submodulePrs === "object" &&
                        !Array.isArray(raw.submodulePrs)
                      ) {
                        for (const sub of Object.values(
                          raw.submodulePrs as Record<string, unknown>,
                        )) {
                          if (Array.isArray(sub)) {
                            for (const u of sub) {
                              if (typeof u === "string") candidates.push(u);
                            }
                          } else if (sub && typeof sub === "object") {
                            const sObj = sub as Record<string, unknown>;
                            if (typeof sObj.pr === "string") candidates.push(sObj.pr);
                            if (Array.isArray(sObj.previousPrs)) {
                              for (const u of sObj.previousPrs) {
                                if (typeof u === "string") candidates.push(u);
                              }
                            }
                          }
                        }
                      }
                      for (const u of candidates) {
                        if (!prevPrUrls.has(u) && !newPrUrls.includes(u)) {
                          newPrUrls.push(u);
                        }
                      }
                    } catch {
                      // Malformed JSON handled by Trail diagnostics.
                    }
                  }
                }
                if (newPrUrls.length > 0 && context.resolvePullRequests) {
                  const tPrExtra = performance.now();
                  try {
                    const extraPrs = sanitizePullMap(
                      await context.resolvePullRequests(newPrUrls),
                    );
                    for (const [u, info] of extraPrs) prMap.set(u, info);
                  } catch (err) {
                    if (context.signal.aborted) throw err;
                    if (
                      err instanceof AppError &&
                      ["TOKEN_INVALID", "OPERATION_CANCELLED"].includes(err.code)
                    ) {
                      throw err;
                    }
                  } finally {
                    stages.prMs = (stages.prMs ?? 0) + (performance.now() - tPrExtra);
                  }
                }

                const tIdxFast0 = performance.now();
                const incResult = await applyIncrementalDocChanges({
                  previous,
                  codeDocuments: previousCodeDocs,
                  docBranch: prevDocBranch,
                  nextDocCommit: docCompareRes.commit,
                  changes: reconstructed.changes,
                  limits,
                  specs: previous.specs,
                  specsPath: previous.specsPath,
                  specsChanged: false,
                  trailHistory: new Map(
                    Object.entries(reconstructed.nextHistory.entries),
                  ),
                  pullRequests: prMap,
                  blobsDir,
                  allDocBlobPaths,
                });
                stages.indexMs = performance.now() - tIdxFast0;

                await context.beforePublish();

                const tDiskFast0 = performance.now();
                for (const [sha, buf] of incResult.newBlobs) {
                  const target = join(blobsDir, sha);
                  try {
                    await writeFile(target, buf, { flag: "wx", mode: 0o600 });
                  } catch (e) {
                    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
                  }
                }
                await atomic(
                  join(dir, "trail-history.json"),
                  JSON.stringify(reconstructed.nextHistory),
                );
                const nextSnap: Snapshot = {
                  ...previous,
                  id: randomUUID(),
                  capturedAt: fastNow,
                  checkedAt: fastNow,
                  documentStorage: {
                    ...previous.documentStorage,
                    commit: docCompareRes.commit,
                  },
                  documents: incResult.documents,
                  topics: incResult.topics,
                  changes: incResult.changes,
                  spikes: incResult.spikes,
                  specRelatedTrails: incResult.specRelatedTrails,
                  ...(incResult.prototypes
                    ? { prototypes: incResult.prototypes }
                    : {}),
                  diagnostics: previous.diagnostics.filter(
                    (d) => d.code !== "DOCUMENT_STORAGE",
                  ),
                };
                if (!incResult.prototypes) delete nextSnap.prototypes;
                await this.publishSnapshot(dir, snapshotsDir, nextSnap);
                if (needsAllPaths || cachedPaths) {
                  this.allDocBlobPathsMap().set(key, {
                    commit: docCompareRes.commit,
                    paths: allDocBlobPaths,
                  });
                }
                stages.diskMs = performance.now() - tDiskFast0;
                fast.scheduleBackgroundDocsSync?.(docCompareRes.commit);
                setMeta("compare-fast", reconstructed.changes.length);
                return {
                  snapshot: nextSnap,
                  docStatus: "refreshed",
                  executedByWorkspaceId,
                };
              }
            }
          }
        }
      }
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
      (await hasReadableBlobs(blobsDir, previousCodeDocs));

    // 2. Open and fetch document repo with low-privilege preservation
    const diagnostics: Diagnostic[] = [];
    let docCommit: string | undefined;
    let docRepoKey: string | undefined;
    let docError: string | undefined;
    let docReader: GitReader | undefined;
    let docStatus: DocRefreshStatus = "unavailable";

    const canPreservePreviousDoc = async () =>
      previous !== null &&
      !previous.documentStorage.message &&
      Boolean(previous.documentStorage.commit) &&
      previous.documentStorage.repository === workflow.documentRepo.repository &&
      previous.documentStorage.branch === workflow.documentRepo.branch &&
      previousHistory !== null &&
      previousHistory.repository === workflow.documentRepo.repository &&
      previousHistory.branch === workflow.documentRepo.branch &&
      previousHistory.commit === previous.documentStorage.commit &&
      (await hasReadableBlobs(blobsDir, previousDocDocs));

    if (codeReader.openDocuments) {
      const tDoc0 = performance.now();
      try {
        const opened = await codeReader.openDocuments(
          workflow.documentRepo,
          context.signal,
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
        this.scheduleDocsAutoGc(docReader);
        docStatus = "refreshed";
      } catch (e) {
        if (context.signal.aborted) {
          throw e;
        }
        if (
          e instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
        ) {
          throw e;
        }
        if (await canPreservePreviousDoc()) {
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
    } else if (await canPreservePreviousDoc()) {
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
        (await hasReadableBlobs(blobsDir, previousDocDocs)));

    const now = new Date().toISOString();

    // 3. Fast path when neither repo changed
    if (codeUnchanged && docUnchanged && previous) {
      setMeta("unchanged", 0);
      if (docStatus === "preserved-denied") {
        return { snapshot: previous, docStatus, executedByWorkspaceId };
      }

      const prUrls = new Set<string>();
      for (const c of previous.changes) {
        if (c.state?.pr) prUrls.add(c.state.pr);
        for (const u of c.state?.previousPrs ?? []) prUrls.add(u);
        for (const sub of Object.values(c.state?.submodulePrs ?? {})) {
          prUrls.add(sub.pr);
          for (const u of sub.previousPrs ?? []) prUrls.add(u);
        }
      }
      for (const t of previous.topics) {
        for (const u of t.state?.prs ?? []) prUrls.add(u);
        for (const list of Object.values(t.state?.submodulePrs ?? {})) {
          for (const u of list) prUrls.add(u);
        }
      }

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
      const checked: Snapshot = { ...previous, checkedAt: now };
      await atomic(
        join(snapshotsDir, `${previous.id}.json`),
        JSON.stringify(checked),
      );
      this.rememberSnapshot(checked);
      stages.diskMs = performance.now() - tDisk0;
      return {
        snapshot: checked,
        docStatus: "refreshed",
        executedByWorkspaceId,
      };
    }

    // Also avoid publishing duplicate snapshots when code is unchanged and doc remains identically unavailable.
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
      const checked: Snapshot = { ...previous, checkedAt: now };
      await atomic(
        join(snapshotsDir, `${previous.id}.json`),
        JSON.stringify(checked),
      );
      this.rememberSnapshot(checked);
      stages.diskMs = performance.now() - tDisk0;
      return {
        snapshot: checked,
        docStatus: "unavailable",
        executedByWorkspaceId,
      };
    }

    // 4. Decoupled repo scanning with unified limits budget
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

    // 4b. Check if we can use O(changed files) Git incremental diff-tree for docs repo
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
      (await hasReadableBlobs(blobsDir, previousDocDocs)) &&
      (await docReader!.isAncestor(prevDocCommit!, docCommit!, context.signal));

    if (canTryGitIncremental && previous && docReader && docCommit && prevDocCommit) {
      const diffEntries = await docReader.diffTree(
        prevDocCommit,
        docCommit,
        DOC_SCAN_PREFIXES,
        context.signal,
      );

      // Seed or reuse allDocBlobPaths in storeGlobals
      let cachedPaths = this.allDocBlobPathsMap().get(key);
      let allDocBlobPaths: Set<string>;
      if (cachedPaths && cachedPaths.commit === prevDocCommit) {
        allDocBlobPaths = new Set(cachedPaths.paths);
      } else {
        allDocBlobPaths = await docReader.listBlobPaths(
          prevDocCommit,
          DOC_SCAN_PREFIXES,
          context.signal,
        );
      }

      const needSizeShas: string[] = [];
      for (const entry of diffEntries) {
        if (entry.status === "D") continue;
        if (!["100644", "100755"].includes(entry.mode)) continue;
        needSizeShas.push(entry.sha);
      }
      const sizes = await docReader.readBlobSizes(needSizeShas, context.signal);

      const blobsToRead = new Map<string, number>();
      for (const entry of diffEntries) {
        if (entry.status === "D") continue;
        if (!["100644", "100755"].includes(entry.mode)) continue;
        const kind = classifyDocumentPath("documents", entry.path);
        if (!kind || kind === "html" || kind === "unsupported") continue;
        const size = sizes.get(entry.sha);
        if (size === undefined) continue;
        const maxForKind =
          kind === "markdown"
            ? limits.markdownBytes
            : kind === "json"
              ? limits.jsonBytes
              : limits.imageBytes;
        if (size > maxForKind) continue;
        if (!blobsToRead.has(entry.sha)) blobsToRead.set(entry.sha, size);
      }
      const fetchedBlobs = await readBlobs(docReader, blobsToRead, context.signal);
      stages.scanMs = performance.now() - tScan0;

      const tHist0 = performance.now();
      const nextHistoryCache = await docReader.readTrailHistory(
        docCommit,
        previousHistory,
        {
          repository: workflow.documentRepo.repository,
          branch: workflow.documentRepo.branch,
          signal: context.signal,
        },
      );
      stages.historyMs = performance.now() - tHist0;

      const incChanges: IncrementalDocChange[] = [];
      for (const entry of diffEntries) {
        if (entry.status === "D" || !["100644", "100755"].includes(entry.mode)) {
          incChanges.push({ path: entry.path, status: "removed" });
        } else {
          incChanges.push({
            path: entry.path,
            status: entry.status === "A" ? "added" : "modified",
            sha: entry.sha,
            size: sizes.get(entry.sha) ?? 0,
            content: fetchedBlobs.get(entry.sha),
          });
        }
      }

      // Collect PR URLs (existing + any newly changed state JSONs)
      const prUrlSet = new Set<string>();
      for (const c of previous.changes) {
        if (c.state?.pr) prUrlSet.add(c.state.pr);
        for (const u of c.state?.previousPrs ?? []) prUrlSet.add(u);
        for (const sub of Object.values(c.state?.submodulePrs ?? {})) {
          prUrlSet.add(sub.pr);
          for (const u of sub.previousPrs ?? []) prUrlSet.add(u);
        }
      }
      for (const t of previous.topics) {
        for (const u of t.state?.prs ?? []) prUrlSet.add(u);
        for (const list of Object.values(t.state?.submodulePrs ?? {})) {
          for (const u of list) prUrlSet.add(u);
        }
      }
      for (const ch of incChanges) {
        if (
          ch.status !== "removed" &&
          ch.content &&
          (ch.path.endsWith("/change.json") || ch.path.endsWith("/topic.json"))
        ) {
          try {
            const raw = JSON.parse(ch.content.toString("utf8")) as Record<string, unknown>;
            if (typeof raw.pr === "string") prUrlSet.add(raw.pr);
            if (Array.isArray(raw.previousPrs)) {
              for (const u of raw.previousPrs) if (typeof u === "string") prUrlSet.add(u);
            }
            if (Array.isArray(raw.prs)) {
              for (const u of raw.prs) if (typeof u === "string") prUrlSet.add(u);
            }
            if (raw.submodulePrs && typeof raw.submodulePrs === "object" && !Array.isArray(raw.submodulePrs)) {
              for (const sub of Object.values(raw.submodulePrs as Record<string, unknown>)) {
                if (Array.isArray(sub)) {
                  for (const u of sub) if (typeof u === "string") prUrlSet.add(u);
                } else if (sub && typeof sub === "object") {
                  const sObj = sub as Record<string, unknown>;
                  if (typeof sObj.pr === "string") prUrlSet.add(sObj.pr);
                  if (Array.isArray(sObj.previousPrs)) {
                    for (const u of sObj.previousPrs) if (typeof u === "string") prUrlSet.add(u);
                  }
                }
              }
            }
          } catch {
            // Malformed JSON handled by indexTrails diagnostics.
          }
        }
      }

      const tPr0 = performance.now();
      const pullRequests =
        prUrlSet.size > 0 && context.resolvePullRequests
          ? await resolvePullRequestsIncremental(
              [...prUrlSet],
              previous,
              context.resolvePullRequests,
            )
          : new Map<string, PullRequestInfo>();
      if (prUrlSet.size > 0 && context.resolvePullRequests) {
        stages.prMs = performance.now() - tPr0;
      }

      const tIdx0 = performance.now();
      const incResult = await applyIncrementalDocChanges({
        previous,
        codeDocuments,
        docBranch: workflow.documentRepo.branch,
        nextDocCommit: docCommit,
        changes: incChanges,
        limits,
        specs,
        specsPath: workflow.specsPath,
        specsChanged,
        trailHistory: new Map(Object.entries(nextHistoryCache.entries)),
        pullRequests,
        blobsDir,
        allDocBlobPaths,
      });
      stages.indexMs = performance.now() - tIdx0;

      for (const [sha, buf] of incResult.newBlobs) newBlobs.set(sha, buf);

      await context.beforePublish();

      const tDisk0 = performance.now();
      for (const [sha, buf] of newBlobs) {
        const target = join(blobsDir, sha);
        try {
          await writeFile(target, buf, { flag: "wx", mode: 0o600 });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      }
      await atomic(
        join(dir, "trail-history.json"),
        JSON.stringify(nextHistoryCache),
      );

      const snapshot: Snapshot = {
        id: randomUUID(),
        schemaVersion: 2,
        projectId: project.id,
        projectName: project.name,
        repositoryUrl: project.repositoryUrl,
        integrationBranch: workflow.integrationBranch,
        releaseBranch: workflow.releaseBranch,
        specsPath: workflow.specsPath,
        openfolioUrl: workflow.openfolioUrl,
        codeCommit,
        documentStorage: {
          repository: workflow.documentRepo.repository,
          branch: workflow.documentRepo.branch,
          repositoryKey: docRepoKey,
          commit: docCommit,
        },
        capturedAt: now,
        checkedAt: now,
        scanFingerprint: fp,
        documents: incResult.documents,
        specs,
        topics: incResult.topics,
        changes: incResult.changes,
        spikes: incResult.spikes,
        specRelatedTrails: incResult.specRelatedTrails,
        ...(incResult.prototypes ? { prototypes: incResult.prototypes } : {}),
        diagnostics,
      };
      await this.publishSnapshot(dir, snapshotsDir, snapshot);
      this.allDocBlobPathsMap().set(key, { commit: docCommit, paths: allDocBlobPaths });
      stages.diskMs = performance.now() - tDisk0;
      setMeta("git-incremental", incChanges.length);
      return { snapshot, docStatus, executedByWorkspaceId };
    }

    // 4c. Full scan path (cold start, force-push, docUnchanged with code change, or doc unavailable)
    const allDocuments: DocumentRef[] = [...codeDocuments];
    const parsedLinks = new Map<string, { url: string; line: number }[]>();
    let nextHistoryCache: TrailHistoryCache | null = null;
    let trailHistoryMap = new Map<string, TrailHistoryInfo>();
    let docBlobPaths: Set<string> | null = null;

    if (docUnchanged && previousHistory) {
      accountReusedBudget(previousDocDocs, limits, budget);
      allDocuments.push(...previousDocDocs);
      trailHistoryMap = new Map(Object.entries(previousHistory.entries));
    } else if (docStatus === "refreshed" && docReader && docCommit) {
      const docScan = await docReader.scanTree(
        "documents",
        workflow.documentRepo.branch,
        docCommit,
        DOC_SCAN_PREFIXES,
        limits,
        context.signal,
        budget,
      );
      allDocuments.push(...docScan.documents);
      docBlobPaths = docScan.allBlobPaths;
      for (const [sha, buf] of docScan.blobs) newBlobs.set(sha, buf);
      for (const [sha, links] of docScan.markdownLinks) parsedLinks.set(sha, links);
      diagnostics.push(...docScan.diagnostics);
      stages.scanMs = performance.now() - tScan0;

      const tHist0 = performance.now();
      nextHistoryCache = await docReader.readTrailHistory(
        docCommit,
        previousHistory,
        {
          repository: workflow.documentRepo.repository,
          branch: workflow.documentRepo.branch,
          signal: context.signal,
        },
      );
      stages.historyMs = performance.now() - tHist0;
      trailHistoryMap = new Map(Object.entries(nextHistoryCache.entries));
    }
    if (stages.scanMs === undefined) {
      stages.scanMs = performance.now() - tScan0;
    }

    // 5. Write only newly scanned blobs to disk
    const tDiskPre = performance.now();
    for (const [sha, buf] of newBlobs) {
      const target = join(blobsDir, sha);
      try {
        await writeFile(target, buf, { flag: "wx", mode: 0o600 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    let diskMs = performance.now() - tDiskPre;

    // 6. Hydrate reused doc text blobs from disk for in-memory Trail/Spec linking
    const indexingBlobs = new Map(newBlobs);
    const hydrateJobs: Promise<void>[] = [];
    for (const doc of allDocuments) {
      if (
        doc.source === "documents" &&
        doc.readable &&
        (doc.kind === "markdown" || doc.kind === "json") &&
        !indexingBlobs.has(doc.blob)
      ) {
        hydrateJobs.push(
          readFile(join(blobsDir, doc.blob)).then((buf) => {
            indexingBlobs.set(doc.blob, buf);
          }),
        );
      }
    }
    if (hydrateJobs.length) await Promise.all(hydrateJobs);

    // 7. Resolve registered PR URLs (or reuse previous PR metadata when preserved-denied)
    let pullRequests: Map<string, PullRequestInfo>;
    if (docStatus === "preserved-denied" && previous) {
      pullRequests = pullRequestsFromSnapshot(previous);
    } else {
      const prUrls = collectRegisteredPrUrls(allDocuments, indexingBlobs);
      const tPr0 = performance.now();
      pullRequests =
        prUrls.length > 0 && context.resolvePullRequests
          ? await resolvePullRequestsIncremental(
              prUrls,
              previous,
              context.resolvePullRequests,
            )
          : new Map<string, PullRequestInfo>();
      if (prUrls.length > 0 && context.resolvePullRequests) {
        stages.prMs = performance.now() - tPr0;
      }
    }

    const tIdx0 = performance.now();
    const indexed = indexTrails({
      documents: allDocuments,
      blobs: indexingBlobs,
      specs,
      specsPath: workflow.specsPath,
      trailHistory: trailHistoryMap,
      pullRequests,
      parsedLinks,
    });
    const prototypes: PrototypesIndex | undefined =
      docUnchanged && previous
        ? previous.prototypes
        : docBlobPaths
          ? indexPrototypes({
              documents: allDocuments,
              blobs: indexingBlobs,
              allDocBlobPaths: docBlobPaths,
              changes: indexed.changes,
              spikes: indexed.spikes,
            })
          : undefined;
    stages.indexMs = performance.now() - tIdx0;

    await context.beforePublish();

    const tDiskPost = performance.now();
    if (nextHistoryCache) {
      await atomic(
        join(dir, "trail-history.json"),
        JSON.stringify(nextHistoryCache),
      );
    }

    const documentStorage: DocumentStorageSource =
      docStatus === "preserved-denied" && previous
        ? previous.documentStorage
        : {
            repository: workflow.documentRepo.repository,
            branch: workflow.documentRepo.branch,
            repositoryKey: docRepoKey,
            commit: docCommit,
            ...(docError ? { message: docError } : {}),
          };

    const snapshot: Snapshot = {
      id: randomUUID(),
      schemaVersion: 2,
      projectId: project.id,
      projectName: project.name,
      repositoryUrl: project.repositoryUrl,
      integrationBranch: workflow.integrationBranch,
      releaseBranch: workflow.releaseBranch,
      specsPath: workflow.specsPath,
      openfolioUrl: workflow.openfolioUrl,
      codeCommit,
      documentStorage,
      capturedAt: now,
      checkedAt: now,
      scanFingerprint: fp,
      documents: allDocuments,
      specs,
      topics: indexed.topics,
      changes: indexed.changes,
      spikes: indexed.spikes,
      specRelatedTrails: indexed.specRelatedTrails,
      ...(prototypes ? { prototypes } : {}),
      diagnostics,
    };

    await this.publishSnapshot(dir, snapshotsDir, snapshot);
    if (docBlobPaths && docCommit) {
      this.allDocBlobPathsMap().set(key, { commit: docCommit, paths: docBlobPaths });
    }
    diskMs += performance.now() - tDiskPost;
    stages.diskMs = diskMs;
    setMeta("git-full", allDocuments.length);
    return { snapshot, docStatus, executedByWorkspaceId };
  }

  private async publishSnapshot(
    dir: string,
    snapshotsDir: string,
    snapshot: Snapshot,
  ) {
    await atomic(
      join(snapshotsDir, `${snapshot.id}.json`),
      JSON.stringify(snapshot),
    );
    await atomic(join(dir, "current.json"), JSON.stringify({ id: snapshot.id }));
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
