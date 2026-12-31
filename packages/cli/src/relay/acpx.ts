import { execFile, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { validateSessionKey } from "./bindings.ts";

export const ACPX_STARTUP_TIMEOUT_MS = 70_000;
export const ACPX_QUERY_TIMEOUT_MS = 15_000;
export const ACPX_SHOW_MAX_BUFFER = 32 * 1024 * 1024;
export const ACPX_DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
export const DEFAULT_CHECKPOINT_RETRY_MS = 300;
export const DEFAULT_CHECKPOINT_MAX_RETRIES = 10;
export const DEFAULT_IDLE_TTL_SECONDS = 1800;
export const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SIGKILL_GRACE_MS = 2_000;

export type RelayErrorCode =
  | "BROKER_UNAVAILABLE"
  | "BROKER_PROTOCOL_MISMATCH"
  | "BROKER_ENV_UNSAFE"
  | "BROKER_TIMEOUT"
  | "BROKER_OVERLOADED"
  | "BROKER_SHUTTING_DOWN"
  | "BROKER_INVALID_REQUEST"
  | "ACPX_NOT_FOUND"
  | "ACPX_FAILED";

export class RelayError extends Error {
  readonly code: RelayErrorCode;

  constructor(code: RelayErrorCode, message: string) {
    super(message);
    this.name = "RelayError";
    this.code = code;
  }
}

export type AcpxActionName = "ensure" | "show" | "prompt" | "status";

export type AcpxActionRequest =
  | {
      action: "ensure" | "show" | "status";
      cwd: string;
      agent: string;
      sessionKey: string;
    }
  | {
      action: "prompt";
      cwd: string;
      agent: string;
      sessionKey: string;
      promptFile: string;
    };

export interface AcpxActionSpec {
  operation: string;
  cwd: string;
  args: string[];
  timeoutMs: number;
  maxBuffer: number;
}

export interface AcpxEnsureResult {
  acpxRecordId: string;
  acpxSessionId: string | null;
  name?: string;
}

export interface AcpxPromptQueuedResult {
  action: string;
  acpxRecordId: string;
  requestId: string;
}

export interface AcpxStatusSnapshot {
  status: string;
  summary: string;
  pid?: number | null;
  acpxRecordId?: string | null;
  acpxSessionId?: string | null;
  lastPromptTime?: string | null;
}

export interface AcpxSessionMessage {
  User?: {
    id?: string;
    content?: Array<Record<string, unknown>>;
  };
  Agent?: {
    content?: Array<Record<string, unknown>>;
  };
}

export interface AcpxShowResult {
  acpxRecordId: string;
  acpSessionId?: string | null;
  acpxSessionId?: string | null;
  eventLog?: {
    active_path?: string;
  };
  messages?: AcpxSessionMessage[];
}

export interface TurnResultEntry {
  status: "completed" | "failed" | "cancelled";
  stopReason?: string;
  error?: string;
}

export interface TurnJournalInspection {
  turnResult: TurnResultEntry | null;
  turnStartedIds: Set<string>;
  sawTurnStarted: boolean;
  settledSegments: string[];
  pendingText: string;
  recentTool: string | null;
}

export type JournalScanResult = TurnJournalInspection;

interface TurnJournalAccumulator {
  requestId: string;
  turnStartedIds: Set<string>;
  inTargetTurn: boolean;
  sawTurnStarted: boolean;
  turnResult: TurnResultEntry | null;
  settledSegments: string[];
  currentBuf: string;
  recentTool: string | null;
}

export interface JournalCursor {
  offset: number;
  remainder: string;
  decoder: StringDecoder;
  turnStartedIds: Set<string>;
  state: TurnJournalAccumulator | null;
}

export const MULTICA_TASK_TEMP_RE = /(?:^|[\\/])multica-task-[^\\/]+(?:[\\/]|$)/;
const MULTICA_DOT_DIR_RE = /(?:^|[\\/])\.multica(?:[\\/]|$)/;

const TEMP_DIR_ENV_KEYS = new Set([
  "TMPDIR",
  "TMP",
  "TEMP",
  "CLAUDE_CODE_TMPDIR",
  "GH_CONFIG_DIR",
]);

const PROVIDER_ISOLATED_DIR_KEYS = new Set([
  "CODEX_HOME",
  "CURSOR_DATA_DIR",
  "REASONIX_STATE_HOME",
  "HERMES_HOME",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
]);

const HARNESS_NESTING_EXACT_KEYS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "CODEX_MANAGED_BY_NPM",
  "CODEX_MANAGED_BY_BUN",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_CI",
  "CURSOR_MCP_AUTH_SOURCE",
  "CURSOR_AGENT",
  "CURSOR_CLI",
  "CURSOR_TRACE_ID",
  "CURSOR_SESSION_ID",
  "CURSOR_INVOKED_AS",
]);

