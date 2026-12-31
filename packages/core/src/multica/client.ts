import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MulticaConfig } from "../types.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

export type MulticaPriority = "urgent" | "high" | "medium" | "low" | "none";

const VALID_MULTICA_PRIORITIES = new Set<MulticaPriority>(["urgent", "high", "medium", "low", "none"]);

export function isMulticaPriority(value: unknown): value is MulticaPriority {
  return typeof value === "string" && VALID_MULTICA_PRIORITIES.has(value as MulticaPriority);
}

export interface MulticaBlockerDto {
  id: string;
  identifier?: string;
  via?: string;
  closed?: boolean;
}

export interface MulticaLabelDto {
  id: string;
  name?: string;
  color?: string;
}

export interface MulticaIssueDto {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  description_revision?: number | null;
  status: string;
  status_category?: string;
  priority?: MulticaPriority;
  parent_issue_id: string | null;
  project_id: string | null;
  blocked_by?: MulticaBlockerDto[];
  labels?: MulticaLabelDto[];
  metadata?: Record<string, unknown>;
}

export interface MulticaDescriptionEditFailure {
  readonly code: "issue_description_edit_failed";
  readonly content: string;
  readonly actualRevision: number | null;
  readonly reason: string | null;
}

export interface MulticaCliErrorInfo {
  notInstalled: boolean;
  notFound: boolean;
  message: string;
  descriptionEditFailure?: MulticaDescriptionEditFailure;
}

export class MulticaCliError extends Error {
  readonly notInstalled: boolean;
  readonly notFound: boolean;
  readonly descriptionEditFailure?: MulticaDescriptionEditFailure;

  constructor(info: MulticaCliErrorInfo) {
    super(info.message);
    this.name = "MulticaCliError";
    this.notInstalled = info.notInstalled;
    this.notFound = info.notFound;
    this.descriptionEditFailure = info.descriptionEditFailure;
  }
}

function findBalancedJsonObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isLineTailOnlySpaces(text: string, pos: number): boolean {
  for (let i = pos; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t") continue;
    if (ch === "\n") return true;
    if (ch === "\r") return i + 1 >= text.length || text[i + 1] === "\n";
    return false;
  }
  return true;
}

/**
 * Extracts Multica's structured `issue_description_edit_failed` payload (containing live TipTap/Yjs
 * serialized `content` and `actual_revision`) from raw CLI stderr/stdout. Scans left-to-right with
 * JSON-string-aware brace balancing and paired end-of-line checks so parentheses/JSON embedded inside
 * `content` and trailing multi-line stderr warnings cannot interfere.
 */
export function parseMulticaDescriptionEditFailure(detail: string): MulticaDescriptionEditFailure | null {
  if (!detail || !detail.includes("issue_description_edit_failed")) {
    return null;
  }

  for (let i = 0; i < detail.length; i += 1) {
    if (detail[i] !== "{") continue;

    const prev = i > 0 ? detail[i - 1]! : "";
    if (i > 0 && prev !== "(" && prev !== ":" && !/\s/.test(prev)) {
      continue;
    }

    let probe = i + 1;
    while (probe < detail.length && /\s/.test(detail[probe]!)) probe += 1;
    if (probe >= detail.length || (detail[probe] !== "\"" && detail[probe] !== "}")) {
      continue;
    }

    const end = findBalancedJsonObjectEnd(detail, i);
    if (end === -1) continue;

    const afterClose = prev === "(" ? (detail[end + 1] === ")" ? end + 2 : -1) : end + 1;
    if (afterClose === -1 || !isLineTailOnlySpaces(detail, afterClose)) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(detail.slice(i, end + 1));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const obj = parsed as Record<string, unknown>;
    if (obj.code !== "issue_description_edit_failed" || typeof obj.content !== "string") {
      continue;
    }
    const actualRevision =
      typeof obj.actual_revision === "number" &&
      Number.isSafeInteger(obj.actual_revision) &&
      obj.actual_revision >= 0
        ? obj.actual_revision
        : null;
    const failureObj =
      obj.failure && typeof obj.failure === "object" && !Array.isArray(obj.failure)
        ? (obj.failure as Record<string, unknown>)
        : null;
    const reason = typeof failureObj?.reason === "string" ? failureObj.reason : null;
    return {
      code: "issue_description_edit_failed",
      content: obj.content,
      actualRevision,
      reason,
    };
  }

  return null;
}

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "spectrail-multica-"));
  try {
    return fn(dir);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}

function buildGlobalFlags(config: MulticaConfig): string[] {
  const args: string[] = [
    "--server-url",
    config.serverUrl,
    "--workspace-id",
    config.workspaceId,
  ];
  if (config.profile) {
    args.push("--profile", config.profile);
  }
  return args;
}

