import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseTrailDocPath,
  trailKey,
  type ChangeRecord,
  type DocumentRef,
  type Limits,
  type PrototypesIndex,
  type PullRequestInfo,
  type Snapshot,
  type SpecRef,
  type SpikeRecord,
  type TopicRecord,
  type TrailAuthor,
} from "../lib/model.ts";
import { AppError } from "./errors.ts";
import {
  authorKeyOf,
  buildDocumentRefFromBlob,
  classifyDocumentPath,
  parseGitAuthor,
  safeRelativePath,
  sortCollaborators,
  trailBucketFromDocPath,
  type TrailHistoryCache,
  type TrailHistoryInfo,
} from "./git.ts";
import type { BranchCompareResult } from "./providers/types.ts";
import type { SnapshotDeltaPayload } from "../lib/snapshot-delta.ts";
import { indexPrototypes } from "./prototypes.ts";
import {
  buildSpecRelatedTrails,
  buildTrailRecordFromBucket,
  type RawTrailBucket,
} from "./trails.ts";

export interface IncrementalDocChange {
  path: string;
  status: "added" | "modified" | "removed";
  sha?: string;
  size?: number;
  content?: Buffer;
}

export function gitBlobSha1(buf: Buffer): string {
  return createHash("sha1")
    .update(`blob ${buf.length}\0`)
    .update(buf)
    .digest("hex");
}

/**
 * Reconstructs file bytes from a GitHub Compare API unified diff `patch` + previous bytes.
 * Returns `null` if the patch cannot be unambiguously reconstructed (caller falls back to Git).
 */
export function applyUnifiedPatch(
  oldBuf: Buffer | null,
  patch: string | undefined,
  status: string,
): Buffer | null {
  if (status === "removed") return null;
  if (status === "renamed" && !patch) return oldBuf;
  if (!patch) return null;

  const lines = patch.split("\n");
  if (status === "added") {
    if (!lines[0]?.startsWith("@@ -0,0 ")) return null;
    const out: string[] = [];
    let noTrailingNewline = false;
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (l === "\\ No newline at end of file") {
        noTrailingNewline = true;
      } else if (l.startsWith("+")) {
        out.push(l.slice(1));
      } else {
        return null;
      }
    }
    const text = out.join("\n") + (noTrailingNewline ? "" : "\n");
    return Buffer.from(text, "utf8");
  }

  if (oldBuf === null) return null;
  const oldText = oldBuf.toString("utf8");
  const oldHadTrailingNl = oldText.endsWith("\n");
  const oldLines = oldHadTrailingNl
    ? oldText.slice(0, -1).split("\n")
    : oldText.length
      ? oldText.split("\n")
      : [];

  const result: string[] = [];
  let oldIdx = 0;
  let newNoTrailingNl = !oldHadTrailingNl;
  let i = 0;
  while (i < lines.length) {
    const header = lines[i]!;
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (!m) return null;
    const oldStart = Number(m[1]) - 1;
    while (oldIdx < oldStart) {
      if (oldIdx >= oldLines.length) return null;
      result.push(oldLines[oldIdx++]!);
    }
    i++;
    let lastOp = "";
    while (i < lines.length && !lines[i]!.startsWith("@@ ")) {
      const l = lines[i]!;
      if (l === "\\ No newline at end of file") {
        if (lastOp === "+" || lastOp === " ") newNoTrailingNl = true;
        else if (lastOp === "-") newNoTrailingNl = false;
      } else if (l.startsWith(" ")) {
        if (oldLines[oldIdx] !== l.slice(1)) return null;
        result.push(oldLines[oldIdx++]!);
        lastOp = " ";
      } else if (l.startsWith("-")) {
        if (oldLines[oldIdx] !== l.slice(1)) return null;
        oldIdx++;
        lastOp = "-";
      } else if (l.startsWith("+")) {
        result.push(l.slice(1));
        lastOp = "+";
      } else {
        return null;
      }
      i++;
    }
  }
  while (oldIdx < oldLines.length) {
    result.push(oldLines[oldIdx++]!);
  }
  const finalText =
    result.length === 0 ? "" : result.join("\n") + (newNoTrailingNl ? "" : "\n");
  return Buffer.from(finalText, "utf8");
}

