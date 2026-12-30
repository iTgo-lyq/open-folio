import {
  CHANGE_STAGES,
  URGENCY_ORDER,
  allTrails,
  isTrailInProgress,
  isTrailPendingMerge,
  type ChangeRecord,
  type ChangeStage,
  type EntityKind,
  type Snapshot,
  type SpikeRecord,
  type TopicRecord,
  type TrailAuthor,
  type TrailRecord,
  type Urgency,
} from "./model.ts";

export type TrailsTab = "active" | "archive";
export type TrailsViewMode = "grouped" | "board";
export type TrailsSort = "recent" | "urgency";

export type TrailsFilter = {
  tab: TrailsTab;
  view: TrailsViewMode;
  mine: boolean;
  kind?: EntityKind;
  topic?: string;
  types: string[];
  urgency?: Urgency;
  statusFilter?: string;
  sort: TrailsSort;
};

export type ChangeTreeNode = {
  change: ChangeRecord;
  depth: number;
  children: ChangeTreeNode[];
  attachedSpikes: SpikeRecord[];
};

export type TopicGroup = {
  topic: TopicRecord;
  changeForest: ChangeTreeNode[];
  directSpikes: SpikeRecord[];
  archivedChanges: ChangeRecord[];
  counts: {
    activeChanges: number;
    pendingMergeChanges: number;
    mergedChanges: number;
    activeSpikes: number;
  };
};

export type GroupedActiveTrails = {
  topicGroups: TopicGroup[];
  standaloneChanges: ChangeTreeNode[];
  standaloneSpikes: SpikeRecord[];
  totalMatched: number;
};

export function authorMatchesIdentity(
  author: TrailAuthor | undefined,
  identity?: { subjectId?: string; login?: string },
): boolean {
  if (!author || !identity) return false;
  if (identity.subjectId && author.subjectId) {
    return author.subjectId === identity.subjectId;
  }
  if (identity.login && author.login) {
    return author.login.toLowerCase() === identity.login.toLowerCase();
  }
  return false;
}

export function trailMatchesMine(
  trail: TrailRecord,
  identity?: { subjectId?: string; login?: string },
): boolean {
  if (!identity) return false;
  if (authorMatchesIdentity(trail.creator, identity)) return true;
  return trail.collaborators.some((c) => authorMatchesIdentity(c, identity));
}

