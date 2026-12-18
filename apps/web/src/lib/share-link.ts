import type { EntityKind } from "./model.ts";

export const SHARE_READING_KEYS = ["tdoc", "anchor", "raw"] as const;
export type ShareReadingKey = (typeof SHARE_READING_KEYS)[number];
export type ShareLocation = Partial<Record<ShareReadingKey, string>>;

export type ShareTarget = {
  repository: string;
  kind: EntityKind;
  trail: string;
  integrationBranch?: string;
  shortId?: string;
  location?: ShareLocation;
};

export function isEntityKind(value: string | null | undefined): value is EntityKind {
  return value === "topic" || value === "change" || value === "spike";
}

export function shareLocation(
  query: URLSearchParams | Record<string, string | undefined>,
): ShareLocation {
  const result: ShareLocation = {};
  for (const key of SHARE_READING_KEYS) {
    const value =
      query instanceof URLSearchParams ? query.get(key) : query[key];
    if (value) result[key] = value;
  }
  return result;
}

export function shareReadingParams(
  query: URLSearchParams,
  saved: ShareLocation = {},
): URLSearchParams {
  const explicit = shareLocation(query);
  const changedMaterial = Boolean(explicit.tdoc);
  const merged = changedMaterial ? explicit : { ...saved, ...explicit };
  const params = new URLSearchParams();
  for (const key of SHARE_READING_KEYS) {
    const val = merged[key];
    if (val) params.set(key, val);
  }
  return params;
}

export function sharedTextDocument(location: ShareLocation = {}): string | undefined {
  const tdoc = location.tdoc;
  if (!tdoc || tdoc.startsWith("__")) return undefined;
  const lower = tdoc.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".json")) {
    return tdoc;
  }
  return undefined;
}

export function shareParams(target: ShareTarget): URLSearchParams {
  const params = new URLSearchParams({
    repository: target.repository,
    kind: target.kind,
    trail: target.trail,
  });
  if (target.integrationBranch) {
    params.set("integrationBranch", target.integrationBranch);
  }
  return params;
}

export function sharePath(target: ShareTarget): string {
  if (target.shortId) return `/s/${encodeURIComponent(target.shortId)}`;
  return `/share?${shareParams(target)}`;
}

export function agentSharePath(
  target: ShareTarget,
  options: { document?: string; snapshot?: string } = {},
): string {
  const params = target.shortId ? new URLSearchParams() : shareParams(target);
  if (options.document !== undefined) params.set("document", options.document);
  if (options.snapshot !== undefined) params.set("snapshot", options.snapshot);
  const base = target.shortId
    ? `/s/${encodeURIComponent(target.shortId)}/agent`
    : "/share/agent";
  return `${base}${params.size ? `?${params}` : ""}`;
}

export function sharedReadUrl(target: ShareTarget, path: string): string {
  const [name, query] = path.split("?");
  const params = new URLSearchParams(query ?? "");
  for (const [key, value] of shareParams(target)) {
    params.set(key, value);
  }
  return `/api/shared-trails/${name}?${params}`;
}

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

export function sharedTrailFileUrl(
  target: ShareTarget,
  snapshotId: string,
  relFilePath: string,
): string {
  const payload: Record<string, string> = {
    r: target.repository,
    k: target.kind,
    t: target.trail,
  };
  if (target.integrationBranch) payload.b = target.integrationBranch;
  const token = encodeBase64UrlUtf8(JSON.stringify(payload));
  const qIdx = relFilePath.indexOf("?");
  const hIdx = relFilePath.indexOf("#");
  let cut = -1;
  if (qIdx >= 0 && hIdx >= 0) cut = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) cut = qIdx;
  else if (hIdx >= 0) cut = hIdx;
  const filePath = cut < 0 ? relFilePath : relFilePath.slice(0, cut);
  const suffix = cut < 0 ? "" : relFilePath.slice(cut);
  const encodedFile = filePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/api/shared-trails/trail-files/${token}/${encodeURIComponent(snapshotId)}/${encodedFile}${suffix}`;
}