/**
 * Reconstructs `IncrementalDocChange[]` and next `TrailHistoryCache` from a single non-merge
 * GitHub Compare response, verifying every added/modified/renamed file's Git blob SHA-1.
 * Returns `null` if any guard fails (truncated, multi-commit, merge, binary/large without patch,
 * previously unreadable file, or SHA-1 mismatch) so caller falls back cleanly to Git incremental scan.
 */
export async function reconstructCompareDocUpdate(input: {
  previous: Snapshot;
  previousHistory: TrailHistoryCache;
  blobsDir: string;
  compare: Extract<BranchCompareResult, { status: "ahead" }>;
}): Promise<{
  changes: IncrementalDocChange[];
  nextHistory: TrailHistoryCache;
} | null> {
  const { previous, previousHistory, blobsDir, compare } = input;
  // Strict single non-merge commit guard so `trailHistory` per-bucket attribution is 100% exact.
  if (
    compare.truncated ||
    compare.commits.length !== 1 ||
    compare.commits[0]!.isMerge
  ) {
    return null;
  }

  const prevDocByPath = new Map<string, DocumentRef>();
  for (const d of previous.documents) {
    if (d.source === "documents") prevDocByPath.set(d.path, d);
  }

  const changes: IncrementalDocChange[] = [];
  const touchedHistoryBuckets = new Set<string>();

  for (const f of compare.files) {
    if (!safeRelativePath(f.filename)) return null;
    if (f.previousFilename && !safeRelativePath(f.previousFilename)) return null;

    const bucketNew = trailBucketFromDocPath(f.filename);
    if (bucketNew) touchedHistoryBuckets.add(bucketNew);
    if (f.previousFilename) {
      const bucketOld = trailBucketFromDocPath(f.previousFilename);
      if (bucketOld) touchedHistoryBuckets.add(bucketOld);
    }

    if (f.status === "removed") {
      changes.push({ path: f.filename, status: "removed" });
      continue;
    }

    if (f.status === "renamed" && f.previousFilename) {
      changes.push({ path: f.previousFilename, status: "removed" });
    }

    const kind = classifyDocumentPath("documents", f.filename);
    if (!kind) {
      // Untracked path (e.g., nested HTML/JS asset for prototypes):
      // still record path existence so `allDocBlobPaths` stays accurate.
      changes.push({
        path: f.filename,
        status: f.status === "modified" ? "modified" : "added",
        sha: f.sha,
        size: 0,
      });
      continue;
    }

    // Tracked document (including html/image/unsupported): MUST reconstruct exact bytes & match SHA-1
    // so byte size limits and content are cryptographically verified (never fabricate sizes).
    let oldBuf: Buffer | null = null;
    if (f.status !== "added") {
      const oldPath = f.status === "renamed" ? (f.previousFilename ?? f.filename) : f.filename;
      const oldDoc = prevDocByPath.get(oldPath);
      if (!oldDoc) return null;
      if (!oldDoc.readable || oldDoc.kind === "html" || oldDoc.kind === "unsupported") {
        // Previous version was not cached in blobsDir -> fall back to Git
        return null;
      }
      if (f.status === "renamed" && !f.patch) {
        if (oldDoc.blob !== f.sha) return null;
      }
      try {
        oldBuf = await readFile(join(blobsDir, oldDoc.blob));
      } catch {
        return null;
      }
    }

    const reconstructed = applyUnifiedPatch(oldBuf, f.patch, f.status);
    if (!reconstructed) return null;
    if (gitBlobSha1(reconstructed) !== f.sha) return null;

    changes.push({
      path: f.filename,
      status: f.status === "modified" ? "modified" : "added",
      sha: f.sha,
      size: reconstructed.length,
      content: reconstructed,
    });
  }

  // Merge single non-merge commit author into `trailHistory` matching `git.ts` recency ordering.
  const commitInfo = compare.commits[0]!;
  const author = parseGitAuthor(commitInfo.authorName, commitInfo.authorEmail);
  const authorKey = authorKeyOf(author);
  const nextEntries: Record<string, TrailHistoryInfo> = {};
  for (const [b, info] of Object.entries(previousHistory.entries)) {
    nextEntries[b] = {
      createdAt: info.createdAt,
      creator: info.creator,
      collaborators: [...info.collaborators],
    };
  }
  for (const bucket of touchedHistoryBuckets) {
    const existing = nextEntries[bucket];
    if (existing) {
      const merged = new Map<string, TrailAuthor>();
      merged.set(authorKey, author);
      for (const prevAuthor of existing.collaborators) {
        const k = authorKeyOf(prevAuthor);
        if (!merged.has(k)) merged.set(k, prevAuthor);
      }
      nextEntries[bucket] = {
        createdAt: existing.createdAt,
        creator: existing.creator,
        collaborators: sortCollaborators(merged.values(), existing.creator),
      };
    } else {
      nextEntries[bucket] = {
        createdAt: commitInfo.authorDate.trim() || undefined,
        creator: author,
        collaborators: [author],
      };
    }
  }

  return {
    changes,
    nextHistory: {
      schemaVersion: 1,
      repository: previousHistory.repository,
      branch: previousHistory.branch,
      commit: compare.commit,
      entries: nextEntries,
    },
  };
}

