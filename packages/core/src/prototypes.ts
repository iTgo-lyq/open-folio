import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import {
  isNonEmptyString,
  isSafeRelativeTarget,
  isValidHttpUrlNoCredentials,
  isValidId,
  parseArchiveDirName,
  splitRelativeTarget,
} from "./schema.ts";
import type {
  PrototypeGroupNode,
  PrototypeLeafNode,
  PrototypeNode,
  PrototypesConfig,
  PrototypeViewportKey,
  PrototypeViewportTarget,
} from "./types.ts";

export const PROTOTYPES_FILENAME = "prototypes.json";
export const DEFAULT_MAX_TRAIL_SIZE_MB = 20;
export const MAX_PROTOTYPE_TREE_DEPTH = 16;
export const MAX_PROTOTYPE_NODES = 500;

const ROOT_KEYS = new Set(["schemaVersion", "nodes"]);
const GROUP_KEYS = new Set(["id", "title", "description", "children"]);
const LEAF_KEYS = new Set(["id", "title", "description", "type", "source", "viewports"]);
const SOURCE_TRAIL_KEYS = new Set(["kind", "id"]);
const SOURCE_URL_KEYS = new Set(["kind"]);
const VIEWPORT_KEYS: readonly PrototypeViewportKey[] = ["pc", "ipad", "mobile"];
const VIEWPORT_KEY_SET = new Set<string>(VIEWPORT_KEYS);
const THEME_KEYS = ["light", "dark"] as const;
const THEME_KEY_SET = new Set<string>(THEME_KEYS);

function validateSingleViewportTarget(
  target: unknown,
  isUrlSource: boolean,
  label: string,
  errors: string[],
): void {
  if (isUrlSource) {
    if (!isValidHttpUrlNoCredentials(target)) {
      errors.push(`${label} 必须为合法且不含凭据的 http/https URL（≤ 2048 字符）`);
    }
  } else if (!isSafeRelativeTarget(target)) {
    errors.push(`${label} 必须为安全的 Trail 相对文件路径（禁止 /、.. 与目录形式，可附带 ?query/#hash）`);
  }
}

function viewportTargetEntries(
  target: PrototypeViewportTarget,
): Array<{ theme?: "light" | "dark"; raw: string }> {
  if (typeof target === "string") return [{ raw: target }];
  return [
    { theme: "light", raw: target.light },
    { theme: "dark", raw: target.dark },
  ];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPrototypeGroupNode(node: PrototypeNode): node is PrototypeGroupNode {
  return "children" in node;
}

export function isValidPrototypeSourceId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return isValidId(value) || parseArchiveDirName(value) !== null;
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  errors: string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) errors.push(`${prefix}: 存在未定义字段 "${key}"`);
  }
}

