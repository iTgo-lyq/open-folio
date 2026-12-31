import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const RELAY_BIN = join(REPO_ROOT, ".agents/skills/spec-trail/scripts/relay.mjs");
const CLI_BIN = join(REPO_ROOT, ".agents/skills/spec-trail/cli.mjs");

const tempDirs = [];
const brokerCleanups = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function stripHostMulticaMarkers(baseEnv) {
  const next = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (upper.startsWith("MULTICA_TASK_")) continue;
    if (upper === "MULTICA_AGENT_ID" || upper === "MULTICA_DAEMON_PORT" || upper === "MULTICA_DSH_SESSION_ROOT" || upper === "DSH_SESSION_ROOT") continue;
    if (upper === "DSH_PROFILE" && v.trim().toLowerCase() === "multica") continue;
    if (upper === "MULTICA_TOKEN" && v.trim().startsWith("mat_")) continue;
    if ((upper === "TMPDIR" || upper === "TMP" || upper === "TEMP") && /(?:^|[\\/])multica-task-/.test(v)) continue;
    next[k] = v;
  }
  return next;
}

afterEach(async () => {
  while (brokerCleanups.length > 0) {
    const cleanup = brokerCleanups.pop();
    try {
      await cleanup();
    } catch {
      // ignore cleanup failures
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function writeExecutable(filePath, content) {
  writeFileSync(filePath, content, { encoding: "utf8", mode: 0o755 });
  chmodSync(filePath, 0o755);
}

/**
 * Create system-level fake `acpx` and `multica` binaries placed first on PATH.
 * All state lives in JSON files inside `fakeStateDir` so business code has zero mock hooks.
 */
function createFakeEnv(options = {}) {
  const root = makeTempDir(options.prefix ?? "sr-");
  const homeDir = options.homeDir ?? join(root, "home");
  const binDir = join(root, "bin");
  const stateDir = join(root, "state");
  const repoDir = join(root, "repo");
  const relayCwd = join(root, "relay-workdir");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(join(repoDir, ".spectrail/docs"), { recursive: true });
  mkdirSync(relayCwd, { recursive: true });

  const fakeAcpxScript = `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const stateDir = process.env.FAKE_STATE_DIR;
const homeDir = process.env.HOME;
const args = process.argv.slice(2);

function readJson(p, fallback) {
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : fallback;
}
function writeJson(p, data) {
  writeFileSync(p, JSON.stringify(data, null, 2));
}

// Parse global flags before agent name
let cwd = process.cwd();
let i = 0;
while (i < args.length && args[i].startsWith("--")) {
  const flag = args[i];
  if (flag === "--cwd") { cwd = args[i + 1]; i += 2; continue; }
  if (flag === "--format" || flag === "--ttl") { i += 2; continue; }
  if (flag === "--approve-all") { i += 1; continue; }
  i += 1;
}
const agent = args[i++];
const rest = args.slice(i);

const dbPath = join(stateDir, "acpx-db.json");
const db = readJson(dbPath, { sessions: {}, calls: [] });
const cfg = readJson(join(stateDir, "acpx-config.json"), {});
const sessionArgIdx = rest.indexOf("-s") !== -1 ? rest.indexOf("-s") : rest.indexOf("--name");
const sessionTag = sessionArgIdx !== -1 ? rest[sessionArgIdx + 1] : rest[2];
const pidFile = cfg.pidFileBySession && sessionTag ? cfg.pidFileBySession[sessionTag] : null;
if (pidFile) {
  writeFileSync(pidFile, String(process.pid));
}
const delayMs = cfg.delayBySession && sessionTag ? Number(cfg.delayBySession[sessionTag] || 0) : 0;
if (delayMs > 0) {
  await new Promise((r) => setTimeout(r, delayMs));
}
const callRecord = {
  agent,
  cwd,
  processCwd: process.cwd(),
  rest,
  flags: args.slice(0, i - 1),
  env: { ...process.env },
};
db.calls.push(callRecord);
appendFileSync(join(stateDir, "acpx-calls.ndjson"), JSON.stringify({
  ts: Date.now(),
  pid: process.pid,
  agent,
  cwd,
  processCwd: process.cwd(),
  rest,
}) + "\\n");

function sessionKeyOf(name) {
  return agent + "::" + cwd + "::" + name;
}

if (rest[0] === "sessions" && rest[1] === "ensure") {
  const nameIdx = rest.indexOf("--name");
  const name = rest[nameIdx + 1];
  const sk = sessionKeyOf(name);
  if (!db.sessions[sk]) {
    const recordId = "rec-" + Object.keys(db.sessions).length + "-" + name.replace(/[^a-zA-Z0-9_-]/g, "_");
    const sessDir = join(homeDir, ".acpx", "sessions");
    mkdirSync(sessDir, { recursive: true });
    const logPath = join(sessDir, recordId + ".stream.ndjson");
    writeFileSync(logPath, "");
    db.sessions[sk] = {
      acpxRecordId: recordId,
      acpSessionId: "acp-" + recordId,
      name,
      agent,
      cwd,
      eventLog: { active_path: logPath, segment_count: 5 },
      messages: [],
      turnCount: 0,
    };
  }
  writeJson(dbPath, db);
  const s = db.sessions[sk];
  console.log(JSON.stringify({
    acpxRecordId: s.acpxRecordId,
    acpxSessionId: s.acpSessionId,
    name: s.name,
  }));
  process.exit(0);
}

if (rest[0] === "sessions" && rest[1] === "show") {
  const name = rest[2];
  const s = db.sessions[sessionKeyOf(name)];
  if (!s) {
    console.error("session not found");
    process.exit(1);
  }
  if (cfg.failShowOnce && !db.failedShowOnceDone) {
    db.failedShowOnceDone = true;
    writeJson(dbPath, db);
    console.error("transient show error");
    process.exit(1);
  }
  writeJson(dbPath, db);
  console.log(JSON.stringify({
    acpxRecordId: s.acpxRecordId,
    acpSessionId: s.acpSessionId,
    eventLog: s.eventLog,
    messages: s.messages,
  }));
  process.exit(0);
}

if (rest[0] === "status") {
  const sIdx = rest.indexOf("-s");
  const name = rest[sIdx + 1];
  const s = db.sessions[sessionKeyOf(name)];
  writeJson(dbPath, db);
  const statusVal = (cfg.statusBySession && cfg.statusBySession[name]) || cfg.defaultStatus || "alive";
  console.log(JSON.stringify({
    action: "status_snapshot",
    status: statusVal,
    summary: "fake status " + statusVal,
    acpxRecordId: s ? s.acpxRecordId : null,
    acpxSessionId: s ? s.acpSessionId : null,
    pid: statusVal === "alive" ? 12345 : null,
  }));
  process.exit(0);
}

// prompt --no-wait -f <file>
if (rest.includes("--no-wait")) {
  const sIdx = rest.indexOf("-s");
  const name = rest[sIdx + 1];
  const fIdx = rest.indexOf("-f");
  const filePath = rest[fIdx + 1];
  // Mimic real acpx: relative paths are resolved against --cwd (business repo)!
  const resolvedPromptPath = filePath.startsWith("/") ? filePath : join(cwd, filePath);
  if (!existsSync(resolvedPromptPath)) {
    console.error("Prompt file not found: " + resolvedPromptPath);
    process.exit(1);
  }
  const promptText = readFileSync(resolvedPromptPath, "utf8").trim();
  const s = db.sessions[sessionKeyOf(name)];
  s.turnCount += 1;
  const reqId = "req-" + s.turnCount + "-" + name;

  const mode = (cfg.turnModes && cfg.turnModes[name]) || cfg.defaultTurnMode || "complete";
  const logPath = s.eventLog.active_path;

  appendFileSync(logPath, JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_started", request_id: reqId }) + "\\n");

  if (mode === "complete") {
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    s.messages.push({
      Agent: {
        content: [
          { ToolUse: { id: "tool-1", name: "read_file" } },
          { Thinking: { text: "Internal secret reasoning that must never leak" } },
          { Text: "[" + agent + " turn " + s.turnCount + "] " + promptText },
        ],
      },
    });
    appendFileSync(logPath, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "completed", stopReason: "end_turn" },
    }) + "\\n");
  } else if (mode === "steer") {
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    s.messages.push({
      Agent: {
        content: [
          { Thinking: { text: "Before steer thought" } },
          { Text: "Part 1 before steer" },
        ],
      },
    });
    s.messages.push({ User: { id: "steer-msg-1", content: [{ Text: "steer adjust" }] } });
    s.messages.push({
      Agent: {
        content: [
          { Thinking: { text: "After steer thought" } },
          { Text: "Part 2 after steer" },
        ],
      },
    });
    appendFileSync(logPath, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "completed", stopReason: "end_turn" },
    }) + "\\n");
  } else if (mode === "mid-tool-running") {
    // Emit partial Text + ToolUse into messages WITHOUT writing turn_result yet!
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    s.messages.push({
      Agent: {
        content: [
          { Thinking: { text: "Working on tool" } },
          { Text: "Partial interim message" },
          { ToolUse: { id: "tool-slow", name: "run_command" } },
        ],
      },
    });
  } else if (mode === "rotated") {
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    s.messages.push({
      Agent: {
        content: [{ Text: "Recovered from rotated segment" }],
      },
    });
    const rotated = logPath.replace(/\\.stream\\.ndjson$/, ".stream.1.ndjson");
    writeFileSync(rotated, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "completed", stopReason: "end_turn" },
    }) + "\\n");
    writeFileSync(logPath, "");
  } else if (mode === "failed") {
    appendFileSync(logPath, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "failed", error: { message: "provider timeout" } },
    }) + "\\n");
  } else if (mode === "cancelled") {
    appendFileSync(logPath, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "cancelled", stopReason: "cancelled" },
    }) + "\\n");
  } else if (mode === "long-journal") {
    const longText = "L".repeat(10500);
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    // Simulate acpx 0.27.1 8000-char truncation in sessions show
    s.messages.push({
      Agent: {
        content: [{ Text: longText.slice(0, 8000) + "..." }],
      },
    });
    appendFileSync(logPath, JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: s.acpSessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thinking" } } },
    }) + "\\n");
    appendFileSync(logPath, JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: s.acpSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: longText.slice(0, 5000) } } },
    }) + "\\n");
    appendFileSync(logPath, JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: s.acpSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: longText.slice(5000) } } },
    }) + "\\n");
    appendFileSync(logPath, JSON.stringify({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "completed", stopReason: "end_turn" },
    }) + "\\n");
  } else if (mode === "rotated-steer-and-queued") {
    // turn_started(reqId) rolled into .stream.1.ndjson; active log has turn_result(reqId) + turn_started(req-next)
    const nextReqId = "req-queued-next";
    s.messages.push({ User: { id: reqId, content: [{ Text: promptText }] } });
    s.messages.push({ Agent: { content: [{ Text: "Pre-steer answer" }] } });
    s.messages.push({ User: { id: "steer-mid-1", content: [{ Text: "mid steer" }] } });
    s.messages.push({ Agent: { content: [{ Text: "Post-steer answer" }] } });
    s.messages.push({ User: { id: nextReqId, content: [{ Text: "Next queued prompt" }] } });
    s.messages.push({ Agent: { content: [{ Text: "MUST NOT BLEED INTO REQ 1" }] } });
    const rotated = logPath.replace(/\\.stream\\.ndjson$/, ".stream.1.ndjson");
    writeFileSync(rotated, JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_started", request_id: reqId }) + "\\n");
    writeFileSync(
      logPath,
      JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_result", request_id: reqId, result: { status: "completed", stopReason: "end_turn" } }) + "\\n" +
      JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_started", request_id: nextReqId }) + "\\n",
    );
  } else if (mode === "running") {
    // Only turn_started written; still running.
  }

  writeJson(dbPath, db);
  console.log(JSON.stringify({
    action: "prompt_queued",
    acpxRecordId: s.acpxRecordId,
    requestId: reqId,
  }));
  process.exit(0);
}

console.error("Unhandled fake acpx args: " + JSON.stringify(args));
process.exit(1);
`;

  const fakeMulticaScript = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const stateDir = process.env.FAKE_STATE_DIR;
const args = process.argv.slice(2);
const dbPath = join(stateDir, "multica-db.json");
const db = existsSync(dbPath) ? JSON.parse(readFileSync(dbPath, "utf8")) : { issues: {}, calls: [] };

let serverUrl = null;
let workspaceId = null;
let profile = null;
let i = 0;
while (i < args.length && args[i].startsWith("--")) {
  if (args[i] === "--server-url") { serverUrl = args[i + 1]; i += 2; continue; }
  if (args[i] === "--workspace-id") { workspaceId = args[i + 1]; i += 2; continue; }
  if (args[i] === "--profile") { profile = args[i + 1]; i += 2; continue; }
  i += 1;
}
const rest = args.slice(i);
db.calls.push({
  serverUrl,
  workspaceId,
  profile,
  rest,
  multicaToken: process.env.MULTICA_TOKEN ?? null,
  multicaTaskId: process.env.MULTICA_TASK_ID ?? null,
});

function findIssue(key) {
  return Object.values(db.issues).find((it) => it.id === key || it.identifier === key);
}

if (rest[0] === "issue" && rest[1] === "list") {
  const projIdx = rest.indexOf("--project");
  const propIdx = rest.indexOf("--property");
  const projectId = projIdx !== -1 ? rest[projIdx + 1] : null;
  const propFilter = propIdx !== -1 ? rest[propIdx + 1] : null;
  const [propName, propVal] = propFilter ? propFilter.split("=") : [null, null];
  const matches = Object.values(db.issues).filter((it) => {
    if (workspaceId && it.workspace_id !== workspaceId) return false;
    if (projectId && it.project_id !== projectId) return false;
    if (propName && propVal) {
      const rows = it.resolved_properties || [];
      return rows.some((r) => (r.name === propName || r.property_id === propName) && (r.value === propVal || r.display === propVal));
    }
    return true;
  });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ issues: matches }));
  process.exit(0);
}

if (rest[0] === "issue" && rest[1] === "get") {
  const key = rest[2];
  const resolveProps = rest.includes("--resolve-properties");
  const issue = findIssue(key);
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  if (!issue || (workspaceId && issue.workspace_id !== workspaceId)) {
    console.error("issue not found");
    process.exit(5);
  }
  const out = {
    ...issue,
    properties: resolveProps ? (issue.resolved_properties || []) : (issue.raw_properties || {}),
  };
  console.log(JSON.stringify(out));
  process.exit(0);
}

if (rest[0] === "issue" && rest[1] === "update") {
  const key = rest[2];
  const issue = findIssue(key);
  if (!issue) {
    console.error("issue not found");
    process.exit(5);
  }
  const descIdx = rest.indexOf("--description-file");
  const baseIdx = rest.indexOf("--description-base-revision");
  if (rest.includes("--no-start")) {
    console.error("unexpected --no-start on description-only issue update");
    process.exit(1);
  }
  if (db.failUpdateConflict) {
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    console.error("conflict: description_revision mismatch");
    process.exit(1);
  }
  if (baseIdx !== -1 && Number(rest[baseIdx + 1]) !== issue.description_revision) {
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    console.error("conflict: stale base revision");
    process.exit(1);
  }
  const newDesc = readFileSync(rest[descIdx + 1], "utf8");
  issue.description = newDesc;
  issue.description_revision = (issue.description_revision || 0) + 1;
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify(issue));
  process.exit(0);
}

if (rest[0] === "issue" && rest[1] === "wakeup" && rest[2] === "get") {
  const issKey = rest[3];
  const wkId = rest[4];
  const wakeups = db.wakeups || {};
  const wk = wakeups[issKey + "::" + wkId];
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  if (!wk) {
    console.error("wakeup not found");
    process.exit(5);
  }
  console.log(JSON.stringify(wk));
  process.exit(0);
}

if (rest[0] === "issue" && rest[1] === "wakeup" && rest[2] === "update") {
  const issKey = rest[3];
  const wkId = rest[4];
  const wakeups = db.wakeups || (db.wakeups = {});
  const wk = wakeups[issKey + "::" + wkId];
  if (db.failWakeupUpdateOnce && !db.failedWakeupUpdateOnceDone) {
    db.failedWakeupUpdateOnceDone = true;
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    console.error("transient wakeup update error");
    process.exit(1);
  }
  if (!wk) {
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    console.error("wakeup not found");
    process.exit(5);
  }
  const flagVal = (name) => {
    const idx = rest.indexOf(name);
    return idx !== -1 ? rest[idx + 1] : null;
  };
  const every = flagVal("--every");
  const expiresAt = flagVal("--expires-at");
  const instruction = flagVal("--instruction");
  const parent = flagVal("--parent");
  const agentId = flagVal("--agent-id");
  const maxFires = flagVal("--max-fires");
  const onTimeout = flagVal("--on-timeout");
  if (every) {
    wk.every = every;
    wk.interval_seconds = every.endsWith("m") ? Number(every.slice(0, -1)) * 60 : wk.interval_seconds;
  }
  if (expiresAt) wk.expires_at = expiresAt;
  if (instruction) wk.instruction = instruction;
  if (parent) wk.parent_comment_id = parent;
  if (agentId) wk.agent_id = agentId;
  if (maxFires) wk.max_fires = Number(maxFires);
  if (onTimeout) wk.on_timeout = onTimeout;
  wk.revision = (wk.revision || 1) + 1;
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify(wk));
  process.exit(0);
}

