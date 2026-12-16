import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import {
  formatBeijingDate,
  parseArchiveDirName,
  validateChange,
  validateSpike,
  validateTopic,
  validateWorkflow,
} from "./schema.ts";
import type {
  ChangeState,
  EntityKind,
  SpikeState,
  StoredRecord,
  TopicState,
  WorkflowConfig,
} from "./types.ts";

export const WORKFLOW_REL_PATH = ".spectrail/workflow.json";
export const DOCS_REL_DIR = ".spectrail/docs";

export interface LoadedStore {
  docDir: string;
  activeTopics: StoredRecord<TopicState>[];
  archivedTopics: StoredRecord<TopicState>[];
  activeChanges: StoredRecord<ChangeState>[];
  archivedChanges: StoredRecord<ChangeState>[];
  activeSpikes: StoredRecord<SpikeState>[];
  archivedSpikes: StoredRecord<SpikeState>[];
  errors: Array<{ path: string; errors: string[] }>;
}

export function readWorkflowConfig(repoRoot: string): {
  exists: boolean;
  config: WorkflowConfig | null;
  errors: string[];
} {
  const absPath = join(repoRoot, WORKFLOW_REL_PATH);
  if (!existsSync(absPath)) {
    return { exists: false, config: null, errors: ["缺少 .spectrail/workflow.json"] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err: unknown) {
    return {
      exists: true,
      config: null,
      errors: [`JSON 解析失败：${(err as Error).message}`],
    };
  }
  const errors = validateWorkflow(parsed);
  if (errors.length > 0) {
    return { exists: true, config: null, errors };
  }
  return { exists: true, config: parsed as WorkflowConfig, errors: [] };
}

export function requireWorkflowConfig(repoRoot: string): WorkflowConfig {
  const { exists, config, errors } = readWorkflowConfig(repoRoot);
  if (!exists || !config) {
    throw new SpecTrailError({
      code: "WORKFLOW_INVALID",
      message: exists
        ? `.spectrail/workflow.json 校验失败：${errors.join("；")}`
        : "缺少 .spectrail/workflow.json，请先参考接入指南创建配置。",
      nextCommand: "cli init",
    });
  }
  return config;
}

function readJsonDir<T extends { id: string; status: string }>(
  docDir: string,
  baseRel: string,
  kind: EntityKind,
  jsonFileName: string,
  archived: boolean,
  validator: (value: unknown) => string[],
  outErrors: Array<{ path: string; errors: string[] }>,
): StoredRecord<T>[] {
  const absBase = join(docDir, baseRel);
  if (!existsSync(absBase)) return [];
  const entries = readdirSync(absBase, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const records: StoredRecord<T>[] = [];
  for (const entry of entries) {
    const dirName = entry.name;
    const relDir = `${baseRel}/${dirName}`;
    const relJsonPath = `${relDir}/${jsonFileName}`;
    const absDir = join(docDir, relDir);
    const absJsonPath = join(docDir, relJsonPath);
    if (!existsSync(absJsonPath)) continue;

    let archiveDate: string | null = null;
    let expectedId = dirName;
    if (archived) {
      const parsedDir = parseArchiveDirName(dirName);
      if (!parsedDir) {
        outErrors.push({ path: relJsonPath, errors: [`归档目录名 "${dirName}" 不符合 YYYY-MM-DD-<id> 格式`] });
        continue;
      }
      archiveDate = parsedDir.date;
      expectedId = parsedDir.id;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(absJsonPath, "utf8"));
    } catch (err: unknown) {
      outErrors.push({ path: relJsonPath, errors: [`JSON 解析失败：${(err as Error).message}`] });
      continue;
    }
    const issues = validator(parsed);
    if (issues.length > 0) {
      outErrors.push({ path: relJsonPath, errors: issues });
      continue;
    }
    const state = parsed as T;
    if (state.id !== expectedId) {
      outErrors.push({ path: relJsonPath, errors: [`id "${state.id}" 与目录名 "${dirName}" 不一致`] });
      continue;
    }
    // Enforce directory <-> lifecycle status consistency (P0-12).
    if (!archived && state.status !== "active") {
      outErrors.push({ path: relJsonPath, errors: [`活跃目录中状态必须为 "active"，当前为 "${state.status}"`] });
      continue;
    }
    if (archived && state.status === "active") {
      outErrors.push({ path: relJsonPath, errors: ['归档目录中状态不能为 "active"'] });
      continue;
    }

    records.push({
      kind,
      id: state.id,
      dirName,
      archiveDate,
      archived,
      relDir,
      relJsonPath,
      absDir,
      absJsonPath,
      state,
    });
  }
  return records;
}

export function loadStore(docDir: string): LoadedStore {
  const errors: Array<{ path: string; errors: string[] }> = [];
  return {
    docDir,
    activeTopics: readJsonDir<TopicState>(docDir, "topics", "topic", "topic.json", false, validateTopic, errors),
    archivedTopics: readJsonDir<TopicState>(docDir, "archive/topics", "topic", "topic.json", true, validateTopic, errors),
    activeChanges: readJsonDir<ChangeState>(docDir, "changes", "change", "change.json", false, validateChange, errors),
    archivedChanges: readJsonDir<ChangeState>(docDir, "archive/changes", "change", "change.json", true, validateChange, errors),
    activeSpikes: readJsonDir<SpikeState>(docDir, "spikes", "spike", "spike.json", false, validateSpike, errors),
    archivedSpikes: readJsonDir<SpikeState>(docDir, "archive/spikes", "spike", "spike.json", true, validateSpike, errors),
    errors,
  };
}

/** Rejects write commands and CI gates when any state JSON in `.spectrail/docs` is corrupted or inconsistent. */
export function assertStoreHealthy(store: LoadedStore): void {
  if (store.errors.length === 0) return;
  const details = store.errors
    .map((e) => `  - ${DOCS_REL_DIR}/${e.path}：${e.errors.join("；")}`)
    .join("\n");
  throw new SpecTrailError({
    code: "GATE_FAILED",
    message: `文档仓存在损坏或状态不一致的 JSON 文件，请先修复后再操作：\n${details}`,
  });
}

/** Validates ID uniqueness across all currently active Topics, Changes, and Spikes (including raw dirs on disk). */
export function assertActiveIdAvailable(store: LoadedStore, id: string): void {
  const activeTopic = store.activeTopics.find((r) => r.id === id);
  if (activeTopic) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `标识 "${id}" 已被活跃 Topic 占用（${DOCS_REL_DIR}/${activeTopic.relDir}）。`,
    });
  }
  const activeChange = store.activeChanges.find((r) => r.id === id);
  if (activeChange) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `标识 "${id}" 已被活跃 Change 占用（${DOCS_REL_DIR}/${activeChange.relDir}）。`,
    });
  }
  const activeSpike = store.activeSpikes.find((r) => r.id === id);
  if (activeSpike) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `标识 "${id}" 已被活跃 Spike 占用（${DOCS_REL_DIR}/${activeSpike.relDir}）。`,
    });
  }
  // Guard against overwriting an existing active directory even if its JSON was corrupted or missing.
  for (const dir of ["topics", "changes", "spikes"] as const) {
    if (existsSync(join(store.docDir, dir, id))) {
      throw new SpecTrailError({
        code: "ALREADY_EXISTS",
        message: `目录 \`${DOCS_REL_DIR}/${dir}/${id}\` 已存在，请先核实处理。`,
      });
    }
  }
}

