export type Urgency = "urgent" | "high" | "normal" | "low";
export type TopicStatus = "active" | "archived" | "cancelled";
export type ChangeStage = "discuss" | "execute" | "accept" | "archive";
export type ChangeSubstage = "agent";
export type ChangeStatus = "active" | "archived" | "merged" | "cancelled";
export type SpikeStatus = "active" | "settled" | "dropped";

export interface WorkflowDocumentRepo {
  repository: string;
  branch: string;
}

export interface MediaStorageConfig {
  provider: string;
  [key: string]: unknown;
}

export interface WorkflowSubmodulesConfig {
  enabled: boolean;
  /** Normalized relative submodule paths excluded from managed checks and workspace guards. */
  ignore?: string[];
  /** Optional per-submodule default integration branch override (takes precedence over .gitmodules `branch`). */
  branches?: Record<string, string>;
}

export interface SubmodulePrState {
  pr: string;
  previousPrs?: string[];
}

export interface WorkflowConfig {
  schemaVersion: 2;
  integrationBranch: string;
  releaseBranch: string;
  openfolioUrl: string;
  specsPath: string;
  maxTrailSizeMb?: number;
  mediaStorage?: MediaStorageConfig;
  submodules?: WorkflowSubmodulesConfig;
  documentRepo: WorkflowDocumentRepo;
}

export type PrototypeViewportKey = "pc" | "ipad" | "mobile";

export interface PrototypeThemeTarget {
  light: string;
  dark: string;
}

export type PrototypeViewportTarget = string | PrototypeThemeTarget;

export type PrototypeSource =
  | { kind: "change"; id: string }
  | { kind: "spike"; id: string }
  | { kind: "url" };

export interface PrototypeGroupNode {
  id: string;
  title: string;
  description?: string;
  children: PrototypeNode[];
}

export interface PrototypeLeafNode {
  id: string;
  title: string;
  description?: string;
  type: "image" | "html";
  source: PrototypeSource;
  viewports: Partial<Record<PrototypeViewportKey, PrototypeViewportTarget>>;
}

export type PrototypeNode = PrototypeGroupNode | PrototypeLeafNode;

export interface PrototypesConfig {
  schemaVersion: 2;
  nodes: PrototypeNode[];
}

export interface MulticaIssueRef {
  id: string;
  identifier: string;
  url: string;
}

export interface MulticaEntityConfig {
  projectId: string;
  summaryDocs?: string[];
  statusMap?: Record<string, string>;
  /** Change-only: Label UUID applied when `status === "active" && substage === "agent"`. */
  agentLabelId?: string;
  /** Change-only: Label UUID applied when `status === "active" && stage === "execute" && substage !== "agent"`. */
  blockedLabelId?: string;
}

export interface MulticaConfig {
  schemaVersion: 2;
  serverUrl: string;
  webUrl?: string;
  workspaceId: string;
  workspaceSlug: string;
  profile?: string;
  bindingProperty: string;
  projects: {
    topic?: MulticaEntityConfig;
    change?: MulticaEntityConfig;
    spike?: MulticaEntityConfig;
  };
}

export interface TopicState {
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
}

export interface ChangeState {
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
}

export interface SpikeState {
  schemaVersion: 2;
  id: string;
  title: string;
  topic?: string;
  change?: string;
  branch: string;
  status: SpikeStatus;
  summary?: string;
  multica?: MulticaIssueRef;
}

export type EntityKind = "topic" | "change" | "spike";

export interface StoredRecord<T> {
  kind: EntityKind;
  id: string;
  /** Directory name: `<id>` for active, `YYYY-MM-DD-<id>` for archived. */
  dirName: string;
  /** Archive date (`YYYY-MM-DD`) if archived, otherwise null. */
  archiveDate: string | null;
  archived: boolean;
  /** Relative path inside `.spectrail/docs` (e.g. `changes/foo` or `archive/changes/2026-12-15-foo`). */
  relDir: string;
  /** Relative path to state JSON inside `.spectrail/docs`. */
  relJsonPath: string;
  /** Absolute path to Trail directory. */
  absDir: string;
  /** Absolute path to state JSON file. */
  absJsonPath: string;
  state: T;
}

export type CodeRepoState =
  | "synced"
  | "dirty"
  | "unpushed"
  | "dirty+unpushed"
  | "behind"
  | "diverged"
  | "no-upstream"
  | "upstream-gone"
  | "unknown";

export type DocRepoState =
  | "synced"
  | "dirty"
  | "unpushed"
  | "dirty+unpushed"
  | "diverged"
  | "missing"
  | "unknown";

export type ErrorCode =
  | "INVALID_ARGS"
  | "WORKFLOW_INVALID"
  | "DOC_MISSING"
  | "DOC_DIRTY"
  | "DOC_CONFLICT"
  | "DOC_REMOTE_TRAIL_UPDATED"
  | "NETWORK_ERROR"
  | "AUTH_ERROR"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "CYCLE_DETECTED"
  | "GATE_FAILED"
  | "MULTICA_BLOCKED"
  | "PLATFORM_ERROR"
  | "ROLLBACK_FAILED"
  | "LOCK_TIMEOUT"
  | "CONFIG_ERROR"
  | "GIT_ERROR";

export interface StructuredErrorPayload {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    completedSteps?: string[];
    nextCommand?: string;
  };
}
