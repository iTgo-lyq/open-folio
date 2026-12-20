import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  UPSTREAM_ORIGIN,
  compareSemver,
  getUpdateCheckCachePath,
  isValidOrigin,
  isValidSemver,
  readUserConfig,
} from "./user-config.ts";

export const DEFAULT_UPSTREAM_UPDATE_CHECK_URL = "https://github.com/iTgo-lyq/open-folio/releases/latest";
export const UPDATE_CHECK_TTL_MS = 3 * 60 * 60 * 1000;
export const UPDATE_CHECK_FAILURE_TTL_MS = 15 * 60 * 1000;
export const UPDATE_CHECK_TIMEOUT_MS = 1_500;
export const MAX_CACHE_SOURCES = 20;
export const MAX_RESPONSE_BYTES = 16_384;
const MAX_URL_LENGTH = 2048;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const TAG_PATH_RE = /\/(?:releases\/tag|tag)\/v?([^/?#]+)\/?$/i;

export interface RepoVersionMeta {
  version: string;
  origin: string;
  upstreamBaseVersion: string;
  updateCheckUrl?: string;
}

export type UpdateCheckState =
  | "update-available"
  | "up-to-date"
  | "disabled"
  | "ignored"
  | "unsupported-origin"
  | "check-failed";

export interface UpdateCheckSummary {
  state: UpdateCheckState;
  origin: string;
  currentVersion: string;
  latestVersion?: string;
  ignoredVersion?: string;
  checkedAt?: string;
  cached?: boolean;
}

interface CacheEntry {
  ok: boolean;
  latestVersion?: string;
  checkedAt: string;
}

interface UpdateCheckCache {
  schemaVersion: 1;
  sources: Record<string, CacheEntry>;
}

export interface CheckForUpdatesOptions {
  versionFilePath: string | null;
  configPath?: string;
  cachePath?: string;
  timeoutMs?: number;
  now?: number;
}

export function validateUpdateCheckUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function readRepoVersionMeta(filePath: string): RepoVersionMeta | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!isValidSemver(parsed.version)) return null;
    if (!isValidOrigin(parsed.origin)) return null;
    if (!isValidSemver(parsed.upstreamBaseVersion)) return null;

    let updateCheckUrl: string | undefined;
    if (parsed.updateCheckUrl !== undefined) {
      const validUrl = validateUpdateCheckUrl(parsed.updateCheckUrl);
      if (!validUrl) return null;
      updateCheckUrl = validUrl;
    }

    return {
      version: parsed.version,
      origin: parsed.origin,
      upstreamBaseVersion: parsed.upstreamBaseVersion,
      ...(updateCheckUrl ? { updateCheckUrl } : {}),
    };
  } catch {
    return null;
  }
}

function normalizeStableVersion(raw: string): string | null {
  const cleaned = raw.trim().replace(/^v/i, "");
  if (!cleaned || !isValidSemver(cleaned) || cleaned.includes("-")) return null;
  return cleaned;
}

