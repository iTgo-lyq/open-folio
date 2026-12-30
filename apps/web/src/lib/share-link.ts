import {
  splitRelativeTarget,
  type EntityKind,
  type PrototypeViewportKey,
} from "./model.ts";

export const SHARE_READING_KEYS = ["tdoc", "anchor", "raw"] as const;
export type ShareReadingKey = (typeof SHARE_READING_KEYS)[number];
export type ShareLocation = Partial<Record<ShareReadingKey, string>>;

export const PROTOTYPE_SHARE_READING_KEYS = ["p", "vp"] as const;
export type PrototypeShareReadingKey =
  (typeof PROTOTYPE_SHARE_READING_KEYS)[number];
export type PrototypeShareLocation = {
  p?: string;
  vp?: PrototypeViewportKey;
};

export type TrailShareTarget = {
  repository: string;
  kind: EntityKind;
  trail: string;
  integrationBranch?: string;
  shortId?: string;
  mode?: "workbench";
  location?: ShareLocation;
};

export type PrototypeShareTarget = {
  repository: string;
  kind: "prototypes";
  integrationBranch?: string;
  shortId?: string;
  location?: PrototypeShareLocation;
};

export type ShareTarget = TrailShareTarget | PrototypeShareTarget;

export function isEntityKind(
  value: string | null | undefined,
): value is EntityKind {
  return value === "topic" || value === "change" || value === "spike";
}

export function isPrototypeViewport(
  value: string | null | undefined,
): value is PrototypeViewportKey {
  return value === "pc" || value === "ipad" || value === "mobile";
}

export function isPrototypeShareTarget(
  target: ShareTarget,
): target is PrototypeShareTarget {
  return target.kind === "prototypes";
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

export function prototypeShareLocation(
  query: URLSearchParams | Record<string, string | undefined>,
): PrototypeShareLocation {
  const result: PrototypeShareLocation = {};
  const p = query instanceof URLSearchParams ? query.get("p") : query.p;
  const vp = query instanceof URLSearchParams ? query.get("vp") : query.vp;
  if (p) result.p = p;
  if (isPrototypeViewport(vp)) result.vp = vp;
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

export function prototypeReadingParams(
  query: URLSearchParams,
  saved: PrototypeShareLocation = {},
): URLSearchParams {
  const explicit = prototypeShareLocation(query);
  const changedNode = Boolean(explicit.p);
  const merged: PrototypeShareLocation = changedNode
    ? explicit
    : { ...saved, ...explicit };
  const params = new URLSearchParams();
  if (merged.p) params.set("p", merged.p);
  if (merged.vp) params.set("vp", merged.vp);
  return params;
}

export function sharedTextDocument(
  location: ShareLocation = {},
): string | undefined {
  const tdoc = location.tdoc;
  if (!tdoc || tdoc.startsWith("__")) return undefined;
  const lower = tdoc.toLowerCase();
  if (
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".json")
  ) {
    return tdoc;
  }
  return undefined;
}

export function shareParams(target: TrailShareTarget): URLSearchParams {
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

export function isSafeWorkbenchDocName(value: unknown): value is string {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 256) {
    return false;
  }
  if (value === "." || value === ".." || value.startsWith("__")) {
    return false;
  }
  if (
    value.includes("/") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f?#]/.test(value)
  ) {
    return false;
  }
  return true;
}

export function workbenchShortPath(shortId: string): string {
  return `/w/${encodeURIComponent(shortId)}`;
}

export function workbenchLongPath(
  target: TrailShareTarget,
  tdoc?: string,
): string {
  const params = shareParams(target);
  if (tdoc) params.set("tdoc", tdoc);
  return `/open?${params}`;
}

export function sharePath(target: ShareTarget): string {
  if (target.shortId) return `/s/${encodeURIComponent(target.shortId)}`;
  if (isPrototypeShareTarget(target)) {
    throw new Error("原型分享仅支持持久短链接。");
  }
  return `/share?${shareParams(target)}`;
}

export function agentSharePath(
  target: TrailShareTarget,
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

export function sharedReadUrl(target: TrailShareTarget, path: string): string {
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

function splitAndEncodeFilePath(relFilePath: string): {
  encodedFile: string;
  suffix: string;
} {
  const { filePath, suffix } = splitRelativeTarget(relFilePath);
  const encodedFile = filePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return { encodedFile, suffix };
}

export function sharedTrailFileUrl(
  target: TrailShareTarget,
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
  const { encodedFile, suffix } = splitAndEncodeFilePath(relFilePath);
  return `/api/shared-trails/trail-files/${token}/${encodeURIComponent(snapshotId)}/${encodedFile}${suffix}`;
}

export function sharedPrototypeIndexUrl(
  shortId: string,
  options: { refresh?: boolean } = {},
): string {
  const params = new URLSearchParams({ shortId });
  if (options.refresh) params.set("refresh", "1");
  return `/api/shared-prototypes/index?${params}`;
}

export function sharedPrototypeFileUrl(
  shortId: string,
  snapshotId: string,
  leafId: string,
  relFilePath: string,
): string {
  const { encodedFile, suffix } = splitAndEncodeFilePath(relFilePath);
  return `/api/shared-prototypes/trail-files/${encodeURIComponent(shortId)}/${encodeURIComponent(snapshotId)}/${encodeURIComponent(leafId)}/${encodedFile}${suffix}`;
}