console.error("Unhandled fake multica args: " + JSON.stringify(args));
process.exit(1);
`;

  writeExecutable(join(binDir, "acpx"), fakeAcpxScript);
  writeExecutable(join(binDir, "multica"), fakeMulticaScript);

  const baseCleanEnv = stripHostMulticaMarkers(process.env);
  const env = {
    ...baseCleanEnv,
    HOME: homeDir,
    USERPROFILE: homeDir,
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_STATE_DIR: stateDir,
    ...(options.extraEnv ?? {}),
  };

  function runRelay(relayArgs, runOptions = {}) {
    const runEnv = runOptions.env ?? env;
    try {
      const stdout = execFileSync(process.execPath, [RELAY_BIN, ...relayArgs], {
        cwd: runOptions.cwd ?? relayCwd,
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { exitCode: 0, json: JSON.parse(stdout), raw: stdout };
    } catch (err) {
      const stdout = err.stdout ? String(err.stdout) : "";
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        // ignore
      }
      return { exitCode: err.status ?? 1, json: parsed, raw: stdout, stderr: String(err.stderr ?? "") };
    }
  }

  function runRelayAsync(relayArgs, runOptions = {}) {
    const runEnv = runOptions.env ?? env;
    return new Promise((resolvePromise) => {
      execFile(
        process.execPath,
        [RELAY_BIN, ...relayArgs],
        {
          cwd: runOptions.cwd ?? relayCwd,
          env: runEnv,
          encoding: "utf8",
        },
        (err, stdout, stderr) => {
          const raw = String(stdout ?? "");
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // ignore
          }
          resolvePromise({
            exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
            json: parsed,
            raw,
            stderr: String(stderr ?? ""),
          });
        },
      );
    });
  }

  function registerBrokerCleanup(brokerEnv, fallbackPid = null) {
    brokerCleanups.push(async () => {
      const stopped = runRelay(["broker", "stop"], { cwd: root, env: brokerEnv });
      const pid = stopped.json?.pid ?? fallbackPid;
      if (typeof pid === "number" && pid > 0) {
        try {
          process.kill(pid, 0);
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    });
  }

  return { root, homeDir, binDir, stateDir, repoDir, relayCwd, env, runRelay, runRelayAsync, registerBrokerCleanup };
}

describe("SpecTrail Multica relay.mjs", () => {
  it("surfaces only the acpx error message and stops before submitting a prompt", () => {
    const fx = createFakeEnv();
    const message = 'Agents "first" and "second" use the same command with different environments';
    const rpc = JSON.stringify({ jsonrpc: "2.0", error: { message, data: "private-data" } });
    writeFileSync(join(fx.relayCwd, "prompt.md"), "private-prompt");
    for (const [stdout, stderr, code, expected] of [
      [rpc, "private-stderr", 1, message],
      ["startup noise\n" + rpc, "", 1, message],
      [rpc, "", 0, message],
      ["not json", "adapter unavailable\nprivate-stack", 1, "Adapter unavailable"],
      ["", rpc, 1, message],
      [JSON.stringify({ error: { message: "Authorization: Bearer private-token" } }), "", 1, "[unrecognized diagnostic omitted]"],
      ["", "api_key=private-key", 1, "[unrecognized diagnostic omitted]"],
      [JSON.stringify({ error: { message: 'ACP agent exited before initialize completed (exit=1, signal=null): {"auth":{"custom":"private-value"}}' } }), "", 1, "ACP agent exited before initialize completed"],
      ["", "Failed to spawn agent command: adapter --auth=private-value", 1, "Failed to spawn agent command"],
      [JSON.stringify({ error: { message: message + ": private-suffix" } }), "", 1, message],
      ["private-stdout", "", 27, "exit 27"],
      ["private-stdout", "", 0, "invalid JSON"],
      [JSON.stringify({ error: { message: "x".repeat(600) } }), "", 1, "[unrecognized diagnostic omitted]"],
    ]) {
      const calls = join(fx.stateDir, "calls");
      writeFileSync(calls, "");
      writeExecutable(join(fx.binDir, "acpx"), `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(calls)}, "called");
