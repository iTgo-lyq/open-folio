import "server-only";
import { readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  Diagnostic,
  DocumentRef,
  DocumentStorageSource,
  Limits,
  ProjectConfig,
  PrototypesIndex,
  PullRequestInfo,
  Snapshot,
  SpecRef,
  WorkflowConfig,
} from "../lib/model.ts";
import { AppError } from "./errors.ts";
import {
  classifyDocumentPath,
  hasBareCommit,
  hash,
  listBareBlobPaths,
  type GitReader,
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
import type { SyncMode, SyncStageTimings } from "./sync-log.ts";
import {
  collectRegisteredPrUrls,
  collectSnapshotPrUrls,
  extractPrUrlsFromStateJson,
  indexTrails,
} from "./trails.ts";
import type {
  DocRefreshStatus,
  FastCompareHooks,
  RefreshContext,
  RefreshOutcome,
} from "./store.ts";

export const DOC_SCAN_PREFIXES = [
  "topics",
  "changes",
  "spikes",
  "archive",
  "prototypes.json",
];

export type EtagCacheEntry = {
  commit: string;
  etag: string;
};

export async function atomicWrite(path: string, data: string | Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function writeNewBlobs(
  blobsDir: string,
  blobs: ReadonlyMap<string, Buffer>,
): Promise<void> {
  for (const [sha, buf] of blobs) {
    const target = join(blobsDir, sha);
    try {
      await writeFile(target, buf, { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export function isBlobCachedDoc(doc: DocumentRef): boolean {
  return (
    doc.readable &&
    (doc.kind === "markdown" || doc.kind === "json" || doc.kind === "image")
  );
}

export async function loadPresentBlobs(blobsDir: string): Promise<Set<string>> {
  try {
    return new Set(await readdir(blobsDir));
  } catch {
    return new Set();
  }
}

export function hasReadableBlobsInSet(
  presentBlobs: ReadonlySet<string>,
  docs: readonly DocumentRef[],
): boolean {
  for (const doc of docs) {
    if (isBlobCachedDoc(doc) && !presentBlobs.has(doc.blob)) {
      return false;
    }
  }
  return true;
}

export function accountReusedBudget(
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

export function sanitizePullMap(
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

export function pullRequestsFromSnapshot(
  snapshot: Snapshot,
): Map<string, PullRequestInfo> {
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

export async function resolvePullRequestsIncremental(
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

export function applyPrMapToSnapshot(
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

function collectPrUrlsFromChanges(
  changes: readonly IncrementalDocChange[],
  out: Set<string>,
): void {
  for (const ch of changes) {
    if (
      ch.status === "removed" ||
      !ch.content ||
      (!ch.path.endsWith("/change.json") && !ch.path.endsWith("/topic.json"))
    ) {
      continue;
    }
    try {
      extractPrUrlsFromStateJson(JSON.parse(ch.content.toString("utf8")), out);
    } catch {
      // Malformed JSON handled by Trail diagnostics.
    }
  }
}

export function trailKeysWithChangedHistory(
  previous: Snapshot,
  previousHistory: TrailHistoryCache,
  nextHistory: TrailHistoryCache,
): Set<string> {
  const changedBuckets = new Set<string>();
  for (const [bucket, nextInfo] of Object.entries(nextHistory.entries)) {
    const prevInfo = previousHistory.entries[bucket];
    if (!prevInfo || JSON.stringify(prevInfo) !== JSON.stringify(nextInfo)) {
      changedBuckets.add(bucket);
    }
  }
  const keys = new Set<string>();
  if (changedBuckets.size === 0) return keys;
  for (const t of previous.topics) {
    if (changedBuckets.has(`topics/${t.id}`)) keys.add(t.key);
  }
  for (const c of previous.changes) {
    if (changedBuckets.has(`changes/${c.id}`)) keys.add(c.key);
  }
  for (const s of previous.spikes) {
    if (changedBuckets.has(`spikes/${s.id}`)) keys.add(s.key);
  }
  return keys;
}

export interface RefreshStoreCallbacks {
  publishSnapshot: (snapshot: Snapshot) => Promise<void>;
  touchCheckedAt: (snapshot: Snapshot, checkedAt: string) => Promise<Snapshot>;
  etagCacheMap: () => Map<string, EtagCacheEntry>;
  allDocBlobPathsMap: () => Map<string, { commit: string; paths: Set<string> }>;
}

export type CompareFastResult =
  | { handled: true; outcome: RefreshOutcome }
  | { handled: false; codeVerified: boolean; forceDocAuthOnFallback: boolean };

export async function tryCompareFastRefresh(args: {
  storeKey: string;
  dir: string;
  blobsDir: string;
  project: ProjectConfig;
  limits: Limits;
  context: RefreshContext;
  fast: FastCompareHooks;
  previous: Snapshot;
  previousHistory: TrailHistoryCache;
  previousCodeDocs: DocumentRef[];
  previousDocDocs: DocumentRef[];
  stages: SyncStageTimings;
  setMeta: (mode: SyncMode, changedFiles?: number) => void;
  callbacks: RefreshStoreCallbacks;
}): Promise<CompareFastResult> {
  const {
    storeKey,
    dir,
    blobsDir,
    project,
    limits,
    context,
    fast,
    previous,
    previousHistory,
    previousCodeDocs,
    previousDocDocs,
    stages,
    setMeta,
    callbacks,
  } = args;

  const executedByWorkspaceId = context.workspaceId;
  const prevDocCommit = previous.documentStorage.commit!;
  const prevDocBranch = previous.documentStorage.branch;
  const codeEtagKey = `${storeKey}:code:${project.integrationBranch}`;
  const docEtagKey = `${storeKey}:doc:${prevDocBranch}`;
  const cachedCodeEtag = callbacks.etagCacheMap().get(codeEtagKey);
  const cachedDocEtag = callbacks.etagCacheMap().get(docEtagKey);
  const prevCodeEtag =
    cachedCodeEtag?.commit === previous.codeCommit
      ? cachedCodeEtag.etag
      : undefined;
  const prevDocEtag =
    cachedDocEtag?.commit === prevDocCommit ? cachedDocEtag.etag : undefined;

  const prevPrUrls = collectSnapshotPrUrls(previous);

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

  const forceDocAuthOnFallback =
    docCompareDenied ||
    (docCompareRes?.status === "fallback" && docCompareRes.reason === "not-found");

  if (!codeHeadRes) {
    return { handled: false, codeVerified: false, forceDocAuthOnFallback };
  }

  const nextCodeCommit =
    codeHeadRes.status === "not-modified"
      ? previous.codeCommit
      : codeHeadRes.commit;
  if (codeHeadRes.etag) {
    callbacks.etagCacheMap().set(codeEtagKey, {
      commit: nextCodeCommit,
      etag: codeHeadRes.etag,
    });
  } else if (codeHeadRes.status === "ok") {
    callbacks.etagCacheMap().delete(codeEtagKey);
  }
  fast.onCodeVerified?.();

  const codeIsUnchanged =
    codeHeadRes.status === "not-modified" ||
    codeHeadRes.commit === previous.codeCommit;
  if (!codeIsUnchanged) {
    return { handled: false, codeVerified: true, forceDocAuthOnFallback };
  }

  const fastNow = new Date().toISOString();
  if (docCompareDenied) {
    setMeta("unchanged", 0);
    return {
      handled: true,
      outcome: {
        snapshot: previous,
        docStatus: "preserved-denied",
        executedByWorkspaceId,
      },
    };
  }

  if (docCompareRes?.status === "identical") {
    if (docCompareRes.etag) {
      callbacks.etagCacheMap().set(docEtagKey, {
        commit: prevDocCommit,
        etag: docCompareRes.etag,
      });
    } else {
      callbacks.etagCacheMap().delete(docEtagKey);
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
        await callbacks.publishSnapshot(nextSnap);
        stages.diskMs = performance.now() - tDisk0;
        return {
          handled: true,
          outcome: {
            snapshot: nextSnap,
            docStatus: "refreshed",
            executedByWorkspaceId,
          },
        };
      }
    }
    const tDisk0 = performance.now();
    const checked = await callbacks.touchCheckedAt(previous, fastNow);
    stages.diskMs = performance.now() - tDisk0;
    return {
      handled: true,
      outcome: {
        snapshot: checked,
        docStatus: "refreshed",
        executedByWorkspaceId,
      },
    };
  }

  if (docCompareRes?.status !== "ahead") {
    return { handled: false, codeVerified: true, forceDocAuthOnFallback };
  }

  fast.onDocVerified?.();
  const tScanFast0 = performance.now();
  const reconstructed = await reconstructCompareDocUpdate({
    previous,
    previousHistory,
    blobsDir,
    compare: docCompareRes,
  });
  if (!reconstructed) {
    return { handled: false, codeVerified: true, forceDocAuthOnFallback };
  }

  const needsAllPaths =
    Boolean(previous.prototypes) ||
    reconstructed.changes.some((c) => c.path === "prototypes.json");
  let allDocBlobPaths: Set<string> | null = null;
  const cachedPaths = callbacks.allDocBlobPathsMap().get(storeKey);
  if (cachedPaths && cachedPaths.commit === prevDocCommit) {
    allDocBlobPaths = new Set(cachedPaths.paths);
  } else if (!needsAllPaths) {
    allDocBlobPaths = new Set(previousDocDocs.map((d) => d.path));
  } else {
    const docsGitDir = join(dir, "docs.git");
    if (await hasBareCommit(docsGitDir, prevDocCommit, context.signal)) {
      try {
        allDocBlobPaths = await listBareBlobPaths(
          docsGitDir,
          prevDocCommit,
          DOC_SCAN_PREFIXES,
          context.signal,
        );
      } catch (err) {
        if (context.signal.aborted) throw err;
        // Fail closed to Git path rather than poisoning allDocBlobPaths with an empty set.
        allDocBlobPaths = null;
      }
    }
  }

  if (!allDocBlobPaths) {
    return { handled: false, codeVerified: true, forceDocAuthOnFallback };
  }

  stages.scanMs = performance.now() - tScanFast0;

  const prMap = new Map<string, PullRequestInfo>(
    parallelPrMap ?? pullRequestsFromSnapshot(previous),
  );
  const changedPrUrls = new Set<string>();
  collectPrUrlsFromChanges(reconstructed.changes, changedPrUrls);
  const newPrUrls = [...changedPrUrls].filter((u) => !prevPrUrls.has(u));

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
    trailHistory: new Map(Object.entries(reconstructed.nextHistory.entries)),
    pullRequests: prMap,
    blobsDir,
    allDocBlobPaths,
  });
  stages.indexMs = performance.now() - tIdxFast0;

  await context.beforePublish();

  const tDiskFast0 = performance.now();
  await writeNewBlobs(blobsDir, incResult.newBlobs);
  await atomicWrite(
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
    ...(incResult.prototypes ? { prototypes: incResult.prototypes } : {}),
    diagnostics: previous.diagnostics.filter(
      (d) => d.code !== "DOCUMENT_STORAGE",
    ),
  };
  if (!incResult.prototypes) delete nextSnap.prototypes;
  await callbacks.publishSnapshot(nextSnap);
  if (needsAllPaths || cachedPaths) {
    callbacks.allDocBlobPathsMap().set(storeKey, {
      commit: docCompareRes.commit,
      paths: allDocBlobPaths,
    });
  }
  stages.diskMs = performance.now() - tDiskFast0;
  fast.scheduleBackgroundDocsSync?.(docCompareRes.commit);
  setMeta("compare-fast", reconstructed.changes.length);
  return {
    handled: true,
    outcome: {
      snapshot: nextSnap,
      docStatus: "refreshed",
      executedByWorkspaceId,
    },
  };
}

export async function runGitIncrementalRefresh(args: {
  storeKey: string;
  dir: string;
  blobsDir: string;
  project: ProjectConfig;
  workflow: WorkflowConfig;
  limits: Limits;
  fp: string;
  now: string;
  codeCommit: string;
  codeDocuments: DocumentRef[];
  specs: SpecRef[];
  specsChanged: boolean;
  docReader: GitReader;
  docCommit: string;
  docRepoKey?: string;
  docStatus: DocRefreshStatus;
  previous: Snapshot;
  previousHistory: TrailHistoryCache;
  prevDocCommit: string;
  newBlobs: Map<string, Buffer>;
  diagnostics: Diagnostic[];
  context: RefreshContext;
  tScan0: number;
  stages: SyncStageTimings;
  setMeta: (mode: SyncMode, changedFiles?: number) => void;
  callbacks: RefreshStoreCallbacks;
}): Promise<RefreshOutcome> {
  const {
    storeKey,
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
  } = args;

  const diffEntries = await docReader.diffTree(
    prevDocCommit,
    docCommit,
    DOC_SCAN_PREFIXES,
    context.signal,
  );

  const cachedPaths = callbacks.allDocBlobPathsMap().get(storeKey);
  const allDocBlobPaths =
    cachedPaths && cachedPaths.commit === prevDocCommit
      ? new Set(cachedPaths.paths)
      : await docReader.listBlobPaths(
          prevDocCommit,
          DOC_SCAN_PREFIXES,
          context.signal,
        );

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

  const prUrlSet = collectSnapshotPrUrls(previous);
  collectPrUrlsFromChanges(incChanges, prUrlSet);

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

  const extraTouchedTrailKeys = trailKeysWithChangedHistory(
    previous,
    previousHistory,
    nextHistoryCache,
  );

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
    extraTouchedTrailKeys,
  });
  stages.indexMs = performance.now() - tIdx0;

  for (const [sha, buf] of incResult.newBlobs) newBlobs.set(sha, buf);

  await context.beforePublish();

  const tDisk0 = performance.now();
  await writeNewBlobs(blobsDir, newBlobs);
  await atomicWrite(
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
  await callbacks.publishSnapshot(snapshot);
  callbacks.allDocBlobPathsMap().set(storeKey, {
    commit: docCommit,
    paths: allDocBlobPaths,
  });
  stages.diskMs = performance.now() - tDisk0;
  setMeta("git-incremental", incChanges.length);
  return {
    snapshot,
    docStatus,
    executedByWorkspaceId: context.workspaceId,
  };
}

export async function runGitFullRefresh(args: {
  storeKey: string;
  dir: string;
  blobsDir: string;
  project: ProjectConfig;
  workflow: WorkflowConfig;
  limits: Limits;
  fp: string;
  now: string;
  codeCommit: string;
  codeDocuments: DocumentRef[];
  specs: SpecRef[];
  docReader?: GitReader;
  docCommit?: string;
  docRepoKey?: string;
  docError?: string;
  docStatus: DocRefreshStatus;
  docUnchanged: boolean;
  previous: Snapshot | null;
  previousHistory: TrailHistoryCache | null;
  previousDocDocs: DocumentRef[];
  budget: { count: number; totalBytes: number; seenBlobs: Set<string> };
  newBlobs: Map<string, Buffer>;
  diagnostics: Diagnostic[];
  context: RefreshContext;
  tScan0: number;
  stages: SyncStageTimings;
  setMeta: (mode: SyncMode, changedFiles?: number) => void;
  callbacks: RefreshStoreCallbacks;
}): Promise<RefreshOutcome> {
  const {
    storeKey,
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
  } = args;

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
    for (const [sha, links] of docScan.markdownLinks) {
      parsedLinks.set(sha, links);
    }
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

  const tDiskPre = performance.now();
  await writeNewBlobs(blobsDir, newBlobs);
  let diskMs = performance.now() - tDiskPre;

  // Hydrate reused doc text blobs from disk for in-memory Trail/Spec linking.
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
    await atomicWrite(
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

  await callbacks.publishSnapshot(snapshot);
  if (docBlobPaths && docCommit) {
    callbacks.allDocBlobPathsMap().set(storeKey, {
      commit: docCommit,
      paths: docBlobPaths,
    });
  }
  diskMs += performance.now() - tDiskPost;
  stages.diskMs = diskMs;
  setMeta("git-full", allDocuments.length);
  return {
    snapshot,
    docStatus,
    executedByWorkspaceId: context.workspaceId,
  };
}