function classifyCliError(err: unknown): MulticaCliError {
  const e = err as {
    code?: string;
    killed?: boolean;
    signal?: string;
    stderr?: string | Buffer;
    stdout?: string | Buffer;
    message?: string;
  };
  if (e?.code === "ENOENT") {
    return new MulticaCliError({
      notInstalled: true,
      notFound: false,
      message: "未检测到 `multica` CLI（请确认已安装并在 PATH 中）",
    });
  }
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : Buffer.isBuffer(e?.stderr) ? e.stderr.toString("utf8").trim() : "";
  const stdout = typeof e?.stdout === "string" ? e.stdout.trim() : Buffer.isBuffer(e?.stdout) ? e.stdout.toString("utf8").trim() : "";
  const detail = stderr || stdout || e?.message || "未知错误";
  if (e?.code === "ETIMEDOUT" || e?.killed) {
    return new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: `multica CLI 调用超时（${DEFAULT_TIMEOUT_MS / 1000}s）：${detail}`,
    });
  }
  const descriptionEditFailure = parseMulticaDescriptionEditFailure(detail) ?? undefined;
  const lower = detail.toLowerCase();
  const notFound =
    !descriptionEditFailure &&
    (lower.includes("404") ||
      lower.includes("not found") ||
      lower.includes("issue not found"));
  return new MulticaCliError({
    notInstalled: false,
    notFound,
    message: detail,
    descriptionEditFailure,
  });
}

function runMulticaJson<T>(config: MulticaConfig, args: string[], cwd?: string): T {
  const fullArgs = [...buildGlobalFlags(config), ...args];
  let stdout: string;
  try {
    stdout = execFileSync("multica", fullArgs, {
      cwd,
      encoding: "utf8",
      timeout: DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err: unknown) {
    throw classifyCliError(err);
  }
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {} as T;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch (err: unknown) {
    throw new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: `multica CLI 返回了非法 JSON（${(err as Error).message}）：${trimmed.slice(0, 200)}`,
    });
  }
}

function normalizeIssueDto(raw: unknown): MulticaIssueDto {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id : "";
  const identifier = typeof obj.identifier === "string" ? obj.identifier : "";
  if (!id || !identifier) {
    throw new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: "multica CLI 响应缺少 issue id 或 identifier",
    });
  }
  const blockedRaw = Array.isArray(obj.blocked_by) ? obj.blocked_by : [];
  const blockedBy: MulticaBlockerDto[] = [];
  for (const item of blockedRaw) {
    if (typeof item === "string" && item) {
      blockedBy.push({ id: item });
    } else if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const b = item as Record<string, unknown>;
      blockedBy.push({
        id: b.id as string,
        identifier: typeof b.identifier === "string" ? b.identifier : undefined,
        via: typeof b.via === "string" ? b.via : undefined,
        closed: typeof b.closed === "boolean" ? b.closed : undefined,
      });
    }
  }
  const labelsRaw = Array.isArray(obj.labels) ? obj.labels : [];
  const labels: MulticaLabelDto[] = [];
  for (const item of labelsRaw) {
    if (typeof item === "string" && item) {
      labels.push({ id: item });
    } else if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const l = item as Record<string, unknown>;
      labels.push({
        id: l.id as string,
        name: typeof l.name === "string" ? l.name : undefined,
        color: typeof l.color === "string" ? l.color : undefined,
      });
    }
  }
  return {
    id,
    identifier,
    title: typeof obj.title === "string" ? obj.title : "",
    description: typeof obj.description === "string" ? obj.description : null,
    description_revision: typeof obj.description_revision === "number" ? obj.description_revision : null,
    status: typeof obj.status === "string" ? obj.status : "",
    status_category: typeof obj.status_category === "string" ? obj.status_category : undefined,
    ...(isMulticaPriority(obj.priority) ? { priority: obj.priority } : {}),
    parent_issue_id: typeof obj.parent_issue_id === "string" && obj.parent_issue_id ? obj.parent_issue_id : null,
    project_id: typeof obj.project_id === "string" && obj.project_id ? obj.project_id : null,
    blocked_by: blockedBy,
    labels,
    metadata: obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : {},
  };
}