function parseRedirectVersion(location: string, baseUrl: string): string | null {
  let resolved: URL;
  try {
    resolved = new URL(location, baseUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
  const match = TAG_PATH_RE.exec(resolved.pathname);
  if (!match?.[1]) return null;
  let tag: string;
  try {
    tag = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return normalizeStableVersion(tag);
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

function parseJsonVersion(rawText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const candidate = typeof obj.version === "string" ? obj.version : typeof obj.tag_name === "string" ? obj.tag_name : null;
  return candidate ? normalizeStableVersion(candidate) : null;
}

function readCache(cachePath: string): UpdateCheckCache {
  if (!existsSync(cachePath)) return { schemaVersion: 1, sources: {} };
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, unknown>;
    if (!raw || raw.schemaVersion !== 1 || !raw.sources || typeof raw.sources !== "object" || Array.isArray(raw.sources)) {
      return { schemaVersion: 1, sources: {} };
    }
    const sources: Record<string, CacheEntry> = {};
    for (const [url, entry] of Object.entries(raw.sources as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.ok !== "boolean" || typeof e.checkedAt !== "string") continue;
      if (e.ok && (!isValidSemver(e.latestVersion) || e.latestVersion.includes("-"))) continue;
      sources[url] = {
        ok: e.ok,
        ...(typeof e.latestVersion === "string" ? { latestVersion: e.latestVersion } : {}),
        checkedAt: e.checkedAt,
      };
    }
    return { schemaVersion: 1, sources };
  } catch {
    return { schemaVersion: 1, sources: {} };
  }
}

function writeCacheEntry(cachePath: string, checkUrl: string, entry: CacheEntry): void {
  const cache = readCache(cachePath);
  cache.sources[checkUrl] = entry;
  const prunedEntries = Object.entries(cache.sources)
    .sort(([, a], [, b]) => {
      const ta = Date.parse(a.checkedAt);
      const tb = Date.parse(b.checkedAt);
      if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
      if (Number.isNaN(ta)) return 1;
      if (Number.isNaN(tb)) return -1;
      return tb - ta;
    })
    .slice(0, MAX_CACHE_SOURCES);

  const next: UpdateCheckCache = {
    schemaVersion: 1,
    sources: Object.fromEntries(prunedEntries),
  };

  const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  let renamed = false;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(tmp, cachePath);
    renamed = true;
  } catch {
    // Ignore cache write errors in read-only or restricted environments.
  } finally {
    if (!renamed) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

function buildResultFromEntry(
  meta: RepoVersionMeta,
  entry: CacheEntry,
  ignoredVersion: string | undefined,
  cached: boolean,
): UpdateCheckSummary {
  if (!entry.ok || !entry.latestVersion) {
    return {
      state: "check-failed",
      origin: meta.origin,
      currentVersion: meta.version,
      checkedAt: entry.checkedAt,
      cached,
    };
  }
  if (compareSemver(entry.latestVersion, meta.version) > 0) {
    if (ignoredVersion && compareSemver(entry.latestVersion, ignoredVersion) <= 0) {
      return {
        state: "ignored",
        origin: meta.origin,
        currentVersion: meta.version,
        latestVersion: entry.latestVersion,
        ignoredVersion,
        checkedAt: entry.checkedAt,
        cached,
      };
    }
    return {
      state: "update-available",
      origin: meta.origin,
      currentVersion: meta.version,
      latestVersion: entry.latestVersion,
      checkedAt: entry.checkedAt,
      cached,
    };
  }
  return {
    state: "up-to-date",
    origin: meta.origin,
    currentVersion: meta.version,
    latestVersion: entry.latestVersion,
    checkedAt: entry.checkedAt,
    cached,
  };
}

async function fetchLatestStableVersion(checkUrl: string, currentVersion: string, timeoutMs: number): Promise<string | null> {
  const res = await fetch(checkUrl, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Accept: "application/json, text/html;q=0.9",
      "User-Agent": `spectrail-cli/${currentVersion}`,
    },
  });

  if (REDIRECT_STATUS_CODES.has(res.status)) {
    const location = res.headers.get("location");
    res.body?.cancel().catch(() => {});
    if (!location) return null;
    return parseRedirectVersion(location, checkUrl);
  }

  if (res.status === 200) {
    const text = await readBoundedText(res, MAX_RESPONSE_BYTES);
    if (text === null) return null;
    return parseJsonVersion(text);
  }

  res.body?.cancel().catch(() => {});
  return null;
}

export async function checkForUpdates(options: CheckForUpdatesOptions): Promise<UpdateCheckSummary | null> {
  try {
    if (!options.versionFilePath) return null;
    const meta = readRepoVersionMeta(options.versionFilePath);
    if (!meta) return null;

    // Synchronously read user config before any await so this never interleaves with plugin-install writes in `status`.
    const cfgRes = readUserConfig(options.configPath);
    if (cfgRes.error !== null) {
      return {
        state: "check-failed",
        origin: meta.origin,
        currentVersion: meta.version,
      };
    }

    const updateCfg = cfgRes.config?.updateCheck;
    if (updateCfg?.enabled === false) {
      return {
        state: "disabled",
        origin: meta.origin,
        currentVersion: meta.version,
      };
    }

    const checkUrl =
      meta.updateCheckUrl ?? (meta.origin === UPSTREAM_ORIGIN ? DEFAULT_UPSTREAM_UPDATE_CHECK_URL : null);
    if (!checkUrl) {
      return {
        state: "unsupported-origin",
        origin: meta.origin,
        currentVersion: meta.version,
      };
    }

    const cachePath = options.cachePath ?? getUpdateCheckCachePath(options.configPath);
    const nowMs = options.now ?? Date.now();
    const cachedEntry = readCache(cachePath).sources[checkUrl];
    if (cachedEntry) {
      const checkedMs = Date.parse(cachedEntry.checkedAt);
      const ttl = cachedEntry.ok ? UPDATE_CHECK_TTL_MS : UPDATE_CHECK_FAILURE_TTL_MS;
      if (!Number.isNaN(checkedMs) && nowMs - checkedMs >= 0 && nowMs - checkedMs < ttl) {
        return buildResultFromEntry(meta, cachedEntry, updateCfg?.ignoredVersion, true);
      }
    }

    const timeoutMs = options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS;
    let latestVersion: string | null = null;
    try {
      latestVersion = await fetchLatestStableVersion(checkUrl, meta.version, timeoutMs);
    } catch {
      latestVersion = null;
    }

    const entry: CacheEntry = latestVersion
      ? { ok: true, latestVersion, checkedAt: new Date(nowMs).toISOString() }
      : { ok: false, checkedAt: new Date(nowMs).toISOString() };
    writeCacheEntry(cachePath, checkUrl, entry);

    return buildResultFromEntry(meta, entry, updateCfg?.ignoredVersion, false);
  } catch {
    return null;
  }
}
