import "server-only";

export type SyncTrigger = "manual" | "auto" | "background" | "notify" | "share";
export type SyncMode =
  | "compare-fast"
  | "git-incremental"
  | "git-full"
  | "unchanged"
  | "failed";

export interface SyncStageTimings {
  permMs?: number;
  codeNetMs?: number;
  docNetMs?: number;
  scanMs?: number;
  historyMs?: number;
  prMs?: number;
  indexMs?: number;
  diskMs?: number;
}

export interface SyncLogEvent {
  trigger: SyncTrigger;
  repo: string;
  branch: string;
  mode: SyncMode;
  docStatus?: string;
  totalMs: number;
  stages?: SyncStageTimings;
  changedFiles?: number;
  errorCode?: string;
  detail?: string;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /authorization:\s*(?:basic|bearer|token)\s+[^\s,;]+/gi,
  /\b(?:basic|bearer)\s+[A-Za-z0-9+/=._-]{8,}/gi,
  /https?:\/\/[^/\s@]+@/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})/g,
  /x-access-token:[^\s@]+/gi,
];

/**
 * Strips credentials, auth headers, tokens, and control chars from diagnostic stderr/error strings.
 * Returns at most 200 characters from the first meaningful line.
 */
export function sanitizeLogDetail(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw;
  for (const re of SECRET_PATTERNS) {
    cleaned = cleaned.replace(re, "[redacted]");
  }
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  // Prefer the first fatal/error line if present, otherwise first non-empty line.
  const picked =
    lines.find((l) => /\b(?:fatal|error):/i.test(l)) ?? lines[0]!;
  return picked.length > 200 ? `${picked.slice(0, 197)}...` : picked;
}

function fmtMs(v: number | undefined): string | null {
  if (v === undefined || !Number.isFinite(v)) return null;
  return `${Math.round(v * 10) / 10}ms`;
}

export function formatSyncLogLine(event: SyncLogEvent): string {
  const parts: string[] = [
    "[openfolio-sync]",
    `trigger=${event.trigger}`,
    `repo=${event.repo}@${event.branch}`,
    `mode=${event.mode}`,
  ];
  if (event.docStatus) parts.push(`docStatus=${event.docStatus}`);
  parts.push(`total=${fmtMs(event.totalMs) ?? "0ms"}`);

  if (event.stages) {
    const stagePairs: string[] = [];
    const entries: [string, number | undefined][] = [
      ["perm", event.stages.permMs],
      ["code", event.stages.codeNetMs],
      ["doc", event.stages.docNetMs],
      ["scan", event.stages.scanMs],
      ["history", event.stages.historyMs],
      ["pr", event.stages.prMs],
      ["index", event.stages.indexMs],
      ["disk", event.stages.diskMs],
    ];
    for (const [label, val] of entries) {
      const f = fmtMs(val);
      if (f !== null) stagePairs.push(`${label}=${f}`);
    }
    if (stagePairs.length) parts.push(`(${stagePairs.join(" ")})`);
  }

  if (event.changedFiles !== undefined) {
    parts.push(`changed=${event.changedFiles}`);
  }
  if (event.errorCode) {
    parts.push(`err=${event.errorCode}`);
  }
  const safeDetail = sanitizeLogDetail(event.detail);
  if (safeDetail) {
    parts.push(`detail=${JSON.stringify(safeDetail)}`);
  }
  return parts.join(" ");
}

export function logSyncEvent(event: SyncLogEvent): void {
  const line = formatSyncLogLine(event);
  if (event.mode === "failed" || event.errorCode) {
    console.warn(line);
  } else {
    console.info(line);
  }
}
