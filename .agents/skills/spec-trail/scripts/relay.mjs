#!/usr/bin/env node

// packages/cli/src/relay/index.ts
import { existsSync as existsSync5 } from "node:fs";
import { resolve as resolve2 } from "node:path";

// packages/cli/src/relay/acpx.ts
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
var ACPX_STARTUP_TIMEOUT_MS = 7e4;
var ACPX_QUERY_TIMEOUT_MS = 15e3;
var ACPX_SHOW_MAX_BUFFER = 32 * 1024 * 1024;
var DEFAULT_CHECKPOINT_RETRY_MS = 300;
var DEFAULT_CHECKPOINT_MAX_RETRIES = 10;
var DEFAULT_IDLE_TTL_SECONDS = 1800;
function lastAcpxJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    for (const line of text.trim().split(/\r?\n/).reverse()) {
      if (!line.trimStart().startsWith("{")) continue;
      try {
        return JSON.parse(line);
      } catch {
      }
    }
    return void 0;
  }
}
function safeDiagnostic(text) {
  const line = text.trim().split(/[\r\n]/, 1)[0];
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
function acpxErrorMessage(value) {
  const message = value?.error?.message;
  return typeof message === "string" && message.trim() ? message : void 0;
}
function runAcpxJson(args, options) {
  const operation = `acpx ${options.operation}`;
  let stdout = "";
  try {
    stdout = execFileSync("acpx", args, {
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (err) {
    const e = err;
    if (e.code === "ENOENT") {
      throw new Error("`acpx` CLI not found on PATH. Install acpx first.");
    }
    const message2 = acpxErrorMessage(lastAcpxJson(String(e.stdout ?? "")));
    const stderr = String(e.stderr ?? "").trim();
    const detail = message2 ?? acpxErrorMessage(lastAcpxJson(stderr)) ?? stderr;
    const fallback = e.code ?? (e.status == null ? "no diagnostic" : `exit ${e.status}`);
    throw new Error(`${operation} failed: ${safeDiagnostic(detail) || fallback}`);
  }
  const result = lastAcpxJson(stdout);
  const message = acpxErrorMessage(result);
  if (message) throw new Error(`${operation} failed: ${safeDiagnostic(message)}`);
  if (!result || typeof result !== "object") {
    throw new Error(`${operation} returned ${stdout.trim() ? "invalid JSON" : "empty output"}.`);
  }
  return result;
}
function defaultEventLogPath(acpxRecordId) {
  return join(homedir(), ".acpx", "sessions", `${acpxRecordId}.stream.ndjson`);
}
function rotatedEventLogPath(activePath) {
  if (!activePath.endsWith(".stream.ndjson")) return null;
  return activePath.replace(/\.stream\.ndjson$/, ".stream.1.ndjson");
}
function hasAnyJournalFile(eventLogPath) {
  if (existsSync(eventLogPath)) return true;
  const rotated = rotatedEventLogPath(eventLogPath);
  return Boolean(rotated && existsSync(rotated));
}
function ensureAcpxSession(cwd, agent, sessionKey) {
  const res = runAcpxJson(
    ["--cwd", cwd, "--format", "json", agent, "sessions", "ensure", "--name", sessionKey],
    { operation: "sessions ensure", timeoutMs: ACPX_STARTUP_TIMEOUT_MS }
  );
  const recordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!recordId) {
    throw new Error(`acpx sessions ensure did not return acpxRecordId.`);
  }
  const sessionId = typeof res.acpxSessionId === "string" ? res.acpxSessionId : typeof res.acpSessionId === "string" ? res.acpSessionId : null;
  return {
    acpxRecordId: recordId,
    acpxSessionId: sessionId,
    name: typeof res.name === "string" ? res.name : void 0
  };
}
function showAcpxSession(cwd, agent, sessionKey) {
  return runAcpxJson(
    ["--cwd", cwd, "--format", "json", agent, "sessions", "show", sessionKey],
    { operation: "sessions show", timeoutMs: ACPX_QUERY_TIMEOUT_MS, maxBuffer: ACPX_SHOW_MAX_BUFFER }
  );
}
function hasAcpxTtl(configPath) {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    return config?.ttl != null;
  } catch {
    return false;
  }
}
function queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile) {
  const hasConfiguredTtl = hasAcpxTtl(join(cwd, ".acpxrc.json")) || hasAcpxTtl(join(homedir(), ".acpx", "config.json"));
  const res = runAcpxJson(
    [
      "--cwd",
      cwd,
      "--approve-all",
      ...hasConfiguredTtl ? [] : ["--ttl", String(DEFAULT_IDLE_TTL_SECONDS)],
      "--format",
      "json",
      agent,
      "-s",
      sessionKey,
      "--no-wait",
      "-f",
      absPromptFile
    ],
    { operation: "prompt", timeoutMs: ACPX_STARTUP_TIMEOUT_MS }
  );
  const requestId = typeof res.requestId === "string" ? res.requestId : "";
  const acpxRecordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!requestId) {
    throw new Error(`acpx prompt --no-wait did not return requestId.`);
  }
  return {
    action: typeof res.action === "string" ? res.action : "prompt_queued",
    acpxRecordId,
    requestId
  };
}
function getAcpxStatus(cwd, agent, sessionKey) {
  const res = runAcpxJson(
    ["--cwd", cwd, "--format", "json", agent, "status", "-s", sessionKey],
    { operation: "status", timeoutMs: ACPX_QUERY_TIMEOUT_MS }
  );
  return {
    status: typeof res.status === "string" ? res.status : "unknown",
    summary: typeof res.summary === "string" ? res.summary : "",
    pid: typeof res.pid === "number" ? res.pid : null,
    acpxRecordId: typeof res.acpxRecordId === "string" ? res.acpxRecordId : null,
    acpxSessionId: typeof res.acpxSessionId === "string" ? res.acpxSessionId : null,
    lastPromptTime: typeof res.lastPromptTime === "string" ? res.lastPromptTime : null
  };
}
function parseTurnResultEntry(obj) {
  const result = obj.result && typeof obj.result === "object" ? obj.result : {};
  const statusRaw = typeof result.status === "string" ? result.status : "completed";
  const status = statusRaw === "failed" || statusRaw === "cancelled" ? statusRaw : "completed";
  let errorMsg;
  if (typeof result.error === "string") {
    errorMsg = result.error;
  } else if (result.error && typeof result.error === "object") {
    const errObj = result.error;
    errorMsg = typeof errObj.message === "string" ? errObj.message : void 0;
  }
  return {
    status,
    stopReason: typeof result.stopReason === "string" ? result.stopReason : void 0,
    error: errorMsg && safeDiagnostic(errorMsg)
  };
}
function readToolLabel(update) {
  for (const key of ["title", "toolName", "name"]) {
    const val = update[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}
function createTurnJournalAccumulator(requestId, turnStartedIds = /* @__PURE__ */ new Set()) {
  return {
    requestId,
    turnStartedIds,
    inTargetTurn: false,
    sawTurnStarted: false,
    turnResult: null,
    settledSegments: [],
    currentBuf: "",
    recentTool: null
  };
}
function flushAccumulatorCurrent(acc) {
  const cleaned = acc.currentBuf.trim();
  if (cleaned) acc.settledSegments.push(cleaned);
  acc.currentBuf = "";
}
function feedTurnJournalLines(acc, lines) {
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || !line.startsWith("{")) continue;
    let obj;
    try {
      obj = JSON.parse(line);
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
      const update = obj.params.update;
      if (!update || typeof update !== "object") continue;
      const u = update;
      if (u.sessionUpdate === "agent_message_chunk") {
        const content = u.content && typeof u.content === "object" ? u.content : null;
        if (content && content.type === "text" && typeof content.text === "string") {
          acc.currentBuf += content.text;
        }
      } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update" || u.sessionUpdate === "agent_thought_chunk" || u.sessionUpdate === "usage_update") {
        if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
          const label = readToolLabel(u);
          if (label) acc.recentTool = label;
        }
        if (acc.currentBuf.trim()) flushAccumulatorCurrent(acc);
      }
    } else if (obj.method === "session/prompt") {
      if (acc.currentBuf.trim()) flushAccumulatorCurrent(acc);
    }
  }
}
function snapshotAccumulator(acc) {
  return {
    turnStartedIds: acc.turnStartedIds,
    sawTurnStarted: acc.sawTurnStarted,
    turnResult: acc.turnResult,
    settledSegments: [...acc.settledSegments],
    pendingText: acc.currentBuf,
    recentTool: acc.recentTool
  };
}
function feedRotatedSegmentOnce(eventLogPath, acc) {
  const rotated = rotatedEventLogPath(eventLogPath);
  if (rotated && existsSync(rotated)) {
    const rotatedLines = readFileSync(rotated, "utf8").split(/\r?\n/);
    feedTurnJournalLines(acc, rotatedLines);
  }
}
function createJournalCursor(eventLogPath, startAtEof = true, requestId) {
  const turnStartedIds = /* @__PURE__ */ new Set();
  let offset = 0;
  let state = null;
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
    state
  };
}
function scanJournalIncremental(eventLogPath, requestId, cursor) {
  if (!cursor.state || cursor.state.requestId !== requestId) {
    cursor.state = createTurnJournalAccumulator(requestId, cursor.turnStartedIds);
  }
  if (existsSync(eventLogPath)) {
    const stat = statSync(eventLogPath);
    if (stat.size < cursor.offset) {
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
function inspectTurnJournal(eventLogPath, requestId) {
  const acc = createTurnJournalAccumulator(requestId);
  feedRotatedSegmentOnce(eventLogPath, acc);
  if (existsSync(eventLogPath)) {
    const lines = readFileSync(eventLogPath, "utf8").split(/\r?\n/);
    feedTurnJournalLines(acc, lines);
  }
  return snapshotAccumulator(acc);
}
function scanJournalFull(eventLogPath, requestId) {
  return inspectTurnJournal(eventLogPath, requestId);
}
function extractReplyFromJournal(eventLogPath, requestId) {
  const inspected = inspectTurnJournal(eventLogPath, requestId);
  if (inspected.sawTurnStarted && inspected.turnResult && inspected.settledSegments.length > 0) {
    return {
      reply: inspected.settledSegments[inspected.settledSegments.length - 1],
      turnStartedIds: inspected.turnStartedIds
    };
  }
  return null;
}
function extractTurnReply(messages, requestId, turnStartedIds) {
  const userIdx = messages.findIndex((m) => m.User?.id === requestId);
  if (userIdx === -1) {
    return { found: false, reply: "", emptyReply: false };
  }
  let sawAgent = false;
  const textParts = [];
  for (let i = userIdx + 1; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.User) {
      const nextId = msg.User.id;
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
  const reply = textParts.length > 0 ? textParts[textParts.length - 1] : "";
  return {
    found: true,
    reply,
    emptyReply: reply.length === 0
  };
}
function sleepMs(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
async function readCompletedTurnReply(cwd, agent, sessionKey, requestId, eventLogPath, options = {}) {
  const journalReply = extractReplyFromJournal(eventLogPath, requestId);
  if (journalReply) {
    return { reply: journalReply.reply, emptyReply: false, show: null };
  }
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
    `Turn "${requestId}" completed in journal, but its reply could not be found in acpx session "${sessionKey}" after ${maxRetries + 1} attempts.`
  );
}

// packages/cli/src/relay/bindings.ts
import { randomBytes } from "node:crypto";
import { existsSync as existsSync2, mkdirSync, readFileSync as readFileSync2, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname, join as join2, resolve } from "node:path";
var SESSION_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var RELAY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function validateSessionKey(key) {
  const trimmed = key.trim();
  if (!SESSION_KEY_RE.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid session key "${key}": must match ${SESSION_KEY_RE.source} and contain no "..".`
    );
  }
  return trimmed;
}
function validateRelayId(relayId) {
  const trimmed = relayId.trim();
  if (!RELAY_ID_RE.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid relay id "${relayId}": must match ${RELAY_ID_RE.source} and contain no "..".`
    );
  }
  return trimmed;
}
function readNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
function readMulticaTaskContext(taskCwd = process.cwd()) {
  const absCwd = resolve(taskCwd);
  const candidates = Array.from(
    /* @__PURE__ */ new Set([
      join2(absCwd, ".multica", "daemon_task_context.json"),
      join2(absCwd, ".managed_env.json"),
      join2(resolve(absCwd, ".."), ".managed_env.json")
    ])
  );
  const checkedPaths = [];
  const errors = [];
  for (const candidatePath of candidates) {
    checkedPaths.push(candidatePath);
    if (!existsSync2(candidatePath)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync2(candidatePath, "utf8"));
    } catch (err) {
      errors.push(`${candidatePath}: invalid JSON (${err.message})`);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`${candidatePath}: invalid JSON (expected object)`);
      continue;
    }
    const obj = parsed;
    const issueId = readNonEmptyString(obj.issue_id);
    const chatSessionId = readNonEmptyString(obj.chat_session_id);
    if (issueId && chatSessionId) {
      errors.push(`${candidatePath}: contains both "issue_id" and "chat_session_id"`);
      return { context: null, checkedPaths, errors };
    }
    if (issueId) {
      return { context: { kind: "issue", issueId, source: candidatePath }, checkedPaths, errors };
    }
    if (chatSessionId) {
      return {
        context: { kind: "chat", chatSessionId, source: candidatePath },
        checkedPaths,
        errors
      };
    }
    errors.push(`${candidatePath}: missing "issue_id" and "chat_session_id"`);
  }
  return { context: null, checkedPaths, errors };
}
function formatTaskContextFailure(action, checkedPaths, errors, fallbackHint) {
  const details = [`Checked: ${checkedPaths.join(", ")}.`];
  if (errors.length > 0) {
    details.push(`Errors: ${errors.join("; ")}.`);
  }
  return `${action} ${details.join(" ")} Run from the Multica task working directory (not after cd'ing into --cwd), or ${fallbackHint}.`;
}
function deriveSessionKeyFromTaskContext(relayId, taskCwd = process.cwd()) {
  const safeRelayId = validateRelayId(relayId);
  const res = readMulticaTaskContext(taskCwd);
  if (!res.context) {
    throw new Error(
      formatTaskContextFailure(
        `Could not auto-derive session key for --relay-id "${safeRelayId}" from Multica task context.`,
        res.checkedPaths,
        res.errors,
        "pass --key <issue|chat>-<id>-<relay_id> explicitly"
      )
    );
  }
  const rawKey = res.context.kind === "issue" ? `issue-${res.context.issueId}-${safeRelayId}` : `chat-${res.context.chatSessionId}-${safeRelayId}`;
  return {
    sessionKey: validateSessionKey(rawKey),
    taskContext: res.context
  };
}
function deriveIssueIdFromTaskContext(taskCwd = process.cwd()) {
  const res = readMulticaTaskContext(taskCwd);
  if (res.context?.kind === "issue") {
    return { issueId: res.context.issueId, taskContext: res.context };
  }
  if (res.context?.kind === "chat") {
    throw new Error(
      `Cannot auto-derive --issue: Multica task context at ${res.context.source} is a chat session (chat_session_id="${res.context.chatSessionId}") with no "issue_id". link-trail applies only to Issue sessions; pass --issue <convIssueId> explicitly if targeting an Issue.`
    );
  }
  throw new Error(
    formatTaskContextFailure(
      "Could not auto-derive --issue from Multica task context.",
      res.checkedPaths,
      res.errors,
      "pass --issue <convIssueId> explicitly"
    )
  );
}
function getBindingsDir() {
  return join2(homedir2(), ".acpx", "multica-bindings");
}
function getBindingPath(sessionKey) {
  const safeKey = validateSessionKey(sessionKey);
  return join2(getBindingsDir(), `${safeKey}.json`);
}
function getAttachmentsDir(sessionKey) {
  const safeKey = validateSessionKey(sessionKey);
  return join2(homedir2(), ".acpx", "multica-attachments", safeKey);
}
function asNullableString(value, field) {
  if (value === null || value === void 0) return null;
  if (typeof value !== "string") {
    throw new Error(`Corrupted binding file: "${field}" must be string or null.`);
  }
  return value;
}
function readBinding(sessionKey) {
  const filePath = getBindingPath(sessionKey);
  if (!existsSync2(filePath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync2(filePath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse binding file ${filePath}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Corrupted binding file ${filePath}: expected JSON object.`);
  }
  const obj = parsed;
  if (typeof obj.agent !== "string" || !obj.agent.trim()) {
    throw new Error(`Corrupted binding file ${filePath}: missing "agent".`);
  }
  if (typeof obj.cwd !== "string" || !obj.cwd.trim()) {
    throw new Error(`Corrupted binding file ${filePath}: missing "cwd".`);
  }
  return {
    schemaVersion: 1,
    sessionKey: typeof obj.sessionKey === "string" && obj.sessionKey.trim() ? obj.sessionKey : sessionKey,
    agent: obj.agent,
    cwd: resolve(obj.cwd),
    acpxRecordId: asNullableString(obj.acpxRecordId, "acpxRecordId"),
    acpxSessionId: asNullableString(obj.acpxSessionId, "acpxSessionId"),
    eventLogPath: asNullableString(obj.eventLogPath, "eventLogPath"),
    pendingRequestId: asNullableString(obj.pendingRequestId, "pendingRequestId"),
    wakeupId: asNullableString(obj.wakeupId, "wakeupId"),
    wakeupPollCount: typeof obj.wakeupPollCount === "number" && Number.isInteger(obj.wakeupPollCount) && obj.wakeupPollCount >= 0 ? obj.wakeupPollCount : 0,
    wakeupEvery: asNullableString(obj.wakeupEvery, "wakeupEvery"),
    deliveredInterimCount: typeof obj.deliveredInterimCount === "number" && Number.isInteger(obj.deliveredInterimCount) && obj.deliveredInterimCount >= 0 ? obj.deliveredInterimCount : 0,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : (/* @__PURE__ */ new Date()).toISOString()
  };
}
function assertBindingLock(existing, expected) {
  if (expected.agent && existing.agent !== expected.agent) {
    throw new Error(
      `Session "${existing.sessionKey}" is locked to agent "${existing.agent}" and cannot switch to "${expected.agent}". Use a separate relay agent (distinct relay_id) for another engine.`
    );
  }
  if (expected.cwd) {
    const normalized = resolve(expected.cwd);
    if (resolve(existing.cwd) !== normalized) {
      throw new Error(
        `Session "${existing.sessionKey}" is locked to cwd "${existing.cwd}" and cannot switch to "${normalized}".`
      );
    }
  }
}
function writeBindingAtomic(binding) {
  const safeKey = validateSessionKey(binding.sessionKey);
  const targetPath = getBindingPath(safeKey);
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 448 });
  const next = {
    ...binding,
    schemaVersion: 1,
    sessionKey: safeKey,
    cwd: resolve(binding.cwd),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const tmpPath = join2(dir, `.${safeKey}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}
`, { encoding: "utf8", mode: 384 });
    renameSync(tmpPath, targetPath);
    return next;
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
    }
    throw err;
  }
}

// packages/cli/src/relay/trails.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import { existsSync as existsSync4, readdirSync, readFileSync as readFileSync4 } from "node:fs";
import { join as join5 } from "node:path";

// packages/core/src/validation.ts
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function isValidHttpUrlNoCredentials(value) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function checkAllowedKeys(obj, allowed, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) errors.push(`存在未定义字段 "${key}"`);
  }
}

// packages/core/src/storage/r2.ts
var FULL_GET_VERIFY_MAX_BYTES = 10 * 1024 * 1024;

// packages/core/src/prototypes.ts
var VIEWPORT_KEYS = ["pc", "ipad", "mobile"];
var VIEWPORT_KEY_SET = new Set(VIEWPORT_KEYS);
var THEME_KEYS = ["light", "dark"];
var THEME_KEY_SET = new Set(THEME_KEYS);

// packages/core/src/multica/config.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { join as join3 } from "node:path";

// packages/core/src/share.ts
function isSafeFirstLevelDocName(value) {
  if (!isNonEmptyString(value) || value !== value.trim() || value.length > 256) return false;
  if (value === "." || value === ".." || value.startsWith("__")) return false;
  if (value.includes("/") || value.includes("\\") || /[\u0000-\u001f\u007f?#]/.test(value)) return false;
  return true;
}

// packages/core/src/multica/config.ts
var MULTICA_CONFIG_FILENAME = "multica.json";
var DEFAULT_MULTICA_STATUS_MAP = {
  topic: {
    active: "in_progress",
    archived: "done",
    cancelled: "cancelled"
  },
  change: {
    discuss: "discuss",
    execute: "execute",
    accept: "accept",
    archived: "pending_merge",
    merged: "done",
    cancelled: "cancelled"
  },
  spike: {
    active: "in_progress",
    settled: "done",
    dropped: "cancelled"
  }
};
var ROOT_KEYS = /* @__PURE__ */ new Set([
  "schemaVersion",
  "serverUrl",
  "webUrl",
  "workspaceId",
  "workspaceSlug",
  "profile",
  "bindingProperty",
  "projects"
]);
var PROJECTS_KEYS = /* @__PURE__ */ new Set(["topic", "change", "spike"]);
var ENTITY_CONFIG_KEYS = /* @__PURE__ */ new Set(["projectId", "summaryDocs", "statusMap"]);
var CHANGE_ENTITY_CONFIG_KEYS = /* @__PURE__ */ new Set(["projectId", "summaryDocs", "statusMap", "agentLabelId", "blockedLabelId"]);
var WORKSPACE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
var STATUS_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/i;
var BINDING_PROP_FORBIDDEN_RE = /[=<>!~]/;
var MAX_SUMMARY_DOCS = 10;
function validateEntityConfig(kind, value, errors) {
  const prefix = `projects.${kind}`;
  if (!isPlainObject(value)) {
    errors.push(`${prefix} 必须为对象`);
    return null;
  }
  const subErrors = [];
  checkAllowedKeys(value, kind === "change" ? CHANGE_ENTITY_CONFIG_KEYS : ENTITY_CONFIG_KEYS, subErrors);
  for (const e of subErrors) errors.push(`${prefix}.${e}`);
  if (kind === "change") {
    for (const key of ["agentLabelId", "blockedLabelId"]) {
      const raw = value[key];
      if (raw !== void 0 && (!isNonEmptyString(raw) || raw !== raw.trim() || raw.length > 128)) {
        errors.push(`${prefix}.${key} 必须为非空字符串（不含首尾空白，长度不超过 128）`);
      }
    }
    if (isNonEmptyString(value.agentLabelId) && isNonEmptyString(value.blockedLabelId) && value.agentLabelId === value.blockedLabelId) {
      errors.push(`${prefix}.agentLabelId 与 ${prefix}.blockedLabelId 不能相同`);
    }
  }
  let projectId = null;
  if (!isNonEmptyString(value.projectId) || value.projectId !== value.projectId.trim()) {
    errors.push(`${prefix}.projectId 必须为非空字符串（不含首尾空白）`);
  } else {
    projectId = value.projectId;
  }
  if (value.summaryDocs !== void 0) {
    if (!Array.isArray(value.summaryDocs)) {
      errors.push(`${prefix}.summaryDocs 必须为字符串数组`);
    } else {
      if (value.summaryDocs.length > MAX_SUMMARY_DOCS) {
        errors.push(`${prefix}.summaryDocs 最多配置 ${MAX_SUMMARY_DOCS} 项`);
      }
      const seen = /* @__PURE__ */ new Set();
      for (let i = 0; i < value.summaryDocs.length; i++) {
        const item = value.summaryDocs[i];
        if (!isSafeFirstLevelDocName(item)) {
          errors.push(`${prefix}.summaryDocs[${i}] 必须为合法的第一层文件名`);
        } else if (seen.has(item)) {
          errors.push(`${prefix}.summaryDocs 存在重复项 "${item}"`);
        } else {
          seen.add(item);
        }
      }
    }
  }
  if (value.statusMap !== void 0) {
    if (!isPlainObject(value.statusMap)) {
      errors.push(`${prefix}.statusMap 必须为对象`);
    } else {
      const validKeys = DEFAULT_MULTICA_STATUS_MAP[kind];
      for (const [k, v] of Object.entries(value.statusMap)) {
        if (!Object.prototype.hasOwnProperty.call(validKeys, k)) {
          errors.push(`${prefix}.statusMap 包含未知状态键 "${k}"（允许：${Object.keys(validKeys).join(" | ")}）`);
          continue;
        }
        if (typeof v !== "string" || !STATUS_KEY_RE.test(v)) {
          errors.push(`${prefix}.statusMap.${k} 必须为合法 Multica status key`);
        }
      }
    }
  }
  return projectId;
}
function validateMulticaConfig(value) {
  const errors = [];
  if (!isPlainObject(value)) return ["根对象必须为 JSON Object"];
  checkAllowedKeys(value, ROOT_KEYS, errors);
  if (value.schemaVersion !== 2) {
    errors.push("schemaVersion 必须为 2");
  }
  if (!isValidHttpUrlNoCredentials(value.serverUrl)) {
    errors.push("serverUrl 必须为不含凭据的合法 http/https URL");
  } else {
    const parsed = new URL(value.serverUrl);
    if (parsed.search || parsed.hash) {
      errors.push("serverUrl 不能包含查询参数或片段（#）");
    }
  }
  if (value.webUrl !== void 0) {
    if (!isValidHttpUrlNoCredentials(value.webUrl)) {
      errors.push("webUrl 必须为不含凭据的合法 http/https URL");
    } else {
      const parsed = new URL(value.webUrl);
      if (parsed.search || parsed.hash) {
        errors.push("webUrl 不能包含查询参数或片段（#）");
      }
    }
  }
  if (!isNonEmptyString(value.workspaceId) || value.workspaceId !== value.workspaceId.trim()) {
    errors.push("workspaceId 必须为非空字符串（不含首尾空白）");
  }
  if (typeof value.workspaceSlug !== "string" || !WORKSPACE_SLUG_RE.test(value.workspaceSlug)) {
    errors.push("workspaceSlug 必须为合法的 URL 路径段（字母/数字/连字符/下划线）");
  }
  if (value.profile !== void 0) {
    if (!isNonEmptyString(value.profile) || /\s/.test(value.profile)) {
      errors.push("profile 必须为不含空白字符的非空字符串");
    }
  }
  if (!isNonEmptyString(value.bindingProperty) || value.bindingProperty !== value.bindingProperty.trim() || BINDING_PROP_FORBIDDEN_RE.test(value.bindingProperty)) {
    errors.push("bindingProperty 必须为非空字符串且不能包含 = < > ! ~");
  }
  if (!isPlainObject(value.projects)) {
    errors.push("projects 必须为对象");
  } else {
    const projKeyErrors = [];
    checkAllowedKeys(value.projects, PROJECTS_KEYS, projKeyErrors);
    for (const e of projKeyErrors) errors.push(`projects.${e}`);
    const seenProjects = /* @__PURE__ */ new Map();
    let configuredCount = 0;
    for (const kind of ["topic", "change", "spike"]) {
      if (value.projects[kind] === void 0) continue;
      configuredCount++;
      const projectId = validateEntityConfig(kind, value.projects[kind], errors);
      if (projectId) {
        const existingKind = seenProjects.get(projectId);
        if (existingKind) {
          errors.push(`projects.${kind}.projectId（"${projectId}"）与 projects.${existingKind}.projectId 重复，三类对象必须配置各自独立的项目 ID`);
        } else {
          seenProjects.set(projectId, kind);
        }
      }
    }
    if (configuredCount === 0) {
      errors.push("projects 至少需要配置 topic、change、spike 中的一项");
    }
  }
  return errors;
}
function readMulticaConfig(docDir) {
  const absPath = join3(docDir, MULTICA_CONFIG_FILENAME);
  if (!existsSync3(absPath)) return { exists: false };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync3(absPath, "utf8"));
  } catch (err) {
    return {
      exists: true,
      error: `${MULTICA_CONFIG_FILENAME} JSON 解析失败（${err.message}）`
    };
  }
  const issues = validateMulticaConfig(parsed);
  if (issues.length > 0) {
    return {
      exists: true,
      error: `${MULTICA_CONFIG_FILENAME} 校验失败：${issues.join("；")}`
    };
  }
  return { exists: true, config: parsed };
}
function getMulticaEntityConfig(config, kind) {
  return config.projects[kind];
}
function buildMulticaIssueUrl(config, issueId) {
  const base = (config.webUrl ?? config.serverUrl).replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(config.workspaceSlug)}/issues/${encodeURIComponent(issueId)}`;
}

// packages/core/src/multica/client.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import { mkdtempSync, rmSync as rmSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { tmpdir } from "node:os";
import { join as join4 } from "node:path";
var DEFAULT_TIMEOUT_MS = 15e3;
var MAX_BUFFER_BYTES = 8 * 1024 * 1024;
var VALID_MULTICA_PRIORITIES = /* @__PURE__ */ new Set(["urgent", "high", "medium", "low", "none"]);
function isMulticaPriority(value) {
  return typeof value === "string" && VALID_MULTICA_PRIORITIES.has(value);
}
var MulticaCliError = class extends Error {
  notInstalled;
  notFound;
  constructor(info) {
    super(info.message);
    this.name = "MulticaCliError";
    this.notInstalled = info.notInstalled;
    this.notFound = info.notFound;
  }
};
function withTempDir(fn) {
  const dir = mkdtempSync(join4(tmpdir(), "spectrail-multica-"));
  try {
    return fn(dir);
  } finally {
    try {
      rmSync2(dir, { recursive: true, force: true });
    } catch {
    }
  }
}
function buildGlobalFlags(config) {
  const args = [
    "--server-url",
    config.serverUrl,
    "--workspace-id",
    config.workspaceId
  ];
  if (config.profile) {
    args.push("--profile", config.profile);
  }
  return args;
}
function classifyCliError(err) {
  const e = err;
  if (e?.code === "ENOENT") {
    return new MulticaCliError({
      notInstalled: true,
      notFound: false,
      message: "未检测到 `multica` CLI（请确认已安装并在 PATH 中）"
    });
  }
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim() : Buffer.isBuffer(e?.stderr) ? e.stderr.toString("utf8").trim() : "";
  const stdout = typeof e?.stdout === "string" ? e.stdout.trim() : Buffer.isBuffer(e?.stdout) ? e.stdout.toString("utf8").trim() : "";
  const detail = stderr || stdout || e?.message || "未知错误";
  if (e?.code === "ETIMEDOUT" || e?.killed) {
    return new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: `multica CLI 调用超时（${DEFAULT_TIMEOUT_MS / 1e3}s）：${detail}`
    });
  }
  const lower = detail.toLowerCase();
  const notFound = lower.includes("404") || lower.includes("not found") || lower.includes("issue not found");
  return new MulticaCliError({
    notInstalled: false,
    notFound,
    message: detail
  });
}
function runMulticaJson(config, args, cwd) {
  const fullArgs = [...buildGlobalFlags(config), ...args];
  let stdout;
  try {
    stdout = execFileSync2("multica", fullArgs, {
      cwd,
      encoding: "utf8",
      timeout: DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (err) {
    throw classifyCliError(err);
  }
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {};
  }
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: `multica CLI 返回了非法 JSON（${err.message}）：${trimmed.slice(0, 200)}`
    });
  }
}
function normalizeIssueDto(raw) {
  const obj = raw && typeof raw === "object" ? raw : {};
  const id = typeof obj.id === "string" ? obj.id : "";
  const identifier = typeof obj.identifier === "string" ? obj.identifier : "";
  if (!id || !identifier) {
    throw new MulticaCliError({
      notInstalled: false,
      notFound: false,
      message: "multica CLI 响应缺少 issue id 或 identifier"
    });
  }
  const blockedRaw = Array.isArray(obj.blocked_by) ? obj.blocked_by : [];
  const blockedBy = [];
  for (const item of blockedRaw) {
    if (typeof item === "string" && item) {
      blockedBy.push({ id: item });
    } else if (item && typeof item === "object" && typeof item.id === "string") {
      const b = item;
      blockedBy.push({
        id: b.id,
        identifier: typeof b.identifier === "string" ? b.identifier : void 0,
        via: typeof b.via === "string" ? b.via : void 0,
        closed: typeof b.closed === "boolean" ? b.closed : void 0
      });
    }
  }
  const labelsRaw = Array.isArray(obj.labels) ? obj.labels : [];
  const labels = [];
  for (const item of labelsRaw) {
    if (typeof item === "string" && item) {
      labels.push({ id: item });
    } else if (item && typeof item === "object" && typeof item.id === "string") {
      const l = item;
      labels.push({
        id: l.id,
        name: typeof l.name === "string" ? l.name : void 0,
        color: typeof l.color === "string" ? l.color : void 0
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
    status_category: typeof obj.status_category === "string" ? obj.status_category : void 0,
    ...isMulticaPriority(obj.priority) ? { priority: obj.priority } : {},
    parent_issue_id: typeof obj.parent_issue_id === "string" && obj.parent_issue_id ? obj.parent_issue_id : null,
    project_id: typeof obj.project_id === "string" && obj.project_id ? obj.project_id : null,
    blocked_by: blockedBy,
    labels,
    metadata: obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata) ? obj.metadata : {}
  };
}
function listMulticaIssuesByProperty(config, projectId, bindingValue, options = {}) {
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
    "json"
  ];
  const res = runMulticaJson(config, args, options.cwd);
  const items = Array.isArray(res) ? res : Array.isArray(res?.issues) ? res.issues : [];
  const normalized = items.map(normalizeIssueDto);
  if (options.includeClosed) return normalized;
  return normalized.filter(
    (iss) => iss.status !== "cancelled" && iss.status_category !== "closed"
  );
}
function updateMulticaIssueDescription(config, issueId, description, options = {}) {
  return withTempDir((dir) => {
    const descFile = join4(dir, "description.md");
    writeFileSync2(descFile, description, "utf8");
    const args = [
      "issue",
      "update",
      issueId,
      "--description-file",
      descFile,
      "--allow-external-file",
      "--output",
      "json"
    ];
    const attachmentPaths = (options.attachmentPaths ?? []).filter(
      (p) => typeof p === "string" && p.length > 0
    );
    if (attachmentPaths.length === 0 && typeof options.baseRevision === "number" && Number.isInteger(options.baseRevision) && options.baseRevision >= 0) {
      args.push("--description-base-revision", String(options.baseRevision));
    }
    for (const attachmentPath of attachmentPaths) {
      args.push("--attachment", attachmentPath);
    }
    const res = runMulticaJson(config, args, options.cwd);
    return normalizeIssueDto(res);
  });
}

// packages/core/src/multica/lock.ts
var MULTICA_LOCK_FILENAME = "multica-sync-failed.json";
var MULTICA_LOCK_REL_PATH = `.spectrail/${MULTICA_LOCK_FILENAME}`;

// packages/core/src/user-config.ts
var PLUGIN_HOSTS = ["antigravity", "codex"];
var HOST_SET = new Set(PLUGIN_HOSTS);

// packages/core/src/update-check.ts
var UPDATE_CHECK_TTL_MS = 3 * 60 * 60 * 1e3;
var UPDATE_CHECK_FAILURE_TTL_MS = 15 * 60 * 1e3;

// packages/cli/src/relay/trails.ts
var MULTICA_TIMEOUT_MS = 15e3;
var TRAIL_REF_RE = /^(topic|change|spike)\/([A-Za-z0-9._-]+)$/;
var RELATED_TRAILS_HEADING_RE = /^##\s+(?:Related Trails|关联任务)\s*$/m;
var NEXT_H2_RE = /^##\s+/m;
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function kindToDirPlural(kind) {
  if (kind === "topic") return "topics";
  if (kind === "change") return "changes";
  return "spikes";
}
function buildGlobalFlags2(config) {
  const flags = ["--server-url", config.serverUrl, "--workspace-id", config.workspaceId];
  if (config.profile) flags.push("--profile", config.profile);
  return flags;
}
function extractBoundTrailFromProperties(properties, bindingProperty) {
  const target = bindingProperty.trim();
  const targetLower = target.toLowerCase();
  if (Array.isArray(properties)) {
    for (const raw of properties) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw;
      const idMatch = typeof row.property_id === "string" && row.property_id === target;
      const nameMatch = typeof row.name === "string" && row.name.trim().toLowerCase() === targetLower;
      if (!idMatch && !nameMatch) continue;
      if (typeof row.value === "string" && row.value.trim()) return row.value.trim();
      if (typeof row.display === "string" && row.display.trim()) return row.display.trim();
    }
    return null;
  }
  if (properties && typeof properties === "object") {
    const map = properties;
    for (const [k, v] of Object.entries(map)) {
      if ((k === target || k.toLowerCase() === targetLower) && typeof v === "string" && v.trim()) {
        return v.trim();
      }
    }
  }
  return null;
}
function getMulticaIssueResolved(config, issueId, cwd) {
  const args = [
    ...buildGlobalFlags2(config),
    "issue",
    "get",
    issueId,
    "--resolve-properties",
    "--output",
    "json"
  ];
  let stdout = "";
  try {
    stdout = execFileSync3("multica", args, {
      cwd,
      encoding: "utf8",
      timeout: MULTICA_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (err) {
    const e = err;
    const stderrText = typeof e.stderr === "string" ? e.stderr.trim() : Buffer.isBuffer(e.stderr) ? e.stderr.toString("utf8").trim() : "";
    const msg = stderrText || e.message;
    if (e.status === 5 || /not found|未找到|404/i.test(msg)) {
      return { found: false };
    }
    return { found: false, error: msg };
  }
  try {
    const parsed = JSON.parse(stdout.trim());
    const id = typeof parsed.id === "string" ? parsed.id : "";
    const identifier = typeof parsed.identifier === "string" ? parsed.identifier : issueId;
    if (!id) return { found: false, error: "multica issue get returned missing id." };
    const workspaceId = typeof parsed.workspace_id === "string" ? parsed.workspace_id : null;
    if (workspaceId && workspaceId !== config.workspaceId) {
      return { found: false };
    }
    const boundTrail = extractBoundTrailFromProperties(parsed.properties, config.bindingProperty);
    return {
      found: true,
      issue: {
        id,
        identifier,
        workspace_id: workspaceId,
        description: typeof parsed.description === "string" ? parsed.description : "",
        description_revision: typeof parsed.description_revision === "number" ? parsed.description_revision : null,
        boundTrail
      }
    };
  } catch (err) {
    return { found: false, error: `Failed to parse multica issue JSON: ${err.message}` };
  }
}
function resolveTrailMulticaRef(docDir, trailRef) {
  const match = TRAIL_REF_RE.exec(trailRef.trim());
  if (!match || trailRef.includes("..")) {
    return {
      valid: false,
      error: `Invalid trail ref "${trailRef}": expected <topic|change|spike>/<id>.`
    };
  }
  const kind = match[1];
  const id = match[2];
  const plural = kindToDirPlural(kind);
  const jsonName = `${kind}.json`;
  const candidatePaths = [];
  const activeJson = join5(docDir, plural, id, jsonName);
  if (existsSync4(activeJson)) {
    candidatePaths.push(activeJson);
  } else {
    const archiveDir = join5(docDir, "archive", plural);
    if (existsSync4(archiveDir)) {
      const archivePattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${escapeRegExp(id)}$`);
      const matches = readdirSync(archiveDir, { withFileTypes: true }).filter((d) => d.isDirectory() && archivePattern.test(d.name)).map((d) => d.name).sort((a, b) => b.localeCompare(a));
      for (const dirName of matches) {
        const archivedJson = join5(archiveDir, dirName, jsonName);
        if (existsSync4(archivedJson)) candidatePaths.push(archivedJson);
      }
    }
  }
  for (const jsonPath of candidatePaths) {
    try {
      const state = JSON.parse(readFileSync4(jsonPath, "utf8"));
      const m = state.multica;
      if (m && typeof m.id === "string" && m.id.trim() && typeof m.identifier === "string" && m.identifier.trim() && typeof m.url === "string" && m.url.trim()) {
        return {
          valid: true,
          kind,
          trailRef: `${kind}/${id}`,
          multica: { id: m.id.trim(), identifier: m.identifier.trim(), url: m.url.trim() }
        };
      }
      return { valid: true, kind, trailRef: `${kind}/${id}` };
    } catch {
    }
  }
  return { valid: true, kind, trailRef: `${kind}/${id}` };
}
function lookupTrailIssueByPropertyFallback(config, kind, trailRef, cwd) {
  const entityCfg = getMulticaEntityConfig(config, kind);
  if (!entityCfg) return {};
  try {
    const matches = listMulticaIssuesByProperty(config, entityCfg.projectId, trailRef, {
      includeClosed: true,
      cwd
    });
    if (matches.length === 0) return {};
    const openMatch = matches.find(
      (m) => m.status_category !== "closed" && m.status !== "cancelled" && m.status !== "done"
    );
    const chosen = openMatch ?? matches[0];
    return {
      multica: {
        id: chosen.id,
        identifier: chosen.identifier,
        url: buildMulticaIssueUrl(config, chosen.id)
      }
    };
  } catch (err) {
    return { warning: err.message };
  }
}
function appendRelatedTrailCard(description, trailRef, trailIssue) {
  const normalized = description.replace(/\r\n/g, "\n");
  if (normalized.includes(`mention://issue/${trailIssue.id}`)) {
    return { changed: false, description: normalized };
  }
  const bulletLine = `- [${trailIssue.identifier}](mention://issue/${trailIssue.id}) · \`${trailRef}\``;
  const headingMatch = RELATED_TRAILS_HEADING_RE.exec(normalized);
  if (!headingMatch) {
    const trimmedEnd = normalized.trimEnd();
    const next = trimmedEnd ? `${trimmedEnd}

## Related Trails

${bulletLine}
` : `## Related Trails

${bulletLine}
`;
    return { changed: true, description: next };
  }
  const sectionStart = headingMatch.index + headingMatch[0].length;
  const rest = normalized.slice(sectionStart);
  const nextH2 = NEXT_H2_RE.exec(rest);
  const sectionEnd = nextH2 ? sectionStart + nextH2.index : normalized.length;
  const beforeSection = normalized.slice(0, sectionStart);
  const sectionBody = normalized.slice(sectionStart, sectionEnd).trimEnd();
  const afterSection = normalized.slice(sectionEnd);
  const updatedBody = sectionBody ? `${sectionBody}
${bulletLine}` : `

${bulletLine}`;
  const separator = afterSection ? `

${afterSection.replace(/^\n+/, "")}` : "\n";
  return {
    changed: true,
    description: `${beforeSection}${updatedBody}${separator}`
  };
}
function inspectMulticaContext(cwd, issueId) {
  const docDir = join5(cwd, ".spectrail", "docs");
  const cfgRes = readMulticaConfig(docDir);
  if (!cfgRes.exists) {
    return { multica: { configured: false } };
  }
  if ("error" in cfgRes) {
    return {
      multica: {
        configured: false,
        warning: cfgRes.error
      }
    };
  }
  const config = cfgRes.config;
  const multica = {
    configured: true,
    workspaceId: config.workspaceId,
    bindingProperty: config.bindingProperty
  };
  if (!issueId) {
    return { multica };
  }
  const fetched = getMulticaIssueResolved(config, issueId, cwd);
  if (!fetched.found || !fetched.issue) {
    return {
      multica,
      issue: {
        id: issueId,
        identifier: issueId,
        sameWorkspace: false,
        isTrailIssue: false,
        boundTrail: null,
        ...fetched.error ? { warning: fetched.error } : {}
      }
    };
  }
  return {
    multica,
    issue: {
      id: fetched.issue.id,
      identifier: fetched.issue.identifier,
      sameWorkspace: true,
      isTrailIssue: fetched.issue.boundTrail !== null,
      boundTrail: fetched.issue.boundTrail
    }
  };
}
function linkTrailToConversationIssue(params) {
  const docDir = join5(params.cwd, ".spectrail", "docs");
  const cfgRes = readMulticaConfig(docDir);
  if (!cfgRes.exists) {
    return { ok: true, action: "skipped", reason: "multica_not_configured" };
  }
  if ("error" in cfgRes) {
    return {
      ok: true,
      action: "skipped",
      reason: "multica_config_invalid",
      warning: cfgRes.error
    };
  }
  const config = cfgRes.config;
  const trailRes = resolveTrailMulticaRef(docDir, params.trailRef);
  if (!trailRes.valid) {
    return { ok: false, error: trailRes.error };
  }
  let trailIssue = trailRes.multica;
  let lookupWarning;
  if (!trailIssue && trailRes.kind && trailRes.trailRef) {
    const fallback = lookupTrailIssueByPropertyFallback(
      config,
      trailRes.kind,
      trailRes.trailRef,
      params.cwd
    );
    trailIssue = fallback.multica;
    lookupWarning = fallback.warning;
  }
  if (!trailIssue) {
    return {
      ok: true,
      action: "skipped",
      reason: "trail_not_synced",
      trail: trailRes.trailRef,
      ...lookupWarning ? { warning: lookupWarning } : {}
    };
  }
  const convRes = getMulticaIssueResolved(config, params.issueId, params.cwd);
  if (!convRes.found || !convRes.issue) {
    return {
      ok: true,
      action: "skipped",
      reason: "different_workspace_or_not_found",
      ...convRes.error ? { warning: convRes.error } : {}
    };
  }
  const convIssue = convRes.issue;
  if (convIssue.id === trailIssue.id || convIssue.boundTrail !== null) {
    return {
      ok: true,
      action: "skipped",
      reason: "trail_issue",
      boundTrail: convIssue.boundTrail ?? trailRes.trailRef
    };
  }
  const updated = appendRelatedTrailCard(convIssue.description, trailRes.trailRef, trailIssue);
  if (!updated.changed) {
    return {
      ok: true,
      action: "already_linked",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue
    };
  }
  try {
    updateMulticaIssueDescription(config, convIssue.id, updated.description, {
      baseRevision: convIssue.description_revision,
      cwd: params.cwd
    });
    return {
      ok: true,
      action: "linked",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue
    };
  } catch (err) {
    return {
      ok: true,
      action: "failed_non_blocking",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue,
      warning: err.message
    };
  }
}

// packages/cli/src/relay/wakeup.ts
import { execFileSync as execFileSync4 } from "node:child_process";
var WAKEUP_CLI_TIMEOUT_MS = 15e3;
function desiredIssueWakeupEvery(pollCount) {
  if (pollCount < 2) return "3m";
  if (pollCount < 4) return "5m";
  return "10m";
}
function readOptionalString(obj, ...keys) {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}
function formatExecError(err) {
  const e = err;
  const stderr = typeof e.stderr === "string" ? e.stderr.trim() : Buffer.isBuffer(e.stderr) ? e.stderr.toString("utf8").trim() : "";
  return stderr || (err instanceof Error ? err.message : String(err));
}
function maybeBackoffIssueWakeup(params) {
  const targetEvery = desiredIssueWakeupEvery(params.pollCount);
  const effectiveCurrent = params.currentEvery ?? "3m";
  if (targetEvery === effectiveCurrent) {
    return {
      updated: false,
      currentEvery: effectiveCurrent,
      targetEvery
    };
  }
  const cliBin = process.env.MULTICA_CLI_PATH?.trim() || "multica";
  try {
    const rawGet = execFileSync4(
      cliBin,
      ["issue", "wakeup", "get", params.issueId, params.wakeupId, "--output", "json"],
      {
        encoding: "utf8",
        timeout: WAKEUP_CLI_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    const existing = JSON.parse(rawGet.trim());
    const instruction = readOptionalString(existing, "instruction") ?? params.fallbackInstruction;
    const expiresAt = readOptionalString(existing, "expires_at");
    const parentCommentId = readOptionalString(existing, "parent_comment_id", "parent_id");
    const agentId = readOptionalString(existing, "agent_id");
    const onTimeout = readOptionalString(existing, "on_timeout");
    const maxFires = typeof existing.max_fires === "number" && Number.isInteger(existing.max_fires) && existing.max_fires > 0 ? existing.max_fires : null;
    const updateArgs = [
      "issue",
      "wakeup",
      "update",
      params.issueId,
      params.wakeupId,
      "--kind",
      "every",
      "--every",
      targetEvery,
      "--instruction",
      instruction
    ];
    if (expiresAt) {
      updateArgs.push("--expires-at", expiresAt);
    } else {
      updateArgs.push("--expires-in", "48h");
    }
    if (parentCommentId) {
      updateArgs.push("--parent", parentCommentId);
    }
    if (agentId) {
      updateArgs.push("--agent-id", agentId);
    }
    if (maxFires !== null) {
      updateArgs.push("--max-fires", String(maxFires));
    }
    if (onTimeout) {
      updateArgs.push("--on-timeout", onTimeout);
    }
    updateArgs.push("--output", "json");
    execFileSync4(cliBin, updateArgs, {
      encoding: "utf8",
      timeout: WAKEUP_CLI_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return {
      updated: true,
      currentEvery: targetEvery,
      targetEvery
    };
  } catch (err) {
    return {
      updated: false,
      currentEvery: effectiveCurrent,
      targetEvery,
      warning: formatExecError(err)
    };
  }
}

// packages/cli/src/relay/index.ts
var DEFAULT_WAIT_SECONDS = 900;
var DEFAULT_POLL_WAIT_SECONDS = 0;
var DEFAULT_INTERVAL_MS = 2e3;
var DEFAULT_INTERIM_DEBOUNCE_MS = 3e3;
var STATUS_CHECK_EVERY_MS = 1e4;
function parseCliArgs(argv) {
  const command = argv[0] ?? "--help";
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument "${token}".`);
    }
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next === void 0 || next.startsWith("--")) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return { command, flags };
}
function requireStringFlag(flags, name) {
  const val = flags[name];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Missing required flag --${name}.`);
  }
  return val.trim();
}
function optionalStringFlag(flags, name) {
  const val = flags[name];
  if (typeof val === "string" && val.trim()) return val.trim();
  return void 0;
}
function optionalNumberFlag(flags, name, fallback, min = 0) {
  const raw = flags[name];
  if (raw === void 0) return fallback;
  if (typeof raw !== "string") throw new Error(`Flag --${name} requires a number.`);
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min) {
    throw new Error(`Invalid --${name} value "${raw}": expected number >= ${min}.`);
  }
  return num;
}
function printJson(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}
`);
}
function printHelp() {
  process.stdout.write(
    [
      "Usage: node .agents/skills/spec-trail/scripts/relay.mjs <command> [options]",
      "",
      "Thin deterministic helper for Multica pure-agent relays (isolated from SpecTrail cli.mjs).",
      "",
      "Commands:",
      "  context     --cwd <dir> (--relay-id <relayId> | --key <sessionKey>) [--issue <issueId>]",
      "  send        --cwd <dir> --agent <agent> (--relay-id <relayId> | --key <sessionKey>) --file <promptFile> [--wait 900] [--interval-ms 2000] [--interim-debounce-ms 3000]",
      "  poll        --cwd <dir> (--relay-id <relayId> | --key <sessionKey>) [--agent <agent>] [--issue <issueId>] [--wait 0] [--interval-ms 2000] [--interim-debounce-ms 3000]",
      "  set-wakeup  (--relay-id <relayId> | --key <sessionKey>) (--wakeup-id <id> [--every 3m] | --clear)",
      "  link-trail  --cwd <dir> [--issue <convIssueId>] --trail <topic|change|spike>/<id>",
      ""
    ].join("\n")
  );
}
function resolveSessionTarget(flags) {
  const keyFlag = optionalStringFlag(flags, "key");
  const relayIdFlag = optionalStringFlag(flags, "relay-id");
  if (keyFlag && relayIdFlag) {
    throw new Error("Specify either --key <sessionKey> or --relay-id <relayId>, not both.");
  }
  if (keyFlag) {
    return { sessionKey: validateSessionKey(keyFlag), taskContext: null };
  }
  if (relayIdFlag) {
    return deriveSessionKeyFromTaskContext(relayIdFlag);
  }
  throw new Error("Missing required flag: specify --relay-id <relayId> or --key <sessionKey>.");
}
function withSessionMeta(payload, sessionKey, taskContext) {
  return {
    ...payload,
    sessionKey,
    ...taskContext ? { taskContext } : {}
  };
}
async function resolveTerminalTurn(params) {
  if (params.turnResult.status !== "completed") {
    const clearedBinding = writeBindingAtomic({
      ...params.binding,
      pendingRequestId: null,
      wakeupPollCount: 0,
      wakeupEvery: null,
      deliveredInterimCount: 0
    });
    return {
      ok: true,
      state: params.turnResult.status,
      requestId: params.requestId,
      ...params.turnResult.stopReason ? { stopReason: params.turnResult.stopReason } : {},
      ...params.turnResult.error ? { error: params.turnResult.error } : {},
      ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
      binding: clearedBinding
    };
  }
  const { reply, emptyReply, show } = await readCompletedTurnReply(
    params.cwd,
    params.agent,
    params.sessionKey,
    params.requestId,
    params.eventLogPath
  );
  const resolvedSessionId = show?.acpSessionId ?? show?.acpxSessionId ?? params.binding.acpxSessionId;
  const resolvedLogPath = show?.eventLog?.active_path ?? params.binding.eventLogPath;
  const finalBinding = writeBindingAtomic({
    ...params.binding,
    acpxSessionId: resolvedSessionId,
    eventLogPath: resolvedLogPath,
    pendingRequestId: null,
    wakeupPollCount: 0,
    wakeupEvery: null,
    deliveredInterimCount: 0
  });
  return {
    ok: true,
    state: "completed",
    requestId: params.requestId,
    stopReason: params.turnResult.stopReason ?? "end_turn",
    reply,
    ...emptyReply ? { emptyReply: true } : {},
    ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
    binding: finalBinding
  };
}
function handleNonAliveStatus(params) {
  const recheck = scanJournalFull(params.eventLogPath, params.requestId);
  if (recheck.turnResult) {
    return resolveTerminalTurn({
      cwd: params.cwd,
      agent: params.agent,
      sessionKey: params.sessionKey,
      requestId: params.requestId,
      eventLogPath: params.eventLogPath,
      turnResult: recheck.turnResult,
      binding: params.binding,
      supersededRequestId: params.supersededRequestId
    });
  }
  const cleared = writeBindingAtomic({
    ...params.binding,
    pendingRequestId: null,
    wakeupPollCount: 0,
    wakeupEvery: null,
    deliveredInterimCount: 0
  });
  return {
    ok: true,
    state: "dead",
    requestId: params.requestId,
    error: `acpx session is not alive (status="${params.status.status}"${params.status.summary ? `: ${params.status.summary}` : ""}).`,
    status: params.status,
    ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
    binding: cleared
  };
}
async function cmdContext(flags) {
  const cwd = resolve2(requireStringFlag(flags, "cwd"));
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const issueId = optionalStringFlag(flags, "issue") ?? (taskContext?.kind === "issue" ? taskContext.issueId : void 0);
  const binding = readBinding(sessionKey);
  const { multica, issue } = inspectMulticaContext(cwd, issueId);
  printJson(
    withSessionMeta(
      {
        ok: true,
        cwd,
        binding,
        attachmentsDir: getAttachmentsDir(sessionKey),
        multica,
        ...issue ? { issue } : {}
      },
      sessionKey,
      taskContext
    )
  );
}
async function waitForTurn(params) {
  const {
    cwd,
    agent,
    sessionKey,
    requestId,
    eventLogPath,
    binding,
    cursor,
    waitSec,
    intervalMs,
    interimDebounceMs,
    supersededRequestId
  } = params;
  const startedAt = Date.now();
  const deadline = startedAt + waitSec * 1e3;
  let lastStatusAt = startedAt;
  let lastStatus = null;
  let firstInterimSeenAt = null;
  const delivered = binding.deliveredInterimCount ?? 0;
  while (true) {
    const scan = scanJournalIncremental(eventLogPath, requestId, cursor);
    if (scan.turnResult) {
      return await resolveTerminalTurn({
        cwd,
        agent,
        sessionKey,
        requestId,
        eventLogPath,
        turnResult: scan.turnResult,
        binding,
        supersededRequestId
      });
    }
    if (waitSec > 0) {
      if (scan.settledSegments.length > delivered) {
        const nowInterim = Date.now();
        if (firstInterimSeenAt === null) {
          firstInterimSeenAt = nowInterim;
        }
        if (nowInterim - firstInterimSeenAt >= interimDebounceMs) {
          const latest = scanJournalIncremental(eventLogPath, requestId, cursor);
          if (latest.turnResult) {
            return await resolveTerminalTurn({
              cwd,
              agent,
              sessionKey,
              requestId,
              eventLogPath,
              turnResult: latest.turnResult,
              binding,
              supersededRequestId
            });
          }
          const newSegments = latest.settledSegments.slice(delivered);
          if (newSegments.length > 0) {
            const updatedBinding = writeBindingAtomic({
              ...binding,
              deliveredInterimCount: latest.settledSegments.length
            });
            return {
              ok: true,
              state: "interim",
              requestId,
              interimReply: newSegments.join("\n\n"),
              deliveredInterimCount: latest.settledSegments.length,
              ...latest.recentTool ? { recentTool: latest.recentTool } : {},
              elapsedMs: Date.now() - startedAt,
              nextAction: "continue_poll_wait",
              ...supersededRequestId ? { supersededRequestId } : {},
              binding: updatedBinding
            };
          }
        }
      } else {
        firstInterimSeenAt = null;
      }
    }
    const now = Date.now();
    if (now >= deadline) break;
    if (now - lastStatusAt >= STATUS_CHECK_EVERY_MS) {
      lastStatus = getAcpxStatus(cwd, agent, sessionKey);
      lastStatusAt = now;
      if (lastStatus.status !== "alive") {
        return await handleNonAliveStatus({
          eventLogPath,
          requestId,
          status: lastStatus,
          binding,
          cwd,
          agent,
          sessionKey,
          supersededRequestId
        });
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const debounceRemaining = firstInterimSeenAt !== null ? Math.max(0, interimDebounceMs - (Date.now() - firstInterimSeenAt)) : Number.POSITIVE_INFINITY;
    await sleepMs(Math.min(intervalMs, remaining, debounceRemaining));
  }
  const finalScan = scanJournalIncremental(eventLogPath, requestId, cursor);
  if (finalScan.turnResult) {
    return await resolveTerminalTurn({
      cwd,
      agent,
      sessionKey,
      requestId,
      eventLogPath,
      turnResult: finalScan.turnResult,
      binding,
      supersededRequestId
    });
  }
  const status = getAcpxStatus(cwd, agent, sessionKey);
  if (status.status !== "alive") {
    return await handleNonAliveStatus({
      eventLogPath,
      requestId,
      status,
      binding,
      cwd,
      agent,
      sessionKey,
      supersededRequestId
    });
  }
  if (waitSec > 0 && !hasAnyJournalFile(eventLogPath)) {
    throw new Error(
      `acpx event journal not found at "${eventLogPath}" for session "${sessionKey}" (cannot track completion).`
    );
  }
  return {
    ok: true,
    state: "running",
    requestId,
    elapsedMs: Date.now() - startedAt,
    status,
    ...supersededRequestId ? { supersededRequestId } : {},
    binding
  };
}
async function cmdSend(flags) {
  const cwd = resolve2(requireStringFlag(flags, "cwd"));
  const agent = requireStringFlag(flags, "agent");
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const rawFile = requireStringFlag(flags, "file");
  const waitSec = optionalNumberFlag(flags, "wait", DEFAULT_WAIT_SECONDS, 0);
  const intervalMs = optionalNumberFlag(flags, "interval-ms", DEFAULT_INTERVAL_MS, 50);
  const interimDebounceMs = optionalNumberFlag(
    flags,
    "interim-debounce-ms",
    DEFAULT_INTERIM_DEBOUNCE_MS,
    0
  );
  const absPromptFile = resolve2(rawFile);
  if (!existsSync5(absPromptFile)) {
    throw new Error(`Prompt file not found: ${absPromptFile}`);
  }
  const existing = readBinding(sessionKey);
  if (existing) {
    assertBindingLock(existing, { agent, cwd });
  }
  const ensured = ensureAcpxSession(cwd, agent, sessionKey);
  let eventLogPath = existing && existing.acpxRecordId === ensured.acpxRecordId ? existing.eventLogPath : null;
  let acpxSessionId = ensured.acpxSessionId ?? existing?.acpxSessionId ?? null;
  if (!eventLogPath) {
    try {
      const shown = showAcpxSession(cwd, agent, sessionKey);
      eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(ensured.acpxRecordId);
      acpxSessionId = shown.acpSessionId ?? shown.acpxSessionId ?? acpxSessionId;
    } catch {
      eventLogPath = defaultEventLogPath(ensured.acpxRecordId);
    }
  }
  const supersededRequestId = existing?.pendingRequestId ?? null;
  let cursor = createJournalCursor(eventLogPath, true);
  const queued = queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile);
  const effectiveRecordId = queued.acpxRecordId || ensured.acpxRecordId;
  if (effectiveRecordId !== ensured.acpxRecordId) {
    eventLogPath = defaultEventLogPath(effectiveRecordId);
    cursor = createJournalCursor(eventLogPath, false, queued.requestId);
  }
  const binding = writeBindingAtomic({
    schemaVersion: 1,
    sessionKey,
    agent,
    cwd,
    acpxRecordId: effectiveRecordId,
    acpxSessionId,
    eventLogPath,
    pendingRequestId: queued.requestId,
    wakeupId: existing?.wakeupId ?? null,
    wakeupPollCount: 0,
    wakeupEvery: existing?.wakeupId ? existing.wakeupEvery ?? null : null,
    deliveredInterimCount: 0,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  const payload = await waitForTurn({
    cwd,
    agent,
    sessionKey,
    requestId: queued.requestId,
    eventLogPath,
    binding,
    cursor,
    waitSec,
    intervalMs,
    interimDebounceMs,
    supersededRequestId
  });
  printJson(withSessionMeta(payload, sessionKey, taskContext));
}
async function cmdPoll(flags) {
  const cwd = resolve2(requireStringFlag(flags, "cwd"));
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const agentFlag = optionalStringFlag(flags, "agent");
  const waitSec = optionalNumberFlag(flags, "wait", DEFAULT_POLL_WAIT_SECONDS, 0);
  const intervalMs = optionalNumberFlag(flags, "interval-ms", DEFAULT_INTERVAL_MS, 50);
  const interimDebounceMs = optionalNumberFlag(
    flags,
    "interim-debounce-ms",
    DEFAULT_INTERIM_DEBOUNCE_MS,
    0
  );
  const issueId = optionalStringFlag(flags, "issue") ?? (taskContext?.kind === "issue" ? taskContext.issueId : void 0);
  const binding = readBinding(sessionKey);
  if (!binding) {
    throw new Error(`No binding found for session "${sessionKey}".`);
  }
  assertBindingLock(binding, { agent: agentFlag, cwd });
  if (!binding.pendingRequestId) {
    printJson(withSessionMeta({ ok: true, state: "idle", binding }, sessionKey, taskContext));
    return;
  }
  let eventLogPath = binding.eventLogPath;
  if (!eventLogPath && binding.acpxRecordId) {
    eventLogPath = defaultEventLogPath(binding.acpxRecordId);
  }
  if (!eventLogPath) {
    const shown = showAcpxSession(cwd, binding.agent, sessionKey);
    eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(shown.acpxRecordId);
  }
  if (waitSec > 0) {
    const cursor = createJournalCursor(eventLogPath, false, binding.pendingRequestId);
    const payload = await waitForTurn({
      cwd,
      agent: binding.agent,
      sessionKey,
      requestId: binding.pendingRequestId,
      eventLogPath,
      binding,
      cursor,
      waitSec,
      intervalMs,
      interimDebounceMs
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }
  const scan = scanJournalFull(eventLogPath, binding.pendingRequestId);
  if (scan.turnResult) {
    const payload = await resolveTerminalTurn({
      cwd,
      agent: binding.agent,
      sessionKey,
      requestId: binding.pendingRequestId,
      eventLogPath,
      turnResult: scan.turnResult,
      binding
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }
  const status = getAcpxStatus(cwd, binding.agent, sessionKey);
  if (status.status !== "alive") {
    const payload = await handleNonAliveStatus({
      eventLogPath,
      requestId: binding.pendingRequestId,
      status,
      binding,
      cwd,
      agent: binding.agent,
      sessionKey
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }
  if (!hasAnyJournalFile(eventLogPath)) {
    throw new Error(
      `acpx event journal not found at "${eventLogPath}" for session "${sessionKey}" (cannot track completion).`
    );
  }
  const inspected = inspectTurnJournal(eventLogPath, binding.pendingRequestId);
  const delivered = binding.deliveredInterimCount ?? 0;
  const newSegments = inspected.settledSegments.slice(delivered);
  const interimReply = newSegments.length > 0 ? newSegments.join("\n\n") : null;
  const nextDeliveredCount = newSegments.length > 0 ? inspected.settledSegments.length : delivered;
  let updatedBinding = binding;
  let wakeupBackoff;
  if (issueId && binding.wakeupId) {
    const nextPollCount = (binding.wakeupPollCount ?? 0) + 1;
    const fallbackInstruction = `Poll with relay.mjs poll --cwd ${cwd} --key ${sessionKey} --issue ${issueId}; on completed/failed/cancelled/dead clean up this wakeup and reply; on running call wakeup checkin silently; on idle delete silently.`;
    const backoff = maybeBackoffIssueWakeup({
      issueId,
      wakeupId: binding.wakeupId,
      pollCount: nextPollCount,
      currentEvery: binding.wakeupEvery ?? null,
      fallbackInstruction
    });
    updatedBinding = writeBindingAtomic({
      ...binding,
      wakeupPollCount: nextPollCount,
      wakeupEvery: backoff.currentEvery,
      deliveredInterimCount: nextDeliveredCount
    });
    wakeupBackoff = {
      pollCount: nextPollCount,
      ...backoff
    };
  } else if (newSegments.length > 0) {
    updatedBinding = writeBindingAtomic({
      ...binding,
      deliveredInterimCount: nextDeliveredCount
    });
  }
  printJson(
    withSessionMeta(
      {
        ok: true,
        state: "running",
        requestId: binding.pendingRequestId,
        status,
        ...interimReply ? { interimReply } : {},
        ...inspected.recentTool ? { recentTool: inspected.recentTool } : {},
        ...wakeupBackoff ? { wakeupBackoff } : {},
        binding: updatedBinding
      },
      sessionKey,
      taskContext
    )
  );
}
async function cmdSetWakeup(flags) {
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const clear = flags.clear === true;
  const wakeupId = optionalStringFlag(flags, "wakeup-id");
  const everyFlag = optionalStringFlag(flags, "every");
  if (clear && wakeupId || !clear && !wakeupId) {
    throw new Error("Specify exactly one of --wakeup-id <id> or --clear.");
  }
  const existing = readBinding(sessionKey);
  if (!existing) {
    throw new Error(`No binding found for session "${sessionKey}".`);
  }
  const updated = writeBindingAtomic({
    ...existing,
    wakeupId: clear ? null : wakeupId,
    wakeupPollCount: 0,
    wakeupEvery: clear ? null : everyFlag ?? "3m"
  });
  printJson(withSessionMeta({ ok: true, binding: updated }, sessionKey, taskContext));
}
async function cmdLinkTrail(flags) {
  const cwd = resolve2(requireStringFlag(flags, "cwd"));
  const issueFlag = optionalStringFlag(flags, "issue");
  const issueId = issueFlag ?? deriveIssueIdFromTaskContext().issueId;
  const trailRef = requireStringFlag(flags, "trail");
  const res = linkTrailToConversationIssue({ cwd, issueId, trailRef });
  printJson(res);
  if (res.ok === false) process.exit(1);
}
async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return;
  }
  const { command, flags } = parseCliArgs(argv);
  if (flags.help === true) {
    printHelp();
    return;
  }
  switch (command) {
    case "context":
      await cmdContext(flags);
      break;
    case "send":
      await cmdSend(flags);
      break;
    case "poll":
      await cmdPoll(flags);
      break;
    case "set-wakeup":
      await cmdSetWakeup(flags);
      break;
    case "link-trail":
      await cmdLinkTrail(flags);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}
main().catch((err) => {
  printJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
