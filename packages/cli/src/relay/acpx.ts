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

export interface JournalScanResult {
  turnResult: TurnResultEntry | null;
  turnStartedIds: Set<string>;
}

export interface JournalCursor {
  offset: number;
  remainder: string;
  decoder: StringDecoder;
  turnStartedIds: Set<string>;
}

function runAcpxJson<T>(
  args: string[],
  options: { timeoutMs: number; maxBuffer?: number },
): T {
  let stdout = "";
  try {
    stdout = execFileSync("acpx", args, {
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string | Buffer; stdout?: string | Buffer };
    if (e.code === "ENOENT") {
      throw new Error("`acpx` CLI not found on PATH. Install acpx first.");
    }
    const stderrText =
      typeof e.stderr === "string"
        ? e.stderr.trim()
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString("utf8").trim()
          : "";
    const detail = stderrText || e.message;
    throw new Error(`acpx ${args.join(" ")} failed: ${detail}`);
  }

  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error(`acpx ${args.join(" ")} returned empty output.`);
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(lines[i]!) as T;
      } catch {
        // continue
      }
    }
    throw new Error(`Failed to parse JSON from acpx output: ${trimmed.slice(0, 300)}`);
  }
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
    { timeoutMs: ACPX_STARTUP_TIMEOUT_MS },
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
    { timeoutMs: ACPX_QUERY_TIMEOUT_MS, maxBuffer: ACPX_SHOW_MAX_BUFFER },
  );
}

export function queueAcpxPrompt(
  cwd: string,
  agent: string,
  sessionKey: string,
  absPromptFile: string,
): AcpxPromptQueuedResult {
  const res = runAcpxJson<Record<string, unknown>>(
    [
      "--cwd",
      cwd,
      "--approve-all",
      "--ttl",
      "0",
      "--format",
      "json",
      agent,
      "-s",
      sessionKey,
      "--no-wait",
      "-f",
      absPromptFile,
    ],
    { timeoutMs: ACPX_STARTUP_TIMEOUT_MS },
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
    { timeoutMs: ACPX_QUERY_TIMEOUT_MS },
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

function parseJournalLines(
  lines: string[],
  requestId: string,
  turnStartedIds: Set<string>,
): TurnResultEntry | null {
  let found: TurnResultEntry | null = null;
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
      turnStartedIds.add(obj.request_id);
      continue;
    }
    if (obj.type === "turn_result" && obj.request_id === requestId) {
      const result = obj.result && typeof obj.result === "object" ? (obj.result as Record<string, unknown>) : {};
      const statusRaw = typeof result.status === "string" ? result.status : "completed";
      const status: TurnResultEntry["status"] =
        statusRaw === "failed" || statusRaw === "cancelled" ? statusRaw : "completed";
      let errorMsg: string | undefined;
      if (typeof result.error === "string") {
        errorMsg = result.error;
      } else if (result.error && typeof result.error === "object") {
        const errObj = result.error as Record<string, unknown>;
        errorMsg = typeof errObj.message === "string" ? errObj.message : JSON.stringify(errObj);
      }
      found = {
        status,
        stopReason: typeof result.stopReason === "string" ? result.stopReason : undefined,
        error: errorMsg,
      };
    }
  }
  return found;
}

export function createJournalCursor(eventLogPath: string | null, startAtEof = true): JournalCursor {
  const turnStartedIds = new Set<string>();
  let offset = 0;
  if (startAtEof && eventLogPath && existsSync(eventLogPath)) {
    try {
      offset = statSync(eventLogPath).size;
    } catch {
      offset = 0;
    }
  }
  return {
    offset,
    remainder: "",
    decoder: new StringDecoder("utf8"),
    turnStartedIds,
  };
}

export function scanJournalIncremental(
  eventLogPath: string,
  requestId: string,
  cursor: JournalCursor,
): JournalScanResult {
  let turnResult: TurnResultEntry | null = null;
  if (existsSync(eventLogPath)) {
    const stat = statSync(eventLogPath);
    if (stat.size < cursor.offset) {
      // File rotated or truncated; reset offset/decoder and check rotated segment first.
      cursor.offset = 0;
      cursor.remainder = "";
      cursor.decoder = new StringDecoder("utf8");
      const rotated = rotatedEventLogPath(eventLogPath);
      if (rotated && existsSync(rotated)) {
        const rotatedLines = readFileSync(rotated, "utf8").split(/\r?\n/);
        turnResult = parseJournalLines(rotatedLines, requestId, cursor.turnStartedIds);
      }
    }
    if (!turnResult && stat.size > cursor.offset) {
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
        turnResult = parseJournalLines(parts, requestId, cursor.turnStartedIds);
      }
    }
  }
  return { turnResult, turnStartedIds: cursor.turnStartedIds };
}

