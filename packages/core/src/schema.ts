import { validateMediaStorageConfig } from "./storage/index.ts";
import type {
  ChangeStage,
  ChangeState,
  ChangeStatus,
  ChangeSubstage,
  SpikeState,
  SpikeStatus,
  TopicState,
  TopicStatus,
  Urgency,
  WorkflowConfig,
} from "./types.ts";
import {
  checkAllowedKeys,
  isNonEmptyString,
  isPlainObject,
  isSafeRelativePath,
  isValidHttpUrl,
  isValidHttpUrlNoCredentials,
} from "./validation.ts";

export {
  isNonEmptyString,
  isSafeRelativePath,
  isSafeRelativeTarget,
  isValidHttpUrl,
  isValidHttpUrlNoCredentials,
  splitRelativeTarget,
} from "./validation.ts";

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ARCHIVE_DIR_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const VALID_URGENCY = new Set<Urgency>(["urgent", "high", "normal", "low"]);
const VALID_TOPIC_STATUS = new Set<TopicStatus>(["active", "archived", "cancelled"]);
const VALID_CHANGE_STAGE = new Set<ChangeStage>(["discuss", "execute", "accept", "archive"]);
const VALID_CHANGE_SUBSTAGE = new Set<ChangeSubstage>(["agent"]);
const VALID_CHANGE_STATUS = new Set<ChangeStatus>(["active", "archived", "merged", "cancelled"]);
const VALID_SPIKE_STATUS = new Set<SpikeStatus>(["active", "settled", "dropped"]);

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && KEBAB_ID_RE.test(value);
}

export function parseArchiveDirName(dirName: string): { date: string; id: string } | null {
  const match = ARCHIVE_DIR_RE.exec(dirName);
  if (!match || !match[1] || !match[2]) return null;
  return { date: match[1], id: match[2] };
}