export function validatePrototypesConfig(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, ROOT_KEYS, "prototypes.json", errors);

  if (value.schemaVersion !== 2) errors.push("schemaVersion 必须为 2");
  if (!Array.isArray(value.nodes)) {
    errors.push("nodes 必须为数组");
    return errors;
  }

  const seenIds = new Set<string>();
  let totalNodes = 0;

  const visitNodes = (nodes: unknown[], pathLabel: string, depth: number): void => {
    if (depth > MAX_PROTOTYPE_TREE_DEPTH) {
      errors.push(`${pathLabel}: 嵌套层级超过上限（最大 ${MAX_PROTOTYPE_TREE_DEPTH} 层）`);
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      totalNodes++;
      if (totalNodes > MAX_PROTOTYPE_NODES) {
        errors.push(`节点总数超过上限（最大 ${MAX_PROTOTYPE_NODES} 个）`);
        return;
      }
      const item = nodes[i];
      const label = `${pathLabel}[${i}]`;
      if (!isPlainObject(item)) {
        errors.push(`${label}: 必须为对象`);
        continue;
      }

      const id = item.id;
      const nodeLabel = typeof id === "string" && id.trim() ? `${label}(${id})` : label;
      if (!isValidId(id)) {
        errors.push(`${nodeLabel}: id 必须为小写 kebab-case`);
      } else if (seenIds.has(id)) {
        errors.push(`${nodeLabel}: 节点 id "${id}" 在树中重复（必须全局唯一）`);
      } else {
        seenIds.add(id);
      }

      if (!isNonEmptyString(item.title)) {
        errors.push(`${nodeLabel}: title 不能为空`);
      }
      if (item.description !== undefined && typeof item.description !== "string") {
        errors.push(`${nodeLabel}: description 必须为字符串`);
      }

      const hasChildren = "children" in item;
      const hasLeafFields = "type" in item || "source" in item || "viewports" in item;
      if (hasChildren && hasLeafFields) {
        errors.push(`${nodeLabel}: 分组节点（children）与叶子节点（type/source/viewports）互斥，不能同时存在`);
        continue;
      }
      if (!hasChildren && !hasLeafFields) {
        errors.push(`${nodeLabel}: 必须为分组节点（含 children）或叶子节点（含 type/source/viewports）`);
        continue;
      }

      if (hasChildren) {
        checkAllowedKeys(item, GROUP_KEYS, nodeLabel, errors);
        if (!Array.isArray(item.children)) {
          errors.push(`${nodeLabel}: children 必须为数组`);
        } else {
          visitNodes(item.children, `${nodeLabel}.children`, depth + 1);
        }
        continue;
      }

      checkAllowedKeys(item, LEAF_KEYS, nodeLabel, errors);
      if (item.type !== "image" && item.type !== "html") {
        errors.push(`${nodeLabel}: type 必须为 "image" 或 "html"`);
      }

      let isUrlSource = false;
      if (!isPlainObject(item.source)) {
        errors.push(`${nodeLabel}: source 必须为对象`);
      } else {
        const kind = item.source.kind;
        if (kind === "url") {
          isUrlSource = true;
          checkAllowedKeys(item.source, SOURCE_URL_KEYS, `${nodeLabel}.source`, errors);
        } else if (kind === "change" || kind === "spike") {
          checkAllowedKeys(item.source, SOURCE_TRAIL_KEYS, `${nodeLabel}.source`, errors);
          if (!isValidPrototypeSourceId(item.source.id)) {
            errors.push(`${nodeLabel}: source.id 必须为合法 <id> 或 YYYY-MM-DD-<id>`);
          }
        } else {
          errors.push(`${nodeLabel}: source.kind 必须为 "change" | "spike" | "url"`);
        }
      }

      if (!isPlainObject(item.viewports)) {
        errors.push(`${nodeLabel}: viewports 必须为对象`);
      } else {
        checkAllowedKeys(item.viewports, VIEWPORT_KEY_SET, `${nodeLabel}.viewports`, errors);
        let configured = 0;
        for (const vp of VIEWPORT_KEYS) {
          const target = item.viewports[vp];
          if (target === undefined) continue;
          configured++;
          if (typeof target === "string") {
            validateSingleViewportTarget(target, isUrlSource, `${nodeLabel}: viewports.${vp}`, errors);
          } else if (isPlainObject(target)) {
            checkAllowedKeys(target, THEME_KEY_SET, `${nodeLabel}.viewports.${vp}`, errors);
            for (const theme of THEME_KEYS) {
              if (target[theme] === undefined) {
                errors.push(`${nodeLabel}: viewports.${vp}.${theme} 不能为空（明暗双链接须同时配置 light 与 dark）`);
              } else {
                validateSingleViewportTarget(
                  target[theme],
                  isUrlSource,
                  `${nodeLabel}: viewports.${vp}.${theme}`,
                  errors,
                );
              }
            }
          } else {
            errors.push(`${nodeLabel}: viewports.${vp} 必须为字符串或 { light, dark } 对象`);
          }
        }
        if (configured === 0) {
          errors.push(`${nodeLabel}: viewports 至少需要配置 pc / ipad / mobile 中的一项`);
        }
      }
    }
  };

  visitNodes(value.nodes, "nodes", 1);
  return errors;
}

export function walkPrototypeLeaves(
  nodes: readonly PrototypeNode[],
  visitor: (leaf: PrototypeLeafNode) => void,
): void {
  for (const node of nodes) {
    if (isPrototypeGroupNode(node)) {
      walkPrototypeLeaves(node.children, visitor);
    } else {
      visitor(node);
    }
  }
}

export function resolvePrototypeTrailDir(
  docDir: string,
  source: { kind: "change" | "spike"; id: string },
  options?: { virtualMoves?: ReadonlyMap<string, string> },
): { relDir?: string; error?: string } {
  const plural = source.kind === "change" ? "changes" : "spikes";
  const moves = options?.virtualMoves;

  const dirExists = (relDir: string): boolean => {
    if (moves) {
      if (moves.has(relDir)) return false;
      for (const dest of moves.values()) {
        if (dest === relDir) return true;
      }
    }
    const abs = join(docDir, relDir);
    if (!existsSync(abs)) return false;
    try {
      return lstatSync(abs).isDirectory();
    } catch {
      return false;
    }
  };

  const listArchiveDirs = (): string[] => {
    const set = new Set<string>();
    const archiveBase = join(docDir, "archive", plural);
    if (existsSync(archiveBase)) {
      for (const entry of readdirSync(archiveBase, { withFileTypes: true })) {
        if (entry.isDirectory()) set.add(entry.name);
      }
    }
    if (moves) {
      const prefix = `archive/${plural}/`;
      for (const [from, to] of moves) {
        if (from.startsWith(prefix)) set.delete(from.slice(prefix.length));
        if (to.startsWith(prefix)) set.add(to.slice(prefix.length));
      }
    }
    return [...set].sort();
  };

  if (parseArchiveDirName(source.id)) {
    const relDir = `archive/${plural}/${source.id}`;
    if (dirExists(relDir)) return { relDir };
    return { error: `归档 Trail 目录 \`${relDir}\` 不存在` };
  }

  const activeRelDir = `${plural}/${source.id}`;
  if (dirExists(activeRelDir)) {
    return { relDir: activeRelDir };
  }

  const archiveMatches = listArchiveDirs().filter((name) => {
    const parsed = parseArchiveDirName(name);
    return parsed?.id === source.id;
  });

  if (archiveMatches.length === 1) {
    return { relDir: `archive/${plural}/${archiveMatches[0]}` };
  }
  if (archiveMatches.length > 1) {
    return {
      error: `简写 ${source.kind} id "${source.id}" 命中多个历史归档（${archiveMatches.join("、")}），请显式改写为 YYYY-MM-DD-<id>`,
    };
  }
  return { error: `未找到对应的 ${source.kind} Trail（\`${activeRelDir}\` 或归档目录）` };
}

