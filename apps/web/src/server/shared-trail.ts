import "server-only";
import {
  trailStatusLabel,
  type EntityKind,
  type Snapshot,
  type TrailRecord,
} from "../lib/model.ts";
import type {
  SharedTrail,
  SharedTrailRelations,
  SharedTrailSummary,
} from "../lib/shared-trail.ts";
import { resolveLatestById } from "../lib/trails-view.ts";
import { AppError } from "./errors.ts";

const ARCHIVE_DIR_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function toSummary(trail: TrailRecord): SharedTrailSummary {
  return {
    key: trail.key,
    kind: trail.kind,
    id: trail.id,
    title: trail.title,
    statusLabel: trailStatusLabel(trail),
    archived: trail.archived,
  };
}

function findTargetTrail(
  snapshot: Snapshot,
  kind: EntityKind,
  trailRef: string,
): TrailRecord | undefined {
  const pool: TrailRecord[] =
    kind === "topic"
      ? snapshot.topics
      : kind === "spike"
        ? snapshot.spikes
        : snapshot.changes;

  if (ARCHIVE_DIR_RE.test(trailRef)) {
    return pool.find((item) => item.archived && item.dirName === trailRef);
  }
  return resolveLatestById(pool, trailRef);
}

function buildRelations(
  snapshot: Snapshot,
  trail: TrailRecord,
): SharedTrailRelations {
  const relations: SharedTrailRelations = {
    children: [],
    spikes: [],
    dependsOn: [],
    topicChanges: [],
    topicSpikes: [],
  };

  if (trail.kind === "topic") {
    relations.topicChanges = snapshot.changes
      .filter((c) => c.state?.topic === trail.id)
      .map(toSummary);
    relations.topicSpikes = snapshot.spikes
      .filter((s) => s.state?.topic === trail.id)
      .map(toSummary);
    return relations;
  }

  if (trail.kind === "change" && trail.state) {
    if (trail.state.topic) {
      const topic = resolveLatestById(snapshot.topics, trail.state.topic);
      if (topic) relations.topic = toSummary(topic);
    }
    if (trail.state.parent) {
      const parent = resolveLatestById(snapshot.changes, trail.state.parent);
      if (parent) relations.parent = toSummary(parent);
    }
    for (const childId of trail.state.children ?? []) {
      const child = resolveLatestById(snapshot.changes, childId);
      if (child) relations.children.push(toSummary(child));
    }
    for (const spikeId of trail.state.spikes ?? []) {
      const spike = resolveLatestById(snapshot.spikes, spikeId);
      if (spike) relations.spikes.push(toSummary(spike));
    }
    for (const depId of trail.state.dependsOn ?? []) {
      const dep = resolveLatestById(snapshot.changes, depId);
      if (dep) relations.dependsOn.push(toSummary(dep));
    }
    return relations;
  }

  if (trail.kind === "spike" && trail.state) {
    if (trail.state.topic) {
      const topic = resolveLatestById(snapshot.topics, trail.state.topic);
      if (topic) relations.topic = toSummary(topic);
    }
    if (trail.state.change) {
      const change = resolveLatestById(snapshot.changes, trail.state.change);
      if (change) relations.change = toSummary(change);
    }
  }

  return relations;
}

// Whitelist projection of a single Trail; never spread the full Snapshot.
export function projectTrail(
  snapshot: Snapshot,
  kind: EntityKind,
  trailRef: string,
  projectName: string,
): SharedTrail {
  if (snapshot.documentStorage.message || !snapshot.documentStorage.commit) {
    throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
  }
  const target = findTargetTrail(snapshot, kind, trailRef);
  if (!target) {
    throw new AppError(
      "SHARE_SOURCE_UNAVAILABLE",
      "该 Trail 暂不可用或尚未推送。",
      404,
    );
  }

  const allowedDocIds = new Set<string>();
  for (const doc of target.documents) allowedDocIds.add(doc.documentId);
  for (const asset of target.assets) allowedDocIds.add(asset.documentId);
  if (target.stateDocumentId) allowedDocIds.add(target.stateDocumentId);

  const prefix = `${target.relDir}/`;
  const documents = snapshot.documents.filter(
    (doc) =>
      doc.source === "documents" &&
      doc.path.startsWith(prefix) &&
      allowedDocIds.has(doc.id),
  );

  return {
    snapshotId: snapshot.id,
    capturedAt: snapshot.capturedAt,
    projectName,
    integrationBranch: snapshot.integrationBranch,
    specsPath: snapshot.specsPath,
    codeCommit: snapshot.codeCommit,
    docBranch: snapshot.documentStorage.branch,
    docCommit: snapshot.documentStorage.commit,
    trail: target,
    documents,
    relations: buildRelations(snapshot, target),
    linkedPrototypes: snapshot.prototypes?.trailPrototypes[target.key] ?? [],
  };
}
