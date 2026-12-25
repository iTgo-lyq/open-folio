import "server-only";
import {
  parseTrailDocPath,
  trailKey,
  type BaseTrailRecord,
  type ChangeRecord,
  type Diagnostic,
  type DocumentRef,
  type EntityKind,
  type PullRequestInfo,
  type Snapshot,
  type SpecRef,
  type SpikeRecord,
  type TopicRecord,
  type TrailDocumentEntry,
  type TrailSpecLink,
} from "../lib/model.ts";
import { fastInspectMarkdown, resolveDocumentLink } from "../lib/markdown.ts";
import {
  DEFAULT_TRAIL_DOC_RULES,
  orderTrailDocuments,
} from "../lib/trail-doc-rules.ts";
import {
  changeStateSchema,
  spikeStateSchema,
  topicStateSchema,
} from "./schema.ts";
import type { TrailHistoryInfo } from "./git.ts";

const STATE_FILE: Record<EntityKind, string> = {
  topic: "topic.json",
  change: "change.json",
  spike: "spike.json",
};

function sortTrailDocuments(
  entries: TrailDocumentEntry[],
): TrailDocumentEntry[] {
  return orderTrailDocuments(entries, DEFAULT_TRAIL_DOC_RULES);
}

function defaultPullInfo(url: string): PullRequestInfo {
  return {
    url,
    diffUrl: `${url.replace(/\/+$/, "")}/files`,
    state: "unknown",
  };
}

export function indexSpecs(
  documents: DocumentRef[],
  specsPath: string,
): SpecRef[] {
  const prefix = `${specsPath.replace(/\/+$/, "")}/`;
  const specs: SpecRef[] = [];
  for (const doc of documents) {
    if (doc.source !== "code" || doc.kind !== "markdown") continue;
    if (!doc.path.startsWith(prefix)) continue;
    const rel = doc.path.slice(prefix.length);
    if (!rel.endsWith("/spec.md")) continue;
    const id = rel.slice(0, -"/spec.md".length);
    if (!id) continue;
    specs.push({
      id,
      title: doc.title || id,
      branch: doc.branch,
      path: doc.path,
      documentId: doc.id,
    });
  }
  specs.sort((a, b) => a.id.localeCompare(b.id));
  return specs;
}

export type RawTrailBucket = {
  kind: EntityKind;
  archived: boolean;
  dirName: string;
  id: string;
  archiveDate?: string;
  relDir: string;
  docs: DocumentRef[];
};