export function findActiveTopic(store: LoadedStore, id: string): StoredRecord<TopicState> | undefined {
  return store.activeTopics.find((r) => r.id === id);
}

export function findAnyTopic(store: LoadedStore, id: string): StoredRecord<TopicState> | undefined {
  return (
    findActiveTopic(store, id) ??
    [...store.archivedTopics].sort((a, b) => b.dirName.localeCompare(a.dirName)).find((r) => r.id === id || r.dirName === id)
  );
}

export function findActiveChange(store: LoadedStore, id: string): StoredRecord<ChangeState> | undefined {
  return store.activeChanges.find((r) => r.id === id);
}

/** Finds all archived Changes matching either exact `YYYY-MM-DD-<id>` or trailing `<id>`, sorted newest first. */
export function findArchivedChanges(store: LoadedStore, idOrDir: string): StoredRecord<ChangeState>[] {
  return store.archivedChanges
    .filter((r) => r.dirName === idOrDir || r.id === idOrDir)
    .sort((a, b) => b.dirName.localeCompare(a.dirName));
}

export function findAnyChange(store: LoadedStore, idOrDir: string): StoredRecord<ChangeState> | undefined {
  return findActiveChange(store, idOrDir) ?? findArchivedChanges(store, idOrDir)[0];
}

