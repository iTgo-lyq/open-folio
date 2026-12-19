import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

export const ACPX_STARTUP_TIMEOUT_MS = 70_000;
export const ACPX_QUERY_TIMEOUT_MS = 15_000;
export const ACPX_SHOW_MAX_BUFFER = 32 * 1024 * 1024;
export const DEFAULT_CHECKPOINT_RETRY_MS = 300;
export const DEFAULT_CHECKPOINT_MAX_RETRIES = 10;
const DEFAULT_IDLE_TTL_SECONDS = 1800;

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

// acpx may emit a single JSON document or JSON lines interleaved with diagnostics.
function lastAcpxJson(text: string): unknown {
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

function safeDiagnostic(text: string): string {
  // Startup errors can embed the entire command or arbitrary adapter stderr.
  const line = text.trim().split(/[\r\n]/, 1)[0]!;
  if (!line) return "";
  const conflict = line.match(/^Agents "[\w.-]{1,100}" and "[\w.-]{1,100}" use the same command with different environments/);
  if (conflict) return conflict[0] + ". Use distinct argv for each environment.";
  if (line.startsWith("Failed to spawn agent command")) return "Failed to spawn agent command";
  if (line.startsWith("ACP agent exited before initialize")) return "ACP agent exited before initialize completed";
  if (line.startsWith("Invalid config")) return "Invalid acpx configuration";
  if (/provider timeout/i.test(line)) return "provider timeout";
  if (/timed? ?out/i.test(line)) return "Operation timed out";
  if (/authenticat|unauthorized/i.test(line)) return "Authentication failed";
  if (/permission denied/i.test(line)) return "Permission denied";
  if (/adapter unavailable/i.test(line)) return "Adapter unavailable";
  return "[unrecognized diagnostic omitted]";
}

function acpxErrorMessage(value: unknown): string | undefined {
  const message = (value as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message.trim() ? message : undefined;
}

function runAcpxJson<T>(
  args: string[],
  options: { operation: string; timeoutMs: number; maxBuffer?: number },
): T {
  const operation = `acpx ${options.operation}`;
  let stdout = "";
  try {
    stdout = execFileSync("acpx", args, {
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { status?: number | null; stderr?: string | Buffer; stdout?: string | Buffer };
    if (e.code === "ENOENT") {
      throw new Error("`acpx` CLI not found on PATH. Install acpx first.");
    }
    const message = acpxErrorMessage(lastAcpxJson(String(e.stdout ?? "")));
    const stderr = String(e.stderr ?? "").trim();
    const detail = message ?? acpxErrorMessage(lastAcpxJson(stderr)) ?? stderr;
    const fallback = e.code ?? (e.status == null ? "no diagnostic" : `exit ${e.status}`);
    throw new Error(`${operation} failed: ${safeDiagnostic(detail) || fallback}`);
  }

  const result = lastAcpxJson(stdout);
  const message = acpxErrorMessage(result);
  if (message) throw new Error(`${operation} failed: ${safeDiagnostic(message)}`);
  if (!result || typeof result !== "object") {
    throw new Error(`${operation} returned ${stdout.trim() ? "invalid JSON" : "empty output"}.`);
  }
  return result as T;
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

export function ensureAcpxSession(cwd: string, agent: string, sessionKey: string): AcpxEnsureResult {
  const res = runAcpxJson<Record<string, unknown>>(
    ["--cwd", cwd, "--format", "json", agent, "sessions", "ensure", "--name", sessionKey],
    { operation: "sessions ensure", timeoutMs: ACPX_STARTUP_TIMEOUT_MS },
  );
  const recordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!recordId) {
    throw new Error(`acpx sessions ensure did not return acpxRecordId.`);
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

export function showAcpxSession(cwd: string, agent: string, sessionKey: string): AcpxShowResult {
  return runAcpxJson<AcpxShowResult>(
    ["--cwd", cwd, "--format", "json", agent, "sessions", "show", sessionKey],
    { operation: "sessions show", timeoutMs: ACPX_QUERY_TIMEOUT_MS, maxBuffer: ACPX_SHOW_MAX_BUFFER },
  );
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

export function queueAcpxPrompt(
  cwd: string,
  agent: string,
  sessionKey: string,
  absPromptFile: string,
): AcpxPromptQueuedResult {
  const hasConfiguredTtl =
    hasAcpxTtl(join(cwd, ".acpxrc.json")) ||
    hasAcpxTtl(join(homedir(), ".acpx", "config.json"));
  const res = runAcpxJson<Record<string, unknown>>(
    [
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
      absPromptFile,
    ],
    { operation: "prompt", timeoutMs: ACPX_STARTUP_TIMEOUT_MS },
  );
  const requestId = typeof res.requestId === "string" ? res.requestId : "";
  const acpxRecordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!requestId) {
    throw new Error(`acpx prompt --no-wait did not return requestId.`);
  }
  return {
    action: typeof res.action === "string" ? res.action : "prompt_queued",
    acpxRecordId,
    requestId,
  };
}

export function getAcpxStatus(cwd: string, agent: string, sessionKey: string): AcpxStatusSnapshot {
  const res = runAcpxJson<Record<string, unknown>>(
    ["--cwd", cwd, "--format", "json", agent, "status", "-s", sessionKey],
    { operation: "status", timeoutMs: ACPX_QUERY_TIMEOUT_MS },
  );
  return {
    status: typeof res.status === "string" ? res.status : "unknown",
    summary: typeof res.summary === "string" ? res.summary : "",
    pid: typeof res.pid === "number" ? res.pid : null,
    acpxRecordId: typeof res.acpxRecordId === "string" ? res.acpxRecordId : null,
    acpxSessionId: typeof res.acpxSessionId === "string" ? res.acpxSessionId : null,
    lastPromptTime: typeof res.lastPromptTime === "string" ? res.lastPromptTime : null,
  };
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
      if (nextId && nextId !== requestId && (!turnStartedIds || turnStartedIds.size === 0 || turnStartedIds.has(nextId))) {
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
  cwd: string,
  agent: string,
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
  // segments fresh AFTER `showAcpxSession` returns so `turnStartedIds` covers any queued turn
  // or rotated `turn_started` entry.
  const maxRetries = options.maxRetries ?? DEFAULT_CHECKPOINT_MAX_RETRIES;
  const retryMs = options.retryMs ?? DEFAULT_CHECKPOINT_RETRY_MS;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const show = showAcpxSession(cwd, agent, sessionKey);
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