const GIT_OVERRIDE_EXACT_KEYS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
  "GIT_SUPER_PREFIX",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_SHALLOW_FILE",
]);

const GIT_CONFIG_INDEXED_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i;

function normalizePathForCompare(pathValue: string): string {
  const resolved = resolve(pathValue);
  const trimmed =
    resolved.length > 1 && (resolved.endsWith("/") || resolved.endsWith("\\"))
      ? resolved.replace(/[\\/]+$/, "") || resolved.slice(0, 1)
      : resolved;
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

function isPathWithinRoot(candidate: string, root: string): boolean {
  const trimmedCandidate = candidate.trim();
  const trimmedRoot = root.trim();
  if (!trimmedCandidate || !trimmedRoot) return false;
  if (!isAbsolute(trimmedCandidate) || !isAbsolute(trimmedRoot)) return false;
  const normCandidate = normalizePathForCompare(trimmedCandidate);
  const normRoot = normalizePathForCompare(trimmedRoot);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCandidate.startsWith(prefix);
}

function isMulticaTaskTempOrAnchorPath(value: string, anchors: readonly string[]): boolean {
  if (MULTICA_TASK_TEMP_RE.test(value)) return true;
  return anchors.some((anchor) => isPathWithinRoot(value, anchor));
}

function isMulticaIsolatedPath(value: string, anchors: readonly string[]): boolean {
  return isMulticaTaskTempOrAnchorPath(value, anchors) || MULTICA_DOT_DIR_RE.test(value);
}

function readEnvInsensitive(env: NodeJS.ProcessEnv, targetUpper: string): string {
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === targetUpper && typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

/**
 * Strip Multica task context, ephemeral task temp/config dirs, outer relay harness markers,
 * and inherited Git overrides before directly spawning `acpx` when no host Broker is running.
 */
export function buildSanitizedAcpxEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const taskRootAnchors: string[] = [];
  for (const anchorKey of ["MULTICA_TASK_WORKSPACES_ROOT", "MULTICA_TASK_CONFIG_ROOT"]) {
    const val = readEnvInsensitive(baseEnv, anchorKey);
    if (val) taskRootAnchors.push(val);
  }
  let inMulticaTask = false;
  for (const [key, rawVal] of Object.entries(baseEnv)) {
    if (typeof rawVal !== "string") continue;
    const val = rawVal.trim();
    if (!val) continue;
    const upper = key.toUpperCase();
    if (
      upper.startsWith("MULTICA_TASK_") ||
      upper === "MULTICA_AGENT_ID" ||
      upper === "MULTICA_DAEMON_PORT" ||
      upper === "MULTICA_DSH_SESSION_ROOT" ||
      (upper === "MULTICA_TOKEN" && val.startsWith("mat_")) ||
      (TEMP_DIR_ENV_KEYS.has(upper) && MULTICA_TASK_TEMP_RE.test(val))
    ) {
      inMulticaTask = true;
      break;
    }
  }

  const next: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();

    if (upper.startsWith("MULTICA_")) {
      if (upper === "MULTICA_CA_BUNDLE") {
        next[key] = value;
      }
      continue;
    }
    if (upper.startsWith("DSH_")) continue;
    if (HARNESS_NESTING_EXACT_KEYS.has(upper)) continue;
    if (GIT_OVERRIDE_EXACT_KEYS.has(upper) || GIT_CONFIG_INDEXED_RE.test(upper)) continue;
    if (upper === "GIT_CONFIG_NOSYSTEM" && inMulticaTask) continue;
    if (upper === "PWD" || upper === "OLDPWD") continue;

    if (TEMP_DIR_ENV_KEYS.has(upper)) {
      if (isMulticaTaskTempOrAnchorPath(value, taskRootAnchors)) continue;
      next[key] = value;
      continue;
    }
    if (PROVIDER_ISOLATED_DIR_KEYS.has(upper)) {
      if (isMulticaIsolatedPath(value, taskRootAnchors)) continue;
      next[key] = value;
      continue;
    }
    if (upper === "OPENCLAW_INCLUDE_ROOTS") {
      const kept = value
        .split(delimiter)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0 && !isMulticaIsolatedPath(entry, taskRootAnchors));
      if (kept.length > 0) {
        next[key] = kept.join(delimiter);
      }
      continue;
    }
    if (upper.startsWith("OPENCLAW_")) {
      if (isMulticaIsolatedPath(value, taskRootAnchors)) continue;
      next[key] = value;
      continue;
    }
    if (upper === "GH_TOKEN" && inMulticaTask && value.trim().startsWith("ghs_")) {
      continue;
    }

    next[key] = value;
  }

  return next;
}