export function listMulticaIssuesByProperty(
  config: MulticaConfig,
  projectId: string,
  bindingValue: string,
  options: { includeClosed?: boolean; cwd?: string } = {},
): MulticaIssueDto[] {
  // Always pass --include-closed to multica CLI: without it, multica 0.1.44 sends
  // status_category=unstarted,started,done which omits BOTH `backlog` (e.g. `discuss`) and `closed`.
  // Filter closed issues client-side when includeClosed is false.
  const args = [
    "issue",
    "list",
    "--project",
    projectId,
    "--property",
    `${config.bindingProperty}=${bindingValue}`,
    "--include-closed",
    "--limit",
    "50",
    "--output",
    "json",
  ];
  const res = runMulticaJson<{ issues?: unknown[] } | unknown[]>(config, args, options.cwd);
  const items = Array.isArray(res) ? res : Array.isArray(res?.issues) ? res.issues : [];
  const normalized = items.map(normalizeIssueDto);
  if (options.includeClosed) return normalized;
  return normalized.filter(
    (iss) => iss.status !== "cancelled" && iss.status_category !== "closed",
  );
}

export function getMulticaIssue(
  config: MulticaConfig,
  issueId: string,
  cwd?: string,
): MulticaIssueDto | null {
  try {
    const res = runMulticaJson<unknown>(config, ["issue", "get", issueId, "--output", "json"], cwd);
    return normalizeIssueDto(res);
  } catch (err: unknown) {
    if (err instanceof MulticaCliError && err.notFound) {
      return null;
    }
    throw err;
  }
}

export interface CreateMulticaIssueParams {
  projectId: string;
  title: string;
  status: string;
  priority?: MulticaPriority;
  bindingValue: string;
  description: string;
  parentIssueId?: string;
  blockedBy?: string[];
  prAutoComplete?: "on" | "off";
  attachmentPaths?: readonly string[];
  cwd?: string;
}

export function createMulticaIssue(config: MulticaConfig, params: CreateMulticaIssueParams): MulticaIssueDto {
  return withTempDir((dir) => {
    const descFile = join(dir, "description.md");
    writeFileSync(descFile, params.description, "utf8");
    const args = [
      "issue",
      "create",
      "--project",
      params.projectId,
      "--title",
      params.title,
      "--status",
      params.status,
      "--property",
      `${config.bindingProperty}=${params.bindingValue}`,
      "--description-file",
      descFile,
      "--allow-external-file",
      "--output",
      "json",
    ];
    if (params.priority && params.priority !== "none") {
      args.push("--priority", params.priority);
    }
    if (params.parentIssueId) {
      args.push("--parent", params.parentIssueId);
    }
    for (const blockerId of params.blockedBy ?? []) {
      args.push("--blocked-by", blockerId);
    }
    if (params.prAutoComplete) {
      args.push("--pr-auto-complete", params.prAutoComplete);
    }
    for (const attachmentPath of params.attachmentPaths ?? []) {
      if (attachmentPath) {
        args.push("--attachment", attachmentPath);
      }
    }
    const res = runMulticaJson<unknown>(config, args, params.cwd);
    return normalizeIssueDto(res);
  });
}

export interface UpdateMulticaIssueFieldsParams {
  title?: string;
  status?: string;
  priority?: MulticaPriority;
  /** Always pass `projectId` alongside `parentIssueId` to preserve cross-project placement. */
  projectId?: string;
  /** Pass `""` to clear parent, string UUID to set parent, undefined to leave untouched. */
  parentIssueId?: string;
  addBlockedBy?: string[];
  removeBlockedBy?: string[];
  cwd?: string;
}

export function updateMulticaIssueFields(
  config: MulticaConfig,
  issueId: string,
  params: UpdateMulticaIssueFieldsParams,
): MulticaIssueDto {
  const args = ["issue", "update", issueId, "--no-start", "--output", "json"];
  if (params.title !== undefined) args.push("--title", params.title);
  if (params.status !== undefined) args.push("--status", params.status);
  if (params.priority !== undefined) args.push("--priority", params.priority);
  if (params.projectId !== undefined) args.push("--project", params.projectId);
  if (params.parentIssueId !== undefined) args.push("--parent", params.parentIssueId);
  for (const id of params.addBlockedBy ?? []) args.push("--blocked-by", id);
  for (const id of params.removeBlockedBy ?? []) args.push("--remove-blocked-by", id);
  const res = runMulticaJson<unknown>(config, args, params.cwd);
  return normalizeIssueDto(res);
}

export function setMulticaIssueStatus(
  config: MulticaConfig,
  issueId: string,
  statusKey: string,
  cwd?: string,
): MulticaIssueDto {
  const res = runMulticaJson<unknown>(
    config,
    ["issue", "status", issueId, statusKey, "--no-start", "--output", "json"],
    cwd,
  );
  return normalizeIssueDto(res);
}

export function setMulticaIssueProperty(
  config: MulticaConfig,
  issueId: string,
  propertyName: string,
  value: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "property", "set", issueId, "--name", propertyName, "--value", value, "--output", "json"],
    cwd,
  );
}

