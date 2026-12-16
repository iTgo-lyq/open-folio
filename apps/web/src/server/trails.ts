import "server-only";
import {
  trailKey,
  type BaseTrailRecord,
  type ChangeRecord,
  type Diagnostic,
  type DocumentRef,
  type EntityKind,
  type PullRequestInfo,
  type SpecRef,
  type SpikeRecord,
  type TopicRecord,
  type TrailDocumentEntry,
  type TrailSpecLink,
} from "../lib/model.ts";
import { inspectMarkdown, resolveDocumentLink } from "../lib/markdown.ts";
import {
  changeStateSchema,
  spikeStateSchema,
  topicStateSchema,
} from "./schema.ts";
import type { TrailHistoryInfo } from "./git.ts";

const ARCHIVE_DIR_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

const DOC_PRIORITY: Record<EntityKind, readonly string[]> = {
  change: [
    "requirement.md",
    "technical.md",
    "plan.md",
    "execution.md",
    "review.md",
    "research.md",
  ],
  topic: ["overview.md"],
  spike: ["notes.md"],
};

const STATE_FILE: Record<EntityKind, string> = {
  topic: "topic.json",
  change: "change.json",
  spike: "spike.json",
};

const DIR_TO_KIND: Record<string, EntityKind> = {
  topics: "topic",
  changes: "change",
  spikes: "spike",
};

function sortTrailDocuments(
  kind: EntityKind,
  entries: TrailDocumentEntry[],
): TrailDocumentEntry[] {
  const order = DOC_PRIORITY[kind];
  return [...entries].sort((a, b) => {
    const ia = order.indexOf(a.relPath);
    const ib = order.indexOf(b.relPath);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    if (a.kind !== b.kind) {
      if (a.kind === "markdown") return -1;
      if (b.kind === "markdown") return 1;
    }
    return a.relPath.localeCompare(b.relPath);
  });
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

type RawBucket = {
  kind: EntityKind;
  archived: boolean;
  dirName: string;
  id: string;
  archiveDate?: string;
  relDir: string;
  docs: DocumentRef[];
};

function parseTrailBucket(docPath: string): {
  kind: EntityKind;
  archived: boolean;
  dirName: string;
  id: string;
  archiveDate?: string;
  relDir: string;
  relPath: string;
} | null {
  const parts = docPath.split("/");
  if (parts.length >= 3 && DIR_TO_KIND[parts[0]]) {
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
  if (parts.length >= 4 && parts[0] === "archive" && DIR_TO_KIND[parts[1]]) {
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

function extractSpecLinks(
  doc: DocumentRef,
  body: string,
  specsPath: string,
  specPathMap: Map<string, string>,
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
  const parsed = inspectMarkdown(body);
  for (const link of parsed.links) {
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

  return links;
}

export function indexTrails(input: {
  documents: DocumentRef[];
  blobs: Map<string, Buffer>;
  specs: SpecRef[];
  specsPath: string;
  trailHistory: Map<string, TrailHistoryInfo>;
  pullRequests: Map<string, PullRequestInfo>;
}): {
  topics: TopicRecord[];
  changes: ChangeRecord[];
  spikes: SpikeRecord[];
  specRelatedTrails: Record<string, string[]>;
  registeredPrUrls: string[];
} {
  const { documents, blobs, specs, specsPath, trailHistory, pullRequests } = input;
  const specPathMap = new Map(specs.map((s) => [s.path, s.id]));

  const buckets = new Map<string, RawBucket>();
  for (const doc of documents) {
    if (doc.source !== "documents") continue;
    const parsed = parseTrailBucket(doc.path);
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
      } else if (doc.kind === "markdown" || doc.kind === "json") {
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
      documents: sortTrailDocuments(bucket.kind, trailDocs),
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
        registeredPrUrls.add(url);
        return pullRequests.get(url) ?? defaultPullInfo(url);
      });
      topics.push({ ...base, kind: "topic", state, prs });
    } else if (bucket.kind === "change") {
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
      if (state?.pr) registeredPrUrls.add(state.pr);
      const previousPrs = (state?.previousPrs ?? []).map((url) => {
        registeredPrUrls.add(url);
        return pullRequests.get(url) ?? defaultPullInfo(url);
      });
      changes.push({
        ...base,
        kind: "change",
        state,
        pr: state?.pr ? (pullRequests.get(state.pr) ?? defaultPullInfo(state.pr)) : undefined,
        previousPrs,
      });
    } else {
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
      spikes.push({ ...base, kind: "spike", state });
    }
  }

  // Build Spec -> latest 5 related Trails map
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

  return {
    topics,
    changes,
    spikes,
    specRelatedTrails,
    registeredPrUrls: [...registeredPrUrls],
  };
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
      const raw = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
      if (typeof raw.pr === "string") urls.add(raw.pr);
      if (Array.isArray(raw.previousPrs)) {
        for (const u of raw.previousPrs) if (typeof u === "string") urls.add(u);
      }
      if (Array.isArray(raw.prs)) {
        for (const u of raw.prs) if (typeof u === "string") urls.add(u);
      }
    } catch {
      // Ignore malformed JSON here; indexTrails records full diagnostics.
    }
  }
  return [...urls];
}