export function validatePrototypesFiles(
  docDir: string,
  config: PrototypesConfig,
  options?: {
    virtualMoves?: ReadonlyMap<string, string>;
    filterLeaf?: (leaf: PrototypeLeafNode) => boolean;
  },
): string[] {
  const errors: string[] = [];
  const moves = options?.virtualMoves;
  const filterLeaf = options?.filterLeaf;

  const mapPhysicalRelDir = (logicalRelDir: string): string => {
    if (!moves) return logicalRelDir;
    for (const [from, to] of moves) {
      if (to === logicalRelDir) return from;
    }
    return logicalRelDir;
  };

  walkPrototypeLeaves(config.nodes, (leaf) => {
    if (leaf.source.kind === "url") return;
    if (filterLeaf && !filterLeaf(leaf)) return;
    const resolved = resolvePrototypeTrailDir(docDir, leaf.source, options);
    if (!resolved.relDir) {
      errors.push(`原型 "${leaf.id}"：${resolved.error ?? "来源 Trail 不存在"}`);
      return;
    }
    const physicalRelDir = mapPhysicalRelDir(resolved.relDir);
    for (const vp of VIEWPORT_KEYS) {
      const vpTarget = leaf.viewports[vp];
      if (!vpTarget) continue;
      for (const entry of viewportTargetEntries(vpTarget)) {
        const { filePath } = splitRelativeTarget(entry.raw);
        const vpLabel = entry.theme ? `${vp}.${entry.theme}` : vp;
        const absTarget = join(docDir, physicalRelDir, filePath);
        if (!existsSync(absTarget)) {
          errors.push(`原型 "${leaf.id}"（${vpLabel}）：目标文件不存在（\`${resolved.relDir}/${filePath}\`）`);
          continue;
        }
        let stat;
        try {
          stat = lstatSync(absTarget);
        } catch {
          errors.push(`原型 "${leaf.id}"（${vpLabel}）：无法读取目标文件（\`${resolved.relDir}/${filePath}\`）`);
          continue;
        }
        if (stat.isSymbolicLink()) {
          errors.push(`原型 "${leaf.id}"（${vpLabel}）：禁止使用符号链接作为原型目标（\`${resolved.relDir}/${filePath}\`）`);
        } else if (!stat.isFile()) {
          errors.push(`原型 "${leaf.id}"（${vpLabel}）：必须指向具体文件，禁止指向目录（\`${resolved.relDir}/${filePath}\`）`);
        }
      }
    }
  });

  return errors;
}

export function readAndValidatePrototypes(
  docDir: string,
): { exists: false } | { exists: true; raw: string; config: PrototypesConfig } {
  const absPath = join(docDir, PROTOTYPES_FILENAME);
  if (!existsSync(absPath)) return { exists: false };

  let raw: string;
  try {
    raw = readFileSync(absPath, "utf8");
  } catch (err: unknown) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `读取 ${PROTOTYPES_FILENAME} 失败：${(err as Error).message}`,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `${PROTOTYPES_FILENAME} JSON 解析失败（${(err as Error).message}），请先修复后再重试。`,
    });
  }

  const issues = validatePrototypesConfig(parsed);
  if (issues.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `${PROTOTYPES_FILENAME} Schema 校验失败，请先修复后再重试：\n${issues.map((e) => `  - ${e}`).join("\n")}`,
    });
  }

  return { exists: true, raw, config: parsed as PrototypesConfig };
}

