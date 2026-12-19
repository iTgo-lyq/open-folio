import type {
  DocumentRef,
  EntityKind,
  TrailPrototypeRef,
  TrailRecord,
} from "./model.ts";

export type SharedTrailSummary = {
  key: string;
  kind: EntityKind;
  id: string;
  title: string;
  statusLabel: string;
  archived: boolean;
};

export type SharedTrailRelations = {
  topic?: SharedTrailSummary;
  parent?: SharedTrailSummary;
  change?: SharedTrailSummary;
  children: SharedTrailSummary[];
  spikes: SharedTrailSummary[];
  dependsOn: SharedTrailSummary[];
  topicChanges: SharedTrailSummary[];
  topicSpikes: SharedTrailSummary[];
};

export type SharedTrail = {
  snapshotId: string;
  capturedAt: string;
  projectName: string;
  integrationBranch: string;
  specsPath: string;
  codeCommit: string;
  docBranch: string;
  docCommit?: string;
  trail: TrailRecord;
  documents: DocumentRef[];
  relations: SharedTrailRelations;
  linkedPrototypes: TrailPrototypeRef[];
  spacePath?: string;
  refreshed?: boolean;
};
