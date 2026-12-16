export type EntityKind = "topic" | "change" | "spike";
export type Urgency = "urgent" | "high" | "normal" | "low";
export type TopicStatus = "active" | "archived" | "cancelled";
export type ChangeStage = "discuss" | "execute" | "accept" | "archive";
export type ChangeStatus = "active" | "archived" | "merged" | "cancelled";
export type SpikeStatus = "active" | "settled" | "dropped";

export const CHANGE_STAGES: readonly ChangeStage[] = [
  "discuss",
  "execute",
  "accept",
  "archive",
];

export const STAGE_LABELS: Record<ChangeStage, string> = {
  discuss: "讨论",
  execute: "执行",
  accept: "验收",
  archive: "待合入",
};

export const URGENCY_LABELS: Record<Urgency, string> = {
  urgent: "紧急",
  high: "高",
  normal: "普通",
  low: "低",
};

export const URGENCY_ORDER: Record<Urgency, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export const KIND_LABELS: Record<EntityKind, string> = {
  topic: "Topic",
  change: "Change",
  spike: "Spike",
};

export type Diagnostic = {
  code: string;
  message: string;
  path?: string;
  line?: number;
  severity: "error" | "warning";
};

export type Heading = {
  id: string;
  text: string;
  depth: number;
  line: number;
};

export type DocumentRef = {
  id: string;
  branch: string;
  commit: string;
  path: string;
  blob: string;
  bytes: number;
  kind: "markdown" | "json" | "image" | "unsupported";
  title: string;
  headings: Heading[];
  readable: boolean;
  mime?: string;
  diagnostics: Diagnostic[];
  source: "code" | "documents";
};

export type WorkflowConfig = {
  schemaVersion: 2;
  integrationBranch: string;
  releaseBranch: string;
  openfolioUrl: string;
  specsPath: string;
  documentRepo: {
    repository: string;
    branch: string;
  };
};

export type DocumentStorageSource = {
  repository: string;
  branch: string;
  repositoryKey?: string;
  commit?: string;
  message?: string;
};

export type ProjectConfig = {
  id: string;
  name: string;
  repositoryUrl: string;
  integrationBranch: string;
};

export type Limits = {
  refreshMs: number;
  markdownBytes: number;
  jsonBytes: number;
  imageBytes: number;
  documents: number;
  totalBytes: number;
};

export const DEFAULT_LIMITS: Limits = {
  refreshMs: 120_000,
  markdownBytes: 1024 * 1024,
  jsonBytes: 256 * 1024,
  imageBytes: 5 * 1024 * 1024,
  documents: 10_000,
  totalBytes: 64 * 1024 * 1024,
};

export const AUTO_REFRESH_MS = 60_000;

export type AppConfig = {
  schemaVersion: 2;
  limits?: Partial<Limits>;
};

export type ConfigSnapshot = {
  config: AppConfig;
  revision: string;
  path: string;
  defaults: Limits;
};

export type SpecRef = {
  id: string;
  title: string;
  branch: string;
  path: string;
  documentId: string;
};

export type TrailAuthor = {
  name: string;
  login?: string;
  subjectId?: string;
};

export type PullRequestState = "draft" | "open" | "merged" | "closed" | "unknown";

export type PullRequestInfo = {
  url: string;
  diffUrl: string;
  /** Platform-provided embeddable PR diff URL when supported; omitted on GitHub.com. */
  embedUrl?: string;
  number?: number;
  title?: string;
  state: PullRequestState;
  baseBranch?: string;
  headBranch?: string;
  mergedAt?: string;
  updatedAt?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  error?: string;
};

export type TopicState = {
  schemaVersion: 2;
  id: string;
  title: string;
  branch?: string;
  milestone: string;
  status: TopicStatus;
  prs?: string[];
  cancelReason?: string;
};

export type ChangeState = {
  schemaVersion: 2;
  id: string;
  title: string;
  topic?: string;
  parent?: string;
  children?: string[];
  spikes?: string[];
  dependsOn?: string[];
  branch: string;
  stage: ChangeStage;
  status: ChangeStatus;
  pr?: string;
  previousPrs?: string[];
  types?: string[];
  urgency?: Urgency;
  cancelReason?: string;
};

export type SpikeState = {
  schemaVersion: 2;
  id: string;
  title: string;
  topic?: string;
  change?: string;
  branch: string;
  status: SpikeStatus;
  summary?: string;
};

