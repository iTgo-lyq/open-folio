import { existsSync } from "node:fs";
import { basename, extname, relative, resolve, sep } from "node:path";
import { SpecTrailError } from "./errors.ts";
import { runGit } from "./git.ts";
import { formatBeijingDate, isValidId, parseArchiveDirName } from "./schema.ts";
import type { DocScope } from "./scope.ts";
import { DOCS_REL_DIR, loadStore } from "./store.ts";
import type { EntityKind, MediaStorageConfig } from "./types.ts";
import { isNonEmptyString } from "./validation.ts";

/** Binary media extensions blocked by `doc publish` unless `--allow-media` is specified. */
export const MANAGED_MEDIA_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".bmp",
  ".ico",
  ".mp4",
  ".webm",
  ".mov",
  ".mkv",
  ".avi",
  ".m4v",
  ".mp3",
  ".wav",
  ".ogg",
  ".m4a",
  ".flac",
]);

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
};

export function isManagedMediaPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ext.length > 0 && MANAGED_MEDIA_EXTENSIONS.has(ext);
}

export function mediaContentTypeForPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_MAP[ext] ?? "application/octet-stream";
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "repo";
}

/**
 * Extracts a stable repository prefix for object keys:
 * `mediaStorage.prefix` > `origin` remote repo name > primary worktree directory name.
 */
export function resolveRepoMediaPrefix(
  repoRoot: string,
  primaryRoot: string,
  mediaStorage?: MediaStorageConfig,
): string {
  const explicit = mediaStorage && typeof mediaStorage.prefix === "string" ? mediaStorage.prefix.trim() : "";
  if (explicit) return explicit.replace(/^\/+|\/+$/g, "");

  const remoteRes = runGit(repoRoot, ["remote", "get-url", "origin"], { allowNonZero: true });
  if (remoteRes.status === 0 && isNonEmptyString(remoteRes.stdout)) {
    const rawUrl = remoteRes.stdout.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
    const tail = rawUrl.split(/[/:]/).filter(Boolean).pop();
    if (tail) return sanitizeSegment(tail);
  }
  return sanitizeSegment(basename(primaryRoot));
}

export function entityKindPlural(kind: EntityKind): "topics" | "changes" | "spikes" {
  if (kind === "topic") return "topics";
  if (kind === "change") return "changes";
  return "spikes";
}

function stateJsonName(kind: EntityKind): string {
  return `${kind}.json`;
}

/**
 * Resolves the Beijing date (`YYYY-MM-DD`) of an active Trail from its creation commit in `.spectrail/docs`.
 * Checks `HEAD:<relJsonPath>` first so a newly created local Trail reusing a previously archived ID
 * never inherits the old archived Trail's date.
 */
export function resolveActiveTrailDate(docDir: string, kind: EntityKind, id: string, now: Date = new Date()): string {
  const relJson = `${entityKindPlural(kind)}/${id}/${stateJsonName(kind)}`;
  const inHead = runGit(docDir, ["rev-parse", "--verify", "--quiet", `HEAD:${relJson}`], { allowNonZero: true });
  if (inHead.status !== 0) {
    return formatBeijingDate(now);
  }

  const logRes = runGit(docDir, ["log", "-1", "--diff-filter=A", "--format=%cI", "--", relJson], {
    allowNonZero: true,
  });
  const iso = logRes.status === 0 ? logRes.stdout.trim() : "";
  if (iso) {
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) {
      return formatBeijingDate(parsed);
    }
  }
  return formatBeijingDate(now);
}

export interface ResolvedTrailMediaTarget {
  kind: EntityKind;
  id: string;
  scopeRaw: string;
  /** Directory name with Beijing date prefix: `YYYY-MM-DD-<id>`. */
  datedDirName: string;
  /** Relative Trail dir in `.spectrail/docs` (e.g. `changes/foo` or `archive/changes/2026-12-17-foo`). */
  trailRelDir: string;
  /** Object key prefix ending with `/` (e.g. `open-folio/changes/2026-12-17-foo/`). */
  keyPrefix: string;
}

/**
 * Resolves a Trail scope (active or archived) into its dated object key prefix.
 */