export function extractSpecLinks(
  doc: DocumentRef,
  body: string,
  specsPath: string,
  specPathMap: Map<string, string>,
  preParsedLinks?: readonly { url: string; line: number }[],
): TrailSpecLink[] {
  const links: TrailSpecLink[] = [];
  const seen = new Set<string>();
  const prefix = specsPath.replace(/\/+$/, "");

  const pushSpec = (specId: string, line: number) => {
    const key = `${specId}:${doc.id}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ specId, documentId: doc.id, line });
  };

  // 1. Markdown links referencing <specsPath>/<id>/spec.md
  const parsedLinks = preParsedLinks ?? fastInspectMarkdown(body).links;
  for (const link of parsedLinks) {
    const resolved = resolveDocumentLink(doc.path, link.url);
    if (resolved.kind === "internal") {
      const hit = specPathMap.get(resolved.path);
      if (hit) pushSpec(hit, link.line);
    }
    const clean = link.url.split("#")[0].replace(/^\/+/, "");
    const direct = specPathMap.get(clean);
    if (direct) pushSpec(direct, link.line);
  }

  // 2. Explicit inline path mentions like `docs/project/specs/foo/spec.md`
  if (body.includes(prefix)) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentionRe = new RegExp(`\\b${escaped}/([a-zA-Z0-9_./-]+)/spec\\.md\\b`, "g");
    const lines = body.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i].matchAll(mentionRe)) {
        const candidatePath = `${prefix}/${m[1]}/spec.md`;
        const hit = specPathMap.get(candidatePath);
        if (hit) pushSpec(hit, i + 1);
      }
    }
  }

  return links;
}

export function buildTrailRecordFromBucket(input: {
  key: string;
  bucket: RawTrailBucket;
  blobs: ReadonlyMap<string, Buffer>;
  specsPath: string;
  specPathMap: Map<string, string>;
  trailHistory: ReadonlyMap<string, TrailHistoryInfo>;
  pullRequests: ReadonlyMap<string, PullRequestInfo>;
  parsedLinks?: ReadonlyMap<string, { url: string; line: number }[]>;
  registeredPrUrls?: Set<string>;
}): TopicRecord | ChangeRecord | SpikeRecord {
  const {
    key,
    bucket,
    blobs,
    specsPath,
    specPathMap,
    trailHistory,
    pullRequests,
    parsedLinks,
    registeredPrUrls,
  } = input;
  const stateFilename = STATE_FILE[bucket.kind];
  const statePath = `${bucket.relDir}/${stateFilename}`;
  const stateDoc = bucket.docs.find((d) => d.path === statePath);
  const diagnostics: Diagnostic[] = [];

  if (bucket.archived && !bucket.archiveDate) {
    diagnostics.push({
      code: "ARCHIVE_DIR_INVALID",
      severity: "warning",
      path: bucket.relDir,
      message: `归档目录名 ${bucket.dirName} 缺少 YYYY-MM-DD- 日期前缀。`,
    });
  }

  const trailDocs: TrailDocumentEntry[] = [];
  const assets: TrailDocumentEntry[] = [];
  const specRefs: TrailSpecLink[] = [];

  for (const doc of bucket.docs) {
    if (doc.path === statePath) continue;
    const relPath = doc.path.slice(bucket.relDir.length + 1);
    const isFirstLevel = !relPath.includes("/");
    const name = relPath.slice(relPath.lastIndexOf("/") + 1);
    const entry: TrailDocumentEntry = {
      relPath,
      name,
      documentId: doc.id,
      kind: doc.kind,
      title: doc.title || name,
      mime: doc.mime,
      readable: doc.readable,
    };
    if (doc.kind === "image" && doc.readable) {
      assets.push(entry);
    }
    if (isFirstLevel) {
      trailDocs.push(entry);
      if (doc.kind === "markdown" && doc.readable) {
        const buf = blobs.get(doc.blob);
        if (buf) {
          specRefs.push(
            ...extractSpecLinks(
              doc,
              buf.toString("utf8"),
              specsPath,
              specPathMap,
              parsedLinks?.get(doc.blob),
            ),
          );
        }
      }
    }
    diagnostics.push(...doc.diagnostics);
  }

  assets.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const historyBucket = `${
    bucket.kind === "topic"
      ? "topics"
      : bucket.kind === "change"
        ? "changes"
        : "spikes"
  }/${bucket.id}`;
  const hist = trailHistory.get(historyBucket);

  let rawState: unknown = undefined;
  if (!stateDoc) {
    diagnostics.push({
      code: "STATE_MISSING",
      severity: "error",
      path: statePath,
      message: `缺少状态文件 ${stateFilename}。`,
    });
  } else if (!stateDoc.readable) {
    diagnostics.push({
      code: "STATE_UNREADABLE",
      severity: "error",
      path: statePath,
      message: `状态文件 ${stateFilename} 不可读取。`,
    });
  } else {
    const buf = blobs.get(stateDoc.blob);
    if (buf) {
      try {
        rawState = JSON.parse(buf.toString("utf8"));
      } catch {
        diagnostics.push({
          code: "STATE_INVALID_JSON",
          severity: "error",
          path: statePath,
          message: `${stateFilename} 不是合法的 JSON。`,
        });
      }
    }
  }

  const base: BaseTrailRecord = {
    key,
    kind: bucket.kind,
    id: bucket.id,
    dirName: bucket.dirName,
    archived: bucket.archived,
    archiveDate: bucket.archiveDate,
    relDir: bucket.relDir,
    title: bucket.id,
    createdAt: hist?.createdAt,
    creator: hist?.creator,
    collaborators: hist?.collaborators ?? [],
    documents: sortTrailDocuments(trailDocs),
    assets,
    stateDocumentId: stateDoc?.id,
    diagnostics,
    specRefs,
  };

  if (bucket.kind === "topic") {
    let state: TopicRecord["state"];
    if (rawState !== undefined) {
      const parsed = topicStateSchema.safeParse(rawState);
      if (parsed.success) {
        state = parsed.data;
        base.title = state.title;
        if (state.id !== bucket.id) {
          diagnostics.push({
            code: "ID_MISMATCH",
            severity: "warning",
            path: statePath,
            message: `topic.json 中的 id (${state.id}) 与目录名 (${bucket.id}) 不一致。`,
          });
        }
      } else {
        diagnostics.push({
          code: "STATE_SCHEMA_INVALID",
          severity: "error",
          path: statePath,
          message: `topic.json 字段校验失败：${parsed.error.issues[0]?.message ?? "格式不合法"}`,
        });
      }
    }
    const prs = (state?.prs ?? []).map((url) => {
      registeredPrUrls?.add(url);
      return pullRequests.get(url) ?? defaultPullInfo(url);
    });
    let topicSubmodulePrs: TopicRecord["submodulePrs"];
    if (state?.submodulePrs && Object.keys(state.submodulePrs).length > 0) {
      topicSubmodulePrs = {};
      for (const [subPath, urls] of Object.entries(state.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        topicSubmodulePrs[subPath] = urls.map((url) => {
          registeredPrUrls?.add(url);
          return pullRequests.get(url) ?? defaultPullInfo(url);
        });
      }
    }
    return {
      ...base,
      kind: "topic",
      state,
      prs,
      ...(topicSubmodulePrs ? { submodulePrs: topicSubmodulePrs } : {}),
    };
  }

  if (bucket.kind === "change") {
    let state: ChangeRecord["state"];
    if (rawState !== undefined) {
      const parsed = changeStateSchema.safeParse(rawState);
      if (parsed.success) {
        state = parsed.data;
        base.title = state.title;
        if (state.id !== bucket.id) {
          diagnostics.push({
            code: "ID_MISMATCH",
            severity: "warning",
            path: statePath,
            message: `change.json 中的 id (${state.id}) 与目录名 (${bucket.id}) 不一致。`,
          });
        }
      } else {
        diagnostics.push({
          code: "STATE_SCHEMA_INVALID",
          severity: "error",
          path: statePath,
          message: `change.json 字段校验失败：${parsed.error.issues[0]?.message ?? "格式不合法"}`,
        });
      }
    }
    if (state?.pr) registeredPrUrls?.add(state.pr);
    const previousPrs = (state?.previousPrs ?? []).map((url) => {
      registeredPrUrls?.add(url);
      return pullRequests.get(url) ?? defaultPullInfo(url);
    });
    let changeSubmodulePrs: ChangeRecord["submodulePrs"];
    if (state?.submodulePrs && Object.keys(state.submodulePrs).length > 0) {
      changeSubmodulePrs = {};
      for (const [subPath, entry] of Object.entries(state.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        registeredPrUrls?.add(entry.pr);
        const subPrev = (entry.previousPrs ?? []).map((url) => {
          registeredPrUrls?.add(url);
          return pullRequests.get(url) ?? defaultPullInfo(url);
        });
        changeSubmodulePrs[subPath] = {
          pr: pullRequests.get(entry.pr) ?? defaultPullInfo(entry.pr),
          previousPrs: subPrev,
        };
      }
    }
    return {
      ...base,
      kind: "change",
      state,
      pr: state?.pr ? (pullRequests.get(state.pr) ?? defaultPullInfo(state.pr)) : undefined,
      previousPrs,
      ...(changeSubmodulePrs ? { submodulePrs: changeSubmodulePrs } : {}),
    };
  }

  let state: SpikeRecord["state"];
  if (rawState !== undefined) {
    const parsed = spikeStateSchema.safeParse(rawState);
    if (parsed.success) {
      state = parsed.data;
      base.title = state.title;
      if (state.id !== bucket.id) {
        diagnostics.push({
          code: "ID_MISMATCH",
          severity: "warning",
          path: statePath,
          message: `spike.json 中的 id (${state.id}) 与目录名 (${bucket.id}) 不一致。`,
        });
      }
    } else {
      diagnostics.push({
        code: "STATE_SCHEMA_INVALID",
        severity: "error",
        path: statePath,
        message: `spike.json 字段校验失败：${parsed.error.issues[0]?.message ?? "格式不合法"}`,
      });
    }
  }
  return { ...base, kind: "spike", state };
}

export function buildSpecRelatedTrails(
  topics: readonly TopicRecord[],
  changes: readonly ChangeRecord[],
  spikes: readonly SpikeRecord[],
): Record<string, string[]> {
  const all = [...topics, ...changes, ...spikes].sort((a, b) =>
    (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.id.localeCompare(b.id),
  );
  const specRelatedTrails: Record<string, string[]> = {};
  for (const trail of all) {
    const seenSpecs = new Set(trail.specRefs.map((r) => r.specId));
    for (const specId of seenSpecs) {
      const list = specRelatedTrails[specId] ?? [];
      if (list.length < 5) {
        list.push(trail.key);
        specRelatedTrails[specId] = list;
      }
    }
  }
  return specRelatedTrails;
}

export function indexTrails(input: {
  documents: DocumentRef[];
  blobs: Map<string, Buffer>;
  specs: SpecRef[];
  specsPath: string;
  trailHistory: Map<string, TrailHistoryInfo>;
  pullRequests: Map<string, PullRequestInfo>;
  parsedLinks?: ReadonlyMap<string, { url: string; line: number }[]>;
}): {
  topics: TopicRecord[];
  changes: ChangeRecord[];
  spikes: SpikeRecord[];
  specRelatedTrails: Record<string, string[]>;
  registeredPrUrls: string[];
} {
  const { documents, blobs, specs, specsPath, trailHistory, pullRequests, parsedLinks } = input;
  const specPathMap = new Map(specs.map((s) => [s.path, s.id]));

  const buckets = new Map<string, RawTrailBucket>();
  for (const doc of documents) {
    if (doc.source !== "documents") continue;
    const parsed = parseTrailDocPath(doc.path);
    if (!parsed) continue;
    const key = trailKey(parsed.kind, parsed.archived, parsed.dirName);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        kind: parsed.kind,
        archived: parsed.archived,
        dirName: parsed.dirName,
        id: parsed.id,
        archiveDate: parsed.archiveDate,
        relDir: parsed.relDir,
        docs: [],
      };
      buckets.set(key, bucket);
    }
    bucket.docs.push(doc);
  }

  const topics: TopicRecord[] = [];
  const changes: ChangeRecord[] = [];
  const spikes: SpikeRecord[] = [];
  const registeredPrUrls = new Set<string>();

  for (const [key, bucket] of buckets) {
    const record = buildTrailRecordFromBucket({
      key,
      bucket,
      blobs,
      specsPath,
      specPathMap,
      trailHistory,
      pullRequests,
      parsedLinks,
      registeredPrUrls,
    });
    if (record.kind === "topic") topics.push(record);
    else if (record.kind === "change") changes.push(record);
    else spikes.push(record);
  }

  return {
    topics,
    changes,
    spikes,
    specRelatedTrails: buildSpecRelatedTrails(topics, changes, spikes),
    registeredPrUrls: [...registeredPrUrls],
  };
}

/**
 * Extracts all registered PR URLs from a raw parsed `change.json` or `topic.json` payload.
 */
export function extractPrUrlsFromStateJson(
  raw: unknown,
  out: Set<string>,
): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.pr === "string") out.add(obj.pr);
  if (Array.isArray(obj.previousPrs)) {
    for (const u of obj.previousPrs) if (typeof u === "string") out.add(u);
  }
  if (Array.isArray(obj.prs)) {
    for (const u of obj.prs) if (typeof u === "string") out.add(u);
  }
  if (
    obj.submodulePrs &&
    typeof obj.submodulePrs === "object" &&
    !Array.isArray(obj.submodulePrs)
  ) {
    for (const entry of Object.values(
      obj.submodulePrs as Record<string, unknown>,
    )) {
      if (Array.isArray(entry)) {
        for (const u of entry) if (typeof u === "string") out.add(u);
      } else if (entry && typeof entry === "object") {
        const sub = entry as Record<string, unknown>;
        if (typeof sub.pr === "string") out.add(sub.pr);
        if (Array.isArray(sub.previousPrs)) {
          for (const u of sub.previousPrs) {
            if (typeof u === "string") out.add(u);
          }
        }
      }
    }
  }
}

/**
 * Collects all registered PR URLs already indexed in a `Snapshot`.
 */
export function collectSnapshotPrUrls(snapshot: Snapshot): Set<string> {
  const urls = new Set<string>();
  for (const c of snapshot.changes) {
    if (c.state?.pr) urls.add(c.state.pr);
    for (const u of c.state?.previousPrs ?? []) urls.add(u);
    for (const sub of Object.values(c.state?.submodulePrs ?? {})) {
      urls.add(sub.pr);
      for (const u of sub.previousPrs ?? []) urls.add(u);
    }
  }
  for (const t of snapshot.topics) {
    for (const u of t.state?.prs ?? []) urls.add(u);
    for (const list of Object.values(t.state?.submodulePrs ?? {})) {
      for (const u of list) urls.add(u);
    }
  }
  return urls;
}

export function collectRegisteredPrUrls(
  documents: DocumentRef[],
  blobs: Map<string, Buffer>,
): string[] {
  const urls = new Set<string>();
  for (const doc of documents) {
    if (doc.source !== "documents" || doc.kind !== "json" || !doc.readable) {
      continue;
    }
    if (!doc.path.endsWith("/change.json") && !doc.path.endsWith("/topic.json")) {
      continue;
    }
    const buf = blobs.get(doc.blob);
    if (!buf) continue;
    try {
      extractPrUrlsFromStateJson(JSON.parse(buf.toString("utf8")), urls);
    } catch {
      // Ignore malformed JSON here; indexTrails records full diagnostics.
    }
  }
  return [...urls];
}