export function setMulticaIssueMetadata(
  config: MulticaConfig,
  issueId: string,
  key: string,
  value: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "metadata", "set", issueId, "--key", key, "--type", "string", "--value", value, "--output", "json"],
    cwd,
  );
}

export function editMulticaIssueDescription(
  config: MulticaConfig,
  issueId: string,
  oldText: string,
  newText: string,
  cwd?: string,
): MulticaIssueDto {
  return withTempDir((dir) => {
    const oldFile = join(dir, "old.md");
    const newFile = join(dir, "new.md");
    writeFileSync(oldFile, oldText, "utf8");
    writeFileSync(newFile, newText, "utf8");
    const res = runMulticaJson<unknown>(
      config,
      ["issue", "edit-description", issueId, "--old-file", oldFile, "--new-file", newFile, "--output", "json"],
      cwd,
    );
    return normalizeIssueDto(res);
  });
}

export function updateMulticaIssueDescription(
  config: MulticaConfig,
  issueId: string,
  description: string,
  options: { baseRevision?: number | null; attachmentPaths?: readonly string[]; cwd?: string } = {},
): MulticaIssueDto {
  return withTempDir((dir) => {
    const descFile = join(dir, "description.md");
    writeFileSync(descFile, description, "utf8");
    const args = [
      "issue",
      "update",
      issueId,
      "--description-file",
      descFile,
      "--allow-external-file",
      "--output",
      "json",
    ];
    const attachmentPaths = (options.attachmentPaths ?? []).filter(
      (p): p is string => typeof p === "string" && p.length > 0,
    );
    // Omit --no-start so description-only updates stay on Multica's live-collab merge path
    // (Multica's issueUpdateOnlyDescription rejects suppress_run, and description edits never start runs).
    // Per multica CLI docs, --description-base-revision only performs live merge when no --attachment is combined.
    if (
      attachmentPaths.length === 0 &&
      typeof options.baseRevision === "number" &&
      Number.isSafeInteger(options.baseRevision) &&
      options.baseRevision >= 0
    ) {
      args.push("--description-base-revision", String(options.baseRevision));
    }
    for (const attachmentPath of attachmentPaths) {
      args.push("--attachment", attachmentPath);
    }
    const res = runMulticaJson<unknown>(config, args, options.cwd);
    return normalizeIssueDto(res);
  });
}

export function listMulticaIssuePullRequests(
  config: MulticaConfig,
  issueId: string,
  cwd?: string,
): string[] {
  const res = runMulticaJson<{ pull_requests?: Array<{ html_url?: string; url?: string }> }>(
    config,
    ["issue", "pull-requests", issueId, "--output", "json"],
    cwd,
  );
  const prs = Array.isArray(res?.pull_requests) ? res.pull_requests : [];
  const urls: string[] = [];
  for (const pr of prs) {
    const u = typeof pr?.html_url === "string" && pr.html_url ? pr.html_url : typeof pr?.url === "string" ? pr.url : "";
    if (u) urls.push(u);
  }
  return urls;
}

export function linkMulticaIssuePullRequest(
  config: MulticaConfig,
  issueId: string,
  prUrl: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "pull-requests", "link", issueId, prUrl, "--output", "json"],
    cwd,
  );
}

export function deleteMulticaIssue(
  config: MulticaConfig,
  issueId: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "delete", issueId, "--yes", "--output", "json"],
    cwd,
  );
}

export function addMulticaIssueLabel(
  config: MulticaConfig,
  issueId: string,
  labelId: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "label", "add", issueId, labelId, "--output", "json"],
    cwd,
  );
}

export function removeMulticaIssueLabel(
  config: MulticaConfig,
  issueId: string,
  labelId: string,
  cwd?: string,
): void {
  runMulticaJson<unknown>(
    config,
    ["issue", "label", "remove", issueId, labelId, "--output", "json"],
    cwd,
  );
}

/**
 * Live read-only project probe used by `cli multica verify`.
 * Uses `project get` (not `issue list`) so nonexistent or inaccessible project IDs reliably fail.
 */
export function probeMulticaProject(
  config: MulticaConfig,
  projectId: string,
  cwd?: string,
): void {
  const res = runMulticaJson<unknown>(config, ["project", "get", projectId, "--output", "json"], cwd);
  const id = res && typeof res === "object" && !Array.isArray(res) ? (res as { id?: unknown }).id : undefined;
  if (id !== projectId) {
    throw new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: `multica project get 未返回匹配项目（期望 id="${projectId}"，实际返回：${typeof id === "string" && id ? id : "空"}）`,
    });
  }
}