export function findActiveSpike(store: LoadedStore, id: string): StoredRecord<SpikeState> | undefined {
  return store.activeSpikes.find((r) => r.id === id);
}

export function findArchivedSpikes(store: LoadedStore, idOrDir: string): StoredRecord<SpikeState>[] {
  return store.archivedSpikes
    .filter((r) => r.dirName === idOrDir || r.id === idOrDir)
    .sort((a, b) => b.dirName.localeCompare(a.dirName));
}

export function findAnyEntity(
  store: LoadedStore,
  idOrDir: string,
): StoredRecord<TopicState> | StoredRecord<ChangeState> | StoredRecord<SpikeState> | undefined {
  const active =
    findActiveChange(store, idOrDir) ?? findActiveTopic(store, idOrDir) ?? findActiveSpike(store, idOrDir);
  if (active) return active;

  const archived = [
    ...findArchivedChanges(store, idOrDir),
    ...store.archivedTopics
      .filter((r) => r.dirName === idOrDir || r.id === idOrDir)
      .sort((a, b) => b.dirName.localeCompare(a.dirName)),
    ...findArchivedSpikes(store, idOrDir),
  ];
  return archived[0];
}

/**
 * Resolves the effective current status of a dependency Change ID (P0-13):
 * - Active record takes precedence (not merged)
 * - Any pending-merge `archived` record blocks (even if an older historical record was `merged`)
 * - Otherwise uses the latest archived record (must be `merged` to satisfy gate)
 */
export function resolveDependencyStatus(
  store: LoadedStore,
  depId: string,
): { satisfied: boolean; label: string } {
  const active = findActiveChange(store, depId);
  if (active) {
    return { satisfied: false, label: `active/${active.state.stage}` };
  }
  const archived = findArchivedChanges(store, depId);
  if (archived.length === 0) {
    return { satisfied: false, label: "未找到" };
  }
  const pending = archived.find((c) => c.state.status === "archived");
  if (pending) {
    return { satisfied: false, label: "archived/待合入" };
  }
  const latest = archived[0]!;
  if (latest.state.status === "merged") {
    return { satisfied: true, label: "merged" };
  }
  return { satisfied: false, label: latest.state.status };
}

/**
 * Unified direct-child closure check shared by `stage --to accept` and `change archive` (P0-15).
 * Every direct child must exist and be `merged` or `cancelled` (no active, pending-merge, or missing child).
 */
export function assertDirectChildrenClosed(
  store: LoadedStore,
  parentChange: Pick<ChangeState, "id" | "children">,
  actionLabel: string,
): void {
  const directChildIds = new Set<string>(parentChange.children ?? []);
  for (const c of store.activeChanges) {
    if (c.state.parent === parentChange.id) directChildIds.add(c.id);
  }
  for (const c of store.archivedChanges) {
    if (c.state.parent === parentChange.id && c.state.status === "archived") directChildIds.add(c.id);
  }

  const blockingChildren: string[] = [];
  for (const childId of directChildIds) {
    const activeChild = findActiveChange(store, childId);
    if (activeChild) {
      blockingChildren.push(`\`${childId}\`(active/${activeChild.state.stage})`);
      continue;
    }
    const archivedMatches = findArchivedChanges(store, childId);
    if (archivedMatches.length === 0) {
      blockingChildren.push(`\`${childId}\`(记录缺失)`);
      continue;
    }
    const pendingArchived = archivedMatches.find((c) => c.state.status === "archived");
    if (pendingArchived) {
      blockingChildren.push(`\`${childId}\`(archived/待合入)`);
    }
  }
  if (blockingChildren.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `父 Change \`${parentChange.id}\` ${actionLabel}要求全部直接子项均已合入（merged）或取消（cancelled），当前未闭环子项：${blockingChildren.join("、")}。`,
    });
  }
}

