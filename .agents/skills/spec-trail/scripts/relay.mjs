#!/usr/bin/env node

// packages/cli/src/relay/index.ts
import { existsSync as existsSync6 } from "node:fs";
import { resolve as resolve4 } from "node:path";

// packages/cli/src/relay/acpx.ts
import { execFile } from "node:child_process";
import { closeSync, existsSync as existsSync2, openSync, readFileSync as readFileSync2, readSync, statSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { delimiter, isAbsolute, join as join2, resolve as resolve2, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";

// packages/cli/src/relay/bindings.ts
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
      join(absCwd, ".multica", "daemon_task_context.json"),
      join(absCwd, ".managed_env.json"),
      join(resolve(absCwd, ".."), ".managed_env.json")
    ])
  );
  const checkedPaths = [];
  const errors = [];
  for (const candidatePath of candidates) {
    checkedPaths.push(candidatePath);
    if (!existsSync(candidatePath)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(candidatePath, "utf8"));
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
  return join(homedir(), ".acpx", "multica-bindings");
}
function getBindingPath(sessionKey) {
  const safeKey = validateSessionKey(sessionKey);
  return join(getBindingsDir(), `${safeKey}.json`);
}
function getAttachmentsDir(sessionKey) {
  const safeKey = validateSessionKey(sessionKey);
  return join(homedir(), ".acpx", "multica-attachments", safeKey);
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
  if (!existsSync(filePath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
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
  const tmpPath = join(dir, `.${safeKey}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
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

// packages/cli/src/relay/acpx.ts
var ACPX_STARTUP_TIMEOUT_MS = 7e4;
var ACPX_QUERY_TIMEOUT_MS = 15e3;
var ACPX_SHOW_MAX_BUFFER = 32 * 1024 * 1024;
var ACPX_DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
var DEFAULT_CHECKPOINT_RETRY_MS = 300;
var DEFAULT_CHECKPOINT_MAX_RETRIES = 10;
var DEFAULT_IDLE_TTL_SECONDS = 1800;
var AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var SIGKILL_GRACE_MS = 2e3;
var RelayError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "RelayError";
    this.code = code;
  }
};
var MULTICA_TASK_TEMP_RE = /(?:^|[\\/])multica-task-[^\\/]+(?:[\\/]|$)/;
var MULTICA_DOT_DIR_RE = /(?:^|[\\/])\.multica(?:[\\/]|$)/;
var TEMP_DIR_ENV_KEYS = /* @__PURE__ */ new Set([
  "TMPDIR",
  "TMP",
  "TEMP",
  "CLAUDE_CODE_TMPDIR",
  "GH_CONFIG_DIR"
]);
var PROVIDER_ISOLATED_DIR_KEYS = /* @__PURE__ */ new Set([
  "CODEX_HOME",
  "CURSOR_DATA_DIR",
  "REASONIX_STATE_HOME",
  "HERMES_HOME",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM"
]);
var HARNESS_NESTING_EXACT_KEYS = /* @__PURE__ */ new Set([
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
  "CURSOR_INVOKED_AS"
]);
var GIT_OVERRIDE_EXACT_KEYS = /* @__PURE__ */ new Set([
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
  "GIT_SHALLOW_FILE"
]);
var GIT_CONFIG_INDEXED_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i;
function normalizePathForCompare(pathValue) {
  const resolved = resolve2(pathValue);
  const trimmed = resolved.length > 1 && (resolved.endsWith("/") || resolved.endsWith("\\")) ? resolved.replace(/[\\/]+$/, "") || resolved.slice(0, 1) : resolved;
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}
function isPathWithinRoot(candidate, root) {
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
function isMulticaTaskTempOrAnchorPath(value, anchors) {
  if (MULTICA_TASK_TEMP_RE.test(value)) return true;
  return anchors.some((anchor) => isPathWithinRoot(value, anchor));
}
function isMulticaIsolatedPath(value, anchors) {
  return isMulticaTaskTempOrAnchorPath(value, anchors) || MULTICA_DOT_DIR_RE.test(value);
}
function readEnvInsensitive(env, targetUpper) {
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === targetUpper && typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}
function buildSanitizedAcpxEnv(baseEnv = process.env) {
  const taskRootAnchors = [];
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
    if (upper.startsWith("MULTICA_TASK_") || upper === "MULTICA_AGENT_ID" || upper === "MULTICA_DAEMON_PORT" || upper === "MULTICA_DSH_SESSION_ROOT" || upper === "MULTICA_TOKEN" && val.startsWith("mat_") || TEMP_DIR_ENV_KEYS.has(upper) && MULTICA_TASK_TEMP_RE.test(val)) {
      inMulticaTask = true;
      break;
    }
  }
  const next = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === void 0) continue;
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
      const kept = value.split(delimiter).map((entry) => entry.trim()).filter((entry) => entry.length > 0 && !isMulticaIsolatedPath(entry, taskRootAnchors));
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
function acpxActionTimeoutMs(action) {
  return action === "ensure" || action === "prompt" ? ACPX_STARTUP_TIMEOUT_MS : ACPX_QUERY_TIMEOUT_MS;
}
function validateAgentName(agent) {
  const trimmed = typeof agent === "string" ? agent.trim() : "";
  if (!AGENT_NAME_RE.test(trimmed)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Invalid agent name "${String(agent)}": must match ${AGENT_NAME_RE.source}.`
    );
  }
  return trimmed;
}
function validateDirectoryPath(rawPath, label) {
  if (typeof rawPath !== "string" || !rawPath.trim() || !isAbsolute(rawPath)) {
    throw new RelayError("BROKER_INVALID_REQUEST", `Invalid ${label}: expected an existing absolute directory path.`);
  }
  const normalized = resolve2(rawPath);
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
function validateRegularFilePath(rawPath, label) {
  if (typeof rawPath !== "string" || !rawPath.trim() || !isAbsolute(rawPath)) {
    throw new RelayError("BROKER_INVALID_REQUEST", `Invalid ${label}: expected an existing absolute file path.`);
  }
  const normalized = resolve2(rawPath);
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
function hasAcpxTtl(configPath) {
  try {
    const config = JSON.parse(readFileSync2(configPath, "utf8"));
    return config?.ttl != null;
  } catch {
    return false;
  }
}
function buildAcpxActionSpec(req) {
  const cwd = validateDirectoryPath(req.cwd, "cwd");
  const agent = validateAgentName(req.agent);
  let sessionKey;
  try {
    sessionKey = validateSessionKey(req.sessionKey);
  } catch (err) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      err instanceof Error ? err.message : String(err)
    );
  }
  switch (req.action) {
    case "ensure":
      return {
        operation: "acpx sessions ensure",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "sessions", "ensure", "--name", sessionKey],
        timeoutMs: ACPX_STARTUP_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER
      };
    case "show":
      return {
        operation: "acpx sessions show",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "sessions", "show", sessionKey],
        timeoutMs: ACPX_QUERY_TIMEOUT_MS,
        maxBuffer: ACPX_SHOW_MAX_BUFFER
      };
    case "status":
      return {
        operation: "acpx status",
        cwd,
        args: ["--cwd", cwd, "--format", "json", agent, "status", "-s", sessionKey],
        timeoutMs: ACPX_QUERY_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER
      };
    case "prompt": {
      const promptFile = validateRegularFilePath(req.promptFile, "promptFile");
      const hasConfiguredTtl = hasAcpxTtl(join2(cwd, ".acpxrc.json")) || hasAcpxTtl(join2(homedir2(), ".acpx", "config.json"));
      return {
        operation: "acpx prompt",
        cwd,
        args: [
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
          promptFile
        ],
        timeoutMs: ACPX_STARTUP_TIMEOUT_MS,
        maxBuffer: ACPX_DEFAULT_MAX_BUFFER
      };
    }
    default:
      throw new RelayError("BROKER_INVALID_REQUEST", `Unsupported acpx action.`);
  }
}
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
  const conflict = line.match(
    /^Agents "[\w.-]{1,100}" and "[\w.-]{1,100}" use the same command with different environments/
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
function acpxErrorMessage(value) {
  const message = value?.error?.message;
  return typeof message === "string" && message.trim() ? message : void 0;
}
function abortChildProcess(child) {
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
      }
    }
  }, SIGKILL_GRACE_MS);
  killTimer.unref();
  child.once("exit", () => {
    clearTimeout(killTimer);
  });
}
function execAcpxAction(req, options) {
  const spec = buildAcpxActionSpec(req);
  if (options.signal?.aborted) {
    return Promise.reject(new RelayError("BROKER_UNAVAILABLE", `${spec.operation} aborted before start.`));
  }
  const childEnv = { ...options.env };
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
    const finish = (fn) => {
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
        windowsHide: true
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
            const e = err;
            if (e.code === "ENOENT") {
              rejectPromise(
                new RelayError("ACPX_NOT_FOUND", "`acpx` CLI not found on PATH. Install acpx first.")
              );
              return;
            }
            const stdoutText2 = String(stdout ?? "");
            const stderrText = String(stderr ?? "").trim();
            const message2 = acpxErrorMessage(lastAcpxJson(stdoutText2));
            const detail = message2 ?? acpxErrorMessage(lastAcpxJson(stderrText)) ?? stderrText;
            const fallback = typeof e.code === "number" ? `exit ${e.code}` : typeof e.code === "string" && e.code ? e.code : typeof e.signal === "string" && e.signal ? `signal ${e.signal}` : "no diagnostic";
            rejectPromise(
              new RelayError("ACPX_FAILED", `${spec.operation} failed: ${safeDiagnostic(detail) || fallback}`)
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
                `${spec.operation} returned ${stdoutText.trim() ? "invalid JSON" : "empty output"}.`
              )
            );
            return;
          }
          resolvePromise(result);
        });
      }
    );
    const onAbort = () => {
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
function parseEnsureResult(res) {
  const recordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!recordId) {
    throw new RelayError("ACPX_FAILED", `acpx sessions ensure did not return acpxRecordId.`);
  }
  const sessionId = typeof res.acpxSessionId === "string" ? res.acpxSessionId : typeof res.acpSessionId === "string" ? res.acpSessionId : null;
  return {
    acpxRecordId: recordId,
    acpxSessionId: sessionId,
    name: typeof res.name === "string" ? res.name : void 0
  };
}
function parsePromptQueuedResult(res) {
  const requestId = typeof res.requestId === "string" ? res.requestId : "";
  const acpxRecordId = typeof res.acpxRecordId === "string" ? res.acpxRecordId : "";
  if (!requestId) {
    throw new RelayError("ACPX_FAILED", `acpx prompt --no-wait did not return requestId.`);
  }
  return {
    action: typeof res.action === "string" ? res.action : "prompt_queued",
    acpxRecordId,
    requestId
  };
}
function parseStatusSnapshot(res) {
  return {
    status: typeof res.status === "string" ? res.status : "unknown",
    summary: typeof res.summary === "string" ? res.summary : "",
    pid: typeof res.pid === "number" ? res.pid : null,
    acpxRecordId: typeof res.acpxRecordId === "string" ? res.acpxRecordId : null,
    acpxSessionId: typeof res.acpxSessionId === "string" ? res.acpxSessionId : null,
    lastPromptTime: typeof res.lastPromptTime === "string" ? res.lastPromptTime : null
  };
}
function defaultEventLogPath(acpxRecordId) {
  return join2(homedir2(), ".acpx", "sessions", `${acpxRecordId}.stream.ndjson`);
}
function rotatedEventLogPath(activePath) {
  if (!activePath.endsWith(".stream.ndjson")) return null;
  return activePath.replace(/\.stream\.ndjson$/, ".stream.1.ndjson");
}
function hasAnyJournalFile(eventLogPath) {
  if (existsSync2(eventLogPath)) return true;
  const rotated = rotatedEventLogPath(eventLogPath);
  return Boolean(rotated && existsSync2(rotated));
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
  if (rotated && existsSync2(rotated)) {
    const rotatedLines = readFileSync2(rotated, "utf8").split(/\r?\n/);
    feedTurnJournalLines(acc, rotatedLines);
  }
}
function createJournalCursor(eventLogPath, startAtEof = true, requestId) {
  const turnStartedIds = /* @__PURE__ */ new Set();
  let offset = 0;
  let state = null;
  if (startAtEof && eventLogPath && existsSync2(eventLogPath)) {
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
  if (existsSync2(eventLogPath)) {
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
  if (existsSync2(eventLogPath)) {
    const lines = readFileSync2(eventLogPath, "utf8").split(/\r?\n/);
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
async function readCompletedTurnReply(showSession, sessionKey, requestId, eventLogPath, options = {}) {
  const journalReply = extractReplyFromJournal(eventLogPath, requestId);
  if (journalReply) {
    return { reply: journalReply.reply, emptyReply: false, show: null };
  }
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
    `Turn "${requestId}" completed in journal, but its reply could not be found in acpx session "${sessionKey}" after ${maxRetries + 1} attempts.`
  );
}

// packages/cli/src/relay/broker.ts
import { spawn } from "node:child_process";
import { createHash, randomBytes as randomBytes2 } from "node:crypto";
import {
  chmodSync,
  closeSync as closeSync2,
  existsSync as existsSync3,
  lstatSync,
  mkdirSync as mkdirSync2,
  openSync as openSync2,
  readFileSync as readFileSync3,
  readSync as readSync2,
  rmSync as rmSync2,
  statSync as statSync2,
  truncateSync,
  unlinkSync,
  writeFileSync as writeFileSync2
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { homedir as homedir3 } from "node:os";
import { dirname as dirname2, join as join3, resolve as resolve3 } from "node:path";
import { fileURLToPath } from "node:url";
var BROKER_PROTOCOL_VERSION = 1;
var BROKER_MAX_IN_FLIGHT = 64;
var BROKER_MAX_REQUEST_BYTES = 64 * 1024;
var BROKER_MAX_RESPONSE_BYTES = ACPX_SHOW_MAX_BUFFER + 1024 * 1024;
var BROKER_REQUEST_READ_TIMEOUT_MS = 5e3;
var BROKER_CONTROL_TIMEOUT_MS = 3e3;
var BROKER_CLIENT_TIMEOUT_BUFFER_MS = 5e3;
var BROKER_LOCK_WAIT_MS = 5e3;
var BROKER_LOCK_STALE_MS = 15e3;
var BROKER_START_WAIT_MS = 5e3;
var BROKER_STOP_WAIT_MS = 5e3;
var BROKER_SHUTDOWN_DRAIN_MS = 3e3;
var BROKER_LOG_MAX_BYTES = 1024 * 1024;
var POSIX_SUN_PATH_LIMIT = 104;
var MULTICA_UNSAFE_EXACT_ENV_KEYS = /* @__PURE__ */ new Set([
  "MULTICA_AGENT_ID",
  "MULTICA_DAEMON_PORT",
  "MULTICA_DSH_SESSION_ROOT",
  "DSH_SESSION_ROOT"
]);
function getRelayScriptPath() {
  return fileURLToPath(import.meta.url);
}
function getAcpxHomeDir() {
  return join3(homedir3(), ".acpx");
}
function getBrokerEndpoint() {
  if (process.platform === "win32") {
    const hash = createHash("sha256").update(resolve3(homedir3()).toLowerCase()).digest("hex").slice(0, 16);
    return `\\\\.\\pipe\\acpx-relay-broker-${hash}`;
  }
  return join3(getAcpxHomeDir(), "relay-broker.sock");
}
function getBrokerLockPath() {
  return join3(getAcpxHomeDir(), ".relay-broker.lock");
}
function getBrokerLogPath() {
  return join3(getAcpxHomeDir(), "relay-broker.log");
}
function ensureAcpxHomeDir() {
  const dir = getAcpxHomeDir();
  mkdirSync2(dir, { recursive: true, mode: 448 });
  return dir;
}
function isPosixSocketPath(filePath) {
  if (process.platform === "win32") return false;
  try {
    return lstatSync(filePath).isSocket();
  } catch {
    return false;
  }
}
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
function findDaemonTaskContextMarker(startCwd) {
  let dir = resolve3(startCwd);
  while (true) {
    const contextMarker = join3(dir, ".multica", "daemon_task_context.json");
    if (existsSync3(contextMarker)) return contextMarker;
    const managedMarker = join3(dir, ".managed_env.json");
    if (existsSync3(managedMarker)) return managedMarker;
    const parent = dirname2(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function assertCleanHostEnvironment(env = process.env, cwd = process.cwd()) {
  const reasons = [];
  for (const [key, rawValue] of Object.entries(env)) {
    if (typeof rawValue !== "string") continue;
    const value = rawValue.trim();
    if (!value) continue;
    const upper = key.toUpperCase();
    if (upper.startsWith("MULTICA_TASK_")) {
      reasons.push(`env ${key}`);
      continue;
    }
    if (MULTICA_UNSAFE_EXACT_ENV_KEYS.has(upper)) {
      reasons.push(`env ${key}`);
      continue;
    }
    if (upper === "DSH_PROFILE" && value.toLowerCase() === "multica") {
      reasons.push(`env ${key}=multica`);
      continue;
    }
    if (upper === "MULTICA_TOKEN" && value.startsWith("mat_")) {
      reasons.push(`env ${key} (mat_ task token)`);
      continue;
    }
    if ((upper === "TMPDIR" || upper === "TMP" || upper === "TEMP") && MULTICA_TASK_TEMP_RE.test(value)) {
      reasons.push(`env ${key} (Multica task temp dir)`);
    }
  }
  const marker = findDaemonTaskContextMarker(cwd);
  if (marker) {
    reasons.push(`task context marker ${marker}`);
  }
  if (reasons.length > 0) {
    throw new RelayError(
      "BROKER_ENV_UNSAFE",
      `Refusing to start relay broker inside a Multica task environment (detected: ${reasons.join(", ")}). Run this command manually in a clean host terminal outside any Multica task.`
    );
  }
}
function formatBrokerRestartHint(scriptPath) {
  return `\`node ${scriptPath} broker stop && node ${scriptPath} broker start\``;
}
function formatBrokerStartHint(scriptPath) {
  return `\`node ${scriptPath} broker start\``;
}
async function withBrokerLock(fn) {
  ensureAcpxHomeDir();
  const lockPath = getBrokerLockPath();
  const ownerToken = `${process.pid}-${Date.now()}-${randomBytes2(4).toString("hex")}`;
  const deadline = Date.now() + BROKER_LOCK_WAIT_MS;
  while (true) {
    try {
      const fd = openSync2(lockPath, "wx", 384);
      try {
        writeFileSync2(
          fd,
          JSON.stringify({ pid: process.pid, token: ownerToken, startedAt: (/* @__PURE__ */ new Date()).toISOString() }),
          "utf8"
        );
      } finally {
        closeSync2(fd);
      }
      break;
    } catch (err) {
      const e = err;
      if (e.code !== "EEXIST") {
        throw err;
      }
      let st;
      try {
        st = statSync2(lockPath);
      } catch (statErr) {
        if (statErr.code === "ENOENT") {
          continue;
        }
        throw statErr;
      }
      const ageMs = Date.now() - st.mtimeMs;
      let stale = ageMs > BROKER_LOCK_STALE_MS;
      if (!stale) {
        try {
          const raw = readFileSync3(lockPath, "utf8");
          const parsed = JSON.parse(raw);
          if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
            stale = true;
          }
        } catch (readErr) {
          if (readErr.code === "ENOENT") {
            continue;
          }
          stale = false;
        }
      }
      if (stale) {
        try {
          rmSync2(lockPath, { force: true });
        } catch {
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new RelayError(
          "BROKER_TIMEOUT",
          `Timed out waiting for relay broker startup lock (${lockPath}).`
        );
      }
      await sleepMs(50);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      const current = JSON.parse(readFileSync3(lockPath, "utf8"));
      if (current.token === ownerToken) {
        rmSync2(lockPath, { force: true });
      }
    } catch {
    }
  }
}
async function sendBrokerRequest(req, timeoutMs, options = {}) {
  const endpoint = getBrokerEndpoint();
  const scriptPath = getRelayScriptPath();
  if (options.allowFallbackConnectError && process.platform !== "win32" && !existsSync3(endpoint)) {
    return { unavailable: true };
  }
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let connected = false;
    const chunks = [];
    let totalBytes = 0;
    const socket = createConnection(endpoint);
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.on("error", () => {
      });
      try {
        socket.destroy();
      } catch {
      }
      fn();
    };
    socket.setTimeout(timeoutMs, () => {
      finish(() => {
        rejectPromise(
          new RelayError(
            "BROKER_TIMEOUT",
            `Relay broker request timed out after ${timeoutMs}ms. Check or restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
          )
        );
      });
    });
    socket.on("connect", () => {
      connected = true;
      try {
        socket.write(`${JSON.stringify(req)}
`, "utf8");
      } catch (err) {
        finish(() => {
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Failed to send request to relay broker (${err.message}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
            )
          );
        });
      }
    });
    socket.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > BROKER_MAX_RESPONSE_BYTES) {
        finish(() => {
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Relay broker response exceeded ${BROKER_MAX_RESPONSE_BYTES} bytes.`
            )
          );
        });
        return;
      }
      chunks.push(chunk);
      if (chunk.includes(10)) {
        const raw = Buffer.concat(chunks).toString("utf8");
        const nlIdx = raw.indexOf("\n");
        const line = raw.slice(0, nlIdx).trim();
        finish(() => {
          try {
            const parsed = JSON.parse(line);
            if (!parsed || typeof parsed !== "object" || typeof parsed.ok !== "boolean") {
              rejectPromise(
                new RelayError("BROKER_UNAVAILABLE", "Relay broker returned malformed JSON response.")
              );
              return;
            }
            resolvePromise({ unavailable: false, response: parsed });
          } catch (err) {
            rejectPromise(
              new RelayError(
                "BROKER_UNAVAILABLE",
                `Relay broker returned invalid JSON (${err.message}).`
              )
            );
          }
        });
      }
    });
    socket.on("error", (err) => {
      finish(() => {
        if (!connected && (err.code === "ENOENT" || err.code === "ECONNREFUSED")) {
          if (options.allowFallbackConnectError) {
            resolvePromise({ unavailable: true });
            return;
          }
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Relay broker is not running. Start it manually in a clean host terminal: ${formatBrokerStartHint(scriptPath)} (never start it from inside a Multica task).`
            )
          );
          return;
        }
        rejectPromise(
          new RelayError(
            "BROKER_UNAVAILABLE",
            `Relay broker connection error (${err.code ?? err.message}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
          )
        );
      });
    });
    socket.on("close", () => {
      finish(() => {
        if (!connected && options.allowFallbackConnectError) {
          resolvePromise({ unavailable: true });
          return;
        }
        rejectPromise(
          new RelayError(
            "BROKER_UNAVAILABLE",
            `Relay broker closed connection unexpectedly before responding. Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
          )
        );
      });
    });
  });
}
async function pingBroker(timeoutMs = BROKER_CONTROL_TIMEOUT_MS) {
  const res = await sendBrokerRequest(
    { protocolVersion: BROKER_PROTOCOL_VERSION, op: "ping" },
    timeoutMs,
    { allowFallbackConnectError: true }
  );
  if (res.unavailable) return null;
  if (!res.response.ok) {
    throw new RelayError(res.response.errorCode, res.response.error);
  }
  const r = res.response;
  return {
    protocolVersion: typeof r.protocolVersion === "number" ? r.protocolVersion : -1,
    pid: typeof r.pid === "number" ? r.pid : -1,
    startedAt: typeof r.startedAt === "string" ? r.startedAt : "",
    endpoint: typeof r.endpoint === "string" ? r.endpoint : getBrokerEndpoint(),
    scriptPath: typeof r.scriptPath === "string" ? r.scriptPath : "",
    inFlight: typeof r.inFlight === "number" ? r.inFlight : 0
  };
}
async function dispatchAcpxAction(req) {
  const scriptPath = getRelayScriptPath();
  const timeoutMs = acpxActionTimeoutMs(req.action) + BROKER_CLIENT_TIMEOUT_BUFFER_MS;
  const wireReq = req.action === "prompt" ? {
    protocolVersion: BROKER_PROTOCOL_VERSION,
    op: "acpx",
    action: "prompt",
    cwd: req.cwd,
    agent: req.agent,
    sessionKey: req.sessionKey,
    promptFile: req.promptFile
  } : {
    protocolVersion: BROKER_PROTOCOL_VERSION,
    op: "acpx",
    action: req.action,
    cwd: req.cwd,
    agent: req.agent,
    sessionKey: req.sessionKey
  };
  const brokerRes = await sendBrokerRequest(wireReq, timeoutMs, {
    allowFallbackConnectError: true
  });
  if (brokerRes.unavailable) {
    const result = await execAcpxAction(req, { env: buildSanitizedAcpxEnv(process.env) });
    return { result, transport: "direct_sanitized" };
  }
  const resp = brokerRes.response;
  if (!resp.ok) {
    if (resp.errorCode === "BROKER_PROTOCOL_MISMATCH") {
      throw new RelayError(
        "BROKER_PROTOCOL_MISMATCH",
        `Relay broker protocol mismatch (broker v${resp.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
      );
    }
    if (resp.errorCode.startsWith("BROKER_") && resp.errorCode !== "BROKER_INVALID_REQUEST" && !resp.error.includes("broker start") && !resp.error.includes("broker stop")) {
      const trimmed = resp.error.replace(/\.$/, "");
      throw new RelayError(
        resp.errorCode,
        `${trimmed}. Restart it manually in a clean host terminal if needed: ${formatBrokerRestartHint(scriptPath)}.`
      );
    }
    throw new RelayError(resp.errorCode, resp.error);
  }
  if (resp.protocolVersion !== BROKER_PROTOCOL_VERSION) {
    throw new RelayError(
      "BROKER_PROTOCOL_MISMATCH",
      `Relay broker protocol mismatch (broker v${resp.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
    );
  }
  return { result: resp.result ?? {}, transport: "broker" };
}
async function ensureAcpxSession(cwd, agent, sessionKey) {
  const { result, transport } = await dispatchAcpxAction({
    action: "ensure",
    cwd,
    agent,
    sessionKey
  });
  return { ...parseEnsureResult(result), transport };
}
async function showAcpxSession(cwd, agent, sessionKey) {
  const { result } = await dispatchAcpxAction({
    action: "show",
    cwd,
    agent,
    sessionKey
  });
  return result;
}
async function queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile) {
  const { result, transport } = await dispatchAcpxAction({
    action: "prompt",
    cwd,
    agent,
    sessionKey,
    promptFile: absPromptFile
  });
  return { ...parsePromptQueuedResult(result), transport };
}
async function getAcpxStatus(cwd, agent, sessionKey) {
  const { result } = await dispatchAcpxAction({
    action: "status",
    cwd,
    agent,
    sessionKey
  });
  return parseStatusSnapshot(result);
}
function writeSocketResponse(socket, payload, onFlushed) {
  if (socket.destroyed) {
    onFlushed?.();
    return;
  }
  const line = `${JSON.stringify(payload)}
`;
  try {
    socket.end(line, "utf8", () => {
      onFlushed?.();
    });
  } catch {
    onFlushed?.();
  }
}
function listenServer(server, endpoint) {
  return new Promise((resolvePromise, rejectPromise) => {
    const onError = (err) => {
      server.off("listening", onListening);
      rejectPromise(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(endpoint);
  });
}
function unlinkSocketIfOwned(endpoint, boundInode) {
  if (process.platform === "win32" || boundInode === null) return;
  try {
    const st = lstatSync(endpoint);
    if (st.isSocket() && st.ino === boundInode) {
      unlinkSync(endpoint);
    }
  } catch {
  }
}
async function runBrokerServer() {
  assertCleanHostEnvironment();
  const endpoint = getBrokerEndpoint();
  const scriptPath = getRelayScriptPath();
  if (process.platform !== "win32" && Buffer.byteLength(endpoint, "utf8") >= POSIX_SUN_PATH_LIMIT) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Unix socket path "${endpoint}" exceeds ${POSIX_SUN_PATH_LIMIT - 1} bytes (OS sun_path limit).`
    );
  }
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  let shuttingDown = false;
  let boundInode = null;
  let inFlight = 0;
  const activeAborts = /* @__PURE__ */ new Set();
  const activeTasks = /* @__PURE__ */ new Set();
  let shutdownPromise = null;
  const server = createServer({ allowHalfOpen: false }, (socket) => {
    let handled = false;
    let totalBytes = 0;
    const chunks = [];
    const readTimer = setTimeout(() => {
      if (handled) return;
      handled = true;
      writeSocketResponse(socket, {
        protocolVersion: BROKER_PROTOCOL_VERSION,
        ok: false,
        errorCode: "BROKER_TIMEOUT",
        error: "Timed out waiting for broker request line."
      });
    }, BROKER_REQUEST_READ_TIMEOUT_MS);
    socket.on("error", () => {
    });
    socket.on("data", (chunk) => {
      if (handled) return;
      totalBytes += chunk.length;
      if (totalBytes > BROKER_MAX_REQUEST_BYTES) {
        handled = true;
        clearTimeout(readTimer);
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Request exceeds ${BROKER_MAX_REQUEST_BYTES} byte limit.`
        });
        return;
      }
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      handled = true;
      clearTimeout(readTimer);
      const raw = Buffer.concat(chunks).toString("utf8");
      const line = raw.slice(0, raw.indexOf("\n")).trim();
      let req;
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected JSON object");
        }
        req = parsed;
      } catch (err) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Invalid JSON request (${err.message}).`
        });
        return;
      }
      const op = req.op;
      if (op === "ping") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: true,
          pid: process.pid,
          startedAt,
          endpoint,
          scriptPath,
          inFlight
        });
        return;
      }
      if (op === "shutdown") {
        shuttingDown = true;
        writeSocketResponse(
          socket,
          {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: true,
            pid: process.pid
          },
          () => {
            void gracefulShutdown();
          }
        );
        return;
      }
      if (op !== "acpx") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Unsupported broker operation "${String(op)}".`
        });
        return;
      }
      if (shuttingDown) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_SHUTTING_DOWN",
          error: "Relay broker is shutting down."
        });
        return;
      }
      if (req.protocolVersion !== BROKER_PROTOCOL_VERSION) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_PROTOCOL_MISMATCH",
          error: `Relay broker protocol mismatch (broker v${BROKER_PROTOCOL_VERSION}, client v${String(req.protocolVersion)}).`
        });
        return;
      }
      if (inFlight >= BROKER_MAX_IN_FLIGHT) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_OVERLOADED",
          error: `Relay broker concurrency limit (${BROKER_MAX_IN_FLIGHT}) reached.`
        });
        return;
      }
      const action = req.action;
      if (action !== "ensure" && action !== "show" && action !== "status" && action !== "prompt") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Unsupported acpx action "${String(action)}".`
        });
        return;
      }
      const acpxReq = action === "prompt" ? {
        action: "prompt",
        cwd: String(req.cwd ?? ""),
        agent: String(req.agent ?? ""),
        sessionKey: String(req.sessionKey ?? ""),
        promptFile: String(req.promptFile ?? "")
      } : {
        action,
        cwd: String(req.cwd ?? ""),
        agent: String(req.agent ?? ""),
        sessionKey: String(req.sessionKey ?? "")
      };
      const abortController = new AbortController();
      let responseWritten = false;
      inFlight += 1;
      activeAborts.add(abortController);
      const onClientClose = () => {
        if (!responseWritten) {
          abortController.abort();
        }
      };
      socket.once("close", onClientClose);
      const task = (async () => {
        try {
          const result = await execAcpxAction(acpxReq, {
            env: process.env,
            signal: abortController.signal
          });
          responseWritten = true;
          writeSocketResponse(socket, {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: true,
            result
          });
        } catch (err) {
          responseWritten = true;
          const code = err instanceof RelayError ? err.code : "ACPX_FAILED";
          const message = err instanceof Error ? err.message : String(err);
          writeSocketResponse(socket, {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: false,
            errorCode: code,
            error: message
          });
        } finally {
          socket.off("close", onClientClose);
          activeAborts.delete(abortController);
          inFlight = Math.max(0, inFlight - 1);
        }
      })();
      activeTasks.add(task);
      void task.finally(() => {
        activeTasks.delete(task);
      });
    });
    socket.on("close", () => {
      clearTimeout(readTimer);
    });
  });
  const gracefulShutdown = () => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      try {
        server.close();
      } catch {
      }
      unlinkSocketIfOwned(endpoint, boundInode);
      for (const ac of activeAborts) {
        ac.abort();
      }
      if (activeTasks.size > 0) {
        await Promise.race([
          Promise.allSettled(Array.from(activeTasks)),
          sleepMs(BROKER_SHUTDOWN_DRAIN_MS)
        ]);
      }
      process.exit(0);
    })();
    return shutdownPromise;
  };
  await withBrokerLock(async () => {
    if (process.platform !== "win32" && existsSync3(endpoint) && !isPosixSocketPath(endpoint)) {
      throw new RelayError(
        "BROKER_INVALID_REQUEST",
        `Refusing to remove non-socket file at broker endpoint: ${endpoint}`
      );
    }
    const existing = await pingBroker(1e3);
    if (existing) {
      throw new RelayError(
        "BROKER_UNAVAILABLE",
        `Relay broker is already running (pid=${existing.pid}, endpoint=${existing.endpoint}).`
      );
    }
    if (process.platform !== "win32" && existsSync3(endpoint)) {
      if (!isPosixSocketPath(endpoint)) {
        throw new RelayError(
          "BROKER_INVALID_REQUEST",
          `Refusing to remove non-socket file at broker endpoint: ${endpoint}`
        );
      }
      unlinkSync(endpoint);
    }
    ensureAcpxHomeDir();
    if (process.platform !== "win32") {
      const prevUmask = process.umask(63);
      try {
        await listenServer(server, endpoint);
        chmodSync(endpoint, 384);
        boundInode = lstatSync(endpoint).ino;
      } finally {
        process.umask(prevUmask);
      }
    } else {
      await listenServer(server, endpoint);
    }
  });
  server.on("error", (err) => {
    try {
      process.stderr.write(`Relay broker server error: ${err.message}
`);
    } catch {
    }
  });
  process.on("SIGTERM", () => {
    void gracefulShutdown();
  });
  process.on("SIGINT", () => {
    void gracefulShutdown();
  });
  await new Promise(() => {
  });
}
function readLogTailSince(logPath, offset) {
  try {
    const st = statSync2(logPath);
    const start = Math.max(0, Math.min(offset, st.size));
    const byteLen = Math.min(st.size - start, 8 * 1024);
    if (byteLen <= 0) return "";
    const buf = Buffer.allocUnsafe(byteLen);
    const fd = openSync2(logPath, "r");
    try {
      const read = readSync2(fd, buf, 0, byteLen, start);
      return buf.subarray(0, read).toString("utf8").trim();
    } finally {
      closeSync2(fd);
    }
  } catch {
    return "";
  }
}
function parseChildStartupError(logTail) {
  if (!logTail) return null;
  const candidates = [logTail];
  const lastJsonStart = logTail.lastIndexOf("\n{");
  if (lastJsonStart !== -1) {
    candidates.push(logTail.slice(lastJsonStart + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && parsed.ok === false && typeof parsed.error === "string") {
        return {
          errorCode: typeof parsed.errorCode === "string" ? parsed.errorCode : void 0,
          error: parsed.error
        };
      }
    } catch {
    }
  }
  return null;
}
async function startBrokerDetached() {
  assertCleanHostEnvironment();
  const scriptPath = getRelayScriptPath();
  const endpoint = getBrokerEndpoint();
  if (process.platform !== "win32" && Buffer.byteLength(endpoint, "utf8") >= POSIX_SUN_PATH_LIMIT) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Unix socket path "${endpoint}" exceeds ${POSIX_SUN_PATH_LIMIT - 1} bytes (OS sun_path limit).`
    );
  }
  if (process.platform !== "win32" && existsSync3(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Refusing to use non-socket file at broker endpoint: ${endpoint}`
    );
  }
  const existing = await pingBroker(1e3);
  if (existing) {
    if (existing.protocolVersion !== BROKER_PROTOCOL_VERSION) {
      throw new RelayError(
        "BROKER_PROTOCOL_MISMATCH",
        `Relay broker is already running with incompatible protocol v${existing.protocolVersion} (expected v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
      );
    }
    return {
      ok: true,
      action: "already_running",
      ...existing
    };
  }
  ensureAcpxHomeDir();
  const logPath = getBrokerLogPath();
  let logOffset = 0;
  try {
    const st = statSync2(logPath);
    if (st.size > BROKER_LOG_MAX_BYTES) {
      truncateSync(logPath, 0);
      logOffset = 0;
    } else {
      logOffset = st.size;
    }
  } catch {
    logOffset = 0;
  }
  const spawnState = {
    exited: false,
    exitCode: null,
    error: null
  };
  const logFd = openSync2(logPath, "a", 384);
  let child;
  try {
    child = spawn(process.execPath, [...process.execArgv, scriptPath, "broker", "run"], {
      detached: true,
      cwd: homedir3(),
      env: process.env,
      // Capture both stdout (where main().catch prints JSON errors) and stderr into broker log.
      stdio: ["ignore", logFd, logFd],
      windowsHide: true
    });
  } finally {
    closeSync2(logFd);
  }
  child.once("error", (err) => {
    spawnState.error = err;
  });
  child.once("exit", (code) => {
    spawnState.exited = true;
    spawnState.exitCode = code;
  });
  const deadline = Date.now() + BROKER_START_WAIT_MS;
  while (Date.now() < deadline) {
    if (spawnState.error) {
      throw new RelayError("BROKER_UNAVAILABLE", `Failed to spawn relay broker: ${spawnState.error.message}`);
    }
    const live = await pingBroker(500).catch((err) => {
      if (spawnState.exited) throw err;
      return null;
    });
    if (live) {
      child.unref();
      if (live.protocolVersion !== BROKER_PROTOCOL_VERSION) {
        throw new RelayError(
          "BROKER_PROTOCOL_MISMATCH",
          `Relay broker protocol mismatch (broker v${live.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually: ${formatBrokerRestartHint(scriptPath)}.`
        );
      }
      return {
        ok: true,
        action: spawnState.exited ? "already_running" : "started",
        ...live
      };
    }
    if (spawnState.exited) {
      const winner = await pingBroker(500);
      if (winner) {
        if (winner.protocolVersion !== BROKER_PROTOCOL_VERSION) {
          throw new RelayError(
            "BROKER_PROTOCOL_MISMATCH",
            `Relay broker is already running with incompatible protocol v${winner.protocolVersion} (expected v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`
          );
        }
        return {
          ok: true,
          action: "already_running",
          ...winner
        };
      }
      const detail = readLogTailSince(logPath, logOffset);
      const parsed = parseChildStartupError(detail);
      if (parsed?.error) {
        throw new RelayError(parsed.errorCode ?? "BROKER_UNAVAILABLE", parsed.error);
      }
      throw new RelayError(
        "BROKER_UNAVAILABLE",
        `Relay broker exited during startup (code=${spawnState.exitCode ?? "unknown"})${detail ? `: ${detail}` : "."}`
      );
    }
    await sleepMs(50);
  }
  throw new RelayError(
    "BROKER_TIMEOUT",
    `Timed out waiting for relay broker to start within ${BROKER_START_WAIT_MS}ms.`
  );
}
async function getBrokerStatus() {
  const endpoint = getBrokerEndpoint();
  if (process.platform !== "win32" && existsSync3(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Non-socket file exists at broker endpoint: ${endpoint}`
    );
  }
  const live = await pingBroker(BROKER_CONTROL_TIMEOUT_MS);
  if (live) {
    return {
      ok: true,
      running: true,
      ...live,
      protocolCompatible: live.protocolVersion === BROKER_PROTOCOL_VERSION
    };
  }
  return {
    ok: true,
    running: false,
    endpoint,
    staleSocket: process.platform !== "win32" && existsSync3(endpoint) && isPosixSocketPath(endpoint)
  };
}
async function stopBroker() {
  const endpoint = getBrokerEndpoint();
  if (process.platform !== "win32" && existsSync3(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Refusing to remove non-socket file at broker endpoint: ${endpoint}`
    );
  }
  const res = await sendBrokerRequest(
    { protocolVersion: BROKER_PROTOCOL_VERSION, op: "shutdown" },
    BROKER_CONTROL_TIMEOUT_MS,
    { allowFallbackConnectError: true }
  );
  if (res.unavailable) {
    let stillLive = null;
    await withBrokerLock(async () => {
      stillLive = await pingBroker(500);
      if (!stillLive && process.platform !== "win32" && existsSync3(endpoint) && isPosixSocketPath(endpoint)) {
        unlinkSync(endpoint);
      }
    });
    if (!stillLive) {
      return {
        ok: true,
        action: "already_stopped",
        endpoint
      };
    }
    const retry = await sendBrokerRequest(
      { protocolVersion: BROKER_PROTOCOL_VERSION, op: "shutdown" },
      BROKER_CONTROL_TIMEOUT_MS,
      { allowFallbackConnectError: false }
    );
    if (retry.unavailable || !retry.response.ok) {
      throw new RelayError("BROKER_UNAVAILABLE", "Failed to stop concurrent relay broker.");
    }
    const retryPid = typeof retry.response.pid === "number" ? retry.response.pid : null;
    await waitForBrokerExit(retryPid);
    return {
      ok: true,
      action: "stopped",
      ...retryPid !== null ? { pid: retryPid } : {},
      endpoint
    };
  }
  if (!res.response.ok) {
    throw new RelayError(res.response.errorCode, res.response.error);
  }
  const pid = typeof res.response.pid === "number" ? res.response.pid : null;
  await waitForBrokerExit(pid);
  return {
    ok: true,
    action: "stopped",
    ...pid !== null ? { pid } : {},
    endpoint
  };
}
async function waitForBrokerExit(pid) {
  const deadline = Date.now() + BROKER_STOP_WAIT_MS;
  while (Date.now() < deadline) {
    let endpointAlive = false;
    try {
      const live = await pingBroker(300);
      endpointAlive = live !== null;
    } catch {
      endpointAlive = true;
    }
    const pidGone = pid === null || !isPidAlive(pid);
    if (!endpointAlive && pidGone) {
      return;
    }
    await sleepMs(50);
  }
  throw new RelayError(
    "BROKER_TIMEOUT",
    `Relay broker${pid !== null ? ` (pid=${pid})` : ""} did not exit within ${BROKER_STOP_WAIT_MS}ms.`
  );
}

// packages/cli/src/relay/trails.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import { existsSync as existsSync5, readdirSync, readFileSync as readFileSync5 } from "node:fs";
import { join as join6 } from "node:path";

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
import { existsSync as existsSync4, readFileSync as readFileSync4 } from "node:fs";
import { join as join4 } from "node:path";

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
  const absPath = join4(docDir, MULTICA_CONFIG_FILENAME);
  if (!existsSync4(absPath)) return { exists: false };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync4(absPath, "utf8"));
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
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync as rmSync3, writeFileSync as writeFileSync3 } from "node:fs";
import { tmpdir } from "node:os";
import { join as join5 } from "node:path";
var DEFAULT_TIMEOUT_MS = 15e3;
var MAX_BUFFER_BYTES = 8 * 1024 * 1024;
var VALID_MULTICA_PRIORITIES = /* @__PURE__ */ new Set(["urgent", "high", "medium", "low", "none"]);
function isMulticaPriority(value) {
  return typeof value === "string" && VALID_MULTICA_PRIORITIES.has(value);
}
var MulticaCliError = class extends Error {
  notInstalled;
  notFound;
  descriptionEditFailure;
  constructor(info) {
    super(info.message);
    this.name = "MulticaCliError";
    this.notInstalled = info.notInstalled;
    this.notFound = info.notFound;
    this.descriptionEditFailure = info.descriptionEditFailure;
  }
};
function findBalancedJsonObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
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
function isLineTailOnlySpaces(text, pos) {
  for (let i = pos; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === " " || ch === "	") continue;
    if (ch === "\n") return true;
    if (ch === "\r") return i + 1 >= text.length || text[i + 1] === "\n";
    return false;
  }
  return true;
}
function parseMulticaDescriptionEditFailure(detail) {
  if (!detail || !detail.includes("issue_description_edit_failed")) {
    return null;
  }
  for (let i = 0; i < detail.length; i += 1) {
    if (detail[i] !== "{") continue;
    const prev = i > 0 ? detail[i - 1] : "";
    if (i > 0 && prev !== "(" && prev !== ":" && !/\s/.test(prev)) {
      continue;
    }
    let probe = i + 1;
    while (probe < detail.length && /\s/.test(detail[probe])) probe += 1;
    if (probe >= detail.length || detail[probe] !== '"' && detail[probe] !== "}") {
      continue;
    }
    const end = findBalancedJsonObjectEnd(detail, i);
    if (end === -1) continue;
    const afterClose = prev === "(" ? detail[end + 1] === ")" ? end + 2 : -1 : end + 1;
    if (afterClose === -1 || !isLineTailOnlySpaces(detail, afterClose)) {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(detail.slice(i, end + 1));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const obj = parsed;
    if (obj.code !== "issue_description_edit_failed" || typeof obj.content !== "string") {
      continue;
    }
    const actualRevision = typeof obj.actual_revision === "number" && Number.isSafeInteger(obj.actual_revision) && obj.actual_revision >= 0 ? obj.actual_revision : null;
    const failureObj = obj.failure && typeof obj.failure === "object" && !Array.isArray(obj.failure) ? obj.failure : null;
    const reason = typeof failureObj?.reason === "string" ? failureObj.reason : null;
    return {
      code: "issue_description_edit_failed",
      content: obj.content,
      actualRevision,
      reason
    };
  }
  return null;
}
function withTempDir(fn) {
  const dir = mkdtempSync(join5(tmpdir(), "spectrail-multica-"));
  try {
    return fn(dir);
  } finally {
    try {
      rmSync3(dir, { recursive: true, force: true });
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
  const descriptionEditFailure = parseMulticaDescriptionEditFailure(detail) ?? void 0;
  const lower = detail.toLowerCase();
  const notFound = !descriptionEditFailure && (lower.includes("404") || lower.includes("not found") || lower.includes("issue not found"));
  return new MulticaCliError({
    notInstalled: false,
    notFound,
    message: detail,
    descriptionEditFailure
  });
}
function runMulticaJson(config, args, cwd) {
  const fullArgs = [...buildGlobalFlags(config), ...args];
  let stdout;
  try {
    stdout = execFileSync("multica", fullArgs, {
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
    const descFile = join5(dir, "description.md");
    writeFileSync3(descFile, description, "utf8");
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
    if (attachmentPaths.length === 0 && typeof options.baseRevision === "number" && Number.isSafeInteger(options.baseRevision) && options.baseRevision >= 0) {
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
    stdout = execFileSync2("multica", args, {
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
  const activeJson = join6(docDir, plural, id, jsonName);
  if (existsSync5(activeJson)) {
    candidatePaths.push(activeJson);
  } else {
    const archiveDir = join6(docDir, "archive", plural);
    if (existsSync5(archiveDir)) {
      const archivePattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${escapeRegExp(id)}$`);
      const matches = readdirSync(archiveDir, { withFileTypes: true }).filter((d) => d.isDirectory() && archivePattern.test(d.name)).map((d) => d.name).sort((a, b) => b.localeCompare(a));
      for (const dirName of matches) {
        const archivedJson = join6(archiveDir, dirName, jsonName);
        if (existsSync5(archivedJson)) candidatePaths.push(archivedJson);
      }
    }
  }
  for (const jsonPath of candidatePaths) {
    try {
      const state = JSON.parse(readFileSync5(jsonPath, "utf8"));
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
  const docDir = join6(cwd, ".spectrail", "docs");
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
  const docDir = join6(params.cwd, ".spectrail", "docs");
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
import { execFileSync as execFileSync3 } from "node:child_process";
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
    const rawGet = execFileSync3(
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
    execFileSync3(cliBin, updateArgs, {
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
  let subcommand;
  let startIdx = 1;
  if (command === "broker" && argv[1] && !argv[1].startsWith("--")) {
    subcommand = argv[1];
    startIdx = 2;
  }
  const flags = {};
  for (let i = startIdx; i < argv.length; i++) {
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
  return { command, subcommand, flags };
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
      "  broker      <start|run|status|stop>   Manage the optional clean-host acpx broker (~/.acpx/relay-broker.sock)",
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
      ...params.acpxTransport ? { acpxTransport: params.acpxTransport } : {},
      ...params.turnResult.stopReason ? { stopReason: params.turnResult.stopReason } : {},
      ...params.turnResult.error ? { error: params.turnResult.error } : {},
      ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
      binding: clearedBinding
    };
  }
  const { reply, emptyReply, show } = await readCompletedTurnReply(
    () => showAcpxSession(params.cwd, params.agent, params.sessionKey),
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
    ...params.acpxTransport ? { acpxTransport: params.acpxTransport } : {},
    stopReason: params.turnResult.stopReason ?? "end_turn",
    reply,
    ...emptyReply ? { emptyReply: true } : {},
    ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
    binding: finalBinding
  };
}
async function handleNonAliveStatus(params) {
  const recheck = scanJournalFull(params.eventLogPath, params.requestId);
  if (recheck.turnResult) {
    return await resolveTerminalTurn({
      cwd: params.cwd,
      agent: params.agent,
      sessionKey: params.sessionKey,
      requestId: params.requestId,
      eventLogPath: params.eventLogPath,
      turnResult: recheck.turnResult,
      binding: params.binding,
      supersededRequestId: params.supersededRequestId,
      acpxTransport: params.acpxTransport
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
    ...params.acpxTransport ? { acpxTransport: params.acpxTransport } : {},
    error: `acpx session is not alive (status="${params.status.status}"${params.status.summary ? `: ${params.status.summary}` : ""}).`,
    status: params.status,
    ...params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {},
    binding: cleared
  };
}
async function cmdContext(flags) {
  const cwd = resolve4(requireStringFlag(flags, "cwd"));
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
    supersededRequestId,
    acpxTransport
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
        supersededRequestId,
        acpxTransport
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
              supersededRequestId,
              acpxTransport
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
              ...acpxTransport ? { acpxTransport } : {},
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
      lastStatus = await getAcpxStatus(cwd, agent, sessionKey);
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
          supersededRequestId,
          acpxTransport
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
      supersededRequestId,
      acpxTransport
    });
  }
  const status = await getAcpxStatus(cwd, agent, sessionKey);
  if (status.status !== "alive") {
    return await handleNonAliveStatus({
      eventLogPath,
      requestId,
      status,
      binding,
      cwd,
      agent,
      sessionKey,
      supersededRequestId,
      acpxTransport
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
    ...acpxTransport ? { acpxTransport } : {},
    elapsedMs: Date.now() - startedAt,
    status,
    ...supersededRequestId ? { supersededRequestId } : {},
    binding
  };
}
async function cmdSend(flags) {
  const cwd = resolve4(requireStringFlag(flags, "cwd"));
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
  const absPromptFile = resolve4(rawFile);
  if (!existsSync6(absPromptFile)) {
    throw new Error(`Prompt file not found: ${absPromptFile}`);
  }
  const existing = readBinding(sessionKey);
  if (existing) {
    assertBindingLock(existing, { agent, cwd });
  }
  const ensured = await ensureAcpxSession(cwd, agent, sessionKey);
  let eventLogPath = existing && existing.acpxRecordId === ensured.acpxRecordId ? existing.eventLogPath : null;
  let acpxSessionId = ensured.acpxSessionId ?? existing?.acpxSessionId ?? null;
  if (!eventLogPath) {
    try {
      const shown = await showAcpxSession(cwd, agent, sessionKey);
      eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(ensured.acpxRecordId);
      acpxSessionId = shown.acpSessionId ?? shown.acpxSessionId ?? acpxSessionId;
    } catch (err) {
      if (err instanceof RelayError && err.code.startsWith("BROKER_")) {
        throw err;
      }
      eventLogPath = defaultEventLogPath(ensured.acpxRecordId);
    }
  }
  const supersededRequestId = existing?.pendingRequestId ?? null;
  let cursor = createJournalCursor(eventLogPath, true);
  const queued = await queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile);
  const acpxTransport = queued.transport;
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
    supersededRequestId,
    acpxTransport
  });
  printJson(withSessionMeta(payload, sessionKey, taskContext));
}
async function cmdPoll(flags) {
  const cwd = resolve4(requireStringFlag(flags, "cwd"));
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
    const shown = await showAcpxSession(cwd, binding.agent, sessionKey);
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
  const status = await getAcpxStatus(cwd, binding.agent, sessionKey);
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
  const cwd = resolve4(requireStringFlag(flags, "cwd"));
  const issueFlag = optionalStringFlag(flags, "issue");
  const issueId = issueFlag ?? deriveIssueIdFromTaskContext().issueId;
  const trailRef = requireStringFlag(flags, "trail");
  const res = linkTrailToConversationIssue({ cwd, issueId, trailRef });
  printJson(res);
  if (res.ok === false) process.exit(1);
}
async function cmdBroker(subcommand) {
  switch (subcommand) {
    case "start":
      printJson(await startBrokerDetached());
      break;
    case "run":
      await runBrokerServer();
      break;
    case "status":
      printJson(await getBrokerStatus());
      break;
    case "stop":
      printJson(await stopBroker());
      break;
    default:
      throw new RelayError(
        "BROKER_INVALID_REQUEST",
        `Unknown broker subcommand "${String(subcommand ?? "")}". Expected one of: start, run, status, stop.`
      );
  }
}
async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return;
  }
  const { command, subcommand, flags } = parseCliArgs(argv);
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
    case "broker":
      await cmdBroker(subcommand);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}
main().catch((err) => {
  const payload = {
    ok: false,
    ...err instanceof RelayError ? { errorCode: err.code } : {},
    error: err instanceof Error ? err.message : String(err)
  };
  printJson(payload);
  process.exit(1);
});
