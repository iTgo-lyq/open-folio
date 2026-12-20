export type EntityKind = "topic" | "change" | "spike";
export type Urgency = "urgent" | "high" | "normal" | "low";
export type TopicStatus = "active" | "archived" | "cancelled";
export type ChangeStage = "discuss" | "execute" | "accept" | "archive";
export type ChangeSubstage = "agent";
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

export const SUBSTAGE_LABELS: Record<ChangeSubstage, string> = {
  agent: "Agent 主理中",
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

export const MAX_TRAIL_FILE_BYTES = 25 * 1024 * 1024;

export type DocumentRef = {
  id: string;
  branch: string;
  commit: string;
  path: string;
  blob: string;
  bytes: number;
  kind: "markdown" | "json" | "image" | "html" | "unsupported";
  title: string;
  headings: Heading[];
  readable: boolean;
  mime?: string;
  diagnostics: Diagnostic[];
  source: "code" | "documents";
};

export type WorkflowSubmodulesConfig = {
  enabled: boolean;
  ignore?: string[];
  branches?: Record<string, string>;
};

export type SubmodulePrState = {
  pr: string;
  previousPrs?: string[];
};

export type SubmodulePullRequestRecord = {
  pr: PullRequestInfo;
  previousPrs: PullRequestInfo[];
};

export type WorkflowConfig = {
  schemaVersion: 2;
  integrationBranch: string;
  releaseBranch: string;
  openfolioUrl: string;
  specsPath: string;
  maxTrailSizeMb?: number;
  mediaStorage?: {
    provider: string;
    [key: string]: unknown;
  };
  submodules?: WorkflowSubmodulesConfig;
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

export type MulticaIssueRef = {
  id: string;
  identifier: string;
  url: string;
};

export type TopicState = {
  schemaVersion: 2;
  id: string;
  title: string;
  branch?: string;
  milestone: string;
  status: TopicStatus;
  prs?: string[];
  submodulePrs?: Record<string, string[]>;
  cancelReason?: string;
  multica?: MulticaIssueRef;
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
  substage?: ChangeSubstage;
  status: ChangeStatus;
  pr?: string;
  previousPrs?: string[];
  submodulePrs?: Record<string, SubmodulePrState>;
  types?: string[];
  urgency?: Urgency;
  cancelReason?: string;
  multica?: MulticaIssueRef;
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
  multica?: MulticaIssueRef;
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
  submodulePrs?: Record<string, PullRequestInfo[]>;
};

export type ChangeRecord = BaseTrailRecord & {
  kind: "change";
  state?: ChangeState;
  pr?: PullRequestInfo;
  previousPrs: PullRequestInfo[];
  submodulePrs?: Record<string, SubmodulePullRequestRecord>;
};

export type SpikeRecord = BaseTrailRecord & {
  kind: "spike";
  state?: SpikeState;
};

export type TrailRecord = TopicRecord | ChangeRecord | SpikeRecord;

export type PrototypeViewportKey = "pc" | "ipad" | "mobile";

export type PrototypeThemeTarget = {
  light: string;
  dark: string;
};

export type PrototypeViewportTarget = string | PrototypeThemeTarget;

export type PrototypeViewportError =
  | string
  | {
      light?: string;
      dark?: string;
    };

export type PrototypeSource =
  | { kind: "change"; id: string }
  | { kind: "spike"; id: string }
  | { kind: "url" };

export type IndexedPrototypeGroupNode = {
  kind: "group";
  id: string;
  title: string;
  description?: string;
  children: IndexedPrototypeNode[];
};

export type IndexedPrototypeLeafNode = {
  kind: "leaf";
  id: string;
  title: string;
  description?: string;
  type: "image" | "html";
  source: PrototypeSource;
  viewports: Partial<Record<PrototypeViewportKey, PrototypeViewportTarget>>;
  trailKey?: string;
  trailRelDir?: string;
  trailTitle?: string;
  trailArchived?: boolean;
  sourceError?: string;
  viewportErrors?: Partial<Record<PrototypeViewportKey, PrototypeViewportError>>;
};

export function splitRelativeTarget(raw: string): {
  filePath: string;
  suffix: string;
} {
  const qIdx = raw.indexOf("?");
  const hIdx = raw.indexOf("#");
  let cut = -1;
  if (qIdx >= 0 && hIdx >= 0) cut = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) cut = qIdx;
  else if (hIdx >= 0) cut = hIdx;
  if (cut < 0) return { filePath: raw, suffix: "" };
  return { filePath: raw.slice(0, cut), suffix: raw.slice(cut) };
}

export function resolvePrototypeTarget(
  target: PrototypeViewportTarget | undefined,
  theme: "light" | "dark",
): string | undefined {
  if (!target) return undefined;
  return typeof target === "string" ? target : target[theme];
}

export function resolvePrototypeViewportError(
  error: PrototypeViewportError | undefined,
  theme: "light" | "dark",
): string | undefined {
  if (!error) return undefined;
  return typeof error === "string" ? error : error[theme];
}

export type IndexedPrototypeNode =
  | IndexedPrototypeGroupNode
  | IndexedPrototypeLeafNode;

export type TrailPrototypeRef = {
  id: string;
  title: string;
  type: "image" | "html";
  viewports: PrototypeViewportKey[];
};

export type PrototypesIndex = {
  schemaVersion: 2;
  nodes: IndexedPrototypeNode[];
  trailPrototypes: Record<string, TrailPrototypeRef[]>;
  diagnostics: Diagnostic[];
};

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
  prototypes?: PrototypesIndex;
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

const ARCHIVE_DIR_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const ACTIVE_SCOPE_RE = /^(topics|changes|spikes)~([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const ARCHIVE_SCOPE_RE = /^archive~(topics|changes|spikes)~(\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*)$/;

const DIR_TO_KIND: Record<string, EntityKind> = {
  topics: "topic",
  changes: "change",
  spikes: "spike",
};

export type ParsedTrailDocPath = {
  kind: EntityKind;
  archived: boolean;
  dirName: string;
  id: string;
  archiveDate?: string;
  relDir: string;
  relPath: string;
};

export function parseTrailDocPath(docPath: string): ParsedTrailDocPath | null {
  const parts = docPath.split("/");
  if (parts.length >= 3 && DIR_TO_KIND[parts[0]] && parts[1]) {
    const kind = DIR_TO_KIND[parts[0]];
    const dirName = parts[1];
    return {
      kind,
      archived: false,
      dirName,
      id: dirName,
      relDir: `${parts[0]}/${dirName}`,
      relPath: parts.slice(2).join("/"),
    };
  }
  if (parts.length >= 4 && parts[0] === "archive" && DIR_TO_KIND[parts[1]] && parts[2]) {
    const kind = DIR_TO_KIND[parts[1]];
    const dirName = parts[2];
    const match = ARCHIVE_DIR_RE.exec(dirName);
    return {
      kind,
      archived: true,
      dirName,
      id: match ? match[2] : dirName,
      archiveDate: match ? match[1] : undefined,
      relDir: `archive/${parts[1]}/${dirName}`,
      relPath: parts.slice(3).join("/"),
    };
  }
  return null;
}

export function encodeTrailScope(trailRelDir: string): string {
  return trailRelDir.replaceAll("/", "~");
}

export function decodeTrailScope(scope: string): string | null {
  const active = ACTIVE_SCOPE_RE.exec(scope);
  if (active) return `${active[1]}/${active[2]}`;
  const archived = ARCHIVE_SCOPE_RE.exec(scope);
  if (archived) return `archive/${archived[1]}/${archived[2]}`;
  return null;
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
