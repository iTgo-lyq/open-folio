import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import { getDirtyEntries, runGit } from "./git.ts";
import { MULTICA_CONFIG_FILENAME } from "./multica/config.ts";
import {
  PROTOTYPES_FILENAME,
  collectPrototypeEntitySignatures,
  validatePrototypesConfig,
} from "./prototypes.ts";
import { parseArchiveDirName } from "./schema.ts";
import { findAnyChange, findAnyTopic, loadStore, type LoadedStore } from "./store.ts";
import type { ChangeState, EntityKind, PrototypesConfig, SpikeState } from "./types.ts";

export type ScopeKind = EntityKind | "prototypes" | "multica";

export interface DocScope {
  kind: ScopeKind;
  /** Target segment passed by caller: active `<id>`, archive `<YYYY-MM-DD-<id>>`, `"prototypes"`, or `"multica"`. */
  target: string;
  /** Canonical entity id (when archive dirName, stripped of date prefix; for active id, equals target). */
  id: string;
  /** True when explicitly referring to an archive dirName. */
  explicitArchive: boolean;
  raw: string;
}

export function scopeCanonicalKey(scope: Pick<DocScope, "kind" | "id">): string {
  if (scope.kind === "prototypes" || scope.kind === "multica") return scope.kind;
  return `${scope.kind}/${scope.id}`;
}

const KIND_TO_PLURAL: Record<EntityKind, "topics" | "changes" | "spikes"> = {
  topic: "topics",
  change: "changes",
  spike: "spikes",
};

const PLURAL_TO_KIND: Record<string, EntityKind> = {
  topics: "topic",
  changes: "change",
  spikes: "spike",
};

export function parseScope(raw: string): DocScope {
  const trimmed = raw.trim();
  if (trimmed === "prototypes" || trimmed === "multica") {
    return {
      kind: trimmed,
      target: trimmed,
      id: trimmed,
      explicitArchive: false,
      raw: trimmed,
    };
  }
  const slash = trimmed.indexOf("/");
  if (slash < 0) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无效的 --scope "${raw}"，应为 topic/<id>、change/<id|YYYY-MM-DD-<id>>、spike/<id>、prototypes 或 multica。`,
    });
  }
  const kind = trimmed.slice(0, slash);
  const target = trimmed.slice(slash + 1);
  if ((kind !== "topic" && kind !== "change" && kind !== "spike") || !target) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无效的 --scope "${raw}"，应为 topic/<id>、change/<id|YYYY-MM-DD-<id>>、spike/<id>、prototypes 或 multica。`,
    });
  }
  const archiveParsed = parseArchiveDirName(target);
  return {
    kind,
    target,
    id: archiveParsed ? archiveParsed.id : target,
    explicitArchive: Boolean(archiveParsed),
    raw: `${kind}/${target}`,
  };
}

export function parseScopeList(raw: string): DocScope[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: "--scope 不能为空。" });
  }
  const seen = new Set<string>();
  const scopes: DocScope[] = [];
  for (const part of parts) {
    const parsed = parseScope(part);
    if (!seen.has(parsed.raw)) {
      seen.add(parsed.raw);
      scopes.push(parsed);
    }
  }
  return scopes;
}

/** Maps a path inside `.spectrail/docs` to its owning scope. Only parses archive dates under `archive/`. */
export function docPathToScope(relPath: string): DocScope | null {
  if (relPath === PROTOTYPES_FILENAME) {
    return {
      kind: "prototypes",
      target: "prototypes",
      id: "prototypes",
      explicitArchive: false,
      raw: "prototypes",
    };
  }
  if (relPath === MULTICA_CONFIG_FILENAME) {
    return {
      kind: "multica",
      target: "multica",
      id: "multica",
      explicitArchive: false,
      raw: "multica",
    };
  }
  const parts = relPath.split("/");
  if (parts.length >= 2 && parts[0] && parts[1] && PLURAL_TO_KIND[parts[0]]) {
    const kind = PLURAL_TO_KIND[parts[0]]!;
    const id = parts[1];
    return { kind, target: id, id, explicitArchive: false, raw: `${kind}/${id}` };
  }
  if (parts.length >= 3 && parts[0] === "archive" && parts[1] && parts[2] && PLURAL_TO_KIND[parts[1]]) {
    const kind = PLURAL_TO_KIND[parts[1]]!;
    const dirName = parts[2];
    const parsed = parseArchiveDirName(dirName);
    const id = parsed ? parsed.id : dirName;
    return { kind, target: dirName, id, explicitArchive: true, raw: `${kind}/${dirName}` };
  }
  return null;
}