/**
 * Recursive target branch resolution:
 * `parent -> parent.branch`; else `topic with dedicated branch -> topic.branch`; else `integrationBranch`.
 */
export function resolveChangeTargetBranch(
  change: Pick<ChangeState, "parent" | "topic">,
  store: LoadedStore,
  workflow: WorkflowConfig,
): string {
  if (change.parent) {
    const parentRec = findAnyChange(store, change.parent);
    return parentRec ? parentRec.state.branch : `change/${change.parent}`;
  }
  if (change.topic) {
    const topicRec = findAnyTopic(store, change.topic);
    if (topicRec?.state.branch) return topicRec.state.branch;
  }
  return workflow.integrationBranch;
}

export function getUpstreamTrailDirs(
  record: StoredRecord<TopicState> | StoredRecord<ChangeState> | StoredRecord<SpikeState>,
  store: LoadedStore,
): string[] {
  const trails: string[] = [];
  const visited = new Set<string>();

  let currentChange: StoredRecord<ChangeState> | undefined;
  let topicId: string | undefined;

  if (record.kind === "spike") {
    const spike = record.state as SpikeState;
    if (spike.change) {
      currentChange = findAnyChange(store, spike.change);
      if (currentChange) trails.push(`${DOCS_REL_DIR}/${currentChange.relDir}`);
    }
    topicId = spike.topic ?? currentChange?.state.topic;
  } else if (record.kind === "change") {
    currentChange = record as StoredRecord<ChangeState>;
    topicId = currentChange.state.topic;
  }

  while (currentChange?.state.parent && !visited.has(currentChange.state.parent)) {
    visited.add(currentChange.state.parent);
    const parentRec = findAnyChange(store, currentChange.state.parent);
    if (!parentRec) break;
    trails.push(`${DOCS_REL_DIR}/${parentRec.relDir}`);
    if (!topicId && parentRec.state.topic) topicId = parentRec.state.topic;
    currentChange = parentRec;
  }

  if (topicId) {
    const topicRec = findAnyTopic(store, topicId);
    if (topicRec) trails.push(`${DOCS_REL_DIR}/${topicRec.relDir}`);
  }
  return trails;
}

/**
 * Checks for cycles in the unified wait graph combining:
 * - parent waiting on child (`parent -> child`)
 * - change waiting on prerequisite (`change -> dependsOn`)
 */
export function detectWaitGraphCycle(changes: readonly ChangeState[]): string[] | null {
  const byId = new Map<string, ChangeState>();
  for (const ch of changes) {
    if (ch.status === "active" || ch.status === "archived") {
      byId.set(ch.id, ch);
    }
  }

  const adj = new Map<string, Set<string>>();
  const ensure = (id: string): Set<string> => {
    let set = adj.get(id);
    if (!set) {
      set = new Set();
      adj.set(id, set);
    }
    return set;
  };

  for (const ch of byId.values()) {
    ensure(ch.id);
    if (ch.parent && byId.has(ch.parent)) {
      ensure(ch.parent).add(ch.id);
    }
    for (const dep of ch.dependsOn ?? []) {
      if (byId.has(dep)) {
        ensure(ch.id).add(dep);
      }
    }
  }

  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (node: string): string[] | null => {
    color.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(next);
        return [...stack.slice(idx), next];
      }
      if (state === 0) {
        const cycle = dfs(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    color.set(node, 2);
    return null;
  };

  for (const id of byId.keys()) {
    if ((color.get(id) ?? 0) === 0) {
      const cycle = dfs(id);
      if (cycle) return cycle;
    }
  }
  return null;
}

export function getActiveDescendantChanges(store: LoadedStore, rootId: string): StoredRecord<ChangeState>[] {
  const result: StoredRecord<ChangeState>[] = [];
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const ch of store.activeChanges) {
      if (ch.state.parent === curr && !visited.has(ch.id)) {
        visited.add(ch.id);
        result.push(ch);
        queue.push(ch.id);
      }
    }
  }
  return result;
}