export function acpxActionTimeoutMs(action: AcpxActionName): number {
  return action === "ensure" || action === "prompt" ? ACPX_STARTUP_TIMEOUT_MS : ACPX_QUERY_TIMEOUT_MS;
}

export function validateAgentName(agent: string): string {
  const trimmed = typeof agent === "string" ? agent.trim() : "";
  if (!AGENT_NAME_RE.test(trimmed)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Invalid agent name "${String(agent)}": must match ${AGENT_NAME_RE.source}.`,
    );
  }
  return trimmed;
}

function validateDirectoryPath(rawPath: string, label: string): string {
  if (typeof rawPath !== "string" || !rawPath.trim() || !isAbsolute(rawPath)) {
    throw new RelayError("BROKER_INVALID_REQUEST", `Invalid ${label}: expected an existing absolute directory path.`);
  }
  const normalized = resolve(rawPath);
  let st;
  try {
    st = statSync(normalized);
  } catch {
    throw new RelayError("BROKER_INVALID_REQUEST", `${label} does not exist: ${normalized}`);
  }
  if (!st.isDirectory()) {
    throw new RelayError("BROKER_INVALID_REQUEST", `${label} is not a directory: ${normalized}`);
  }
  return normalized;
}

function validateRegularFilePath(rawPath: string, label: string): string {
  if (typeof rawPath !== "string" || !rawPath.trim() || !isAbsolute(rawPath)) {
    throw new RelayError("BROKER_INVALID_REQUEST", `Invalid ${label}: expected an existing absolute file path.`);
  }
  const normalized = resolve(rawPath);
  let st;
  try {
    st = statSync(normalized);
  } catch {
    throw new RelayError("BROKER_INVALID_REQUEST", `${label} does not exist: ${normalized}`);
  }
  if (!st.isFile()) {
    throw new RelayError("BROKER_INVALID_REQUEST", `${label} is not a regular file: ${normalized}`);
  }
  return normalized;
}

function hasAcpxTtl(configPath: string): boolean {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as { ttl?: unknown } | null;
    return config?.ttl != null;
  } catch {
    // acpx validates its configuration when invoked.
    return false;
  }
}

export function buildAcpxActionSpec(req: AcpxActionRequest): AcpxActionSpec {
  const cwd = validateDirectoryPath(req.cwd, "cwd");
  const agent = validateAgentName(req.agent);
  let sessionKey: string;
  try {
    sessionKey = validateSessionKey(req.sessionKey);
  } catch (err) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      err instanceof Error ? err.message : String(err),
    );
  }

  switch (req.action) {
    case "ensure":
      return {
        operation: "acpx sessions ensure",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "sessions", "ensure", "--name", sessionKey],
        timeoutMs: ACPX_STARTUP_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER,
      };
    case "show":
      return {
        operation: "acpx sessions show",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "sessions", "show", sessionKey],
        timeoutMs: ACPX_QUERY_TIMEOUT_MS,
        maxBuffer: ACPX_SHOW_MAX_BUFFER,
      };
    case "status":
      return {
        operation: "acpx status",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "status", "-s", sessionKey],
        timeoutMs: ACPX_QUERY_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER,
      };
    case "prompt": {
      const promptFile = validateRegularFilePath(req.promptFile, "promptFile");
      const hasConfiguredTtl =
        hasAcpxTtl(join(cwd, ".acpxrc.json")) ||
        hasAcpxTtl(join(homedir(), ".acpx", "config.json"));
      return {
        operation: "acpx prompt",
        cwd,
        args: [
          "--cwd",
          cwd,
          "--approve-all",
          ...(hasConfiguredTtl ? [] : ["--ttl", String(DEFAULT_IDLE_TTL_SECONDS)]),
          "--format",
          "json",
          agent,
          "-s",
          sessionKey,
          "--no-wait",
          "-f",
          promptFile,
        ],
        timeoutMs: ACPX_STARTUP_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER,
      };
    }
    default:
      throw new RelayError("BROKER_INVALID_REQUEST", `Unsupported acpx action.`);
  }
}

// acpx may emit a single JSON document or JSON lines interleaved with diagnostics.
export function lastAcpxJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    for (const line of text.trim().split(/\r?\n/).reverse()) {
      if (!line.trimStart().startsWith("{")) continue;
      try {
        return JSON.parse(line);
      } catch {
        // Skip non-JSON diagnostics.
      }
    }
    return undefined;
  }
}

export function safeDiagnostic(text: string): string {
  // Startup errors can embed the entire command or arbitrary adapter stderr.
  const line = text.trim().split(/[\r\n]/, 1)[0]!;
  if (!line) return "";
  const conflict = line.match(
    /^Agents "[\w.-]{1,100}" and "[\w.-]{1,100}" use the same command with different environments/,
  );
  if (conflict) return conflict[0] + ". Use distinct argv for each environment.";
  if (line.startsWith("Failed to spawn agent command")) return "Failed to spawn agent command";
  if (line.startsWith("ACP agent exited before initialize")) {
    return "ACP agent exited before initialize completed";
  }
  if (line.startsWith("Invalid config")) return "Invalid acpx configuration";
  if (/provider timeout/i.test(line)) return "provider timeout";
  if (/timed? ?out/i.test(line)) return "Operation timed out";
  if (/authenticat|unauthorized/i.test(line)) return "Authentication failed";
  if (/permission denied/i.test(line)) return "Permission denied";
  if (/adapter unavailable/i.test(line)) return "Adapter unavailable";
  return "[unrecognized diagnostic omitted]";
}

export function acpxErrorMessage(value: unknown): string | undefined {
  const message = (value as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message.trim() ? message : undefined;
}

export function abortChildProcess(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.killed) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }, SIGKILL_GRACE_MS);
  killTimer.unref();
  child.once("exit", () => {
    clearTimeout(killTimer);
  });
}

/**
 * Single async `acpx` execution kernel shared by both the host Broker (passing native host `env`)
 * and the direct sanitized fallback (passing `buildSanitizedAcpxEnv(process.env)`).
 */
export function execAcpxAction(
  req: AcpxActionRequest,
  options: { env: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const spec = buildAcpxActionSpec(req);
  if (options.signal?.aborted) {
    return Promise.reject(new RelayError("BROKER_UNAVAILABLE", `${spec.operation} aborted before start.`));
  }

  // Always drop PWD/OLDPWD so neither cross-repo Broker calls nor direct calls leak stale PWD.
  const childEnv: NodeJS.ProcessEnv = { ...options.env };
  for (const key of Object.keys(childEnv)) {
    const upper = key.toUpperCase();
    if (upper === "PWD" || upper === "OLDPWD") {
      delete childEnv[key];
    }
  }

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      fn();
    };

    const child = execFile(
      "acpx",
      spec.args,
      {
        cwd: spec.cwd,
        env: childEnv,
        encoding: "utf8",
        maxBuffer: spec.maxBuffer,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        finish(() => {
          if (aborted) {
            rejectPromise(new RelayError("BROKER_UNAVAILABLE", `${spec.operation} aborted.`));
            return;
          }
          if (timedOut) {
            rejectPromise(new RelayError("ACPX_FAILED", `${spec.operation} failed: Operation timed out`));
            return;
          }
          if (err) {
            const e = err as NodeJS.ErrnoException & { code?: string | number; signal?: string | null };
            if (e.code === "ENOENT") {
              rejectPromise(
                new RelayError("ACPX_NOT_FOUND", "`acpx` CLI not found on PATH. Install acpx first."),
              );
              return;
            }
            const stdoutText = String(stdout ?? "");
            const stderrText = String(stderr ?? "").trim();
            const message = acpxErrorMessage(lastAcpxJson(stdoutText));
            const detail = message ?? acpxErrorMessage(lastAcpxJson(stderrText)) ?? stderrText;
            const fallback =
              typeof e.code === "number"
                ? `exit ${e.code}`
                : typeof e.code === "string" && e.code
                  ? e.code
                  : typeof e.signal === "string" && e.signal
                    ? `signal ${e.signal}`
                    : "no diagnostic";
            rejectPromise(
              new RelayError("ACPX_FAILED", `${spec.operation} failed: ${safeDiagnostic(detail) || fallback}`),
            );
            return;
          }

          const stdoutText = String(stdout ?? "");
          const result = lastAcpxJson(stdoutText);
          const message = acpxErrorMessage(result);
          if (message) {
            rejectPromise(new RelayError("ACPX_FAILED", `${spec.operation} failed: ${safeDiagnostic(message)}`));
            return;
          }
          if (!result || typeof result !== "object" || Array.isArray(result)) {
            rejectPromise(
              new RelayError(
                "ACPX_FAILED",
                `${spec.operation} returned ${stdoutText.trim() ? "invalid JSON" : "empty output"}.`,
              ),
            );
            return;
          }
          resolvePromise(result as Record<string, unknown>);
        });
      },
    );

    const onAbort = (): void => {
      aborted = true;
      abortChildProcess(child);
    };
    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      abortChildProcess(child);
    }, spec.timeoutMs);
  });
}

export function parseEnsureResult(res: Record<string, unknown>): AcpxEnsureResult {
  const recordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!recordId) {
    throw new RelayError("ACPX_FAILED", `acpx sessions ensure did not return acpxRecordId.`);
  }
  const sessionId =
    typeof res.acpxSessionId === "string"
      ? res.acpxSessionId
      : typeof res.acpSessionId === "string"
        ? res.acpSessionId
        : null;
  return {
    acpxRecordId: recordId,
    acpxSessionId: sessionId,
    name: typeof res.name === "string" ? res.name : undefined,
  };
}

export function parsePromptQueuedResult(res: Record<string, unknown>): AcpxPromptQueuedResult {
  const requestId = typeof res.requestId === "string" ? res.requestId : "";
  const acpxRecordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!requestId) {
    throw new RelayError("ACPX_FAILED", `acpx prompt --no-wait did not return requestId.`);
  }
  return {
    action: typeof res.action === "string" ? res.action : "prompt_queued",
    acpxRecordId,
    requestId,
  };
}

export function parseStatusSnapshot(res: Record<string, unknown>): AcpxStatusSnapshot {
  return {
    status: typeof res.status === "string" ? res.status : "unknown",
    summary: typeof res.summary === "string" ? res.summary : "",
    pid: typeof res.pid === "number" ? res.pid : null,
    acpxRecordId: typeof res.acpxRecordId === "string" ? res.acpxRecordId : null,
    acpxSessionId: typeof res.acpxSessionId === "string" ? res.acpxSessionId : null,
    lastPromptTime: typeof res.lastPromptTime === "string" ? res.lastPromptTime : null,
  };
}

export function defaultEventLogPath(acpxRecordId: string): string {
  return join(homedir(), ".acpx", "sessions", `${acpxRecordId}.stream.ndjson`);
}

export function rotatedEventLogPath(activePath: string): string | null {
  if (!activePath.endsWith(".stream.ndjson")) return null;
  return activePath.replace(/\.stream\.ndjson$/, ".stream.1.ndjson");
}

export function hasAnyJournalFile(eventLogPath: string): boolean {
  if (existsSync(eventLogPath)) return true;
  const rotated = rotatedEventLogPath(eventLogPath);
  return Boolean(rotated && existsSync(rotated));
}

function parseTurnResultEntry(obj: Record<string, unknown>): TurnResultEntry {
  const result = obj.result && typeof obj.result === "object" ? (obj.result as Record<string, unknown>) : {};
  const statusRaw = typeof result.status === "string" ? result.status : "completed";
  const status: TurnResultEntry["status"] =
    statusRaw === "failed" || statusRaw === "cancelled" ? statusRaw : "completed";
  let errorMsg: string | undefined;
  if (typeof result.error === "string") {
    errorMsg = result.error;
  } else if (result.error && typeof result.error === "object") {
    const errObj = result.error as Record<string, unknown>;
    errorMsg = typeof errObj.message === "string" ? errObj.message : undefined;
  }
  return {
    status,
    stopReason: typeof result.stopReason === "string" ? result.stopReason : undefined,
    error: errorMsg && safeDiagnostic(errorMsg),
  };
}

function readToolLabel(update: Record<string, unknown>): string | null {
  for (const key of ["title", "toolName", "name"]) {
    const val = update[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function createTurnJournalAccumulator(
  requestId: string,
  turnStartedIds: Set<string> = new Set<string>(),
): TurnJournalAccumulator {
  return {
    requestId,
    turnStartedIds,
    inTargetTurn: false,
    sawTurnStarted: false,
    turnResult: null,
    settledSegments: [],
    currentBuf: "",
    recentTool: null,
  };
}

function flushAccumulatorCurrent(acc: TurnJournalAccumulator): void {
  const cleaned = acc.currentBuf.trim();
  if (cleaned) acc.settledSegments.push(cleaned);
  acc.currentBuf = "";
}

/**
 * Single unified incremental journal line parser.
 * Flush delimiters: `tool_call`, `tool_call_update`, `agent_thought_chunk`, `usage_update`,
 * `session/prompt` (mid-turn steer), `turn_result`, or next `turn_started`.
 */
function feedTurnJournalLines(acc: TurnJournalAccumulator, lines: string[]): void {
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || !line.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (obj.type === "turn_started" && typeof obj.request_id === "string") {
      acc.turnStartedIds.add(obj.request_id);
      if (obj.request_id === acc.requestId) {
        acc.inTargetTurn = true;
        acc.sawTurnStarted = true;
        acc.turnResult = null;
        acc.settledSegments.length = 0;
        acc.currentBuf = "";
        acc.recentTool = null;
      } else if (acc.inTargetTurn) {
        flushAccumulatorCurrent(acc);
        acc.inTargetTurn = false;
      }
      continue;
    }

    if (obj.type === "turn_result" && obj.request_id === acc.requestId) {
      flushAccumulatorCurrent(acc);
      acc.turnResult = parseTurnResultEntry(obj);
      acc.inTargetTurn = false;
      continue;
    }

    if (!acc.inTargetTurn) continue;

    if (obj.method === "session/update" && obj.params && typeof obj.params === "object") {
      const update = (obj.params as Record<string, unknown>).update;
      if (!update || typeof update !== "object") continue;
      const u = update as Record<string, unknown>;
      if (u.sessionUpdate === "agent_message_chunk") {
        const content = u.content && typeof u.content === "object" ? (u.content as Record<string, unknown>) : null;
        if (content && content.type === "text" && typeof content.text === "string") {
          acc.currentBuf += content.text;
        }
      } else if (
        u.sessionUpdate === "tool_call" ||
        u.sessionUpdate === "tool_call_update" ||
        u.sessionUpdate === "agent_thought_chunk" ||
        u.sessionUpdate === "usage_update"
      ) {
        if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
          const label = readToolLabel(u);
          if (label) acc.recentTool = label;
        }
        // Separate pre-event and post-event text segments cleanly (including sleep/wait usage_update).
        if (acc.currentBuf.trim()) flushAccumulatorCurrent(acc);
      }
    } else if (obj.method === "session/prompt") {
      // Mid-turn steer prompt: separate pre-steer and post-steer text segments cleanly.
      if (acc.currentBuf.trim()) flushAccumulatorCurrent(acc);
    }
  }
}

function snapshotAccumulator(acc: TurnJournalAccumulator): TurnJournalInspection {
  return {
    turnStartedIds: acc.turnStartedIds,
    sawTurnStarted: acc.sawTurnStarted,
    turnResult: acc.turnResult,
    settledSegments: [...acc.settledSegments],
    pendingText: acc.currentBuf,
    recentTool: acc.recentTool,
  };
}

function feedRotatedSegmentOnce(eventLogPath: string, acc: TurnJournalAccumulator): void {
  const rotated = rotatedEventLogPath(eventLogPath);
  if (rotated && existsSync(rotated)) {
    const rotatedLines = readFileSync(rotated, "utf8").split(/\r?\n/);
    feedTurnJournalLines(acc, rotatedLines);
  }
}

export function createJournalCursor(
  eventLogPath: string | null,
  startAtEof = true,
  requestId?: string,
): JournalCursor {
  const turnStartedIds = new Set<string>();
  let offset = 0;
  let state: TurnJournalAccumulator | null = null;
  if (startAtEof && eventLogPath && existsSync(eventLogPath)) {
    try {
      offset = statSync(eventLogPath).size;
    } catch {
      offset = 0;
    }
  } else if (!startAtEof && requestId) {
    state = createTurnJournalAccumulator(requestId, turnStartedIds);
    if (eventLogPath) {
      feedRotatedSegmentOnce(eventLogPath, state);
    }
  }
  return {
    offset,
    remainder: "",
    decoder: new StringDecoder("utf8"),
    turnStartedIds,
    state,
  };
}

export function scanJournalIncremental(
  eventLogPath: string,
  requestId: string,
  cursor: JournalCursor,
): JournalScanResult {
  if (!cursor.state || cursor.state.requestId !== requestId) {
    cursor.state = createTurnJournalAccumulator(requestId, cursor.turnStartedIds);
  }

  if (existsSync(eventLogPath)) {
    const stat = statSync(eventLogPath);
    if (stat.size < cursor.offset) {
      // File rotated or truncated; reset offset/decoder/state and ingest rotated segment once.
      cursor.offset = 0;
      cursor.remainder = "";
      cursor.decoder = new StringDecoder("utf8");
      cursor.state = createTurnJournalAccumulator(requestId, cursor.turnStartedIds);
      feedRotatedSegmentOnce(eventLogPath, cursor.state);
    }
    if (stat.size > cursor.offset) {
      const byteLen = stat.size - cursor.offset;
      const buf = Buffer.allocUnsafe(byteLen);
      const fd = openSync(eventLogPath, "r");
      let bytesRead = 0;
      try {
        bytesRead = readSync(fd, buf, 0, byteLen, cursor.offset);
      } finally {
        closeSync(fd);
      }
      if (bytesRead > 0) {
        cursor.offset += bytesRead;
        const decoded = cursor.decoder.write(buf.subarray(0, bytesRead));
        const chunk = cursor.remainder + decoded;
        const parts = chunk.split(/\r?\n/);
        cursor.remainder = parts.pop() ?? "";
        feedTurnJournalLines(cursor.state, parts);
      }
    }
  }
  return snapshotAccumulator(cursor.state);
}

/**
 * Inspect rotated (.stream.1.ndjson) and active (.stream.ndjson) segments in chronological order
 * for `requestId`, separating settled message segments from still-streaming chunks.
 */
export function inspectTurnJournal(
  eventLogPath: string,
  requestId: string,
): TurnJournalInspection {
  const acc = createTurnJournalAccumulator(requestId);
  feedRotatedSegmentOnce(eventLogPath, acc);
  if (existsSync(eventLogPath)) {
    const lines = readFileSync(eventLogPath, "utf8").split(/\r?\n/);
    feedTurnJournalLines(acc, lines);
  }
  return snapshotAccumulator(acc);
}

/**
 * Scan BOTH rotated (.stream.1.ndjson) and active (.stream.ndjson) segments in chronological order
 * so `turnStartedIds` is always complete even when a turn straddles a log rotation boundary.
 */
export function scanJournalFull(eventLogPath: string, requestId: string): JournalScanResult {
  return inspectTurnJournal(eventLogPath, requestId);
}

/**
 * Reconstruct the final concluding assistant segment for `requestId` directly from
 * `agent_message_chunk` notifications in the journal (bypassing acpx's 8,000-char
 * truncation in `sessions show`). Returns null if the turn's message chunks were
 * not recorded in the journal (caller falls back to `sessions show`).
 */
export function extractReplyFromJournal(
  eventLogPath: string,
  requestId: string,
): { reply: string; turnStartedIds: Set<string> } | null {
  const inspected = inspectTurnJournal(eventLogPath, requestId);
  if (
    inspected.sawTurnStarted &&
    inspected.turnResult &&
    inspected.settledSegments.length > 0
  ) {
    return {
      reply: inspected.settledSegments[inspected.settledSegments.length - 1]!,
      turnStartedIds: inspected.turnStartedIds,
    };
  }
  return null;
}

export function extractTurnReply(
  messages: readonly AcpxSessionMessage[],
  requestId: string,
  turnStartedIds?: ReadonlySet<string>,
): { found: boolean; reply: string; emptyReply: boolean } {
  const userIdx = messages.findIndex((m) => m.User?.id === requestId);
  if (userIdx === -1) {
    return { found: false, reply: "", emptyReply: false };
  }

  let sawAgent = false;
  const textParts: string[] = [];

  for (let i = userIdx + 1; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.User) {
      const nextId = msg.User.id;
      // Stop when hitting another full turn's User message; continue across mid-turn steer User messages.
      if (
        nextId &&
        nextId !== requestId &&
        (!turnStartedIds || turnStartedIds.size === 0 || turnStartedIds.has(nextId))
      ) {
        break;
      }
      continue;
    }
    if (msg.Agent) {
      sawAgent = true;
      const content = Array.isArray(msg.Agent.content) ? msg.Agent.content : [];
      for (const block of content) {
        if (block && typeof block === "object" && typeof block.Text === "string") {
          const cleaned = block.Text.trim();
          if (cleaned) textParts.push(cleaned);
        }
      }
    }
  }

  if (!sawAgent) {
    return { found: false, reply: "", emptyReply: false };
  }

  const reply = textParts.length > 0 ? textParts[textParts.length - 1]! : "";
  return {
    found: true,
    reply,
    emptyReply: reply.length === 0,
  };
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function readCompletedTurnReply(
  showSession: () => Promise<AcpxShowResult>,
  sessionKey: string,
  requestId: string,
  eventLogPath: string,
  options: { maxRetries?: number; retryMs?: number } = {},
): Promise<{ reply: string; emptyReply: boolean; show: AcpxShowResult | null }> {
  // Fast, untruncated path: reconstruct full text from journal `agent_message_chunk` entries
  // (avoids acpx's 8,000-char truncation in `sessions show` and avoids waiting for checkpoint flush).
  const journalReply = extractReplyFromJournal(eventLogPath, requestId);
  if (journalReply) {
    return { reply: journalReply.reply, emptyReply: false, show: null };
  }

  // Fallback path: read structured `messages[]` from `sessions show`, scanning BOTH journal
  // segments fresh AFTER `showSession` returns so `turnStartedIds` covers any queued turn
  // or rotated `turn_started` entry.
  const maxRetries = options.maxRetries ?? DEFAULT_CHECKPOINT_MAX_RETRIES;
  const retryMs = options.retryMs ?? DEFAULT_CHECKPOINT_RETRY_MS;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const show = await showSession();
    const messages = Array.isArray(show.messages) ? show.messages : [];
    const effectiveLogPath = show.eventLog?.active_path ?? eventLogPath;
    const { turnStartedIds } = scanJournalFull(effectiveLogPath, requestId);
    const extracted = extractTurnReply(messages, requestId, turnStartedIds);
    if (extracted.found) {
      return { reply: extracted.reply, emptyReply: extracted.emptyReply, show };
    }
    if (attempt < maxRetries) {
      await sleepMs(retryMs);
    }
  }

  throw new Error(
    `Turn "${requestId}" completed in journal, but its reply could not be found in acpx session "${sessionKey}" after ${maxRetries + 1} attempts.`,
  );
}