/**
 * Matches a requested scope against a doc-repo relative path without leaking unrelated historical archives:
 * - `prototypes` matches root `prototypes.json`.
 * - Always matches exact active `<plural>/<target>/...` or exact archive `archive/<plural>/<target>/...`.
 * - Plain `change/<id>` matches dirty `archive/changes/YYYY-MM-DD-<id>/...` only when active `changes/<id>` is absent.
 */
export function scopeMatchesPath(scope: DocScope, relPath: string, docDir?: string): boolean {
  if (scope.kind === "prototypes") {
    return relPath === PROTOTYPES_FILENAME;
  }
  if (scope.kind === "multica") {
    return relPath === MULTICA_CONFIG_FILENAME;
  }
  const pathScope = docPathToScope(relPath);
  if (!pathScope || pathScope.kind !== scope.kind) return false;
  if (pathScope.target === scope.target) return true;
  if (!scope.explicitArchive && pathScope.explicitArchive && pathScope.id === scope.id) {
    if (!docDir) return true;
    return !existsSync(join(docDir, KIND_TO_PLURAL[scope.kind], scope.target));
  }
  return false;
}

export function expandScopesWithAncestors(store: LoadedStore, initial: DocScope[]): DocScope[] {
  const map = new Map<string, DocScope>();
  const add = (s: DocScope) => map.set(`${s.kind}:${s.target}`, s);
  for (const s of initial) add(s);

  const visited = new Set<string>();
  const addChangeAncestors = (changeId: string) => {
    let curr = findAnyChange(store, changeId);
    while (curr && !visited.has(curr.dirName)) {
      visited.add(curr.dirName);
      add({
        kind: "change",
        target: curr.dirName,
        id: curr.id,
        explicitArchive: curr.archived,
        raw: `change/${curr.dirName}`,
      });
      if (curr.state.topic) {
        add({ kind: "topic", target: curr.state.topic, id: curr.state.topic, explicitArchive: false, raw: `topic/${curr.state.topic}` });
      }
      if (!curr.state.parent) break;
      curr = findAnyChange(store, curr.state.parent);
    }
  };

  for (const s of initial) {
    if (s.kind === "change") {
      addChangeAncestors(s.target);
    } else if (s.kind === "spike") {
      const spike =
        store.activeSpikes.find((r) => r.id === s.id) ??
        store.archivedSpikes.find((r) => r.dirName === s.target || r.id === s.id);
      if (spike?.state.change) addChangeAncestors(spike.state.change);
      if (spike?.state.topic) {
        add({ kind: "topic", target: spike.state.topic, id: spike.state.topic, explicitArchive: false, raw: `topic/${spike.state.topic}` });
      }
    } else if (s.kind === "topic") {
      const topic = findAnyTopic(store, s.target);
      if (topic) {
        add({
          kind: "topic",
          target: topic.dirName,
          id: topic.id,
          explicitArchive: topic.archived,
          raw: `topic/${topic.dirName}`,
        });
      }
    }
  }
  return [...map.values()];
}