function parseTypesParam(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === "string" && v.length > 0);
    }
  } catch {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function readTrailsFilter(q: Record<string, string>): TrailsFilter {
  const tab: TrailsTab = q.tab === "archive" ? "archive" : "active";
  const view: TrailsViewMode = q.view === "board" ? "board" : "grouped";
  const mine = q.mine === "1";
  const kind =
    q.kind === "topic" || q.kind === "change" || q.kind === "spike"
      ? q.kind
      : undefined;
  const topic = q.topic || undefined;
  const types = parseTypesParam(q.types);
  const urgency =
    q.urgency === "urgent" ||
    q.urgency === "high" ||
    q.urgency === "normal" ||
    q.urgency === "low"
      ? q.urgency
      : undefined;
  const statusFilter = q.status || undefined;
  const sort: TrailsSort = q.sort === "urgency" ? "urgency" : "recent";
  return { tab, view, mine, kind, topic, types, urgency, statusFilter, sort };
}

export function compareTrails(
  a: TrailRecord,
  b: TrailRecord,
  sort: TrailsSort,
): number {
  if (sort === "urgency") {
    const ua =
      a.kind === "change" && a.state
        ? URGENCY_ORDER[a.state.urgency ?? "normal"]
        : 4;
    const ub =
      b.kind === "change" && b.state
        ? URGENCY_ORDER[b.state.urgency ?? "normal"]
        : 4;
    if (ua !== ub) return ua - ub;
  }
  const ta = a.archiveDate
    ? `${a.archiveDate}T23:59:59Z`
    : a.createdAt ?? "";
  const tb = b.archiveDate
    ? `${b.archiveDate}T23:59:59Z`
    : b.createdAt ?? "";
  if (ta !== tb) return tb.localeCompare(ta);
  return a.id.localeCompare(b.id);
}

export function matchesTrailFilter(
  trail: TrailRecord,
  filter: TrailsFilter,
  identity?: { subjectId?: string; login?: string },
): boolean {
  const inProgress = isTrailInProgress(trail);
  if (filter.tab === "active" && !inProgress) return false;
  if (filter.tab === "archive" && inProgress) return false;
  if (filter.kind && trail.kind !== filter.kind) return false;
  if (filter.mine && !trailMatchesMine(trail, identity)) return false;

  if (filter.topic) {
    if (trail.kind === "topic" && trail.id !== filter.topic) return false;
    if (trail.kind === "change" && trail.state?.topic !== filter.topic) return false;
    if (trail.kind === "spike" && trail.state?.topic !== filter.topic) return false;
  }

  if (filter.types.length > 0) {
    if (trail.kind !== "change") return false;
    const tags = trail.state?.types ?? [];
    if (!filter.types.some((t) => tags.includes(t))) return false;
  }

  if (filter.urgency) {
    if (trail.kind !== "change") return false;
    const effective: Urgency = trail.state?.urgency ?? "normal";
    if (effective !== filter.urgency) return false;
  }

  if (filter.statusFilter) {
    if (filter.statusFilter === "pending-merge") {
      if (!isTrailPendingMerge(trail)) return false;
    } else if (filter.statusFilter === "cancelled") {
      if (
        !(
          (trail.kind === "change" && trail.state?.status === "cancelled") ||
          (trail.kind === "topic" && trail.state?.status === "cancelled") ||
          (trail.kind === "spike" && trail.state?.status === "dropped")
        )
      ) {
        return false;
      }
    } else if (filter.statusFilter === "completed") {
      if (
        !(
          (trail.kind === "change" && trail.state?.status === "merged") ||
          (trail.kind === "topic" && trail.state?.status === "archived") ||
          (trail.kind === "spike" && trail.state?.status === "settled")
        )
      ) {
        return false;
      }
    }
  }

  return true;
}

export function availableTypes(snapshot: Snapshot): string[] {
  const set = new Set<string>();
  for (const change of snapshot.changes) {
    for (const t of change.state?.types ?? []) set.add(t);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function resolveLatestById<T extends TrailRecord>(
  records: readonly T[],
  id: string,
): T | undefined {
  const matches = records.filter((r) => r.id === id);
  if (!matches.length) return undefined;
  const active = matches.find((r) => !r.archived);
  if (active) return active;
  const pending = matches.find((r) => isTrailPendingMerge(r));
  if (pending) return pending;
  return [...matches].sort(
    (a, b) =>
      (b.archiveDate ?? "").localeCompare(a.archiveDate ?? "") ||
      (b.createdAt ?? "").localeCompare(a.createdAt ?? "") ||
      b.dirName.localeCompare(a.dirName),
  )[0];
}

function buildChangeForest(
  changes: ChangeRecord[],
  spikesByChange: Map<string, SpikeRecord[]>,
  sort: TrailsSort,
): ChangeTreeNode[] {
  const sorted = [...changes].sort((a, b) => compareTrails(a, b, sort));
  const byId = new Map<string, ChangeRecord>();
  for (const c of sorted) {
    const existing = byId.get(c.id);
    // Prefer active (!archived) record when an active Change and pending-merge archived Change share an ID.
    if (!existing || (existing.archived && !c.archived)) {
      byId.set(c.id, c);
    }
  }
  const childrenByParentKey = new Map<string, ChangeRecord[]>();
  const roots: ChangeRecord[] = [];
  for (const c of sorted) {
    const parentId = c.state?.parent;
    const parentRecord =
      parentId && parentId !== c.id ? byId.get(parentId) : undefined;
    if (parentRecord && parentRecord.key !== c.key) {
      const list = childrenByParentKey.get(parentRecord.key) ?? [];
      list.push(c);
      childrenByParentKey.set(parentRecord.key, list);
    } else {
      roots.push(c);
    }
  }
  const visited = new Set<string>();
  function toNode(change: ChangeRecord, depth: number): ChangeTreeNode {
    visited.add(change.key);
    const rawKids = childrenByParentKey.get(change.key) ?? [];
    const children: ChangeTreeNode[] = [];
    for (const kid of rawKids) {
      if (!visited.has(kid.key)) {
        children.push(toNode(kid, depth + 1));
      }
    }
    const isCanonical = byId.get(change.id)?.key === change.key;
    return {
      change,
      depth,
      children,
      attachedSpikes: isCanonical ? (spikesByChange.get(change.id) ?? []) : [],
    };
  }
  const forest: ChangeTreeNode[] = [];
  for (const root of roots) {
    if (!visited.has(root.key)) forest.push(toNode(root, 0));
  }
  for (const c of sorted) {
    if (!visited.has(c.key)) forest.push(toNode(c, 0));
  }
  return forest;
}

export function buildGroupedActiveTrails(
  snapshot: Snapshot,
  filter: TrailsFilter,
  identity?: { subjectId?: string; login?: string },
): GroupedActiveTrails {
  const hasNarrowFilter =
    filter.mine ||
    !!filter.kind ||
    !!filter.topic ||
    filter.types.length > 0 ||
    !!filter.urgency ||
    !!filter.statusFilter;

  const matchedTopics = snapshot.topics.filter((t) =>
    matchesTrailFilter(t, filter, identity),
  );
  const matchedChanges = snapshot.changes.filter((c) =>
    matchesTrailFilter(c, filter, identity),
  );
  const matchedSpikes = snapshot.spikes.filter((s) =>
    matchesTrailFilter(s, filter, identity),
  );

  // Map spikes attached to changes
  const matchedChangeIds = new Set(matchedChanges.map((c) => c.id));
  const spikesByChange = new Map<string, SpikeRecord[]>();
  const unattachedSpikes: SpikeRecord[] = [];
  for (const spike of matchedSpikes) {
    const targetChange = spike.state?.change;
    if (targetChange && matchedChangeIds.has(targetChange)) {
      const list = spikesByChange.get(targetChange) ?? [];
      list.push(spike);
      spikesByChange.set(targetChange, list);
    } else {
      unattachedSpikes.push(spike);
    }
  }
  for (const list of spikesByChange.values()) {
    list.sort((a, b) => compareTrails(a, b, filter.sort));
  }

  // Index active topics (preferring active, then newest archived)
  const topicById = new Map<string, TopicRecord>();
  for (const t of snapshot.topics) {
    const latest = resolveLatestById(snapshot.topics, t.id);
    if (latest) topicById.set(t.id, latest);
  }

  const groupTopicIds = new Set<string>();
  for (const t of matchedTopics) groupTopicIds.add(t.id);
  for (const c of matchedChanges) {
    if (c.state?.topic && topicById.has(c.state.topic)) {
      groupTopicIds.add(c.state.topic);
    }
  }
  for (const s of unattachedSpikes) {
    if (s.state?.topic && topicById.has(s.state.topic)) {
      groupTopicIds.add(s.state.topic);
    }
  }

  const topicGroups: TopicGroup[] = [];
  const groupedChangeKeys = new Set<string>();
  const groupedSpikeKeys = new Set<string>();

  const candidateTopics = [...groupTopicIds]
    .map((id) => topicById.get(id)!)
    .sort((a, b) => compareTrails(a, b, filter.sort));

  for (const topic of candidateTopics) {
    const topicChanges = matchedChanges.filter(
      (c) => c.state?.topic === topic.id,
    );
    const topicDirectSpikes = unattachedSpikes
      .filter((s) => s.state?.topic === topic.id)
      .sort((a, b) => compareTrails(a, b, filter.sort));

    const topicMatchedDirectly = matchedTopics.some((t) => t.key === topic.key);
    if (
      hasNarrowFilter &&
      !topicMatchedDirectly &&
      topicChanges.length === 0 &&
      topicDirectSpikes.length === 0
    ) {
      continue;
    }

    for (const c of topicChanges) groupedChangeKeys.add(c.key);
    for (const s of topicDirectSpikes) groupedSpikeKeys.add(s.key);

    const allTopicChanges = snapshot.changes.filter(
      (c) => c.state?.topic === topic.id,
    );
    const allTopicSpikes = snapshot.spikes.filter(
      (s) => s.state?.topic === topic.id,
    );
    const archivedChanges = allTopicChanges
      .filter((c) => !isTrailInProgress(c))
      .sort((a, b) => compareTrails(a, b, "recent"));

    topicGroups.push({
      topic,
      changeForest: buildChangeForest(topicChanges, spikesByChange, filter.sort),
      directSpikes: topicDirectSpikes,
      archivedChanges,
      counts: {
        activeChanges: allTopicChanges.filter(
          (c) => c.state?.status === "active",
        ).length,
        pendingMergeChanges: allTopicChanges.filter(
          (c) => c.state?.status === "archived",
        ).length,
        mergedChanges: allTopicChanges.filter(
          (c) => c.state?.status === "merged",
        ).length,
        activeSpikes: allTopicSpikes.filter(
          (s) => s.state?.status === "active",
        ).length,
      },
    });
  }

  const standaloneChanges = buildChangeForest(
    matchedChanges.filter((c) => !groupedChangeKeys.has(c.key)),
    spikesByChange,
    filter.sort,
  );

  const standaloneSpikes = unattachedSpikes
    .filter((s) => !groupedSpikeKeys.has(s.key))
    .sort((a, b) => compareTrails(a, b, filter.sort));

  const totalMatched =
    matchedTopics.length + matchedChanges.length + matchedSpikes.length;

  return {
    topicGroups,
    standaloneChanges,
    standaloneSpikes,
    totalMatched,
  };
}

export type KanbanColumn = {
  stage: ChangeStage;
  changes: {
    change: ChangeRecord;
    topic?: TopicRecord;
    attachedSpikes: SpikeRecord[];
  }[];
};

export function buildKanbanBoard(
  snapshot: Snapshot,
  filter: TrailsFilter,
  identity?: { subjectId?: string; login?: string },
): {
  columns: KanbanColumn[];
  activeTopics: TopicRecord[];
  unattachedSpikes: SpikeRecord[];
} {
  const activeFilter: TrailsFilter = { ...filter, tab: "active" };
  const changes = snapshot.changes
    .filter((c) => matchesTrailFilter(c, { ...activeFilter, kind: "change" }, identity))
    .sort((a, b) => compareTrails(a, b, filter.sort));

  const spikes = snapshot.spikes
    .filter((s) => isTrailInProgress(s))
    .filter((s) => !filter.mine || trailMatchesMine(s, identity))
    .filter((s) => !filter.topic || s.state?.topic === filter.topic)
    .sort((a, b) => compareTrails(a, b, filter.sort));

  const topicById = new Map<string, TopicRecord>();
  for (const t of snapshot.topics) {
    const latest = resolveLatestById(snapshot.topics, t.id);
    if (latest) topicById.set(t.id, latest);
  }

  const changeIds = new Set(changes.map((c) => c.id));
  const spikesByChange = new Map<string, SpikeRecord[]>();
  const unattachedSpikes: SpikeRecord[] = [];
  for (const s of spikes) {
    if (s.state?.change && changeIds.has(s.state.change)) {
      const list = spikesByChange.get(s.state.change) ?? [];
      list.push(s);
      spikesByChange.set(s.state.change, list);
    } else {
      unattachedSpikes.push(s);
    }
  }

  const buckets = new Map<ChangeStage, KanbanColumn["changes"]>(
    CHANGE_STAGES.map((stage) => [stage, []]),
  );

  for (const change of changes) {
    const col: ChangeStage =
      change.state?.status === "archived"
        ? "archive"
        : change.state?.stage ?? "discuss";
    buckets.get(col)!.push({
      change,
      topic: change.state?.topic ? topicById.get(change.state.topic) : undefined,
      attachedSpikes: spikesByChange.get(change.id) ?? [],
    });
  }

  const activeTopics = snapshot.topics
    .filter((t) => isTrailInProgress(t))
    .filter((t) => !filter.mine || trailMatchesMine(t, identity))
    .sort((a, b) => compareTrails(a, b, filter.sort));

  return {
    columns: CHANGE_STAGES.map((stage) => ({
      stage,
      changes: buckets.get(stage)!,
    })),
    activeTopics,
    unattachedSpikes,
  };
}

export function buildArchiveList(
  snapshot: Snapshot,
  filter: TrailsFilter,
  identity?: { subjectId?: string; login?: string },
): TrailRecord[] {
  return allTrails(snapshot)
    .filter((t) => matchesTrailFilter(t, { ...filter, tab: "archive" }, identity))
    .sort((a, b) => compareTrails(a, b, filter.sort));
}

const SCOPED_TRAIL_KEY_RE = /^(topic|change|spike):(active|archive):(.+)$/;

export function findTrail(
  snapshot: Snapshot | null | undefined,
  ref: string | undefined,
): TrailRecord | undefined {
  if (!snapshot || !ref) return undefined;
  const items = allTrails(snapshot);
  const byKey = items.find((t) => t.key === ref);
  if (byKey) return byKey;
  const byDir = items.find((t) => t.dirName === ref);
  if (byDir) return byDir;
  const scoped = SCOPED_TRAIL_KEY_RE.exec(ref);
  if (scoped) {
    const kind = scoped[1] as EntityKind;
    const rawRef = scoped[3]!;
    const pool: readonly TrailRecord[] =
      kind === "topic"
        ? snapshot.topics
        : kind === "spike"
          ? snapshot.spikes
          : snapshot.changes;
    const byScopedDir = pool.find((t) => t.dirName === rawRef);
    if (byScopedDir) return byScopedDir;
    return resolveLatestById(pool, rawRef);
  }
  return resolveLatestById(items, ref);
}