function isBlobCachedDoc(doc: DocumentRef): boolean {
  return (
    doc.readable &&
    (doc.kind === "markdown" || doc.kind === "json" || doc.kind === "image")
  );
}

/**
 * Applies O(changed files) incremental document updates onto `previous` snapshot's doc entries,
 * enforcing unified `limits`, aligning `commit` across surviving document refs (so frontend
 * relative image & internal link `d.commit === document.commit` assertions hold), and rebuilding
 * only touched Trail buckets (or all Trail specRefs when `specsChanged` is true).
 */
export async function applyIncrementalDocChanges(input: {
  previous: Snapshot;
  codeDocuments: DocumentRef[];
  docBranch: string;
  nextDocCommit: string;
  changes: readonly IncrementalDocChange[];
  limits: Limits;
  specs: SpecRef[];
  specsPath: string;
  specsChanged: boolean;
  trailHistory: ReadonlyMap<string, TrailHistoryInfo>;
  pullRequests: ReadonlyMap<string, PullRequestInfo>;
  blobsDir: string;
  allDocBlobPaths: Set<string>;
  extraTouchedTrailKeys?: ReadonlySet<string>;
}): Promise<{
  documents: DocumentRef[];
  newBlobs: Map<string, Buffer>;
  topics: TopicRecord[];
  changes: ChangeRecord[];
  spikes: SpikeRecord[];
  specRelatedTrails: Record<string, string[]>;
  prototypes: PrototypesIndex | undefined;
}> {
  const {
    previous,
    codeDocuments,
    docBranch,
    nextDocCommit,
    changes,
    limits,
    specs,
    specsPath,
    specsChanged,
    trailHistory,
    pullRequests,
    blobsDir,
    allDocBlobPaths,
    extraTouchedTrailKeys,
  } = input;

  const docByPath = new Map<string, DocumentRef>();
  for (const d of previous.documents) {
    if (d.source === "documents") {
      // Stamp nextDocCommit on surviving document refs so relative links & images match commit.
      docByPath.set(d.path, d.commit === nextDocCommit ? d : { ...d, commit: nextDocCommit });
    }
  }

  const newBlobs = new Map<string, Buffer>();
  const parsedLinks = new Map<string, { url: string; line: number }[]>();
  const touchedTrailKeys = new Set<string>(extraTouchedTrailKeys);

  for (const ch of changes) {
    const parsedTrail = parseTrailDocPath(ch.path);
    if (parsedTrail) {
      touchedTrailKeys.add(
        trailKey(parsedTrail.kind, parsedTrail.archived, parsedTrail.dirName),
      );
    }

    if (ch.status === "removed") {
      docByPath.delete(ch.path);
      allDocBlobPaths.delete(ch.path);
      continue;
    }

    allDocBlobPaths.add(ch.path);
    const kind = classifyDocumentPath("documents", ch.path);
    if (!kind) {
      docByPath.delete(ch.path);
      continue;
    }

    const sha = ch.sha!;
    const size = ch.size ?? ch.content?.length ?? 0;
    const built = buildDocumentRefFromBlob({
      source: "documents",
      branch: docBranch,
      commit: nextDocCommit,
      path: ch.path,
      sha,
      size,
      kind,
      limits,
      content: ch.content,
    });
    docByPath.set(ch.path, built.document);
    if (built.links) parsedLinks.set(sha, built.links);
    if (ch.content && isBlobCachedDoc(built.document)) {
      newBlobs.set(sha, ch.content);
    }
  }

  const docDocuments = [...docByPath.values()];
  const allDocuments = [...codeDocuments, ...docDocuments];

  // Enforce unified document count & deduplicated blob totalBytes budget identically to scanTree.
  if (allDocuments.length > limits.documents) {
    throw new AppError("LIMIT_EXCEEDED", "仓库文档数量超过读取上限。", 422);
  }
  const seenBlobs = new Set<string>();
  let totalBytes = 0;
  for (const doc of allDocuments) {
    if (isBlobCachedDoc(doc) && !seenBlobs.has(doc.blob)) {
      totalBytes += doc.bytes;
      if (totalBytes > limits.totalBytes) {
        throw new AppError("LIMIT_EXCEEDED", "仓库文档总体积超过读取上限。", 422);
      }
      seenBlobs.add(doc.blob);
    }
  }

  // If specs list changed or any Trail's PR status could differ, mark affected trails for rebuild.
  // Also mark any trail whose history entry changed (e.g., author list updated) or PR changed.
  const prevTopicsMap = new Map(previous.topics.map((t) => [t.key, t]));
  const prevChangesMap = new Map(previous.changes.map((c) => [c.key, c]));
  const prevSpikesMap = new Map(previous.spikes.map((s) => [s.key, s]));

  if (specsChanged) {
    for (const k of prevTopicsMap.keys()) touchedTrailKeys.add(k);
    for (const k of prevChangesMap.keys()) touchedTrailKeys.add(k);
    for (const k of prevSpikesMap.keys()) touchedTrailKeys.add(k);
  }

function samePrInfo(a: PullRequestInfo | undefined, b: PullRequestInfo | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.url === b.url &&
    a.state === b.state &&
    a.title === b.title &&
    a.updatedAt === b.updatedAt &&
    a.mergedAt === b.mergedAt &&
    a.additions === b.additions &&
    a.deletions === b.deletions &&
    a.changedFiles === b.changedFiles &&
    a.error === b.error &&
    a.embedUrl === b.embedUrl
  );
}

  // Also refresh any trail whose registered PR metadata actually changed compared to `previous`.
  for (const t of previous.topics) {
    const statePrs = t.state?.prs ?? [];
    let prDiff = false;
    for (let i = 0; i < statePrs.length; i++) {
      const nextPr = pullRequests.get(statePrs[i]!);
      if (nextPr && !samePrInfo(t.prs[i], nextPr)) {
        prDiff = true;
        break;
      }
    }
    if (!prDiff && t.state?.submodulePrs) {
      for (const [subPath, urls] of Object.entries(t.state.submodulePrs)) {
        const prevList = t.submodulePrs?.[subPath] ?? [];
        for (let i = 0; i < urls.length; i++) {
          const nextPr = pullRequests.get(urls[i]!);
          if (nextPr && !samePrInfo(prevList[i], nextPr)) {
            prDiff = true;
            break;
          }
        }
        if (prDiff) break;
      }
    }
    if (prDiff) touchedTrailKeys.add(t.key);
  }
  for (const c of previous.changes) {
    let prDiff = false;
    if (c.state?.pr) {
      const nextPr = pullRequests.get(c.state.pr);
      if (nextPr && !samePrInfo(c.pr, nextPr)) prDiff = true;
    }
    if (!prDiff && c.state?.previousPrs) {
      for (let i = 0; i < c.state.previousPrs.length; i++) {
        const nextPr = pullRequests.get(c.state.previousPrs[i]!);
        if (nextPr && !samePrInfo(c.previousPrs[i], nextPr)) {
          prDiff = true;
          break;
        }
      }
    }
    if (!prDiff && c.state?.submodulePrs) {
      for (const [subPath, entry] of Object.entries(c.state.submodulePrs)) {
        const prevSub = c.submodulePrs?.[subPath];
        const nextMain = pullRequests.get(entry.pr);
        if (nextMain && !samePrInfo(prevSub?.pr, nextMain)) {
          prDiff = true;
          break;
        }
        for (let i = 0; i < (entry.previousPrs ?? []).length; i++) {
          const nextPrev = pullRequests.get(entry.previousPrs![i]!);
          if (nextPrev && !samePrInfo(prevSub?.previousPrs[i], nextPrev)) {
            prDiff = true;
            break;
          }
        }
        if (prDiff) break;
      }
    }
    if (prDiff) touchedTrailKeys.add(c.key);
  }

  // Group docs ONLY for touched trail buckets, and hydrate only their needed text blobs.
  const buckets = new Map<string, RawTrailBucket>();
  for (const doc of docDocuments) {
    const parsed = parseTrailDocPath(doc.path);
    if (!parsed) continue;
    const key = trailKey(parsed.kind, parsed.archived, parsed.dirName);
    if (!touchedTrailKeys.has(key)) continue;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        kind: parsed.kind,
        archived: parsed.archived,
        dirName: parsed.dirName,
        id: parsed.id,
        archiveDate: parsed.archiveDate,
        relDir: parsed.relDir,
        docs: [],
      };
      buckets.set(key, bucket);
    }
    bucket.docs.push(doc);
  }

  const indexingBlobs = new Map<string, Buffer>(newBlobs);
  const hydratePromises: Promise<void>[] = [];
  const hydrateSeen = new Set<string>();
  const ensureBlob = (sha: string) => {
    if (indexingBlobs.has(sha) || hydrateSeen.has(sha)) return;
    hydrateSeen.add(sha);
    hydratePromises.push(
      readFile(join(blobsDir, sha)).then((buf) => {
        indexingBlobs.set(sha, buf);
      }),
    );
  };

  for (const bucket of buckets.values()) {
    for (const doc of bucket.docs) {
      if (doc.readable && (doc.kind === "markdown" || doc.kind === "json")) {
        ensureBlob(doc.blob);
      }
    }
  }
  const protoDoc = docByPath.get("prototypes.json");
  if (protoDoc?.readable) {
    ensureBlob(protoDoc.blob);
  }
  if (hydratePromises.length) {
    await Promise.all(hydratePromises);
  }

  const specPathMap = new Map(specs.map((s) => [s.path, s.id]));
  for (const key of touchedTrailKeys) {
    const bucket = buckets.get(key);
    if (!bucket) {
      prevTopicsMap.delete(key);
      prevChangesMap.delete(key);
      prevSpikesMap.delete(key);
      continue;
    }
    const record = buildTrailRecordFromBucket({
      key,
      bucket,
      blobs: indexingBlobs,
      specsPath,
      specPathMap,
      trailHistory,
      pullRequests,
      parsedLinks,
    });
    if (record.kind === "topic") prevTopicsMap.set(key, record);
    else if (record.kind === "change") prevChangesMap.set(key, record);
    else prevSpikesMap.set(key, record);
  }

  const topics = [...prevTopicsMap.values()];
  const changesList = [...prevChangesMap.values()];
  const spikes = [...prevSpikesMap.values()];
  const specRelatedTrails = buildSpecRelatedTrails(topics, changesList, spikes);

  const prototypes = protoDoc
    ? indexPrototypes({
        documents: allDocuments,
        blobs: indexingBlobs,
        allDocBlobPaths,
        changes: changesList,
        spikes,
      })
    : undefined;

  return {
    documents: allDocuments,
    newBlobs,
    topics,
    changes: changesList,
    spikes,
    specRelatedTrails,
    prototypes,
  };
}