export type TrailDocumentEntry = {
  relPath: string;
  name: string;
  documentId: string;
  kind: DocumentRef["kind"];
  title: string;
  mime?: string;
  readable: boolean;
};

export type TrailSpecLink = {
  specId: string;
  documentId: string;
  line: number;
};

export type BaseTrailRecord = {
  /** Stable unique key: "<kind>:<active|archive>:<dirName>" */
  key: string;
  kind: EntityKind;
  id: string;
  dirName: string;
  archived: boolean;
  archiveDate?: string;
  relDir: string;
  title: string;
  createdAt?: string;
  creator?: TrailAuthor;
  collaborators: TrailAuthor[];
  documents: TrailDocumentEntry[];
  assets: TrailDocumentEntry[];
  stateDocumentId?: string;
  diagnostics: Diagnostic[];
  specRefs: TrailSpecLink[];
};

export type TopicRecord = BaseTrailRecord & {
  kind: "topic";
  state?: TopicState;
  prs: PullRequestInfo[];
};

export type ChangeRecord = BaseTrailRecord & {
  kind: "change";
  state?: ChangeState;
  pr?: PullRequestInfo;
  previousPrs: PullRequestInfo[];
};

export type SpikeRecord = BaseTrailRecord & {
  kind: "spike";
  state?: SpikeState;
};

export type TrailRecord = TopicRecord | ChangeRecord | SpikeRecord;

export type Snapshot = {
  id: string;
  schemaVersion: 2;
  projectId: string;
  projectName: string;
  repositoryUrl: string;
  integrationBranch: string;
  releaseBranch: string;
  specsPath: string;
  openfolioUrl: string;
  codeCommit: string;
  documentStorage: DocumentStorageSource;
  capturedAt: string;
  checkedAt?: string;
  scanFingerprint: string;
  documents: DocumentRef[];
  specs: SpecRef[];
  topics: TopicRecord[];
  changes: ChangeRecord[];
  spikes: SpikeRecord[];
  specRelatedTrails: Record<string, string[]>;
  diagnostics: Diagnostic[];
};

export type RepositorySummary = {
  providerId: string;
  instanceId: string;
  repositoryId: string;
  fullName: string;
  displayName: string;
  webUrl: string;
  cloneUrl: string;
  defaultBranch: string | null;
  archived?: boolean;
};

export type Workbench = {
  snapshot: Snapshot | null;
  repository: RepositorySummary;
  refresh: {
    refreshing: boolean;
    checkedAt?: string;
    error?: string;
    errorCode?: string;
  };
};

export function trailKey(kind: EntityKind, archived: boolean, dirName: string): string {
  return `${kind}:${archived ? "archive" : "active"}:${dirName}`;
}

export function isTrailInProgress(trail: TrailRecord): boolean {
  if (trail.kind === "topic") {
    return trail.state ? trail.state.status === "active" : !trail.archived;
  }
  if (trail.kind === "change") {
    if (!trail.state) return !trail.archived;
    return trail.state.status === "active" || trail.state.status === "archived";
  }
  return trail.state ? trail.state.status === "active" : !trail.archived;
}

export function isTrailPendingMerge(trail: TrailRecord): boolean {
  return trail.kind === "change" && trail.state?.status === "archived";
}

export function trailStatusLabel(trail: TrailRecord): string {
  if (trail.kind === "topic") {
    const s = trail.state?.status;
    if (s === "active") return "进行中";
    if (s === "archived") return "已归档";
    if (s === "cancelled") return "已取消";
    return "状态异常";
  }
  if (trail.kind === "change") {
    const s = trail.state?.status;
    if (s === "active") return STAGE_LABELS[trail.state!.stage];
    if (s === "archived") return "待合入";
    if (s === "merged") return "已合入";
    if (s === "cancelled") return "已取消";
    return "状态异常";
  }
  const s = trail.state?.status;
  if (s === "active") return "探索中";
  if (s === "settled") return "已定型";
  if (s === "dropped") return "已废弃";
  return "状态异常";
}

export function prStateLabel(state: PullRequestState): string {
  switch (state) {
    case "draft":
      return "Draft";
    case "open":
      return "Open";
    case "merged":
      return "Merged";
    case "closed":
      return "Closed";
    default:
      return "待同步";
  }
}

export function allTrails(snapshot: Pick<Snapshot, "topics" | "changes" | "spikes">): TrailRecord[] {
  return [...snapshot.topics, ...snapshot.changes, ...snapshot.spikes];
}