/**
 * Scan BOTH rotated (.stream.1.ndjson) and active (.stream.ndjson) segments in chronological order
 * so `turnStartedIds` is always complete even when a turn straddles a log rotation boundary.
 */
export function scanJournalFull(eventLogPath: string, requestId: string): JournalScanResult {
  const turnStartedIds = new Set<string>();
  let turnResult: TurnResultEntry | null = null;
  const files: string[] = [];
  const rotated = rotatedEventLogPath(eventLogPath);
  if (rotated && existsSync(rotated)) files.push(rotated);
  if (existsSync(eventLogPath)) files.push(eventLogPath);

  for (const filePath of files) {
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
    const hit = parseJournalLines(lines, requestId, turnStartedIds);
    if (hit) turnResult = hit;
  }
  return { turnResult, turnStartedIds };
}

export interface TurnJournalInspection {
  turnStartedIds: Set<string>;
  sawTurnStarted: boolean;
  turnResult: TurnResultEntry | null;
  settledSegments: string[];
  pendingText: string;
  recentTool: string | null;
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
    errorMsg = typeof errObj.message === "string" ? errObj.message : JSON.stringify(errObj);
  }
  return {
    status,
    stopReason: typeof result.stopReason === "string" ? result.stopReason : undefined,
    error: errorMsg,
  };
}

function readToolLabel(update: Record<string, unknown>): string | null {
  for (const key of ["title", "toolName", "name"]) {
    const val = update[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

/**
 * Inspect rotated (.stream.1.ndjson) and active (.stream.ndjson) segments in chronological order
 * for `requestId`, separating settled message segments from still-streaming chunks.
 * Flush delimiters: `tool_call`, `tool_call_update`, `agent_thought_chunk`, `usage_update`,
 * `session/prompt` (mid-turn steer), `turn_result`, or next `turn_started`.
 */
export function inspectTurnJournal(
  eventLogPath: string,
  requestId: string,
): TurnJournalInspection {
  const turnStartedIds = new Set<string>();
  const settledSegments: string[] = [];
  let inTargetTurn = false;
  let sawTurnStarted = false;
  let turnResult: TurnResultEntry | null = null;
  let currentBuf = "";
  let recentTool: string | null = null;

  const flushCurrent = () => {
    const cleaned = currentBuf.trim();
    if (cleaned) settledSegments.push(cleaned);
    currentBuf = "";
  };

  const files: string[] = [];
  const rotated = rotatedEventLogPath(eventLogPath);
  if (rotated && existsSync(rotated)) files.push(rotated);
  if (existsSync(eventLogPath)) files.push(eventLogPath);

  for (const filePath of files) {
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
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
        turnStartedIds.add(obj.request_id);
        if (obj.request_id === requestId) {
          inTargetTurn = true;
          sawTurnStarted = true;
          turnResult = null;
          settledSegments.length = 0;
          currentBuf = "";
          recentTool = null;
        } else if (inTargetTurn) {
          flushCurrent();
          inTargetTurn = false;
        }
        continue;
      }

      if (obj.type === "turn_result" && obj.request_id === requestId) {
        flushCurrent();
        turnResult = parseTurnResultEntry(obj);
        inTargetTurn = false;
        continue;
      }

      if (!inTargetTurn) continue;

      if (obj.method === "session/update" && obj.params && typeof obj.params === "object") {
        const update = (obj.params as Record<string, unknown>).update;
        if (!update || typeof update !== "object") continue;
        const u = update as Record<string, unknown>;
        if (u.sessionUpdate === "agent_message_chunk") {
          const content = u.content && typeof u.content === "object" ? (u.content as Record<string, unknown>) : null;
          if (content && content.type === "text" && typeof content.text === "string") {
            currentBuf += content.text;
          }
        } else if (
          u.sessionUpdate === "tool_call" ||
          u.sessionUpdate === "tool_call_update" ||
          u.sessionUpdate === "agent_thought_chunk" ||
          u.sessionUpdate === "usage_update"
        ) {
          if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
            const label = readToolLabel(u);
            if (label) recentTool = label;
          }
          // Separate pre-event and post-event text segments cleanly (including sleep/wait usage_update).
          if (currentBuf.trim()) flushCurrent();
        }
      } else if (obj.method === "session/prompt") {
        // Mid-turn steer prompt: separate pre-steer and post-steer text segments cleanly.
        if (currentBuf.trim()) flushCurrent();
      }
    }
  }

  return {
    turnStartedIds,
    sawTurnStarted,
    turnResult,
    settledSegments,
    pendingText: currentBuf,
    recentTool,
  };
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
