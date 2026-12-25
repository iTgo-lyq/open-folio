import type {
  ChangeRecord,
  Diagnostic,
  DocumentRef,
  PrototypesIndex,
  Snapshot,
  SpikeRecord,
  TopicRecord,
} from "./model.ts";

export type SnapshotDeltaPayload =
  | { type: "unchanged"; checkedAt: string }
  | { type: "full" }
  | {
      type: "delta";
      baseSnapshotId: string;
      snapshotId: string;
      capturedAt: string;
      checkedAt: string;
      codeCommit: string;
      docCommit?: string;
      upsertedDocuments: DocumentRef[];
      removedDocumentIds: string[];
      upsertedTopics: TopicRecord[];
      removedTopicKeys: string[];
      upsertedChanges: ChangeRecord[];
      removedChangeKeys: string[];
      upsertedSpikes: SpikeRecord[];
      removedSpikeKeys: string[];
      specRelatedTrails?: Record<string, string[]>;
      prototypes?: PrototypesIndex | null;
      diagnostics?: Diagnostic[];
      inlineDocuments?: Record<string, string>;
    };

export type RefreshApiResponse = {
  snapshotId: string;
  capturedAt: string;
  checkedAt?: string;
  delta?: SnapshotDeltaPayload;
};

function mergeByKey<T extends { key: string }>(
  prev: readonly T[],
  removedKeys: readonly string[],
  upserted: readonly T[],
): T[] {
  if (!removedKeys.length && !upserted.length) return prev as T[];
  const removed = new Set(removedKeys);
  const upMap = new Map(upserted.map((item) => [item.key, item]));
  const out: T[] = [];
  for (const item of prev) {
    if (removed.has(item.key)) continue;
    const rep = upMap.get(item.key);
    if (rep) {
      out.push(rep);
      upMap.delete(item.key);
    } else {
      out.push(item);
    }
  }
  for (const item of upMap.values()) out.push(item);
  return out;
}

/**
 * Applies a compact `SnapshotDeltaPayload` onto a client-cached `Snapshot` in O(N) shallow operations.
 * Stamps `delta.docCommit` onto all surviving `source === "documents"` refs so relative image and
 * internal document link assertions (`d.commit === document.commit`) remain 100% consistent.
 * Returns `null` when the client must fall back to a full `GET /workbench` read.
 */
export function applySnapshotDelta(
  prev: Snapshot,
  delta: SnapshotDeltaPayload,
): Snapshot | null {
  if (delta.type === "full") return null;
  if (delta.type === "unchanged") {
    return { ...prev, checkedAt: delta.checkedAt };
  }
  if (prev.id !== delta.baseSnapshotId) return null;

  const removedDocIds = new Set(delta.removedDocumentIds);
  const upsertedDocs = new Map(delta.upsertedDocuments.map((d) => [d.id, d]));
  const nextDocCommit = delta.docCommit ?? prev.documentStorage.commit;

  const documents: DocumentRef[] = [];
  for (const d of prev.documents) {
    if (removedDocIds.has(d.id)) continue;
    const rep = upsertedDocs.get(d.id);
    if (rep) {
      documents.push(rep);
      upsertedDocs.delete(d.id);
    } else if (
      d.source === "documents" &&
      nextDocCommit &&
      d.commit !== nextDocCommit
    ) {
      documents.push({ ...d, commit: nextDocCommit });
    } else {
      documents.push(d);
    }
  }
  for (const added of upsertedDocs.values()) {
    documents.push(added);
  }

  const next: Snapshot = {
    ...prev,
    id: delta.snapshotId,
    capturedAt: delta.capturedAt,
    checkedAt: delta.checkedAt,
    codeCommit: delta.codeCommit,
    documentStorage: {
      ...prev.documentStorage,
      ...(nextDocCommit !== undefined ? { commit: nextDocCommit } : {}),
    },
    documents,
    topics: mergeByKey(prev.topics, delta.removedTopicKeys, delta.upsertedTopics),
    changes: mergeByKey(
      prev.changes,
      delta.removedChangeKeys,
      delta.upsertedChanges,
    ),
    spikes: mergeByKey(prev.spikes, delta.removedSpikeKeys, delta.upsertedSpikes),
    ...(delta.specRelatedTrails !== undefined
      ? { specRelatedTrails: delta.specRelatedTrails }
      : {}),
    ...(delta.diagnostics !== undefined ? { diagnostics: delta.diagnostics } : {}),
  };

  if (delta.prototypes === null) {
    delete next.prototypes;
  } else if (delta.prototypes !== undefined) {
    next.prototypes = delta.prototypes;
  }

  return next;
}