console.log(${JSON.stringify(stdout)});
console.error(${JSON.stringify(stderr)});
process.exitCode = ${code};`);
      const res = fx.runRelay([
        "send", "--cwd", fx.repoDir, "--agent", "first", "--key", "issue-1-first", "--file", "prompt.md",
      ]);
      assert.equal(res.exitCode, 1, res.raw);
      assert.equal(res.json.ok, false);
      assert.ok(res.json.error.startsWith("acpx sessions ensure"), res.raw);
      assert.ok(res.json.error.includes(expected), res.raw);
      assert.doesNotMatch(res.raw, /private-|prompt\.md/);
      assert.equal(readFileSync(calls, "utf8"), "called");
      assert.equal(existsSync(join(fx.homeDir, ".acpx", "multica-bindings", "issue-1-first.json")), false);
    }
  });

  it("defaults to a 30-minute idle TTL and lets acpx resolve explicit TTLs", () => {
    const fx = createFakeEnv();
    const projectConfig = join(fx.repoDir, ".acpxrc.json");
    const globalConfig = join(fx.homeDir, ".acpx", "config.json");
    const otherRepo = join(fx.root, "other-repo");
    mkdirSync(otherRepo);
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Check relay configuration");

    function promptFlags(cwd, key) {
      const result = fx.runRelay([
        "send", "--cwd", cwd, "--agent", "antigravity", "--key", key, "--file", "./prompt.md",
      ]);
      assert.equal(result.exitCode, 0, result.raw);
      const db = JSON.parse(readFileSync(join(fx.stateDir, "acpx-db.json"), "utf8"));
      const { flags } = db.calls.findLast((call) => call.rest.includes("--no-wait"));
      assert.ok(flags.includes("--approve-all"));
      return flags;
    }

    const defaultFlags = promptFlags(fx.repoDir, "chat-ttl-default");
    assert.equal(defaultFlags[defaultFlags.indexOf("--ttl") + 1], "1800");

    writeFileSync(projectConfig, JSON.stringify({ ttl: 0, defaultPermissions: "deny-all" }));
    assert.ok(!promptFlags(fx.repoDir, "chat-ttl-project-zero").includes("--ttl"));
    const otherFlags = promptFlags(otherRepo, "chat-ttl-other-project");
    assert.equal(otherFlags[otherFlags.indexOf("--ttl") + 1], "1800");

    writeFileSync(projectConfig, JSON.stringify({ ttl: null }));
    const nullFlags = promptFlags(fx.repoDir, "chat-ttl-project-null");
    assert.equal(nullFlags[nullFlags.indexOf("--ttl") + 1], "1800");

    writeFileSync(globalConfig, JSON.stringify({ ttl: 300 }));
    assert.ok(!promptFlags(fx.repoDir, "chat-ttl-global").includes("--ttl"));
  });

  it("handles >= 5 turns, strips Thinking/ToolUse, resolves relative --file against relay CWD, and locks engine/cwd", () => {
    const fx = createFakeEnv();

    for (let turn = 1; turn <= 5; turn++) {
      // Relative ./prompt.md lives in relayCwd, NOT repoDir!
      writeFileSync(join(fx.relayCwd, "prompt.md"), `Message ${turn}`);
      const res = fx.runRelay([
        "send",
        "--cwd",
        fx.repoDir,
        "--agent",
        "antigravity",
        "--key",
        "issue-100-neon",
        "--file",
        "./prompt.md",
        "--wait",
        "5",
        "--interval-ms",
        "50",
      ]);
      assert.equal(res.exitCode, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.state, "completed");
      assert.equal(res.json.reply, `[antigravity turn ${turn}] Message ${turn}`);
      assert.ok(!res.json.reply.includes("Internal secret reasoning"));
      assert.ok(!res.json.reply.includes("ToolUse"));
      assert.equal(res.json.binding.pendingRequestId, null);
    }

    // Attempting to switch engine on the same session key must fail explicitly.
    writeFileSync(join(fx.relayCwd, "prompt.md"), "try switch");
    const switchRes = fx.runRelay([
      "send",
      "--cwd",
      fx.repoDir,
      "--agent",
      "codex",
      "--key",
      "issue-100-neon",
      "--file",
      "./prompt.md",
      "--wait",
      "1",
    ]);
    assert.notEqual(switchRes.exitCode, 0);
    assert.equal(switchRes.json.ok, false);
    assert.match(switchRes.json.error, /locked to agent "antigravity"/);

    // Path traversal key must be rejected.
    const badKeyRes = fx.runRelay(["context", "--cwd", fx.repoDir, "--key", "../escape"]);
    assert.notEqual(badKeyRes.exitCode, 0);
    assert.equal(badKeyRes.json.ok, false);
  });

  it("isolates multiple relays on the same Issue via 2D session keys and supports set-wakeup", () => {
    const fx = createFakeEnv();
    writeFileSync(join(fx.relayCwd, "prompt-a.md"), "Hello Neon");
    writeFileSync(join(fx.relayCwd, "prompt-b.md"), "Hello Codex");

    const r1 = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-abc-neon",
      "--file", "./prompt-a.md", "--wait", "5", "--interval-ms", "50",
    ]);
    const r2 = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-abc-codex",
      "--file", "./prompt-b.md", "--wait", "5", "--interval-ms", "50",
    ]);
    assert.equal(r1.json.reply, "[antigravity turn 1] Hello Neon");
    assert.equal(r2.json.reply, "[codex turn 1] Hello Codex");
    assert.notEqual(r1.json.binding.acpxRecordId, r2.json.binding.acpxRecordId);

    // Independent wakeupId updates.
    const w1 = fx.runRelay(["set-wakeup", "--key", "issue-abc-neon", "--wakeup-id", "wk-neon-1"]);
    assert.equal(w1.exitCode, 0);
    assert.equal(w1.json.binding.wakeupId, "wk-neon-1");

    const ctxCodex = fx.runRelay(["context", "--cwd", fx.repoDir, "--key", "issue-abc-codex"]);
    assert.equal(ctxCodex.json.binding.wakeupId, null);
    assert.ok(ctxCodex.json.attachmentsDir.includes("multica-attachments"));
    assert.ok(!ctxCodex.json.attachmentsDir.startsWith(fx.repoDir));

    const wClear = fx.runRelay(["set-wakeup", "--key", "issue-abc-neon", "--clear"]);
    assert.equal(wClear.exitCode, 0);
    assert.equal(wClear.json.binding.wakeupId, null);
  });

  it("does not report completion mid-tool before turn_result; supports poll, rotated journal, and steer extraction", () => {
    const fx = createFakeEnv();
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
      defaultTurnMode: "mid-tool-running",
      defaultStatus: "alive",
    }));
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Long tool task");

    const sendRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-200-neon",
      "--file", "./prompt.md", "--wait", "0.2", "--interval-ms", "50",
    ]);
    assert.equal(sendRes.exitCode, 0);
    assert.equal(sendRes.json.state, "running");
    assert.ok(sendRes.json.requestId);

    // Poll while still running -> running
    const poll1 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--key", "issue-200-neon"]);
    assert.equal(poll1.json.state, "running");

    // Now finish turn_result and final Agent Text in fake state
    const dbPath = join(fx.stateDir, "acpx-db.json");
    const db = JSON.parse(readFileSync(dbPath, "utf8"));
    const sess = Object.values(db.sessions)[0];
    sess.messages[sess.messages.length - 1].Agent.content.push({ Text: "Final answer after tool" });
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    writeFileSync(
      sess.eventLog.active_path,
      readFileSync(sess.eventLog.active_path, "utf8") +
        JSON.stringify({
          schema: "acpx.session.journal.v1",
          type: "turn_result",
          request_id: sendRes.json.requestId,
          result: { status: "completed", stopReason: "end_turn" },
        }) + "\n",
    );

    const poll2 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--key", "issue-200-neon"]);
    assert.equal(poll2.exitCode, 0);
    assert.equal(poll2.json.state, "completed");
    assert.equal(poll2.json.reply, "Final answer after tool");
    assert.equal(poll2.json.binding.pendingRequestId, null);

    // Poll when idle -> idle
    const pollIdle = fx.runRelay(["poll", "--cwd", fx.repoDir, "--key", "issue-200-neon"]);
    assert.equal(pollIdle.json.state, "idle");

    // Rotated segment (.stream.1.ndjson) + steer multi-Agent extraction
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "rotated" }));
    const rotRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-200-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(rotRes.json.state, "completed");
    assert.equal(rotRes.json.reply, "Recovered from rotated segment");

    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "steer" }));
    const steerRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-200-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(steerRes.json.state, "completed");
    assert.equal(steerRes.json.reply, "Part 2 after steer");
  });

  it("handles failed, cancelled, and non-alive status (dead / idle / no-session) without infinite wakeup loops", () => {
    const fx = createFakeEnv();
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Task");

    // Failed turn_result
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "failed" }));
    const failRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-err-codex",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(failRes.json.state, "failed");
    assert.match(failRes.json.error, /provider timeout/);
    assert.equal(failRes.json.binding.pendingRequestId, null);

    // Cancelled turn_result
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "cancelled" }));
    const cancelRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-err-codex",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(cancelRes.json.state, "cancelled");
    assert.equal(cancelRes.json.binding.pendingRequestId, null);

    // Non-alive statuses: dead, idle, no-session all resolve to terminal dead and clear pendingRequestId
    for (const statusVal of ["dead", "idle", "no-session"]) {
      writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
        defaultTurnMode: "running",
        defaultStatus: statusVal,
      }));
      const res = fx.runRelay([
        "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-err-codex",
        "--file", "./prompt.md", "--wait", "0",
      ]);
      assert.equal(res.json.state, "dead");
      assert.match(res.json.error, new RegExp(statusVal));
      assert.equal(res.json.binding.pendingRequestId, null);
    }
  });

  it("inspects multica.json via --resolve-properties and idempotently weak-links Trails as native mention://issue cards", () => {
    const fx = createFakeEnv();

    // Without multica.json -> graceful skip
    const noCfgCtx = fx.runRelay(["context", "--cwd", fx.repoDir, "--key", "issue-c1-neon", "--issue", "CONV-1"]);
    assert.equal(noCfgCtx.json.multica.configured, false);
    const noCfgLink = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "CONV-1", "--trail", "change/feat-a"]);
    assert.equal(noCfgLink.json.action, "skipped");
    assert.equal(noCfgLink.json.reason, "multica_not_configured");

    // Configure multica.json + active & archived trails
    const wsId = "ws-uuid-1";
    writeFileSync(join(fx.repoDir, ".spectrail/docs/multica.json"), JSON.stringify({
      schemaVersion: 2,
      serverUrl: "https://multica.example.com",
      workspaceId: wsId,
      workspaceSlug: "demo",
      bindingProperty: "SpecTrail",
      projects: {
        change: { projectId: "proj-change" },
        spike: { projectId: "proj-spike" },
      },
    }));

    // Active change with multica ref
    mkdirSync(join(fx.repoDir, ".spectrail/docs/changes/feat-a"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/changes/feat-a/change.json"), JSON.stringify({
      schemaVersion: 2,
      id: "feat-a",
      title: "Feature A",
      branch: "change/feat-a",
      stage: "discuss",
      status: "active",
      multica: { id: "uuid-trail-a", identifier: "DEMO-101", url: "https://multica.example.com/demo/issues/uuid-trail-a" },
    }));

    // Unpublished change (no multica ref yet)
    mkdirSync(join(fx.repoDir, ".spectrail/docs/changes/draft-only"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/changes/draft-only/change.json"), JSON.stringify({
      schemaVersion: 2,
      id: "draft-only",
      title: "Draft",
      branch: "change/draft-only",
      stage: "discuss",
      status: "active",
    }));

    // Archived changes: test strict date-prefix regex (sync must NOT match 2026-12-18-multica-issue-sync!)
    mkdirSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-18-multica-issue-sync"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-18-multica-issue-sync/change.json"), JSON.stringify({
      schemaVersion: 2,
      id: "multica-issue-sync",
      title: "Wrong suffix match",
      branch: "change/multica-issue-sync",
      stage: "archive",
      status: "merged",
      multica: { id: "uuid-wrong", identifier: "DEMO-999", url: "https://multica.example.com/demo/issues/uuid-wrong" },
    }));
    mkdirSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-10-sync"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-10-sync/change.json"), JSON.stringify({
      schemaVersion: 2,
      id: "sync",
      title: "Older sync",
      branch: "change/sync",
      stage: "archive",
      status: "merged",
      multica: { id: "uuid-sync-old", identifier: "DEMO-200", url: "https://multica.example.com/demo/issues/uuid-sync-old" },
    }));
    mkdirSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-19-sync"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/archive/changes/2026-12-19-sync/change.json"), JSON.stringify({
      schemaVersion: 2,
      id: "sync",
      title: "Newest sync",
      branch: "change/sync",
      stage: "archive",
      status: "merged",
      multica: { id: "uuid-sync-new", identifier: "DEMO-201", url: "https://multica.example.com/demo/issues/uuid-sync-new" },
    }));

    // Seed fake Multica DB (raw_properties keyed by UUID; resolved_properties has name + value rows)
    const multicaDbPath = join(fx.stateDir, "multica-db.json");
    writeFileSync(multicaDbPath, JSON.stringify({
      calls: [],
      issues: {
        "uuid-conv-1": {
          id: "uuid-conv-1",
          identifier: "DEMO-10",
          workspace_id: wsId,
          description: "Human discussion body\n\nKeep this untouched.",
          description_revision: 3,
          raw_properties: {},
          resolved_properties: [],
        },
        "uuid-trail-a": {
          id: "uuid-trail-a",
          identifier: "DEMO-101",
          workspace_id: wsId,
          description: "## SpecTrail\n...",
          description_revision: 1,
          raw_properties: { "prop-uuid-1": "change/feat-a" },
          resolved_properties: [
            { property_id: "prop-uuid-1", name: "SpecTrail", type: "text", value: "change/feat-a", display: "change/feat-a" },
          ],
        },
        "uuid-other-ws": {
          id: "uuid-other-ws",
          identifier: "OTHER-1",
          workspace_id: "ws-other",
          description: "Other workspace",
          description_revision: 1,
          raw_properties: {},
          resolved_properties: [],
        },
      },
    }));

    // context on bound Trail Issue detects isTrailIssue via --resolve-properties
    const trailCtx = fx.runRelay(["context", "--cwd", fx.repoDir, "--key", "issue-t1-neon", "--issue", "DEMO-101"]);
    assert.equal(trailCtx.json.issue.sameWorkspace, true);
    assert.equal(trailCtx.json.issue.isTrailIssue, true);
    assert.equal(trailCtx.json.issue.boundTrail, "change/feat-a");

    // link-trail on ANY bound Trail Issue skips (never writes ## Related Trails onto Trail Issue)
    const skipBound = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-101", "--trail", "change/sync"]);
    assert.equal(skipBound.json.action, "skipped");
    assert.equal(skipBound.json.reason, "trail_issue");

    // link-trail on unpublished Trail skips
    const skipDraft = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-10", "--trail", "change/draft-only"]);
    assert.equal(skipDraft.json.action, "skipped");
    assert.equal(skipDraft.json.reason, "trail_not_synced");

    // link-trail on cross-workspace Issue skips
    const skipOtherWs = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "OTHER-1", "--trail", "change/feat-a"]);
    assert.equal(skipOtherWs.json.action, "skipped");
    assert.equal(skipOtherWs.json.reason, "different_workspace_or_not_found");

    // link-trail #1 on conversation Issue DEMO-10
    const link1 = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-10", "--trail", "change/feat-a"]);
    assert.equal(link1.exitCode, 0);
    assert.equal(link1.json.action, "linked");

    // Repeat call is idempotent
    const link1Dup = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-10", "--trail", "change/feat-a"]);
    assert.equal(link1Dup.json.action, "already_linked");

    // link-trail #2 picks newest exact archive `2026-12-19-sync` (not `multica-issue-sync` or `2026-12-10-sync`)
    const link2 = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-10", "--trail", "change/sync"]);
    assert.equal(link2.json.action, "linked");
    assert.equal(link2.json.trailIssue.identifier, "DEMO-201");

    const dbAfter = JSON.parse(readFileSync(multicaDbPath, "utf8"));
    const finalDesc = dbAfter.issues["uuid-conv-1"].description;
    assert.ok(finalDesc.startsWith("Human discussion body\n\nKeep this untouched."));
    assert.ok(finalDesc.includes("## Related Trails"));
    assert.ok(finalDesc.includes("- [DEMO-101](mention://issue/uuid-trail-a) · `change/feat-a`"));
    assert.ok(finalDesc.includes("- [DEMO-201](mention://issue/uuid-sync-new) · `change/sync`"));

    // Simulate revision conflict -> non-blocking degradation (exit 0, ok: true)
    dbAfter.failUpdateConflict = true;
    writeFileSync(multicaDbPath, JSON.stringify(dbAfter, null, 2));
    mkdirSync(join(fx.repoDir, ".spectrail/docs/spikes/proto-1"), { recursive: true });
    writeFileSync(join(fx.repoDir, ".spectrail/docs/spikes/proto-1/spike.json"), JSON.stringify({
      schemaVersion: 2,
      id: "proto-1",
      title: "Proto",
      branch: "spike/proto-1",
      status: "active",
      multica: { id: "uuid-spike-1", identifier: "DEMO-301", url: "https://multica.example.com/demo/issues/uuid-spike-1" },
    }));
    const conflictRes = fx.runRelay(["link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-10", "--trail", "spike/proto-1"]);
    assert.equal(conflictRes.exitCode, 0);
    assert.equal(conflictRes.json.ok, true);
    assert.equal(conflictRes.json.action, "failed_non_blocking");
    assert.match(conflictRes.json.warning, /conflict/);
  });

  it("preserves pendingRequestId on transient show failure, fails honestly on missing journal, avoids 8k truncation, and isolates rotated steer + queued turns", () => {
    const fx = createFakeEnv();
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Regression checks");

    // Prime session on turn 1 so eventLogPath is cached, then test CR-001 on turn 2
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "complete" }));
    const prime = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-cr-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(prime.exitCode, 0);

    // CR-001: transient show failure must NOT clear pendingRequestId; subsequent poll recovers reply
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
      defaultTurnMode: "complete",
      failShowOnce: true,
    }));
    const transientFail = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-cr-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.notEqual(transientFail.exitCode, 0);
    const bindingAfterFail = JSON.parse(
      readFileSync(join(fx.homeDir, ".acpx/multica-bindings/issue-cr-neon.json"), "utf8"),
    );
    assert.ok(bindingAfterFail.pendingRequestId, "pendingRequestId must remain set after transient show failure");

    const recovered = fx.runRelay(["poll", "--cwd", fx.repoDir, "--key", "issue-cr-neon"]);
    assert.equal(recovered.exitCode, 0);
    assert.equal(recovered.json.state, "completed");
    assert.equal(recovered.json.reply, "[antigravity turn 2] Regression checks");
    assert.equal(recovered.json.binding.pendingRequestId, null);

    // CR-006: > 8000 char reply reconstructed untruncated from journal agent_message_chunk
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "long-journal" }));
    const longRes = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-cr-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(longRes.exitCode, 0);
    assert.equal(longRes.json.state, "completed");
    assert.equal(longRes.json.reply.length, 10500);
    assert.ok(!longRes.json.reply.includes("secret thinking"));

    // CR-004: rotated turn_started + steer + queued next turn -> gets final concluding segment, zero bleed from next turn
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({ defaultTurnMode: "rotated-steer-and-queued" }));
    const steerIsolated = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-cr-neon",
      "--file", "./prompt.md", "--wait", "2", "--interval-ms", "50",
    ]);
    assert.equal(steerIsolated.exitCode, 0);
    assert.equal(steerIsolated.json.reply, "Post-steer answer");
    assert.ok(!steerIsolated.json.reply.includes("MUST NOT BLEED"));

    // CR-002: missing journal file while status=alive fails honestly instead of returning running forever
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
      defaultTurnMode: "running",
      defaultStatus: "alive",
    }));
    const startRun = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "antigravity", "--key", "issue-cr-neon",
      "--file", "./prompt.md", "--wait", "0",
    ]);
    assert.equal(startRun.json.state, "running");
    rmSync(startRun.json.binding.eventLogPath, { force: true });
    const rotatedPath = startRun.json.binding.eventLogPath.replace(/\.stream\.ndjson$/, ".stream.1.ndjson");
    rmSync(rotatedPath, { force: true });

    const missingJournalPoll = fx.runRelay(["poll", "--cwd", fx.repoDir, "--key", "issue-cr-neon"]);
    assert.notEqual(missingJournalPoll.exitCode, 0);
    assert.equal(missingJournalPoll.json.ok, false);
    assert.match(missingJournalPoll.json.error, /event journal not found/i);
  });

  it("falls back to Multica Custom Property lookup in link-trail for worktree-published Trails not yet in primary docs", () => {
    const fx = createFakeEnv();
    const wsId = "ws-uuid-wt";
    writeFileSync(join(fx.repoDir, ".spectrail/docs/multica.json"), JSON.stringify({
      schemaVersion: 2,
      serverUrl: "https://multica.example.com",
      workspaceId: wsId,
      workspaceSlug: "demo",
      bindingProperty: "SpecTrail",
      projects: {
        change: { projectId: "proj-change" },
      },
    }));

    const multicaDbPath = join(fx.stateDir, "multica-db.json");
    writeFileSync(multicaDbPath, JSON.stringify({
      calls: [],
      issues: {
        "uuid-conv-wt": {
          id: "uuid-conv-wt",
          identifier: "DEMO-50",
          workspace_id: wsId,
          project_id: "proj-general",
          description: "Conversation thread",
          description_revision: 1,
          resolved_properties: [],
        },
        "uuid-wt-change": {
          id: "uuid-wt-change",
          identifier: "DEMO-51",
          workspace_id: wsId,
          project_id: "proj-change",
          status: "execute",
          status_category: "in_progress",
          description: "## SpecTrail",
          description_revision: 1,
          resolved_properties: [
            { property_id: "prop-1", name: "SpecTrail", type: "text", value: "change/worktree-only", display: "change/worktree-only" },
          ],
        },
      },
    }));

    // Note: change/worktree-only does NOT exist in primary <repoDir>/.spectrail/docs/!
    const res = fx.runRelay([
      "link-trail", "--cwd", fx.repoDir, "--issue", "DEMO-50", "--trail", "change/worktree-only",
    ]);
    assert.equal(res.exitCode, 0);
    assert.equal(res.json.action, "linked");
    assert.equal(res.json.trailIssue.identifier, "DEMO-51");

    const dbAfter = JSON.parse(readFileSync(multicaDbPath, "utf8"));
    assert.ok(
      dbAfter.issues["uuid-conv-wt"].description.includes(
        "- [DEMO-51](mention://issue/uuid-wt-change) · `change/worktree-only`",
      ),
    );
  });

  it("auto-derives sessionKey and issueId from Multica task context via --relay-id (with ../.managed_env.json fallback)", () => {
    const fx = createFakeEnv();
    const wsId = "ws-auto-derive";
    const chatId = "01a28dc5-c929-77a6-a025-fc596948dd2d";
    const issueId = "01a28e00-1111-77a6-a025-000000000001";

    // 1. Chat task context in ./.multica/daemon_task_context.json
    const chatTaskDir = join(fx.root, "task-chat", "workdir");
    mkdirSync(join(chatTaskDir, ".multica"), { recursive: true });
    writeFileSync(
      join(chatTaskDir, ".multica", "daemon_task_context.json"),
      JSON.stringify({ managed_by: "multica-daemon-task", chat_session_id: chatId }),
    );
    writeFileSync(join(chatTaskDir, "prompt.md"), "Hello from chat");

    const chatCtx = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: chatTaskDir },
    );
    assert.equal(chatCtx.exitCode, 0);
    assert.equal(chatCtx.json.sessionKey, `chat-${chatId}-codex`);
    assert.equal(chatCtx.json.taskContext.kind, "chat");
    assert.equal(chatCtx.json.taskContext.chatSessionId, chatId);

    const chatSend = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "5"],
      { cwd: chatTaskDir },
    );
    assert.equal(chatSend.exitCode, 0);
    assert.equal(chatSend.json.state, "completed");
    assert.equal(chatSend.json.sessionKey, `chat-${chatId}-codex`);
    assert.equal(chatSend.json.taskContext.chatSessionId, chatId);

    const chatWakeup = fx.runRelay(
      ["set-wakeup", "--relay-id", "codex", "--wakeup-id", "wk-chat-1"],
      { cwd: chatTaskDir },
    );
    assert.equal(chatWakeup.exitCode, 0);
    assert.equal(chatWakeup.json.sessionKey, `chat-${chatId}-codex`);
    assert.equal(chatWakeup.json.binding.wakeupId, "wk-chat-1");

    const chatPoll = fx.runRelay(
      ["poll", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: chatTaskDir },
    );
    assert.equal(chatPoll.exitCode, 0);
    assert.equal(chatPoll.json.state, "idle");
    assert.equal(chatPoll.json.sessionKey, `chat-${chatId}-codex`);
    assert.equal(chatPoll.json.taskContext.kind, "chat");

    // 2. Issue task context in ./.multica/daemon_task_context.json (auto-resolves issue.isTrailIssue and link-trail)
    writeFileSync(join(fx.repoDir, ".spectrail/docs/multica.json"), JSON.stringify({
      schemaVersion: 2,
      serverUrl: "https://multica.example.com",
      workspaceId: wsId,
      workspaceSlug: "demo",
      bindingProperty: "SpecTrail",
      projects: { change: { projectId: "proj-change" } },
    }));
    const trailDir = join(fx.repoDir, ".spectrail/docs/changes/auto-link-demo");
    mkdirSync(trailDir, { recursive: true });
    writeFileSync(join(trailDir, "change.json"), JSON.stringify({
      title: "Auto Link Demo",
      stage: "execute",
      multica: { id: "uuid-trail-auto", identifier: "DEMO-91", url: "https://multica.example.com/demo/issues/DEMO-91" },
    }));
    const multicaDbPath = join(fx.stateDir, "multica-db.json");
    writeFileSync(multicaDbPath, JSON.stringify({
      calls: [],
      issues: {
        [issueId]: {
          id: issueId,
          identifier: "DEMO-90",
          workspace_id: wsId,
          project_id: "proj-general",
          description: "Issue conversation body",
          description_revision: 0,
          resolved_properties: [],
        },
      },
    }));

    const issueTaskDir = join(fx.root, "task-issue", "workdir");
    mkdirSync(join(issueTaskDir, ".multica"), { recursive: true });
    writeFileSync(
      join(issueTaskDir, ".multica", "daemon_task_context.json"),
      JSON.stringify({ managed_by: "multica-daemon-task", issue_id: issueId }),
    );
    writeFileSync(join(issueTaskDir, "prompt.md"), "Hello from issue");

    const issueCtx = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "neon"],
      { cwd: issueTaskDir },
    );
    assert.equal(issueCtx.exitCode, 0);
    assert.equal(issueCtx.json.sessionKey, `issue-${issueId}-neon`);
    assert.equal(issueCtx.json.taskContext.kind, "issue");
    assert.equal(issueCtx.json.taskContext.issueId, issueId);
    assert.equal(issueCtx.json.issue.isTrailIssue, false);

    const issueSend = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "antigravity", "--relay-id", "neon", "--file", "./prompt.md", "--wait", "5"],
      { cwd: issueTaskDir },
    );
    assert.equal(issueSend.exitCode, 0);
    assert.equal(issueSend.json.sessionKey, `issue-${issueId}-neon`);
    assert.equal(issueSend.json.taskContext.issueId, issueId);

    const linkRes = fx.runRelay(
      ["link-trail", "--cwd", fx.repoDir, "--trail", "change/auto-link-demo"],
      { cwd: issueTaskDir },
    );
    assert.equal(linkRes.exitCode, 0);
    assert.equal(linkRes.json.action, "linked");
    const dbAfter = JSON.parse(readFileSync(multicaDbPath, "utf8"));
    assert.ok(
      dbAfter.issues[issueId].description.includes("- [DEMO-91](mention://issue/uuid-trail-auto) · `change/auto-link-demo`"),
    );
    assert.equal(dbAfter.issues[issueId].description_revision, 1);
    const updateCall = dbAfter.calls.find(
      (c) => c.rest[0] === "issue" && c.rest[1] === "update" && c.rest[2] === issueId,
    );
    assert.ok(updateCall, "expected multica issue update call");
    assert.ok(!updateCall.rest.includes("--no-start"), "description-only update must omit --no-start");
    const baseRevIdx = updateCall.rest.indexOf("--description-base-revision");
    assert.notEqual(baseRevIdx, -1, "description-only update must pass --description-base-revision even for 0");
    assert.equal(updateCall.rest[baseRevIdx + 1], "0");

    // 3. Fallback to ../.managed_env.json when .multica/daemon_task_context.json is absent
    const fallbackRoot = join(fx.root, "task-fallback");
    const fallbackWorkdir = join(fallbackRoot, "workdir");
    mkdirSync(fallbackWorkdir, { recursive: true });
    writeFileSync(
      join(fallbackRoot, ".managed_env.json"),
      JSON.stringify({ managed_by: "multica-daemon-managed-env", chat_session_id: "chat-fallback-01" }),
    );
    const fbCtx = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: fallbackWorkdir },
    );
    assert.equal(fbCtx.exitCode, 0);
    assert.equal(fbCtx.json.sessionKey, "chat-chat-fallback-01-codex");
    assert.equal(fbCtx.json.taskContext.kind, "chat");
    assert.equal(fbCtx.json.taskContext.chatSessionId, "chat-fallback-01");
  });

  it("fails explicitly on invalid or ambiguous task context and conflicting session flags", () => {
    const fx = createFakeEnv();

    // Missing context files
    const emptyDir = join(fx.root, "empty-task", "workdir");
    mkdirSync(emptyDir, { recursive: true });
    const missingCtx = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: emptyDir },
    );
    assert.notEqual(missingCtx.exitCode, 0);
    assert.equal(missingCtx.json.ok, false);
    assert.match(missingCtx.json.error, /--key/);

    // Malformed JSON context file
    const badJsonDir = join(fx.root, "bad-json-task", "workdir");
    mkdirSync(join(badJsonDir, ".multica"), { recursive: true });
    writeFileSync(join(badJsonDir, ".multica", "daemon_task_context.json"), "{broken");
    const badJsonRes = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: badJsonDir },
    );
    assert.notEqual(badJsonRes.exitCode, 0);
    assert.equal(badJsonRes.json.ok, false);
    assert.match(badJsonRes.json.error, /invalid JSON/);

    // Ambiguous file containing both issue_id and chat_session_id
    const bothDir = join(fx.root, "both-task", "workdir");
    mkdirSync(join(bothDir, ".multica"), { recursive: true });
    writeFileSync(
      join(bothDir, ".multica", "daemon_task_context.json"),
      JSON.stringify({ issue_id: "iss-1", chat_session_id: "chat-1" }),
    );
    const bothRes = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--relay-id", "codex"],
      { cwd: bothDir },
    );
    assert.notEqual(bothRes.exitCode, 0);
    assert.equal(bothRes.json.ok, false);
    assert.match(bothRes.json.error, /both "issue_id" and "chat_session_id"/);

    // Passing both --key and --relay-id simultaneously
    const conflictRes = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--key", "chat-1-codex", "--relay-id", "codex"],
      { cwd: bothDir },
    );
    assert.notEqual(conflictRes.exitCode, 0);
    assert.equal(conflictRes.json.ok, false);
    assert.match(conflictRes.json.error, /not both/);

    // link-trail without --issue inside a Chat context
    const chatDir = join(fx.root, "chat-link-err", "workdir");
    mkdirSync(join(chatDir, ".multica"), { recursive: true });
    writeFileSync(
      join(chatDir, ".multica", "daemon_task_context.json"),
      JSON.stringify({ chat_session_id: "chat-only-99" }),
    );
    const chatLinkRes = fx.runRelay(
      ["link-trail", "--cwd", fx.repoDir, "--trail", "change/demo"],
      { cwd: chatDir },
    );
    assert.notEqual(chatLinkRes.exitCode, 0);
    assert.equal(chatLinkRes.json.ok, false);
    assert.match(chatLinkRes.json.error, /chat session/i);
  });

  it("backs off Issue wakeups deterministically (3m->3m->5m->5m->10m*N), retries fail-open, skips Chat, and resets on completion", () => {
    const fx = createFakeEnv();
    const issueId = "01a28f00-1111-77a6-a025-000000000001";
    const wkId = "wk-backoff-1";
    const multicaDbPath = join(fx.stateDir, "multica-db.json");
    const expiresAt = "2026-12-21T10:00:00Z";

    writeFileSync(multicaDbPath, JSON.stringify({
      calls: [],
      issues: {},
      wakeups: {
        [`${issueId}::${wkId}`]: {
          id: wkId,
          issue_id: issueId,
          agent_id: "agent-relay-1",
          instruction: "Keep polling until done",
          expires_at: expiresAt,
          parent_comment_id: "comment-parent-1",
          max_fires: 50,
          on_timeout: "end",
          interval_seconds: 180,
          revision: 1,
        },
      },
    }));

    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
      defaultTurnMode: "running",
      defaultStatus: "alive",
    }));

    const issueTaskDir = join(fx.root, "task-backoff-issue", "workdir");
    mkdirSync(join(issueTaskDir, ".multica"), { recursive: true });
    writeFileSync(
      join(issueTaskDir, ".multica", "daemon_task_context.json"),
      JSON.stringify({ managed_by: "multica-daemon-task", issue_id: issueId }),
    );
    writeFileSync(join(issueTaskDir, "prompt.md"), "Long running task");

    const sendRes = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "0"],
      { cwd: issueTaskDir },
    );
    assert.equal(sendRes.exitCode, 0);
    assert.equal(sendRes.json.state, "running");

    const setRes = fx.runRelay(
      ["set-wakeup", "--relay-id", "codex", "--wakeup-id", wkId],
      { cwd: issueTaskDir },
    );
    assert.equal(setRes.exitCode, 0);
    assert.equal(setRes.json.binding.wakeupPollCount, 0);
    assert.equal(setRes.json.binding.wakeupEvery, "3m");

    const runPoll = () =>
      fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: issueTaskDir });
    const getUpdateCalls = () =>
      JSON.parse(readFileSync(multicaDbPath, "utf8")).calls.filter(
        (c) => c.rest[0] === "issue" && c.rest[1] === "wakeup" && c.rest[2] === "update",
      );

    // Poll #1 (+3m): stays 3m, no update call
    const p1 = runPoll();
    assert.equal(p1.exitCode, 0);
    assert.equal(p1.json.state, "running");
    assert.equal(p1.json.wakeupBackoff.pollCount, 1);
    assert.equal(p1.json.wakeupBackoff.updated, false);
    assert.equal(p1.json.wakeupBackoff.currentEvery, "3m");
    assert.equal(getUpdateCalls().length, 0);

    // Poll #2 (+6m): updates to 5m preserving metadata
    const p2 = runPoll();
    assert.equal(p2.exitCode, 0);
    assert.equal(p2.json.wakeupBackoff.pollCount, 2);
    assert.equal(p2.json.wakeupBackoff.updated, true);
    assert.equal(p2.json.wakeupBackoff.currentEvery, "5m");
    const u1 = getUpdateCalls();
    assert.equal(u1.length, 1);
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--every") + 1], "5m");
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--expires-at") + 1], expiresAt);
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--parent") + 1], "comment-parent-1");
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--agent-id") + 1], "agent-relay-1");
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--max-fires") + 1], "50");
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--on-timeout") + 1], "end");
    assert.equal(u1[0].rest[u1[0].rest.indexOf("--instruction") + 1], "Keep polling until done");

    // Poll #3 (+11m): stays 5m, no new update call
    const p3 = runPoll();
    assert.equal(p3.json.wakeupBackoff.pollCount, 3);
    assert.equal(p3.json.wakeupBackoff.updated, false);
    assert.equal(p3.json.wakeupBackoff.currentEvery, "5m");
    assert.equal(getUpdateCalls().length, 1);

    // Poll #4 (+16m): updates to 10m
    const p4 = runPoll();
    assert.equal(p4.json.wakeupBackoff.pollCount, 4);
    assert.equal(p4.json.wakeupBackoff.updated, true);
    assert.equal(p4.json.wakeupBackoff.currentEvery, "10m");
    const u2 = getUpdateCalls();
    assert.equal(u2.length, 2);
    assert.equal(u2[1].rest[u2[1].rest.indexOf("--every") + 1], "10m");

    // Poll #5 & #6: stay 10m
    const p5 = runPoll();
    const p6 = runPoll();
    assert.equal(p5.json.wakeupBackoff.updated, false);
    assert.equal(p5.json.wakeupBackoff.currentEvery, "10m");
    assert.equal(p6.json.wakeupBackoff.updated, false);
    assert.equal(p6.json.wakeupBackoff.currentEvery, "10m");
    assert.equal(getUpdateCalls().length, 2);

    // Fail-open & automatic retry when update fails transiently on Poll #2
    const retryIssueId = "01a28f00-2222-77a6-a025-000000000002";
    const retryWkId = "wk-retry-1";
    const dbCur = JSON.parse(readFileSync(multicaDbPath, "utf8"));
    dbCur.failWakeupUpdateOnce = true;
    dbCur.failedWakeupUpdateOnceDone = false;
    dbCur.wakeups[`${retryIssueId}::${retryWkId}`] = {
      id: retryWkId,
      issue_id: retryIssueId,
      instruction: "Retry test",
      expires_at: expiresAt,
      interval_seconds: 180,
      revision: 1,
    };
    writeFileSync(multicaDbPath, JSON.stringify(dbCur, null, 2));

    const retryDir = join(fx.root, "task-backoff-retry", "workdir");
    mkdirSync(join(retryDir, ".multica"), { recursive: true });
    writeFileSync(join(retryDir, ".multica", "daemon_task_context.json"), JSON.stringify({ issue_id: retryIssueId }));
    writeFileSync(join(retryDir, "prompt.md"), "Retry task");
    fx.runRelay(["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "0"], { cwd: retryDir });
    fx.runRelay(["set-wakeup", "--relay-id", "codex", "--wakeup-id", retryWkId], { cwd: retryDir });

    const r1 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: retryDir });
    assert.equal(r1.json.wakeupBackoff.currentEvery, "3m");
    const r2 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: retryDir });
    assert.equal(r2.exitCode, 0);
    assert.equal(r2.json.ok, true);
    assert.equal(r2.json.state, "running");
    assert.equal(r2.json.wakeupBackoff.updated, false);
    assert.equal(r2.json.wakeupBackoff.currentEvery, "3m");
    assert.match(r2.json.wakeupBackoff.warning, /transient wakeup update error/);
    const r3 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: retryDir });
    assert.equal(r3.json.wakeupBackoff.updated, true);
    assert.equal(r3.json.wakeupBackoff.currentEvery, "5m");

    // Chat context never calls issue wakeup update
    const chatDir = join(fx.root, "task-backoff-chat", "workdir");
    mkdirSync(join(chatDir, ".multica"), { recursive: true });
    writeFileSync(join(chatDir, ".multica", "daemon_task_context.json"), JSON.stringify({ chat_session_id: "chat-backoff-1" }));
    writeFileSync(join(chatDir, "prompt.md"), "Chat task");
    const updatesBeforeChat = getUpdateCalls().length;
    fx.runRelay(["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "0"], { cwd: chatDir });
    fx.runRelay(["set-wakeup", "--relay-id", "codex", "--wakeup-id", "wk-chat-backoff"], { cwd: chatDir });
    const cp1 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: chatDir });
    const cp2 = fx.runRelay(["poll", "--cwd", fx.repoDir, "--relay-id", "codex"], { cwd: chatDir });
    assert.equal(cp1.json.wakeupBackoff, undefined);
    assert.equal(cp2.json.wakeupBackoff, undefined);
    assert.equal(getUpdateCalls().length, updatesBeforeChat);

    // New send while wakeupId is still active resets wakeupPollCount to 0 and preserves wakeupEvery so Poll #1 resets remote wakeup to 3m
    const resetSend = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "0"],
      { cwd: issueTaskDir },
    );
    assert.equal(resetSend.json.binding.wakeupPollCount, 0);
    assert.equal(resetSend.json.binding.wakeupEvery, "10m");

    const updatesBeforeResetPoll = getUpdateCalls().length;
    const resetPoll = runPoll();
    assert.equal(resetPoll.exitCode, 0);
    assert.equal(resetPoll.json.wakeupBackoff.pollCount, 1);
    assert.equal(resetPoll.json.wakeupBackoff.updated, true);
    assert.equal(resetPoll.json.wakeupBackoff.currentEvery, "3m");
    const uAfterReset = getUpdateCalls();
    assert.equal(uAfterReset.length, updatesBeforeResetPoll + 1);
    assert.equal(uAfterReset[uAfterReset.length - 1].rest[uAfterReset[uAfterReset.length - 1].rest.indexOf("--every") + 1], "3m");

    // After set-wakeup --clear, new send sets wakeupEvery to null
    fx.runRelay(["set-wakeup", "--relay-id", "codex", "--clear"], { cwd: issueTaskDir });
    const clearedSend = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--relay-id", "codex", "--file", "./prompt.md", "--wait", "0"],
      { cwd: issueTaskDir },
    );
    assert.equal(clearedSend.json.binding.wakeupPollCount, 0);
    assert.equal(clearedSend.json.binding.wakeupEvery, null);
  });

  it("surfaces settled interim segments via state='interim' and poll --wait, splits on usage_update, and emits only the final segment on completion", () => {
    const fx = createFakeEnv();
    writeFileSync(join(fx.stateDir, "acpx-config.json"), JSON.stringify({
      defaultTurnMode: "running",
      defaultStatus: "alive",
    }));
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Sleep 19 minutes then output BBBB");

    // Seed turn 1 via send --wait 0 so we have the exact eventLogPath and requestId.
    const start = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-interim-codex",
      "--file", "./prompt.md", "--wait", "0",
    ]);
    assert.equal(start.exitCode, 0);
    assert.equal(start.json.state, "running");
    const logPath = start.json.binding.eventLogPath;
    const reqId = start.json.requestId;

    const append = (obj) =>
      writeFileSync(logPath, readFileSync(logPath, "utf8") + JSON.stringify(obj) + "\n");

    // Emit FOLI-46 style interim message + usage_update delimiter (no turn_result yet).
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "我会等满 19 分钟，再回复 BBBB。" } } },
    });
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call", title: "run_command" } },
    });
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "usage_update", used: 18000, size: 475000 } },
    });

    // Wakeup poll (--wait 0) MUST stay state="running" (never switch to "interim"), while exposing interimReply.
    const instantPoll = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex", "--wait", "0",
    ]);
    assert.equal(instantPoll.exitCode, 0);
    assert.equal(instantPoll.json.state, "running");
    assert.equal(instantPoll.json.interimReply, "我会等满 19 分钟，再回复 BBBB。");
    assert.equal(instantPoll.json.recentTool, "run_command");
    assert.equal(instantPoll.json.binding.deliveredInterimCount, 1);

    // Append segment 2 + usage_update, then poll --wait 5 --interim-debounce-ms 50 -> state="interim" (only segment 2, no duplicate).
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已经完成一半，继续等待。" } } },
    });
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "usage_update", used: 19000, size: 475000 } },
    });

    const interim2 = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex",
      "--wait", "5", "--interval-ms", "50", "--interim-debounce-ms", "50",
    ]);
    assert.equal(interim2.exitCode, 0);
    assert.equal(interim2.json.state, "interim");
    assert.equal(interim2.json.interimReply, "已经完成一半，继续等待。");
    assert.equal(interim2.json.deliveredInterimCount, 2);
    assert.equal(interim2.json.nextAction, "continue_poll_wait");
    assert.equal(interim2.json.binding.wakeupPollCount, 0);

    // Append final "BBBB" + turn_result -> poll --wait 5 returns ONLY "BBBB" and resets deliveredInterimCount.
    append({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "BBBB" } } },
    });
    append({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: reqId,
      result: { status: "completed", stopReason: "end_turn" },
    });

    const finalRes = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex",
      "--wait", "5", "--interval-ms", "50", "--interim-debounce-ms", "50",
    ]);
    assert.equal(finalRes.exitCode, 0);
    assert.equal(finalRes.json.state, "completed");
    assert.equal(finalRes.json.reply, "BBBB");
    assert.equal(finalRes.json.binding.deliveredInterimCount, 0);

    // Fast turn with interim + usage_update + turn_result already present goes straight to "completed" (no "interim").
    const fastStart = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-interim-codex",
      "--file", "./prompt.md", "--wait", "0",
    ]);
    const fastLog = fastStart.json.binding.eventLogPath;
    const fastReq = fastStart.json.requestId;
    const appendFast = (obj) =>
      writeFileSync(fastLog, readFileSync(fastLog, "utf8") + JSON.stringify(obj) + "\n");
    appendFast({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Interim fast" } } },
    });
    appendFast({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "usage_update", used: 100, size: 1000 } },
    });
    appendFast({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Final fast" } } },
    });
    appendFast({
      schema: "acpx.session.journal.v1",
      type: "turn_result",
      request_id: fastReq,
      result: { status: "completed", stopReason: "end_turn" },
    });

    const fastRes = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex",
      "--wait", "5", "--interval-ms", "50", "--interim-debounce-ms", "500",
    ]);
    assert.equal(fastRes.exitCode, 0);
    assert.equal(fastRes.json.state, "completed");
    assert.equal(fastRes.json.reply, "Final fast");

    // Rotated interim surfacing: turn_started + segment 1 live in .stream.1.ndjson, segment 2 in active .stream.ndjson.
    const rotStart = fx.runRelay([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-interim-codex",
      "--file", "./prompt.md", "--wait", "0",
    ]);
    const rotActive = rotStart.json.binding.eventLogPath;
    const rotReq = rotStart.json.requestId;
    const rotPrev = rotActive.replace(/\.stream\.ndjson$/, ".stream.1.ndjson");
    writeFileSync(
      rotPrev,
      [
        JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_started", request_id: rotReq }),
        JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Pre-rotation seg 1" } } } }),
        JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", title: "grep" } } }),
      ].join("\n") + "\n",
    );
    writeFileSync(
      rotActive,
      [
        JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Post-rotation seg 2" } } } }),
        JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "usage_update", used: 200, size: 1000 } } }),
      ].join("\n") + "\n",
    );

    const rotInterim1 = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex",
      "--wait", "5", "--interval-ms", "50", "--interim-debounce-ms", "50",
    ]);
    assert.equal(rotInterim1.exitCode, 0);
    assert.equal(rotInterim1.json.state, "interim");
    assert.equal(rotInterim1.json.interimReply, "Pre-rotation seg 1\n\nPost-rotation seg 2");
    assert.equal(rotInterim1.json.deliveredInterimCount, 2);
    assert.equal(rotInterim1.json.recentTool, "grep");

    writeFileSync(
      rotActive,
      readFileSync(rotActive, "utf8") +
        JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Post-rotation final" } } } }) + "\n" +
        JSON.stringify({ schema: "acpx.session.journal.v1", type: "turn_result", request_id: rotReq, result: { status: "completed", stopReason: "end_turn" } }) + "\n",
    );
    const rotFinal = fx.runRelay([
      "poll", "--cwd", fx.repoDir, "--key", "issue-interim-codex",
      "--wait", "5", "--interval-ms", "50", "--interim-debounce-ms", "50",
    ]);
    assert.equal(rotFinal.exitCode, 0);
    assert.equal(rotFinal.json.state, "completed");
    assert.equal(rotFinal.json.reply, "Post-rotation final");
    assert.equal(rotFinal.json.binding.deliveredInterimCount, 0);
  });

  it("sanitizes Multica task env, temp/isolated dirs, harness markers, Git overrides, and cwd on zero-broker direct execution while keeping multica CLI task env intact", () => {
    const fx = createFakeEnv();
    const taskWsRoot = join(fx.root, "multica_ws");
    const taskCfgRoot = join(taskWsRoot, "task-1", "multica-config");
    const taskWorkdir = join(taskWsRoot, "task-1", "workdir");
    const taskTmpDir = join(fx.root, "multica-task-99999");
    mkdirSync(taskCfgRoot, { recursive: true });
    mkdirSync(taskWorkdir, { recursive: true });
    mkdirSync(taskTmpDir, { recursive: true });

    // Configure multica.json so `context` invokes fake `multica` CLI.
    writeFileSync(
      join(fx.repoDir, ".spectrail/docs/multica.json"),
      JSON.stringify({
        schemaVersion: 2,
        serverUrl: "https://multica.test",
        workspaceId: "ws-1",
        workspaceSlug: "test",
        bindingProperty: "SpecTrail",
        projects: {
          change: { projectId: "proj-change", summaryDocs: ["requirement.md"] },
        },
      }),
    );
    writeFileSync(
      join(fx.stateDir, "multica-db.json"),
      JSON.stringify({
        issues: {
          "iss-env": {
            id: "iss-env",
            identifier: "T-1",
            workspace_id: "ws-1",
            description: "hello",
            description_revision: 0,
            properties: [],
          },
        },
        calls: [],
      }),
    );

    const dirtyRelayEnv = {
      ...fx.env,
      MULTICA_TOKEN: "mat_ephemeral_turn1_token",
      MULTICA_TASK_ID: "task-turn-1",
      MULTICA_TASK_HOST_PROFILES: "false",
      MULTICA_TASK_CONFIG_ROOT: taskCfgRoot,
      MULTICA_TASK_WORKSPACES_ROOT: taskWsRoot,
      MULTICA_AGENT_ID: "agent-1",
      MULTICA_DAEMON_PORT: "19514",
      MULTICA_SERVER_URL: "https://multica.test",
      MULTICA_WORKSPACE_ID: "ws-1",
      MULTICA_DSH_SESSION_ROOT: "/home/u/.multica/dsh-sessions/1",
      MULTICA_CA_BUNDLE: "/etc/ssl/custom-ca.pem",
      TMPDIR: taskTmpDir,
      TMP: taskTmpDir,
      TEMP: taskTmpDir,
      CLAUDE_CODE_TMPDIR: taskTmpDir,
      GH_CONFIG_DIR: join(taskTmpDir, "gh-config"),
      GH_TOKEN: "ghs_managed_bot_ephemeral",
      DSH_AGENTS_HOME: "/home/u/.dsh/relay-agents-home",
      DSH_PROFILE: "multica",
      DSH_SESSION_ID: "dsh-sess-1",
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "sdk-cli",
      CLAUDE_CODE_SSE_PORT: "4567",
      CLAUDE_CODE_SESSION_ID: "cc-1",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CODEX_HOME: join(taskWsRoot, "task-1", "codex-home"),
      CODEX_THREAD_ID: "codex-thread-1",
      CODEX_SANDBOX: "seatbelt",
      CURSOR_DATA_DIR: join(taskWsRoot, "task-1", "cursor"),
      CURSOR_MCP_AUTH_SOURCE: "multica",
      CURSOR_AGENT: "1",
      CURSOR_CLI: "1",
      CURSOR_TRACE_ID: "trace-1",
      CURSOR_SESSION_ID: "csess-1",
      CURSOR_INVOKED_AS: "cursor-agent",
      OPENCLAW_CONFIG_PATH: "/home/u/.multica/openclaw/config.json",
      OPENCLAW_STATE_DIR: join(taskTmpDir, "openclaw-state"),
      OPENCLAW_HOME: join(taskWsRoot, "task-1", "openclaw-home"),
      OPENCLAW_WORKSPACE: "/home/u/.multica/openclaw-ws",
      OPENCLAW_PROFILE: "user-default",
      OPENCLAW_GATEWAY_URL: "https://openclaw.example",
      OPENCLAW_INCLUDE_ROOTS: `/opt/user-openclaw${delimiter}${join(taskWsRoot, "task-1", "oc")}${delimiter}/home/u/.multica/oc`,
      REASONIX_STATE_HOME: "/home/u/.multica/reasonix/state",
      HERMES_HOME: join(taskCfgRoot, "hermes"),
      GIT_DIR: "/bad/.git",
      GIT_WORK_TREE: "/bad/worktree",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.excludesFile",
      GIT_CONFIG_VALUE_0: "/bad/exclude",
      GIT_CONFIG_GLOBAL: join(taskTmpDir, "gitconfig"),
      GIT_CONFIG_SYSTEM: join(taskWsRoot, "system-gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      PWD: taskWorkdir,
      OLDPWD: "/some/other/dir",
      USER_CUSTOM_KEEP: "preserved-value",
    };

    // Run from a realistic Multica task workdir INSIDE taskWsRoot so relative non-path values
    // (e.g. OPENCLAW_PROFILE="user-default") are tested against production cwd layout.
    writeFileSync(join(taskWorkdir, "prompt.md"), "Hello clean world");
    writeFileSync(join(fx.relayCwd, "prompt.md"), "Hello clean world");
    const sendRes = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-env-clean", "--file", "./prompt.md", "--wait", "5", "--interval-ms", "50"],
      { cwd: taskWorkdir, env: dirtyRelayEnv },
    );
    assert.equal(sendRes.exitCode, 0, sendRes.raw);
    assert.equal(sendRes.json.state, "completed");
    assert.equal(sendRes.json.acpxTransport, "direct_sanitized");

    const acpxDb = JSON.parse(readFileSync(join(fx.stateDir, "acpx-db.json"), "utf8"));
    assert.ok(acpxDb.calls.length >= 2);
    for (const call of acpxDb.calls) {
      assert.equal(call.processCwd, fx.repoDir, "acpx must execute in target business repo cwd");
      assert.equal(call.env.MULTICA_TOKEN, undefined);
      assert.equal(call.env.MULTICA_TASK_ID, undefined);
      assert.equal(call.env.MULTICA_TASK_HOST_PROFILES, undefined);
      assert.equal(call.env.MULTICA_TASK_CONFIG_ROOT, undefined);
      assert.equal(call.env.MULTICA_TASK_WORKSPACES_ROOT, undefined);
      assert.equal(call.env.MULTICA_AGENT_ID, undefined);
      assert.equal(call.env.MULTICA_DAEMON_PORT, undefined);
      assert.equal(call.env.MULTICA_SERVER_URL, undefined);
      assert.equal(call.env.MULTICA_DSH_SESSION_ROOT, undefined);
      assert.equal(call.env.TMPDIR, undefined);
      assert.equal(call.env.TMP, undefined);
      assert.equal(call.env.TEMP, undefined);
      assert.equal(call.env.CLAUDE_CODE_TMPDIR, undefined);
      assert.equal(call.env.GH_CONFIG_DIR, undefined);
      assert.equal(call.env.GH_TOKEN, undefined);
      assert.equal(call.env.DSH_AGENTS_HOME, undefined);
      assert.equal(call.env.DSH_PROFILE, undefined);
      assert.equal(call.env.DSH_SESSION_ID, undefined);
      assert.equal(call.env.CLAUDECODE, undefined);
      assert.equal(call.env.CLAUDE_CODE_ENTRYPOINT, undefined);
      assert.equal(call.env.CLAUDE_CODE_SSE_PORT, undefined);
      assert.equal(call.env.CLAUDE_CODE_SESSION_ID, undefined);
      assert.equal(call.env.CODEX_HOME, undefined);
      assert.equal(call.env.CODEX_THREAD_ID, undefined);
      assert.equal(call.env.CODEX_SANDBOX, undefined);
      assert.equal(call.env.CURSOR_DATA_DIR, undefined);
      assert.equal(call.env.CURSOR_MCP_AUTH_SOURCE, undefined);
      assert.equal(call.env.CURSOR_AGENT, undefined);
      assert.equal(call.env.CURSOR_CLI, undefined);
      assert.equal(call.env.CURSOR_TRACE_ID, undefined);
      assert.equal(call.env.CURSOR_SESSION_ID, undefined);
      assert.equal(call.env.CURSOR_INVOKED_AS, undefined);
      assert.equal(call.env.OPENCLAW_CONFIG_PATH, undefined);
      assert.equal(call.env.OPENCLAW_STATE_DIR, undefined);
      assert.equal(call.env.OPENCLAW_HOME, undefined);
      assert.equal(call.env.OPENCLAW_WORKSPACE, undefined);
      assert.equal(call.env.REASONIX_STATE_HOME, undefined);
      assert.equal(call.env.HERMES_HOME, undefined);
      assert.equal(call.env.GIT_DIR, undefined);
      assert.equal(call.env.GIT_WORK_TREE, undefined);
      assert.equal(call.env.GIT_CONFIG_COUNT, undefined);
      assert.equal(call.env.GIT_CONFIG_KEY_0, undefined);
      assert.equal(call.env.GIT_CONFIG_VALUE_0, undefined);
      assert.equal(call.env.GIT_CONFIG_GLOBAL, undefined);
      assert.equal(call.env.GIT_CONFIG_SYSTEM, undefined);
      assert.equal(call.env.GIT_CONFIG_NOSYSTEM, undefined);
      assert.equal(call.env.OLDPWD, undefined);

      // Legitimate host config survives sanitization.
      assert.equal(call.env.MULTICA_CA_BUNDLE, "/etc/ssl/custom-ca.pem");
      assert.equal(call.env.CLAUDE_CODE_USE_BEDROCK, "1");
      assert.equal(call.env.OPENCLAW_INCLUDE_ROOTS, "/opt/user-openclaw");
      assert.equal(call.env.OPENCLAW_PROFILE, "user-default");
      assert.equal(call.env.OPENCLAW_GATEWAY_URL, "https://openclaw.example");
      assert.equal(call.env.USER_CUSTOM_KEEP, "preserved-value");
    }

    // GH_TOKEN=ghs_* is also stripped when MULTICA_TASK_ID is absent but mat_ token / task temp dir is present.
    const matOnlyEnv = {
      ...fx.env,
      MULTICA_TOKEN: "mat_without_task_id",
      GH_TOKEN: "ghs_managed_bot_no_task_id",
    };
    const matOnlyRes = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-env-clean", "--file", "./prompt.md", "--wait", "5", "--interval-ms", "50"],
      { env: matOnlyEnv },
    );
    assert.equal(matOnlyRes.exitCode, 0, matOnlyRes.raw);
    const matOnlyDb = JSON.parse(readFileSync(join(fx.stateDir, "acpx-db.json"), "utf8"));
    assert.equal(matOnlyDb.calls[matOnlyDb.calls.length - 1].env.GH_TOKEN, undefined);

    // Non-Multica user paths and personal GH_TOKEN survive sanitization.
    const hostPathsEnv = {
      ...fx.env,
      MULTICA_TASK_ID: "task-turn-2",
      MULTICA_TASK_WORKSPACES_ROOT: taskWsRoot,
      TMPDIR: "/custom/host-tmp",
      CODEX_HOME: "/custom/user-codex",
      GH_TOKEN: "ghp_personal_token",
    };
    const sendRes2 = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-env-clean", "--file", "./prompt.md", "--wait", "5", "--interval-ms", "50"],
      { env: hostPathsEnv },
    );
    assert.equal(sendRes2.exitCode, 0, sendRes2.raw);
    const acpxDb2 = JSON.parse(readFileSync(join(fx.stateDir, "acpx-db.json"), "utf8"));
    const lastCall = acpxDb2.calls[acpxDb2.calls.length - 1];
    assert.equal(lastCall.env.TMPDIR, "/custom/host-tmp");
    assert.equal(lastCall.env.CODEX_HOME, "/custom/user-codex");
    assert.equal(lastCall.env.GH_TOKEN, "ghp_personal_token");

    // Meanwhile, relay's own `context` call to `multica` CLI retains task MULTICA_TOKEN & MULTICA_TASK_ID.
    const ctxRes = fx.runRelay(
      ["context", "--cwd", fx.repoDir, "--key", "issue-env-clean", "--issue", "iss-env"],
      { env: dirtyRelayEnv },
    );
    assert.equal(ctxRes.exitCode, 0, ctxRes.raw);
    const multicaDb = JSON.parse(readFileSync(join(fx.stateDir, "multica-db.json"), "utf8"));
    assert.ok(multicaDb.calls.length >= 1);
    assert.equal(multicaDb.calls[0].multicaToken, "mat_ephemeral_turn1_token");
    assert.equal(multicaDb.calls[0].multicaTaskId, "task-turn-1");

    // Long HOME (>90 bytes so socket path >= 104B on POSIX) still falls back cleanly without EINVAL.
    const longHome = join(fx.root, "a".repeat(45), "b".repeat(45), "home");
    mkdirSync(longHome, { recursive: true });
    const longHomeRes = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-long-home", "--file", "./prompt.md", "--wait", "5", "--interval-ms", "50"],
      { env: { ...dirtyRelayEnv, HOME: longHome, USERPROFILE: longHome } },
    );
    assert.equal(longHomeRes.exitCode, 0, longHomeRes.raw);
    assert.equal(longHomeRes.json.acpxTransport, "direct_sanitized");
  });

  it("routes acpx through optional clean-host broker to preserve DSH-scrubbed host tokens, strips cross-repo PWD, and supports lifecycle", () => {
    const fx = createFakeEnv();
    const otherDir = join(fx.root, "other-repo");
    mkdirSync(otherDir, { recursive: true });

    const cleanHostEnv = {
      ...fx.env,
      HOST_API_TOKEN: "host-api-token-123",
      HOST_SECRET_KEY: "host-secret-key-456",
      PWD: otherDir,
      OLDPWD: "/stale/prev",
    };

    const statusBefore = fx.runRelay(["broker", "status"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(statusBefore.exitCode, 0);
    assert.equal(statusBefore.json.running, false);

    const started = fx.runRelay(["broker", "start"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(started.exitCode, 0, started.raw);
    assert.equal(started.json.action, "started");
    assert.equal(typeof started.json.pid, "number");
    assert.equal(started.json.protocolVersion, 1);
    fx.registerBrokerCleanup(cleanHostEnv, started.json.pid);

    // Idempotent second start returns already_running with same PID.
    const startedAgain = fx.runRelay(["broker", "start"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(startedAgain.exitCode, 0);
    assert.equal(startedAgain.json.action, "already_running");
    assert.equal(startedAgain.json.pid, started.json.pid);

    const statusLive = fx.runRelay(["broker", "status"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(statusLive.exitCode, 0);
    assert.equal(statusLive.json.running, true);
    assert.equal(statusLive.json.protocolCompatible, true);
    assert.equal(statusLive.json.pid, started.json.pid);

    // Relay task env lacks HOST_API_TOKEN / HOST_SECRET_KEY (as scrubbed by DSH) and carries dirty Multica task vars.
    const dirtyTaskEnv = {
      ...fx.env,
      MULTICA_TOKEN: "mat_turn1_revoked",
      MULTICA_TASK_ID: "task-broker-1",
      MULTICA_DAEMON_PORT: "19514",
      TMPDIR: join(fx.root, "multica-task-777"),
      DSH_AGENTS_HOME: "/bad/relay-home",
    };
    delete dirtyTaskEnv.HOST_API_TOKEN;
    delete dirtyTaskEnv.HOST_SECRET_KEY;

    writeFileSync(join(fx.relayCwd, "prompt.md"), "Run via clean host broker");
    const sendRes = fx.runRelay(
      ["send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-via-broker", "--file", "./prompt.md", "--wait", "5", "--interval-ms", "50"],
      { env: dirtyTaskEnv },
    );
    assert.equal(sendRes.exitCode, 0, sendRes.raw);
    assert.equal(sendRes.json.state, "completed");
    assert.equal(sendRes.json.acpxTransport, "broker");

    const acpxDb = JSON.parse(readFileSync(join(fx.stateDir, "acpx-db.json"), "utf8"));
    assert.ok(acpxDb.calls.length >= 2);
    for (const call of acpxDb.calls) {
      assert.equal(call.processCwd, fx.repoDir);
      assert.equal(call.env.HOST_API_TOKEN, "host-api-token-123");
      assert.equal(call.env.HOST_SECRET_KEY, "host-secret-key-456");
      assert.equal(call.env.MULTICA_TOKEN, undefined);
      assert.equal(call.env.MULTICA_TASK_ID, undefined);
      assert.equal(call.env.DSH_AGENTS_HOME, undefined);
      assert.notEqual(call.env.PWD, otherDir);
      assert.equal(call.env.OLDPWD, undefined);
    }

    const stopped = fx.runRelay(["broker", "stop"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(stopped.exitCode, 0, stopped.raw);
    assert.equal(stopped.json.action, "stopped");

    const statusAfter = fx.runRelay(["broker", "status"], { cwd: otherDir, env: cleanHostEnv });
    assert.equal(statusAfter.exitCode, 0);
    assert.equal(statusAfter.json.running, false);
    assert.equal(statusAfter.json.staleSocket, false);
  });

  it("refuses to start broker inside Multica task environment while allowing personal host MULTICA_TOKEN", () => {
    const fx = createFakeEnv();
    const unsafeCases = [
      { label: "MULTICA_TASK_ID", env: { ...fx.env, MULTICA_TASK_ID: "t-1" } },
      { label: "MULTICA_TASK_HOST_PROFILES", env: { ...fx.env, MULTICA_TASK_HOST_PROFILES: "false" } },
      { label: "mat_ MULTICA_TOKEN", env: { ...fx.env, MULTICA_TOKEN: "mat_ephemeral_token" } },
      { label: "MULTICA_AGENT_ID", env: { ...fx.env, MULTICA_AGENT_ID: "a-1" } },
      { label: "MULTICA_DAEMON_PORT", env: { ...fx.env, MULTICA_DAEMON_PORT: "19514" } },
      { label: "MULTICA_DSH_SESSION_ROOT", env: { ...fx.env, MULTICA_DSH_SESSION_ROOT: "/tmp/dsh" } },
      { label: "DSH_SESSION_ROOT", env: { ...fx.env, DSH_SESSION_ROOT: "/tmp/dsh-sess" } },
      { label: "DSH_PROFILE=multica", env: { ...fx.env, DSH_PROFILE: "multica" } },
      { label: "multica-task TMPDIR", env: { ...fx.env, TMPDIR: "/tmp/multica-task-42" } },
    ];
    for (const tc of unsafeCases) {
      const res = fx.runRelay(["broker", "start"], { cwd: fx.root, env: tc.env });
      assert.equal(res.exitCode, 1, `expected failure for ${tc.label}`);
      assert.equal(res.json?.errorCode, "BROKER_ENV_UNSAFE", `wrong code for ${tc.label}: ${res.raw}`);
    }

    // Ancestor .multica/daemon_task_context.json blocks startup.
    const nestedDir = join(fx.root, "task-tree", "sub", "deep");
    mkdirSync(join(fx.root, "task-tree", ".multica"), { recursive: true });
    mkdirSync(nestedDir, { recursive: true });
    writeFileSync(join(fx.root, "task-tree", ".multica", "daemon_task_context.json"), JSON.stringify({ issue_id: "i-1" }));
    const markerRes = fx.runRelay(["broker", "start"], { cwd: nestedDir, env: fx.env });
    assert.equal(markerRes.exitCode, 1);
    assert.equal(markerRes.json?.errorCode, "BROKER_ENV_UNSAFE");

    // Ancestor .managed_env.json at depth >= 2 blocks startup.
    const managedParent = join(fx.root, "managed-task");
    const managedDeep = join(managedParent, "workdir", "nested");
    mkdirSync(managedDeep, { recursive: true });
    writeFileSync(join(managedParent, ".managed_env.json"), JSON.stringify({ issue_id: "i-2" }));
    const managedRes = fx.runRelay(["broker", "run"], { cwd: managedDeep, env: fx.env });
    assert.equal(managedRes.exitCode, 1);
    assert.equal(managedRes.json?.errorCode, "BROKER_ENV_UNSAFE");

    // Personal (non-mat_) MULTICA_TOKEN in clean host env is allowed.
    const personalEnv = { ...fx.env, MULTICA_TOKEN: "mul_personal_pat_token" };
    const okRes = fx.runRelay(["broker", "start"], { cwd: fx.root, env: personalEnv });
    assert.equal(okRes.exitCode, 0, okRes.raw);
    assert.equal(okRes.json.action, "started");
    fx.registerBrokerCleanup(personalEnv, okRes.json.pid);
  });

  it("handles concurrent multi-session broker requests without head-of-line blocking, aborts child on client disconnect, and exits cleanly on SIGTERM", async () => {
    const fx = createFakeEnv();
    const started = fx.runRelay(["broker", "start"], { cwd: fx.root, env: fx.env });
    assert.equal(started.exitCode, 0, started.raw);
    fx.registerBrokerCleanup(fx.env, started.json.pid);

    writeFileSync(join(fx.relayCwd, "prompt-a.md"), "Slow task A");
    writeFileSync(join(fx.relayCwd, "prompt-b.md"), "Fast task B");
    writeFileSync(
      join(fx.stateDir, "acpx-config.json"),
      JSON.stringify({ delayBySession: { "issue-conc-a": 700, "issue-conc-b": 0 } }),
    );

    const t0 = Date.now();
    const pA = fx.runRelayAsync([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-conc-a",
      "--file", "./prompt-a.md", "--wait", "5", "--interval-ms", "50",
    ]).then((r) => ({ ...r, finishedAt: Date.now() - t0 }));
    await new Promise((r) => setTimeout(r, 80));
    const pB = fx.runRelayAsync([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-conc-b",
      "--file", "./prompt-b.md", "--wait", "5", "--interval-ms", "50",
    ]).then((r) => ({ ...r, finishedAt: Date.now() - t0 }));

    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA.exitCode, 0, resA.raw);
    assert.equal(resB.exitCode, 0, resB.raw);
    assert.equal(resA.json.acpxTransport, "broker");
    assert.equal(resB.json.acpxTransport, "broker");
    assert.ok(
      resB.finishedAt < resA.finishedAt,
      `fast session B (${resB.finishedAt}ms) must complete before slow session A (${resA.finishedAt}ms)`,
    );

    // Client disconnect cancels in-flight short-lived acpx child promptly.
    const slowPidFile = join(fx.stateDir, "slow-child.pid");
    writeFileSync(
      join(fx.stateDir, "acpx-config.json"),
      JSON.stringify({
        delayBySession: { "issue-disconnect": 15_000 },
        pidFileBySession: { "issue-disconnect": slowPidFile },
      }),
    );
    const clientProc = spawn(
      process.execPath,
      [RELAY_BIN, "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-disconnect", "--file", "./prompt-a.md", "--wait", "5"],
      { cwd: fx.relayCwd, env: fx.env, stdio: "ignore" },
    );
    const waitPidDeadline = Date.now() + 3_000;
    while (!existsSync(slowPidFile) && Date.now() < waitPidDeadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(existsSync(slowPidFile), "broker should have spawned slow acpx child");
    const childPid = Number(readFileSync(slowPidFile, "utf8").trim());
    assert.ok(Number.isInteger(childPid) && childPid > 0);

    clientProc.kill("SIGKILL");
    const exitDeadline = Date.now() + 4_000;
    let alive = true;
    while (Date.now() < exitDeadline) {
      try {
        process.kill(childPid, 0);
      } catch {
        alive = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(alive, false, `in-flight acpx child pid=${childPid} should be terminated on client disconnect`);

    // Stop detached broker and verify foreground `broker run` exits cleanly and unlinks socket on SIGTERM.
    const stop1 = fx.runRelay(["broker", "stop"], { cwd: fx.root, env: fx.env });
    assert.equal(stop1.exitCode, 0);

    const fgProc = spawn(process.execPath, [RELAY_BIN, "broker", "run"], {
      cwd: fx.root,
      env: fx.env,
      stdio: "ignore",
    });
    brokerCleanups.push(async () => {
      try {
        fgProc.kill("SIGKILL");
      } catch {
        // already exited
      }
    });
    const sockPath = join(fx.homeDir, ".acpx", "relay-broker.sock");
    const readyDeadline = Date.now() + 3_000;
    while (Date.now() < readyDeadline) {
      const st = fx.runRelay(["broker", "status"], { cwd: fx.root, env: fx.env });
      if (st.json?.running) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const fgExit = new Promise((resolveExit) => fgProc.once("exit", (code) => resolveExit(code)));
    fgProc.kill("SIGTERM");
    const exitCode = await fgExit;
    assert.equal(exitCode, 0);
    assert.equal(existsSync(sockPath), false, "SIGTERM graceful shutdown must unlink socket");
  });

  it("recovers stale socket, fails closed on protocol mismatch and post-connect EOF without double-submit, and validates broker RPC args", async () => {
    const fx = createFakeEnv();
    const acpxDir = join(fx.homeDir, ".acpx");
    const sockPath = join(acpxDir, "relay-broker.sock");
    mkdirSync(acpxDir, { recursive: true });

    // 1. Stale dead socket created by a killed listener -> broker status sees staleSocket, broker start recovers.
    const staleMaker = spawn(
      process.execPath,
      [
        "-e",
        `const net = require("node:net"); const s = net.createServer(); s.listen(${JSON.stringify(sockPath)}, () => { console.log("READY"); });`,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    await new Promise((resolveReady, rejectReady) => {
      staleMaker.stdout.once("data", () => resolveReady());
      staleMaker.once("exit", () => rejectReady(new Error("staleMaker exited prematurely")));
    });
    staleMaker.kill("SIGKILL");
    await new Promise((r) => staleMaker.once("exit", r));
    assert.ok(existsSync(sockPath), "SIGKILL should leave a stale socket behind");

    const staleStatus = fx.runRelay(["broker", "status"], { cwd: fx.root, env: fx.env });
    assert.equal(staleStatus.exitCode, 0);
    assert.equal(staleStatus.json.running, false);
    assert.equal(staleStatus.json.staleSocket, true);

    const recovered = fx.runRelay(["broker", "start"], { cwd: fx.root, env: fx.env });
    assert.equal(recovered.exitCode, 0, recovered.raw);
    assert.equal(recovered.json.action, "started");
    fx.registerBrokerCleanup(fx.env, recovered.json.pid);

    // 2. Direct invalid RPC arguments rejected with BROKER_INVALID_REQUEST.
    const rawRpc = (payload) =>
      new Promise((resolveRpc, rejectRpc) => {
        const sock = createConnection(sockPath);
        let buf = "";
        sock.on("connect", () => sock.write(`${JSON.stringify(payload)}\n`));
        sock.on("data", (d) => {
          buf += d.toString("utf8");
          if (buf.includes("\n")) {
            sock.destroy();
            resolveRpc(JSON.parse(buf.slice(0, buf.indexOf("\n"))));
          }
        });
        sock.on("error", rejectRpc);
      });

    const badAgent = await rawRpc({ protocolVersion: 1, op: "acpx", action: "status", cwd: fx.repoDir, agent: "--evil", sessionKey: "s1" });
    assert.equal(badAgent.ok, false);
    assert.equal(badAgent.errorCode, "BROKER_INVALID_REQUEST");

    const badCwd = await rawRpc({ protocolVersion: 1, op: "acpx", action: "status", cwd: "relative/path", agent: "codex", sessionKey: "s1" });
    assert.equal(badCwd.ok, false);
    assert.equal(badCwd.errorCode, "BROKER_INVALID_REQUEST");

    const badPrompt = await rawRpc({ protocolVersion: 1, op: "acpx", action: "prompt", cwd: fx.repoDir, agent: "codex", sessionKey: "s1", promptFile: fx.repoDir });
    assert.equal(badPrompt.ok, false);
    assert.equal(badPrompt.errorCode, "BROKER_INVALID_REQUEST");

    assert.equal(fx.runRelay(["broker", "stop"], { cwd: fx.root, env: fx.env }).exitCode, 0);

    // 3. Protocol v99 fake broker -> send & broker start fail closed (0 local acpx calls), while status & stop work cross-version!
    const v99Server = createServer((socket) => {
      let buf = "";
      socket.on("data", (d) => {
        buf += d.toString("utf8");
        if (!buf.includes("\n")) return;
        const req = JSON.parse(buf.slice(0, buf.indexOf("\n")));
        if (req.op === "ping") {
          socket.end(JSON.stringify({ protocolVersion: 99, ok: true, pid: 99999999, startedAt: "2026-01-01T00:00:00Z", endpoint: sockPath, scriptPath: "/old/relay.mjs", inFlight: 0 }) + "\n");
        } else if (req.op === "shutdown") {
          socket.end(JSON.stringify({ protocolVersion: 99, ok: true, pid: 99999999 }) + "\n", () => {
            v99Server.close();
          });
        } else {
          socket.end(JSON.stringify({ protocolVersion: 99, ok: false, errorCode: "BROKER_PROTOCOL_MISMATCH", error: "version mismatch" }) + "\n");
        }
      });
    });
    await new Promise((r) => v99Server.listen(sockPath, r));
    brokerCleanups.push(async () => {
      try { v99Server.close(); } catch { /* ignore */ }
    });

    writeFileSync(join(fx.relayCwd, "prompt.md"), "Must not fallback on mismatch");
    const mismatchSend = await fx.runRelayAsync([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-v99", "--file", "./prompt.md", "--wait", "5",
    ]);
    assert.equal(mismatchSend.exitCode, 1);
    assert.equal(mismatchSend.json?.errorCode, "BROKER_PROTOCOL_MISMATCH");
    assert.equal(existsSync(join(fx.stateDir, "acpx-db.json")), false, "must NOT fall back to local acpx on protocol mismatch");

    const mismatchStart = await fx.runRelayAsync(["broker", "start"], { cwd: fx.root, env: fx.env });
    assert.equal(mismatchStart.exitCode, 1);
    assert.equal(mismatchStart.json?.errorCode, "BROKER_PROTOCOL_MISMATCH");

    const mismatchStatus = await fx.runRelayAsync(["broker", "status"], { cwd: fx.root, env: fx.env });
    assert.equal(mismatchStatus.exitCode, 0);
    assert.equal(mismatchStatus.json.running, true);
    assert.equal(mismatchStatus.json.protocolVersion, 99);
    assert.equal(mismatchStatus.json.protocolCompatible, false);

    const mismatchStop = await fx.runRelayAsync(["broker", "stop"], { cwd: fx.root, env: fx.env });
    assert.equal(mismatchStop.exitCode, 0);
    assert.equal(mismatchStop.json.action, "stopped");

    // 4. Post-connect EOF during cmdSend `showAcpxSession` must NOT be swallowed by catch {} and must NOT fall back to local acpx.
    const eofServer = createServer((socket) => {
      let buf = "";
      socket.on("data", (d) => {
        buf += d.toString("utf8");
        if (!buf.includes("\n")) return;
        const req = JSON.parse(buf.slice(0, buf.indexOf("\n")));
        if (req.op === "acpx" && req.action === "ensure") {
          socket.end(JSON.stringify({ protocolVersion: 1, ok: true, result: { acpxRecordId: "rec-eof", acpxSessionId: "acp-eof" } }) + "\n");
        } else {
          socket.destroy();
        }
      });
    });
    await new Promise((r) => eofServer.listen(sockPath, r));
    brokerCleanups.push(async () => {
      try { eofServer.close(); } catch { /* ignore */ }
    });

    const eofSend = await fx.runRelayAsync([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-eof-show", "--file", "./prompt.md", "--wait", "5",
    ]);
    assert.equal(eofSend.exitCode, 1);
    assert.equal(eofSend.json?.errorCode, "BROKER_UNAVAILABLE");
    assert.equal(existsSync(join(fx.stateDir, "acpx-db.json")), false, "post-connect EOF during show must not fall back to local acpx");
    await new Promise((r) => eofServer.close(r));

    // 5. Server-originated BROKER_OVERLOADED / BROKER_SHUTTING_DOWN include manual restart hint (CR-004).
    const overloadedServer = createServer((socket) => {
      let buf = "";
      socket.on("data", (d) => {
        buf += d.toString("utf8");
        if (!buf.includes("\n")) return;
        socket.end(
          JSON.stringify({
            protocolVersion: 1,
            ok: false,
            errorCode: "BROKER_OVERLOADED",
            error: "Relay broker concurrency limit (64) reached.",
          }) + "\n",
        );
      });
    });
    await new Promise((r) => overloadedServer.listen(sockPath, r));
    brokerCleanups.push(async () => {
      try { overloadedServer.close(); } catch { /* ignore */ }
    });
    const overloadedSend = await fx.runRelayAsync([
      "send", "--cwd", fx.repoDir, "--agent", "codex", "--key", "issue-overloaded", "--file", "./prompt.md", "--wait", "5",
    ]);
    assert.equal(overloadedSend.exitCode, 1);
    assert.equal(overloadedSend.json?.errorCode, "BROKER_OVERLOADED");
    assert.match(overloadedSend.json?.error ?? "", /broker stop.*broker start/);
    await new Promise((r) => overloadedServer.close(r));

    // 6. Live hung/non-responding listener socket: status/start/run/stop MUST fail closed without unlinking socket (CR-001).
    const hungSockets = [];
    const hungServer = createServer((socket) => {
      hungSockets.push(socket);
      // Intentionally accept and never reply.
    });
    await new Promise((r) => hungServer.listen(sockPath, r));
    brokerCleanups.push(async () => {
      for (const s of hungSockets) s.destroy();
      try { hungServer.close(); } catch { /* ignore */ }
    });

    const hungStart = await fx.runRelayAsync(["broker", "start"], { cwd: fx.root, env: fx.env });
    assert.equal(hungStart.exitCode, 1);
    assert.equal(hungStart.json?.errorCode, "BROKER_TIMEOUT");
    assert.equal(existsSync(sockPath), true, "hung live socket must NOT be unlinked by broker start");

    const hungRun = await fx.runRelayAsync(["broker", "run"], { cwd: fx.root, env: fx.env });
    assert.equal(hungRun.exitCode, 1);
    assert.equal(hungRun.json?.errorCode, "BROKER_TIMEOUT");
    assert.equal(existsSync(sockPath), true, "hung live socket must NOT be unlinked by broker run");

    const hungStatus = await fx.runRelayAsync(["broker", "status"], { cwd: fx.root, env: fx.env });
    assert.equal(hungStatus.exitCode, 1);
    assert.equal(hungStatus.json?.errorCode, "BROKER_TIMEOUT");
    assert.equal(existsSync(sockPath), true, "hung live socket must NOT be unlinked by broker status");

    const hungStop = await fx.runRelayAsync(["broker", "stop"], { cwd: fx.root, env: fx.env });
    assert.equal(hungStop.exitCode, 1);
    assert.equal(hungStop.json?.errorCode, "BROKER_TIMEOUT");
    assert.equal(existsSync(sockPath), true, "hung live socket must NOT be unlinked by broker stop");

    for (const s of hungSockets) s.destroy();
    await new Promise((r) => hungServer.close(r));

    // 7. Non-socket file at endpoint and POSIX sun_path >= 104B surface explicit BROKER_INVALID_REQUEST (CR-002).
    writeFileSync(sockPath, "not-a-socket");
    const nonSocketStart = fx.runRelay(["broker", "start"], { cwd: fx.root, env: fx.env });
    assert.equal(nonSocketStart.exitCode, 1);
    assert.equal(nonSocketStart.json?.errorCode, "BROKER_INVALID_REQUEST");
    assert.match(nonSocketStart.json?.error ?? "", /non-socket/i);
    assert.equal(readFileSync(sockPath, "utf8"), "not-a-socket", "must never delete non-socket file");
    rmSync(sockPath, { force: true });

    const longHome = join(fx.root, "x".repeat(45), "y".repeat(45), "home");
    mkdirSync(longHome, { recursive: true });
    const longStart = fx.runRelay(["broker", "start"], { cwd: fx.root, env: { ...fx.env, HOME: longHome, USERPROFILE: longHome } });
    assert.equal(longStart.exitCode, 1);
    assert.equal(longStart.json?.errorCode, "BROKER_INVALID_REQUEST");
    assert.match(longStart.json?.error ?? "", /sun_path/i);
  });

  it("keeps cli.mjs completely isolated from relay helper code", () => {
    assert.ok(existsSync(RELAY_BIN), "relay.mjs should exist");
    const cliSource = readFileSync(CLI_BIN, "utf8");
    assert.ok(!cliSource.includes("multica-bindings"), "cli.mjs must not bundle relay bindings logic");
    assert.ok(!cliSource.includes("link-trail"), "cli.mjs must not expose relay link-trail");
    assert.ok(!cliSource.includes("relay-broker.sock"), "cli.mjs must not bundle relay broker logic");
  });
});