/** Formats current (or supplied) instant as Beijing time (UTC+8) `YYYY-MM-DD`. */
export function formatBeijingDate(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isValidBranchName(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  if (value.startsWith("-") || value.startsWith("/") || value.endsWith("/")) return false;
  if (value.includes("..") || value.includes("//") || value.includes("@{") || value.includes("\\")) return false;
  if (/[\s~^:?*[\]\x00-\x1f\x7f]/.test(value)) return false;
  if (value.endsWith(".lock") || value.endsWith(".")) return false;
  return true;
}
function checkStringArray(
  value: unknown,
  field: string,
  itemCheck: (item: unknown) => boolean,
  itemDesc: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${field} 必须为数组`);
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!itemCheck(item)) {
      errors.push(`${field}[${i}] 必须为合法${itemDesc}`);
    } else if (typeof item === "string") {
      if (seen.has(item)) errors.push(`${field} 存在重复项 "${item}"`);
      seen.add(item);
    }
  }
}

function isCanonicalSubmodulePath(value: unknown): value is string {
  if (!isSafeRelativePath(value)) return false;
  if (value.startsWith("./") || value.endsWith("/") || value.includes("\\")) return false;
  return true;
}

const WORKFLOW_SUBMODULES_KEYS = new Set(["enabled", "ignore", "branches"]);
const SUBMODULE_PR_KEYS = new Set(["pr", "previousPrs"]);

function validateWorkflowSubmodules(value: unknown, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("submodules 必须为对象");
    return;
  }
  const subErrors: string[] = [];
  checkAllowedKeys(value, WORKFLOW_SUBMODULES_KEYS, subErrors);
  if (typeof value.enabled !== "boolean") {
    subErrors.push("enabled 必须为布尔值");
  }
  if (value.ignore !== undefined) {
    checkStringArray(value.ignore, "ignore", isCanonicalSubmodulePath, "规范化子模块相对路径", subErrors);
  }
  if (value.branches !== undefined) {
    if (!isPlainObject(value.branches)) {
      subErrors.push("branches 必须为对象");
    } else {
      for (const [k, v] of Object.entries(value.branches)) {
        if (!isCanonicalSubmodulePath(k)) {
          subErrors.push(`branches 键 "${k}" 必须为规范化子模块相对路径`);
        }
        if (!isValidBranchName(v)) {
          subErrors.push(`branches["${k}"] 必须为合法分支名`);
        }
      }
    }
  }
  for (const e of subErrors) errors.push(`submodules.${e}`);
}

function validateChangeSubmodulePrs(value: unknown, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("submodulePrs 必须为对象");
    return;
  }
  for (const [subPath, entry] of Object.entries(value)) {
    if (!isCanonicalSubmodulePath(subPath)) {
      errors.push(`submodulePrs 键 "${subPath}" 必须为规范化子模块相对路径`);
    }
    if (!isPlainObject(entry)) {
      errors.push(`submodulePrs["${subPath}"] 必须为对象`);
      continue;
    }
    const subErrors: string[] = [];
    checkAllowedKeys(entry, SUBMODULE_PR_KEYS, subErrors);
    if (!isValidHttpUrl(entry.pr)) {
      subErrors.push("pr 必须为合法的 http/https URL");
    }
    if (entry.previousPrs !== undefined) {
      checkStringArray(entry.previousPrs, "previousPrs", isValidHttpUrl, " http/https URL", subErrors);
    }
    for (const e of subErrors) errors.push(`submodulePrs["${subPath}"].${e}`);
  }
}

function validateTopicSubmodulePrs(value: unknown, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("submodulePrs 必须为对象");
    return;
  }
  for (const [subPath, urls] of Object.entries(value)) {
    if (!isCanonicalSubmodulePath(subPath)) {
      errors.push(`submodulePrs 键 "${subPath}" 必须为规范化子模块相对路径`);
    }
    checkStringArray(urls, `submodulePrs["${subPath}"]`, isValidHttpUrl, " http/https URL", errors);
  }
}

const WORKFLOW_KEYS = new Set([
  "schemaVersion",
  "integrationBranch",
  "releaseBranch",
  "openfolioUrl",
  "specsPath",
  "maxTrailSizeMb",
  "mediaStorage",
  "submodules",
  "documentRepo",
]);
const DOC_REPO_KEYS = new Set(["repository", "branch"]);

export function validateWorkflow(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, WORKFLOW_KEYS, errors);

  if (value.schemaVersion !== 2) errors.push("schemaVersion 必须为 2");
  if (!isValidBranchName(value.integrationBranch)) errors.push("integrationBranch 必须为合法分支名");
  if (!isValidBranchName(value.releaseBranch)) errors.push("releaseBranch 必须为合法分支名");
  if (
    isValidBranchName(value.integrationBranch) &&
    isValidBranchName(value.releaseBranch) &&
    value.integrationBranch === value.releaseBranch
  ) {
    errors.push("integrationBranch 与 releaseBranch 不能同名");
  }
  if (!isValidHttpUrl(value.openfolioUrl)) errors.push("openfolioUrl 必须为合法的 http/https 地址");
  if (!isSafeRelativePath(value.specsPath)) errors.push("specsPath 必须为合法的仓库相对路径");
  if (value.maxTrailSizeMb !== undefined) {
    if (
      typeof value.maxTrailSizeMb !== "number" ||
      !Number.isFinite(value.maxTrailSizeMb) ||
      value.maxTrailSizeMb <= 0 ||
      value.maxTrailSizeMb > 500
    ) {
      errors.push("maxTrailSizeMb 必须为 (0, 500] 范围内的有限正数");
    }
  }
  if (value.mediaStorage !== undefined) {
    errors.push(...validateMediaStorageConfig(value.mediaStorage));
  }
  if (value.submodules !== undefined) {
    validateWorkflowSubmodules(value.submodules, errors);
  }

  if (!isPlainObject(value.documentRepo)) {
    errors.push("documentRepo 必须为对象");
  } else {
    checkAllowedKeys(value.documentRepo, DOC_REPO_KEYS, errors);
    if (!isNonEmptyString(value.documentRepo.repository)) {
      errors.push("documentRepo.repository 不能为空");
    }
    if (!isValidBranchName(value.documentRepo.branch)) {
      errors.push("documentRepo.branch 必须为合法分支名");
    }
  }
  return errors;
}

export function assertWorkflow(value: unknown): asserts value is WorkflowConfig {
  const errors = validateWorkflow(value);
  if (errors.length > 0) {
    throw new Error(errors.join("；"));
  }
}

const MULTICA_ISSUE_REF_KEYS = new Set(["id", "identifier", "url"]);

function validateMulticaIssueRef(value: unknown, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("multica 必须为对象");
    return;
  }
  const subErrors: string[] = [];
  checkAllowedKeys(value, MULTICA_ISSUE_REF_KEYS, subErrors);
  if (!isNonEmptyString(value.id) || value.id !== value.id.trim() || value.id.length > 128) {
    subErrors.push("id 必须为非空字符串（长度不超过 128）");
  }
  if (!isNonEmptyString(value.identifier) || value.identifier !== value.identifier.trim() || value.identifier.length > 64) {
    subErrors.push("identifier 必须为非空字符串（长度不超过 64）");
  }
  if (!isValidHttpUrlNoCredentials(value.url)) {
    subErrors.push("url 必须为不含凭据的合法 http/https URL");
  }
  for (const e of subErrors) errors.push(`multica.${e}`);
}

const TOPIC_KEYS = new Set([
  "schemaVersion",
  "id",
  "title",
  "branch",
  "milestone",
  "status",
  "prs",
  "submodulePrs",
  "cancelReason",
  "multica",
]);

export function validateTopic(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, TOPIC_KEYS, errors);

  if (value.schemaVersion !== 2) errors.push("schemaVersion 必须为 2");
  if (!isValidId(value.id)) errors.push("id 必须为小写 kebab-case");
  if (!isNonEmptyString(value.title)) errors.push("title 不能为空");
  if (!isNonEmptyString(value.milestone)) errors.push("milestone 不能为空");
  if (typeof value.status !== "string" || !VALID_TOPIC_STATUS.has(value.status as TopicStatus)) {
    errors.push('status 必须为 "active" | "archived" | "cancelled"');
  }
  if (value.branch !== undefined) {
    if (!isValidBranchName(value.branch) || !value.branch.startsWith("topic/")) {
      errors.push("branch 必须以 topic/ 开头且为合法分支名");
    }
  }
  if (value.prs !== undefined) {
    checkStringArray(value.prs, "prs", isValidHttpUrl, " http/https URL", errors);
  }
  if (value.submodulePrs !== undefined) {
    validateTopicSubmodulePrs(value.submodulePrs, errors);
  }
  if (value.status === "cancelled" && !isNonEmptyString(value.cancelReason)) {
    errors.push("status 为 cancelled 时 cancelReason 不能为空");
  }
  if (value.cancelReason !== undefined && !isNonEmptyString(value.cancelReason)) {
    errors.push("cancelReason 不能为空字符串");
  }
  if (value.multica !== undefined) {
    validateMulticaIssueRef(value.multica, errors);
  }
  return errors;
}

const CHANGE_KEYS = new Set([
  "schemaVersion",
  "id",
  "title",
  "topic",
  "parent",
  "children",
  "spikes",
  "dependsOn",
  "branch",
  "stage",
  "substage",
  "status",
  "pr",
  "previousPrs",
  "submodulePrs",
  "types",
  "urgency",
  "cancelReason",
  "multica",
]);

export function validateChange(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, CHANGE_KEYS, errors);

  if (value.schemaVersion !== 2) errors.push("schemaVersion 必须为 2");
  if (!isValidId(value.id)) errors.push("id 必须为小写 kebab-case");
  if (!isNonEmptyString(value.title)) errors.push("title 不能为空");
  if (value.topic !== undefined && !isValidId(value.topic)) errors.push("topic 必须为合法 id");
  if (value.parent !== undefined) {
    if (!isValidId(value.parent)) errors.push("parent 必须为合法 id");
    else if (value.parent === value.id) errors.push("parent 不能指向自身");
  }
  if (value.children !== undefined) {
    checkStringArray(value.children, "children", isValidId, " Change id", errors);
  }
  if (value.spikes !== undefined) {
    checkStringArray(value.spikes, "spikes", isValidId, " Spike id", errors);
  }
  if (value.dependsOn !== undefined) {
    checkStringArray(value.dependsOn, "dependsOn", isValidId, " Change id", errors);
    if (Array.isArray(value.dependsOn) && typeof value.id === "string" && value.dependsOn.includes(value.id)) {
      errors.push("dependsOn 不能包含自身");
    }
  }
  if (!isValidBranchName(value.branch) || !value.branch.startsWith("change/")) {
    errors.push("branch 必须以 change/ 开头且为合法分支名");
  }
  if (typeof value.stage !== "string" || !VALID_CHANGE_STAGE.has(value.stage as ChangeStage)) {
    errors.push('stage 必须为 "discuss" | "execute" | "accept" | "archive"');
  }
  if (value.substage !== undefined) {
    if (typeof value.substage !== "string" || !VALID_CHANGE_SUBSTAGE.has(value.substage as ChangeSubstage)) {
      errors.push('substage 必须为 "agent"');
    } else if (value.status !== "active") {
      errors.push('仅 status 为 "active" 时允许设置 substage');
    }
  }
  if (typeof value.status !== "string" || !VALID_CHANGE_STATUS.has(value.status as ChangeStatus)) {
    errors.push('status 必须为 "active" | "archived" | "merged" | "cancelled"');
  }
  if (value.pr !== undefined && !isValidHttpUrl(value.pr)) {
    errors.push("pr 必须为合法的 http/https URL");
  }
  if (value.previousPrs !== undefined) {
    checkStringArray(value.previousPrs, "previousPrs", isValidHttpUrl, " http/https URL", errors);
  }
  if (value.submodulePrs !== undefined) {
    validateChangeSubmodulePrs(value.submodulePrs, errors);
  }
  if (value.types !== undefined) {
    checkStringArray(value.types, "types", isNonEmptyString, "非空字符串", errors);
  }
  if (value.urgency !== undefined && (typeof value.urgency !== "string" || !VALID_URGENCY.has(value.urgency as Urgency))) {
    errors.push('urgency 必须为 "urgent" | "high" | "normal" | "low"');
  }
  if ((value.status === "archived" || value.status === "merged") && value.stage !== "archive") {
    errors.push(`status 为 ${value.status} 时 stage 必须为 "archive"`);
  }
  if (value.status === "active" && value.stage === "archive") {
    errors.push('status 为 active 时 stage 不能为 "archive"');
  }
  if (value.status === "cancelled" && !isNonEmptyString(value.cancelReason)) {
    errors.push("status 为 cancelled 时 cancelReason 不能为空");
  }
  if (value.cancelReason !== undefined && !isNonEmptyString(value.cancelReason)) {
    errors.push("cancelReason 不能为空字符串");
  }
  if (value.multica !== undefined) {
    validateMulticaIssueRef(value.multica, errors);
  }
  return errors;
}

const SPIKE_KEYS = new Set([
  "schemaVersion",
  "id",
  "title",
  "topic",
  "change",
  "branch",
  "status",
  "summary",
  "multica",
]);

export function validateSpike(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, SPIKE_KEYS, errors);

  if (value.schemaVersion !== 2) errors.push("schemaVersion 必须为 2");
  if (!isValidId(value.id)) errors.push("id 必须为小写 kebab-case");
  if (!isNonEmptyString(value.title)) errors.push("title 不能为空");
  if (value.topic !== undefined && !isValidId(value.topic)) errors.push("topic 必须为合法 id");
  if (value.change !== undefined && !isValidId(value.change)) errors.push("change 必须为合法 id");
  if (!isValidBranchName(value.branch) || !value.branch.startsWith("spike/")) {
    errors.push("branch 必须以 spike/ 开头且为合法分支名");
  }
  if (typeof value.status !== "string" || !VALID_SPIKE_STATUS.has(value.status as SpikeStatus)) {
    errors.push('status 必须为 "active" | "settled" | "dropped"');
  }
  if (value.status === "active" && value.summary !== undefined) {
    errors.push("status 为 active 时不应填写 summary");
  }
  if ((value.status === "settled" || value.status === "dropped") && !isNonEmptyString(value.summary)) {
    errors.push(`status 为 ${value.status} 时 summary 不能为空`);
  }
  if (value.multica !== undefined) {
    validateMulticaIssueRef(value.multica, errors);
  }
  return errors;
}

export type AnyEntityState = TopicState | ChangeState | SpikeState;