const DEFAULT_MAX_INLINE_DOC_BYTES = 512 * 1024;

function docEqualIgnoringDocCommit(a: DocumentRef, b: DocumentRef): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.source !== b.source ||
    a.branch !== b.branch ||
    a.path !== b.path ||
    a.blob !== b.blob ||
    a.bytes !== b.bytes ||
    a.kind !== b.kind ||
    a.mime !== b.mime ||
    a.title !== b.title ||
    a.readable !== b.readable ||
    a.headings.length !== b.headings.length ||
    a.diagnostics.length !== b.diagnostics.length
  ) {
    return false;
  }
  if (a.source !== "documents" && a.commit !== b.commit) return false;
  return (
    JSON.stringify(a.headings) === JSON.stringify(b.headings) &&
    JSON.stringify(a.diagnostics) === JSON.stringify(b.diagnostics)
  );
}

function diffByKey<T extends { key: string }>(
  base: readonly T[],
  next: readonly T[],
): { upserted: T[]; removedKeys: string[] } {
  const baseMap = new Map(base.map((item) => [item.key, item]));
  const nextKeys = new Set<string>();
  const upserted: T[] = [];
  for (const item of next) {
    nextKeys.add(item.key);
    const prev = baseMap.get(item.key);
    if (!prev || (prev !== item && JSON.stringify(prev) !== JSON.stringify(item))) {
      upserted.push(item);
    }
  }
  const removedKeys: string[] = [];
  for (const item of base) {
    if (!nextKeys.has(item.key)) removedKeys.push(item.key);
  }
  return { upserted, removedKeys };
}

