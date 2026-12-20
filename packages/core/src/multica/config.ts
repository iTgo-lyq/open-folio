import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isSafeFirstLevelDocName } from "../share.ts";
import type {
  ChangeState,
  EntityKind,
  MulticaConfig,
  MulticaEntityConfig,
  SpikeState,
  TopicState,
  Urgency,
} from "../types.ts";
import { checkAllowedKeys, isNonEmptyString, isPlainObject, isValidHttpUrlNoCredentials } from "../validation.ts";
import type { MulticaPriority } from "./client.ts";

export const MULTICA_CONFIG_FILENAME = "multica.json";

export const DEFAULT_MULTICA_STATUS_MAP: Record<EntityKind, Readonly<Record<string, string>>> = {
  topic: {
    active: "in_progress",
    archived: "done",
    cancelled: "cancelled",
  },
  change: {
    discuss: "discuss",
    execute: "execute",
    accept: "accept",
    archived: "pending_merge",
    merged: "done",
    cancelled: "cancelled",
  },
  spike: {
    active: "in_progress",
    settled: "done",
    dropped: "cancelled",
  },
};

export const DEFAULT_MULTICA_SUMMARY_DOCS: Record<EntityKind, readonly string[]> = {
  topic: ["overview.md"],
  change: ["summary.md", "requirement.md"],
  spike: ["notes.md"],
};

const ROOT_KEYS = new Set([
  "schemaVersion",
  "serverUrl",
  "webUrl",
  "workspaceId",
  "workspaceSlug",
  "profile",
  "bindingProperty",
  "projects",
]);

const PROJECTS_KEYS = new Set(["topic", "change", "spike"]);
const ENTITY_CONFIG_KEYS = new Set(["projectId", "summaryDocs", "statusMap"]);
const CHANGE_ENTITY_CONFIG_KEYS = new Set(["projectId", "summaryDocs", "statusMap", "agentLabelId", "blockedLabelId"]);

const WORKSPACE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STATUS_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const BINDING_PROP_FORBIDDEN_RE = /[=<>!~]/;
const MAX_SUMMARY_DOCS = 10;

function validateEntityConfig(
  kind: EntityKind,
  value: unknown,
  errors: string[],
): string | null {
  const prefix = `projects.${kind}`;
  if (!isPlainObject(value)) {
    errors.push(`${prefix} 必须为对象`);
    return null;
  }
  const subErrors: string[] = [];
  checkAllowedKeys(value, kind === "change" ? CHANGE_ENTITY_CONFIG_KEYS : ENTITY_CONFIG_KEYS, subErrors);
  for (const e of subErrors) errors.push(`${prefix}.${e}`);

  if (kind === "change") {
    for (const key of ["agentLabelId", "blockedLabelId"] as const) {
      const raw = value[key];
      if (raw !== undefined && (!isNonEmptyString(raw) || raw !== raw.trim() || raw.length > 128)) {
        errors.push(`${prefix}.${key} 必须为非空字符串（不含首尾空白，长度不超过 128）`);
      }
    }
    if (
      isNonEmptyString(value.agentLabelId) &&
      isNonEmptyString(value.blockedLabelId) &&
      value.agentLabelId === value.blockedLabelId
    ) {
      errors.push(`${prefix}.agentLabelId 与 ${prefix}.blockedLabelId 不能相同`);
    }
  }

  let projectId: string | null = null;
  if (!isNonEmptyString(value.projectId) || value.projectId !== value.projectId.trim()) {
    errors.push(`${prefix}.projectId 必须为非空字符串（不含首尾空白）`);
  } else {
    projectId = value.projectId;
  }

  if (value.summaryDocs !== undefined) {
    if (!Array.isArray(value.summaryDocs)) {
      errors.push(`${prefix}.summaryDocs 必须为字符串数组`);
    } else {
      if (value.summaryDocs.length > MAX_SUMMARY_DOCS) {
        errors.push(`${prefix}.summaryDocs 最多配置 ${MAX_SUMMARY_DOCS} 项`);
      }
      const seen = new Set<string>();
      for (let i = 0; i < value.summaryDocs.length; i++) {
        const item = value.summaryDocs[i];
        if (!isSafeFirstLevelDocName(item)) {
          errors.push(`${prefix}.summaryDocs[${i}] 必须为合法的第一层文件名`);
        } else if (seen.has(item)) {
          errors.push(`${prefix}.summaryDocs 存在重复项 "${item}"`);
        } else {
          seen.add(item);
        }
      }
    }
  }

  if (value.statusMap !== undefined) {
    if (!isPlainObject(value.statusMap)) {
      errors.push(`${prefix}.statusMap 必须为对象`);
    } else {
      const validKeys = DEFAULT_MULTICA_STATUS_MAP[kind];
      for (const [k, v] of Object.entries(value.statusMap)) {
        if (!Object.prototype.hasOwnProperty.call(validKeys, k)) {
          errors.push(`${prefix}.statusMap 包含未知状态键 "${k}"（允许：${Object.keys(validKeys).join(" | ")}）`);
          continue;
        }
        if (typeof v !== "string" || !STATUS_KEY_RE.test(v)) {
          errors.push(`${prefix}.statusMap.${k} 必须为合法 Multica status key`);
        }
      }
    }
  }

  return projectId;
}