function readHeadJson(docDir: string, relPath: string): Record<string, unknown> | null {
  const res = runGit(docDir, ["show", `HEAD:${relPath}`], { allowNonZero: true });
  if (res.status !== 0 || !res.stdout.trim()) return null;
  try {
    return JSON.parse(res.stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parsePrototypesConfigSafe(raw: unknown): PrototypesConfig | null {
  if (!raw || validatePrototypesConfig(raw).length > 0) return null;
  return raw as PrototypesConfig;
}

function readWorkingTreeJson(docDir: string, relPath: string): Record<string, unknown> | null {
  const abs = join(docDir, relPath);
  if (!existsSync(abs)) return null;
  try {
    return JSON.parse(readFileSync(abs, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function signaturesEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const la = a ?? [];
  const lb = b ?? [];
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i++) {
    if (la[i] !== lb[i]) return false;
  }
  return true;
}

function buildRelationGraph(docDir: string, store: LoadedStore, dirtyPaths: string[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };

  const indexChange = (ch: Partial<ChangeState>) => {
    if (!ch.id) return;
    const self = `change/${ch.id}`;
    if (ch.topic) link(self, `topic/${ch.topic}`);
    if (ch.parent) link(self, `change/${ch.parent}`);
    for (const child of ch.children ?? []) link(self, `change/${child}`);
    for (const sp of ch.spikes ?? []) link(self, `spike/${sp}`);
  };
  const indexSpike = (sp: Partial<SpikeState>) => {
    if (!sp.id) return;
    const self = `spike/${sp.id}`;
    if (sp.topic) link(self, `topic/${sp.topic}`);
    if (sp.change) link(self, `change/${sp.change}`);
  };

  for (const r of [...store.activeChanges, ...store.archivedChanges]) indexChange(r.state);
  for (const r of [...store.activeSpikes, ...store.archivedSpikes]) indexSpike(r.state);

  for (const relPath of dirtyPaths) {
    if (relPath.endsWith("/change.json")) {
      const old = readHeadJson(docDir, relPath);
      if (old) indexChange(old as Partial<ChangeState>);
    } else if (relPath.endsWith("/spike.json")) {
      const old = readHeadJson(docDir, relPath);
      if (old) indexSpike(old as Partial<SpikeState>);
    }
  }

  // Only link `prototypes` to entities whose raw prototype reference signatures actually changed
  // between HEAD:prototypes.json and working tree prototypes.json (avoids global hub traversal).
  if (dirtyPaths.includes(PROTOTYPES_FILENAME)) {
    const headCfg = parsePrototypesConfigSafe(readHeadJson(docDir, PROTOTYPES_FILENAME));
    const workCfg = parsePrototypesConfigSafe(readWorkingTreeJson(docDir, PROTOTYPES_FILENAME));
    const headSigs = headCfg ? collectPrototypeEntitySignatures(headCfg) : new Map<string, string[]>();
    const workSigs = workCfg ? collectPrototypeEntitySignatures(workCfg) : new Map<string, string[]>();
    const allEntityKeys = new Set<string>([...headSigs.keys(), ...workSigs.keys()]);
    for (const entityKey of allEntityKeys) {
      if (!signaturesEqual(headSigs.get(entityKey), workSigs.get(entityKey))) {
        link("prototypes", entityKey);
      }
    }
  }
  return adj;
}

export interface FindRelatedDirtyScopesOptions {
  store?: LoadedStore;
  dirtyPaths?: string[];
  explicitPathPrefixes?: string[];
}

/** Finds dirty scopes outside `scopes` that are structurally related via `parent`/`children`/`topic`/`change`/`spikes` (dirty-only BFS). */
export function findRelatedDirtyScopes(
  docDir: string,
  scopes: DocScope[],
  options: FindRelatedDirtyScopesOptions = {},
): DocScope[] {
  if (scopes.length === 0) return [];
  const { explicitPathPrefixes } = options;
  const dirtyPaths = options.dirtyPaths ?? getDirtyEntries(docDir).map((e) => e.path);
  const isMatched = (p: string) =>
    explicitPathPrefixes
      ? explicitPathPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))
      : scopes.some((s) => scopeMatchesPath(s, p, docDir));

  const otherPaths = dirtyPaths.filter((p) => !isMatched(p));
  if (otherPaths.length === 0) return [];

  const store = options.store ?? loadStore(docDir);
  const relationGraph = buildRelationGraph(docDir, store, dirtyPaths);

  const requestedCanonical = new Set(scopes.map(scopeCanonicalKey));
  const otherDirtyScopes = new Map<string, DocScope>();
  for (const relPath of otherPaths) {
    const sc = docPathToScope(relPath);
    if (sc) otherDirtyScopes.set(scopeCanonicalKey(sc), sc);
  }

  const relatedDirty: DocScope[] = [];
  const visited = new Set<string>(requestedCanonical);
  const queue = [...requestedCanonical];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const neighbor of relationGraph.get(curr) ?? []) {
      if (visited.has(neighbor)) continue;
      const dirtyNeighbor = otherDirtyScopes.get(neighbor);
      if (dirtyNeighbor) {
        visited.add(neighbor);
        relatedDirty.push(dirtyNeighbor);
        queue.push(neighbor);
      }
    }
  }
  return relatedDirty;
}

/** Checks whether any dirty scope outside `scopes` is structurally related (`parent`/`children`/`topic`/`change`/`spikes`). */
export function assertNoRelatedDirtyScopes(
  docDir: string,
  scopes: DocScope[],
  message?: string,
  explicitPathPrefixes?: string[],
): void {
  const relatedDirty = findRelatedDirtyScopes(docDir, scopes, { explicitPathPrefixes });
  if (relatedDirty.length > 0) {
    const combined = [...scopes.map((s) => s.raw), ...relatedDirty.map((s) => s.raw)].join(",");
    const msgFlag = message ? ` -m ${JSON.stringify(message)}` : ' -m "<说明>"';
    const nextCmd = `cli doc publish --scope ${combined}${msgFlag}`;
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `检测到关联范围 ${relatedDirty.map((s) => `\`${s.raw}\``).join("、")} 存在未提交改动，请一次性合并发布：\n  ${nextCmd}`,
      nextCommand: nextCmd,
    });
  }
}