export function findPrototypeReferencesByRelDir(
  docDir: string,
  kind: "change" | "spike",
  targetRelDir: string,
): PrototypeLeafNode[] {
  const loaded = readAndValidatePrototypes(docDir);
  if (!loaded.exists) return [];

  const matches: PrototypeLeafNode[] = [];
  walkPrototypeLeaves(loaded.config.nodes, (leaf) => {
    if (leaf.source.kind !== kind) return;
    const resolved = resolvePrototypeTrailDir(docDir, leaf.source);
    if (resolved.relDir === targetRelDir) {
      matches.push(leaf);
    }
  });
  return matches;
}

export interface PrototypeRewritePlan {
  changed: boolean;
  count: number;
  originalContent?: string;
  nextContent?: string;
  nextConfig?: PrototypesConfig;
}

export function planPrototypeIdRewrite(
  docDir: string,
  kind: "change" | "spike",
  fromId: string,
  toId: string,
  options?: { onlyMatchingRelDir?: string },
): PrototypeRewritePlan {
  const loaded = readAndValidatePrototypes(docDir);
  if (!loaded.exists) return { changed: false, count: 0 };

  let count = 0;
  const rewriteNodes = (nodes: readonly PrototypeNode[]): PrototypeNode[] =>
    nodes.map((node) => {
      if (isPrototypeGroupNode(node)) {
        return { ...node, children: rewriteNodes(node.children) };
      }
      if (node.source.kind === kind && node.source.id === fromId) {
        if (options?.onlyMatchingRelDir) {
          const resolved = resolvePrototypeTrailDir(docDir, node.source);
          if (resolved.relDir !== options.onlyMatchingRelDir) return node;
        }
        count++;
        return { ...node, source: { kind, id: toId } };
      }
      return node;
    });

  const nextNodes = rewriteNodes(loaded.config.nodes);
  if (count === 0) return { changed: false, count: 0 };

  const nextConfig: PrototypesConfig = {
    schemaVersion: 2,
    nodes: nextNodes,
  };
  return {
    changed: true,
    count,
    originalContent: loaded.raw,
    nextContent: `${JSON.stringify(nextConfig, null, 2)}\n`,
    nextConfig,
  };
}

/**
 * Collects raw per-entity reference signatures keyed by canonical `change/<id>` / `spike/<id>`.
 * Comparing these raw signatures between HEAD and working tree detects added/removed refs,
 * archive ID rewrites (`foo` -> `YYYY-MM-DD-foo`), and viewport path edits without creating a global hub.
 */
export function collectPrototypeEntitySignatures(config: PrototypesConfig): Map<string, string[]> {
  const byEntity = new Map<string, string[]>();
  walkPrototypeLeaves(config.nodes, (leaf) => {
    if (leaf.source.kind === "url") return;
    const archiveParsed = parseArchiveDirName(leaf.source.id);
    const canonicalId = archiveParsed ? archiveParsed.id : leaf.source.id;
    const entityKey = `${leaf.source.kind}/${canonicalId}`;
    const vpSig = VIEWPORT_KEYS.map((k) => {
      const v = leaf.viewports[k];
      if (!v) return `${k}=`;
      return `${k}=${typeof v === "string" ? JSON.stringify(v) : JSON.stringify({ light: v.light, dark: v.dark })}`;
    }).join("&");
    const sig = `${leaf.id}|${leaf.type}|${leaf.source.id}|${vpSig}`;
    const list = byEntity.get(entityKey);
    if (list) list.push(sig);
    else byEntity.set(entityKey, [sig]);
  });
  for (const list of byEntity.values()) {
    list.sort();
  }
  return byEntity;
}

export interface TrailSizeCheckResult {
  ok: boolean;
  totalBytes: number;
  limitBytes: number;
  topFiles: Array<{ relPath: string; bytes: number }>;
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function checkTrailSizeLimit(
  docDir: string,
  trailRelDir: string,
  maxTrailSizeMb: number = DEFAULT_MAX_TRAIL_SIZE_MB,
): TrailSizeCheckResult {
  const limitBytes = Math.floor(maxTrailSizeMb * 1024 * 1024);
  const absDir = join(docDir, trailRelDir);
  if (!existsSync(absDir)) {
    return { ok: true, totalBytes: 0, limitBytes, topFiles: [] };
  }

  let totalBytes = 0;
  const files: Array<{ relPath: string; bytes: number }> = [];

  const walk = (currAbs: string, relPrefix: string): void => {
    for (const entry of readdirSync(currAbs, { withFileTypes: true })) {
      const childAbs = join(currAbs, entry.name);
      const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = lstatSync(childAbs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(childAbs, childRel);
      } else if (stat.isFile()) {
        totalBytes += stat.size;
        files.push({ relPath: childRel, bytes: stat.size });
      }
    }
  };

  walk(absDir, "");
  files.sort((a, b) => b.bytes - a.bytes || a.relPath.localeCompare(b.relPath));

  return {
    ok: totalBytes <= limitBytes,
    totalBytes,
    limitBytes,
    topFiles: files.slice(0, 5),
  };
}