export function validateMulticaConfig(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, ROOT_KEYS, errors);

  if (value.schemaVersion !== 2) {
    errors.push("schemaVersion 必须为 2");
  }
  if (!isValidHttpUrlNoCredentials(value.serverUrl)) {
    errors.push("serverUrl 必须为不含凭据的合法 http/https URL");
  } else {
    const parsed = new URL(value.serverUrl);
    if (parsed.search || parsed.hash) {
      errors.push("serverUrl 不能包含查询参数或片段（#）");
    }
  }
  if (value.webUrl !== undefined) {
    if (!isValidHttpUrlNoCredentials(value.webUrl)) {
      errors.push("webUrl 必须为不含凭据的合法 http/https URL");
    } else {
      const parsed = new URL(value.webUrl);
      if (parsed.search || parsed.hash) {
        errors.push("webUrl 不能包含查询参数或片段（#）");
      }
    }
  }
  if (!isNonEmptyString(value.workspaceId) || value.workspaceId !== value.workspaceId.trim()) {
    errors.push("workspaceId 必须为非空字符串（不含首尾空白）");
  }
  if (typeof value.workspaceSlug !== "string" || !WORKSPACE_SLUG_RE.test(value.workspaceSlug)) {
    errors.push("workspaceSlug 必须为合法的 URL 路径段（字母/数字/连字符/下划线）");
  }
  if (value.profile !== undefined) {
    if (!isNonEmptyString(value.profile) || /\s/.test(value.profile)) {
      errors.push("profile 必须为不含空白字符的非空字符串");
    }
  }
  if (
    !isNonEmptyString(value.bindingProperty) ||
    value.bindingProperty !== value.bindingProperty.trim() ||
    BINDING_PROP_FORBIDDEN_RE.test(value.bindingProperty)
  ) {
    errors.push("bindingProperty 必须为非空字符串且不能包含 = < > ! ~");
  }

  if (!isPlainObject(value.projects)) {
    errors.push("projects 必须为对象");
  } else {
    const projKeyErrors: string[] = [];
    checkAllowedKeys(value.projects, PROJECTS_KEYS, projKeyErrors);
    for (const e of projKeyErrors) errors.push(`projects.${e}`);

    const seenProjects = new Map<string, EntityKind>();
    let configuredCount = 0;
    for (const kind of ["topic", "change", "spike"] as const) {
      if (value.projects[kind] === undefined) continue;
      configuredCount++;
      const projectId = validateEntityConfig(kind, value.projects[kind], errors);
      if (projectId) {
        const existingKind = seenProjects.get(projectId);
        if (existingKind) {
          errors.push(`projects.${kind}.projectId（"${projectId}"）与 projects.${existingKind}.projectId 重复，三类对象必须配置各自独立的项目 ID`);
        } else {
          seenProjects.set(projectId, kind);
        }
      }
    }
    if (configuredCount === 0) {
      errors.push("projects 至少需要配置 topic、change、spike 中的一项");
    }
  }

  return errors;
}

export type ReadMulticaConfigResult =
  | { exists: false }
  | { exists: true; config: MulticaConfig }
  | { exists: true; error: string };

export function readMulticaConfig(docDir: string): ReadMulticaConfigResult {
  const absPath = join(docDir, MULTICA_CONFIG_FILENAME);
  if (!existsSync(absPath)) return { exists: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err: unknown) {
    return {
      exists: true,
      error: `${MULTICA_CONFIG_FILENAME} JSON 解析失败（${(err as Error).message}）`,
    };
  }
  const issues = validateMulticaConfig(parsed);
  if (issues.length > 0) {
    return {
      exists: true,
      error: `${MULTICA_CONFIG_FILENAME} 校验失败：${issues.join("；")}`,
    };
  }
  return { exists: true, config: parsed as MulticaConfig };
}

export function getMulticaEntityConfig(config: MulticaConfig, kind: EntityKind): MulticaEntityConfig | undefined {
  return config.projects[kind];
}

export function buildMulticaIssueUrl(config: MulticaConfig, issueId: string): string {
  const base = (config.webUrl ?? config.serverUrl).replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(config.workspaceSlug)}/issues/${encodeURIComponent(issueId)}`;
}

export function resolveMulticaSummaryDocs(config: MulticaConfig, kind: EntityKind): readonly string[] {
  const entityCfg = config.projects[kind];
  if (entityCfg?.summaryDocs !== undefined) {
    return entityCfg.summaryDocs;
  }
  return DEFAULT_MULTICA_SUMMARY_DOCS[kind];
}

export function resolveTopicStatusKey(config: MulticaConfig, state: TopicState): string {
  const custom = config.projects.topic?.statusMap?.[state.status];
  return custom ?? DEFAULT_MULTICA_STATUS_MAP.topic[state.status] ?? "in_progress";
}

export function resolveChangeStatusKey(config: MulticaConfig, state: ChangeState): string {
  const stateKey = state.status === "active" ? state.stage : state.status;
  const custom = config.projects.change?.statusMap?.[stateKey];
  return custom ?? DEFAULT_MULTICA_STATUS_MAP.change[stateKey] ?? "discuss";
}

export function resolveSpikeStatusKey(config: MulticaConfig, state: SpikeState): string {
  const custom = config.projects.spike?.statusMap?.[state.status];
  return custom ?? DEFAULT_MULTICA_STATUS_MAP.spike[state.status] ?? "in_progress";
}

export function urgencyToMulticaPriority(urgency?: Urgency): MulticaPriority {
  if (urgency === "urgent" || urgency === "high" || urgency === "low") return urgency;
  if (urgency === "normal") return "medium";
  return "none";
}

export function multicaPriorityToUrgency(priority: MulticaPriority): Urgency | undefined {
  if (priority === "urgent" || priority === "high" || priority === "low") return priority;
  if (priority === "medium") return "normal";
  return undefined;
}