/**
 * Checks if a specific archived child Change record belongs to `focusRecord`'s descendant tree
 * by walking actual parent links without conflating same-ID historical records under different parents (P1-13).
 */
export function isArchivedRecordRelevantToFocus(
  candidate: StoredRecord<ChangeState>,
  focus: StoredRecord<ChangeState>,
  store: LoadedStore,
): boolean {
  if (candidate.dirName === focus.dirName) return false;
  // Direct sibling under the same parent.
  if (focus.state.parent && candidate.state.parent === focus.state.parent) return true;

  // Walk upward from candidate's parent chain to see if it reaches focus.id.
  const visited = new Set<string>([candidate.dirName]);
  let parentId = candidate.state.parent;
  while (parentId) {
    if (parentId === focus.id) return true;
    const parentRec = findActiveChange(store, parentId) ?? findArchivedChanges(store, parentId)[0];
    if (!parentRec || visited.has(parentRec.dirName)) break;
    visited.add(parentRec.dirName);
    parentId = parentRec.state.parent;
  }
  return false;
}

export function getActiveLinkedSpikes(store: LoadedStore, changeId: string): StoredRecord<SpikeState>[] {
  return store.activeSpikes.filter((s) => s.state.change === changeId);
}

/** Checks if a Change Trail directory contains at least one non-empty, non-JSON process trace file (P1-5). */
export function hasNonJsonTrailTrace(trailAbsDir: string): boolean {
  if (!existsSync(trailAbsDir)) return false;
  const walk = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === ".DS_Store" ||
        entry.name === ".gitkeep" ||
        entry.name.startsWith(".") ||
        entry.name.endsWith("~") ||
        entry.name.includes(".tmp.")
      ) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (walk(full)) return true;
      } else if (entry.isFile()) {
        if (entry.name !== "change.json" && !entry.name.endsWith(".json")) {
          try {
            if (statSync(full).size > 0) return true;
          } catch {
            // ignore
          }
        }
      }
    }
    return false;
  };
  return walk(trailAbsDir);
}

export function writeJsonAtomic(absPath: string, data: unknown): void {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    renameSync(tmpPath, absPath);
  } catch (err: unknown) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function buildArchiveDirName(
  docDir: string,
  pluralKind: "topics" | "changes" | "spikes",
  id: string,
  now?: Date,
): string {
  const date = formatBeijingDate(now);
  const candidate = `${date}-${id}`;
  const full = join(docDir, "archive", pluralKind, candidate);
  if (existsSync(full)) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `归档目录已存在：${DOCS_REL_DIR}/archive/${pluralKind}/${candidate}`,
    });
  }
  return candidate;
}

export function moveDir(fromAbs: string, toAbs: string): void {
  mkdirSync(dirname(toAbs), { recursive: true });
  renameSync(fromAbs, toAbs);
}

export function removeDir(absDir: string): void {
  rmSync(absDir, { recursive: true, force: true });
}

export function pruneEmptyKeys<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/** Atomically writes a JSON state object after stripping undefined optional keys. */
export function writeJsonClean<T extends object>(absPath: string, data: T): void {
  writeJsonAtomic(absPath, pruneEmptyKeys(data));
}

/** Adds or removes an ID in a Change's `children` or `spikes` array and writes `change.json` if changed. */
export function updateChangeArrayField(
  changeRec: StoredRecord<ChangeState>,
  field: "children" | "spikes",
  op: "add" | "remove",
  itemId: string,
): boolean {
  const current = changeRec.state[field] ?? [];
  let nextArr: string[];
  if (op === "add") {
    if (current.includes(itemId)) return false;
    nextArr = [...current, itemId];
  } else {
    if (!current.includes(itemId)) return false;
    nextArr = current.filter((id) => id !== itemId);
  }
  const updated: ChangeState = {
    ...changeRec.state,
    [field]: nextArr.length > 0 ? nextArr : undefined,
  };
  writeJsonClean(changeRec.absJsonPath, updated);
  return true;
}