/**
 * Pure stateless diff between two `Snapshot` instances (handles multi-hop S0 -> S2 gaps,
 * Compare 1-RTT updates, Git incremental updates, and PR-only refreshes).
 */
export async function diffSnapshots(
  base: Snapshot,
  next: Snapshot,
  options?: {
    activeDocIds?: readonly string[];
    readBlob?: (sha: string) => Promise<Buffer | null>;
    maxInlineBytes?: number;
  },
): Promise<SnapshotDeltaPayload> {
  if (
    base.codeCommit !== next.codeCommit ||
    base.specsPath !== next.specsPath ||
    base.releaseBranch !== next.releaseBranch ||
    base.openfolioUrl !== next.openfolioUrl ||
    base.documentStorage.repository !== next.documentStorage.repository ||
    base.documentStorage.branch !== next.documentStorage.branch ||
    base.documentStorage.message !== next.documentStorage.message ||
    Boolean(next.documentStorage.message)
  ) {
    return { type: "full" };
  }

  if (base.id === next.id) {
    return { type: "unchanged", checkedAt: next.checkedAt ?? next.capturedAt };
  }

  const baseDocs = new Map(base.documents.map((d) => [d.id, d]));
  const nextDocIds = new Set<string>();
  const upsertedDocuments: DocumentRef[] = [];
  for (const d of next.documents) {
    nextDocIds.add(d.id);
    const prev = baseDocs.get(d.id);
    if (!prev || !docEqualIgnoringDocCommit(prev, d)) {
      upsertedDocuments.push(d);
    }
  }
  const removedDocumentIds: string[] = [];
  for (const d of base.documents) {
    if (!nextDocIds.has(d.id)) removedDocumentIds.push(d.id);
  }

  const topicDiff = diffByKey(base.topics, next.topics);
  const changeDiff = diffByKey(base.changes, next.changes);
  const spikeDiff = diffByKey(base.spikes, next.spikes);

  const specRelatedChanged =
    JSON.stringify(base.specRelatedTrails) !==
    JSON.stringify(next.specRelatedTrails);
  const prototypesChanged =
    JSON.stringify(base.prototypes ?? null) !==
    JSON.stringify(next.prototypes ?? null);
  const diagnosticsChanged =
    JSON.stringify(base.diagnostics) !== JSON.stringify(next.diagnostics);

  let inlineDocuments: Record<string, string> | undefined;
  const activeIds = options?.activeDocIds;
  const readBlob = options?.readBlob;
  const maxInlineBytes = options?.maxInlineBytes ?? DEFAULT_MAX_INLINE_DOC_BYTES;
  if (activeIds?.length && readBlob && upsertedDocuments.length) {
    const activeSet = new Set(activeIds);
    let inlineBytes = 0;
    for (const d of upsertedDocuments) {
      if (
        !activeSet.has(d.id) ||
        !d.readable ||
        (d.kind !== "markdown" && d.kind !== "json")
      ) {
        continue;
      }
      if (inlineBytes + d.bytes > maxInlineBytes) continue;
      const buf = await readBlob(d.blob);
      if (!buf || inlineBytes + buf.length > maxInlineBytes) continue;
      inlineBytes += buf.length;
      (inlineDocuments ??= {})[d.id] = buf.toString("utf8");
    }
  }

  return {
    type: "delta",
    baseSnapshotId: base.id,
    snapshotId: next.id,
    capturedAt: next.capturedAt,
    checkedAt: next.checkedAt ?? next.capturedAt,
    codeCommit: next.codeCommit,
    ...(next.documentStorage.commit
      ? { docCommit: next.documentStorage.commit }
      : {}),
    upsertedDocuments,
    removedDocumentIds,
    upsertedTopics: topicDiff.upserted,
    removedTopicKeys: topicDiff.removedKeys,
    upsertedChanges: changeDiff.upserted,
    removedChangeKeys: changeDiff.removedKeys,
    upsertedSpikes: spikeDiff.upserted,
    removedSpikeKeys: spikeDiff.removedKeys,
    ...(specRelatedChanged ? { specRelatedTrails: next.specRelatedTrails } : {}),
    ...(prototypesChanged ? { prototypes: next.prototypes ?? null } : {}),
    ...(diagnosticsChanged ? { diagnostics: next.diagnostics } : {}),
    ...(inlineDocuments ? { inlineDocuments } : {}),
  };
}