export function resolveTrailMediaTarget(
  docDir: string,
  repoPrefix: string,
  scope: DocScope,
  now: Date = new Date(),
): ResolvedTrailMediaTarget {
  if (scope.kind === "prototypes" || scope.kind === "multica") {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `不支持 \`--scope ${scope.kind}\` 作为媒体上传目标，请指定具体的 \`change/<id>\`、\`topic/<id>\` 或 \`spike/<id>\`。`,
    });
  }
  if (!existsSync(docDir)) {
    throw new SpecTrailError({
      code: "DOC_MISSING",
      message: `文档仓 \`${DOCS_REL_DIR}\` 尚未初始化，请先运行 \`cli init\`。`,
      nextCommand: "cli init",
    });
  }

  const kind = scope.kind;
  const plural = entityKindPlural(kind);

  if (scope.explicitArchive) {
    const parsed = parseArchiveDirName(scope.target);
    if (!parsed) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `非法归档 Trail 标识：\`${scope.raw}\`（期望 \`${kind}/YYYY-MM-DD-<id>\`）。`,
      });
    }
    const relDir = `archive/${plural}/${scope.target}`;
    return {
      kind,
      id: parsed.id,
      scopeRaw: `${kind}/${scope.target}`,
      datedDirName: scope.target,
      trailRelDir: relDir,
      keyPrefix: `${repoPrefix}/${plural}/${scope.target}/`,
    };
  }

  if (!isValidId(scope.id)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `非法 Trail 标识：\`${scope.raw}\`（id 须为小写 kebab-case）。`,
    });
  }

  const store = loadStore(docDir);
  const activeList =
    kind === "change" ? store.activeChanges : kind === "topic" ? store.activeTopics : store.activeSpikes;
  const archivedList =
    kind === "change" ? store.archivedChanges : kind === "topic" ? store.archivedTopics : store.archivedSpikes;

  const active = activeList.find((r) => r.id === scope.id);
  if (active) {
    const date = resolveActiveTrailDate(docDir, kind, active.id, now);
    const datedDirName = `${date}-${active.id}`;
    return {
      kind,
      id: active.id,
      scopeRaw: `${kind}/${active.id}`,
      datedDirName,
      trailRelDir: active.relDir,
      keyPrefix: `${repoPrefix}/${plural}/${datedDirName}/`,
    };
  }

  const archivedMatches = archivedList.filter((r) => r.id === scope.id);
  if (archivedMatches.length === 1) {
    const rec = archivedMatches[0]!;
    return {
      kind,
      id: rec.id,
      scopeRaw: `${kind}/${rec.dirName}`,
      datedDirName: rec.dirName,
      trailRelDir: rec.relDir,
      keyPrefix: `${repoPrefix}/${plural}/${rec.dirName}/`,
    };
  }
  if (archivedMatches.length > 1) {
    const dirs = archivedMatches.map((r) => `${kind}/${r.dirName}`).join("、");
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `存在多条同名归档记录（${dirs}），请通过 \`--scope ${kind}/YYYY-MM-DD-<id>\` 指定具体目录。`,
    });
  }

  throw new SpecTrailError({
    code: "NOT_FOUND",
    message: `未找到 Trail \`${scope.raw}\`（请先确认已创建该 Topic/Change/Spike）。`,
  });
}

export interface LexicallyParsedTrailFile {
  scope: DocScope;
  trailRelPath: string;
}

/**
 * Lexically checks whether `absFilePath` lies under `<docDir>/<trailRelDir>/<subpath>`.
 * Works even if the file has already been deleted locally (e.g. `media info` after `--rm`).
 */
export function parseTrailFileFromDocDir(docDir: string, absFilePath: string): LexicallyParsedTrailFile | null {
  const rel = relative(resolve(docDir), resolve(absFilePath));
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("/")) {
    return null;
  }
  const posixRel = rel.split(sep).join("/");
  const parts = posixRel.split("/");

  if (parts.length >= 3 && (parts[0] === "changes" || parts[0] === "topics" || parts[0] === "spikes") && parts[1]) {
    const kind: EntityKind = parts[0] === "changes" ? "change" : parts[0] === "topics" ? "topic" : "spike";
    const id = parts[1];
    if (!isValidId(id)) return null;
    const scope: DocScope = {
      kind,
      target: id,
      id,
      explicitArchive: false,
      raw: `${kind}/${id}`,
    };
    return { scope, trailRelPath: parts.slice(2).join("/") };
  }
  if (
    parts.length >= 4 &&
    parts[0] === "archive" &&
    (parts[1] === "changes" || parts[1] === "topics" || parts[1] === "spikes") &&
    parts[2]
  ) {
    const kind: EntityKind = parts[1] === "changes" ? "change" : parts[1] === "topics" ? "topic" : "spike";
    const dirName = parts[2];
    const parsed = parseArchiveDirName(dirName);
    if (!parsed) return null;
    const scope: DocScope = {
      kind,
      target: dirName,
      id: parsed.id,
      explicitArchive: true,
      raw: `${kind}/${dirName}`,
    };
    return { scope, trailRelPath: parts.slice(3).join("/") };
  }
  return null;
}
