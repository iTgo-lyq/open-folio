// packages/plugin/src/hook.ts
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as existsSync3, mkdirSync as mkdirSync2, readFileSync as readFileSync3, renameSync as renameSync2, rmSync as rmSync2, statSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname as dirname3, join as join3, resolve as resolve3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// packages/plugin/src/trails.ts
import { execFile } from "node:child_process";
import { existsSync as existsSync2, lstatSync, readdirSync, readFileSync as readFileSync2 } from "node:fs";
import { basename, dirname as dirname2, join as join2, resolve as resolve2, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// packages/core/src/errors.ts
var SpecTrailError = class extends Error {
  code;
  retryable;
  exitCode;
  completedSteps;
  nextCommand;
  constructor(options) {
    super(options.message);
    this.name = "SpecTrailError";
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.exitCode = options.exitCode ?? 1;
    this.completedSteps = options.completedSteps;
    this.nextCommand = options.nextCommand;
  }
  toPayload() {
    const error = {
      code: this.code,
      message: this.message,
      retryable: this.retryable
    };
    if (this.completedSteps && this.completedSteps.length > 0) {
      error.completedSteps = this.completedSteps;
    }
    if (this.nextCommand) {
      error.nextCommand = this.nextCommand;
    }
    return { ok: false, error };
  }
};

// packages/core/src/validation.ts
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function isSafeRelativePath(value) {
  if (!isNonEmptyString(value) || value !== value.trim()) return false;
  if (value.startsWith("/") || value.includes("\\") || /^[a-zA-Z]:/.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const parts = value.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return true;
}

// packages/core/src/storage/r2.ts
var FULL_GET_VERIFY_MAX_BYTES = 10 * 1024 * 1024;

// packages/core/src/prototypes.ts
var VIEWPORT_KEYS = ["pc", "ipad", "mobile"];
var VIEWPORT_KEY_SET = new Set(VIEWPORT_KEYS);
var THEME_KEYS = ["light", "dark"];
var THEME_KEY_SET = new Set(THEME_KEYS);

// packages/core/src/multica/client.ts
var MAX_BUFFER_BYTES = 8 * 1024 * 1024;

// packages/core/src/multica/lock.ts
var MULTICA_LOCK_FILENAME = "multica-sync-failed.json";
var MULTICA_LOCK_REL_PATH = `.spectrail/${MULTICA_LOCK_FILENAME}`;

// packages/core/src/user-config.ts
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
var PLUGIN_HOSTS = ["antigravity", "codex"];
var DEFAULT_CLI_REL_PATH = ".agents/skills/spec-trail/cli.mjs";
var SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
var HOST_SET = new Set(PLUGIN_HOSTS);
function isValidOrigin(value) {
  return typeof value === "string" && value.trim().length > 0 && !/\s/.test(value);
}
function isValidSemver(value) {
  return typeof value === "string" && SEMVER_RE.test(value);
}
function normalizeSafeRelativePath(value) {
  return posix.normalize(value.trim().replaceAll("\\", "/"));
}
function parsePluginHostList(values, label = "hosts") {
  if (!Array.isArray(values)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `${label} 必须是字符串数组。`
    });
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of values) {
    if (typeof item !== "string" || !HOST_SET.has(item.trim())) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `不支持的宿主：${String(item)}（可选：${PLUGIN_HOSTS.join(", ")}）`
      });
    }
    const host = item.trim();
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}
function getUserConfigPath(overridePath) {
  if (overridePath && overridePath.trim()) {
    return resolve(overridePath.trim());
  }
  const envPath = process.env.SPECTRAIL_CONFIG?.trim();
  if (envPath) {
    return resolve(envPath);
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? resolve(xdg) : join(homedir(), ".config");
  return join(base, "spectrail", "config.json");
}
function validateInstalledState(raw) {
  if (raw === void 0) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "plugin.installed 必须是对象。" };
  }
  const obj = raw;
  if (!isValidOrigin(obj.origin)) return { error: "plugin.installed.origin 必须是非空标识符。" };
  if (!isValidSemver(obj.version)) return { error: "plugin.installed.version 必须是合法 SemVer。" };
  if (!isValidSemver(obj.upstreamBaseVersion)) {
    return { error: "plugin.installed.upstreamBaseVersion 必须是合法 SemVer。" };
  }
  if (!Array.isArray(obj.hosts)) return { error: "plugin.installed.hosts 必须是宿主数组。" };
  let hosts;
  try {
    hosts = parsePluginHostList(obj.hosts, "plugin.installed.hosts");
  } catch (err) {
    return { error: err.message };
  }
  if (typeof obj.updatedAt !== "string" || !obj.updatedAt.trim()) {
    return { error: "plugin.installed.updatedAt 必须是非空时间字符串。" };
  }
  return {
    value: {
      origin: obj.origin,
      version: obj.version,
      upstreamBaseVersion: obj.upstreamBaseVersion,
      hosts,
      updatedAt: obj.updatedAt
    }
  };
}
function validateUpdateCheckConfig(raw) {
  if (raw === void 0) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "updateCheck 字段必须是对象。" };
  }
  const obj = raw;
  if (obj.enabled !== void 0 && typeof obj.enabled !== "boolean") {
    return { error: "updateCheck.enabled 必须是布尔值。" };
  }
  if (obj.ignoredVersion !== void 0 && !isValidSemver(obj.ignoredVersion)) {
    return {
      error: `updateCheck.ignoredVersion 必须是合法 SemVer：${String(obj.ignoredVersion)}`
    };
  }
  const out = {};
  if (typeof obj.enabled === "boolean") out.enabled = obj.enabled;
  if (typeof obj.ignoredVersion === "string") out.ignoredVersion = obj.ignoredVersion;
  return { value: out };
}
function validateUserConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: null, error: "配置文件根节点必须是 JSON 对象。" };
  }
  const obj = raw;
  if (obj.schemaVersion !== 1) {
    return { config: null, error: `不支持的 schemaVersion：${String(obj.schemaVersion)}（期望 1）。` };
  }
  const updateCheckRes = validateUpdateCheckConfig(obj.updateCheck);
  if (updateCheckRes.error) {
    return { config: null, error: updateCheckRes.error };
  }
  if (obj.plugin === void 0) {
    return {
      config: {
        schemaVersion: 1,
        ...updateCheckRes.value !== void 0 ? { updateCheck: updateCheckRes.value } : {}
      },
      error: null
    };
  }
  if (!obj.plugin || typeof obj.plugin !== "object" || Array.isArray(obj.plugin)) {
    return { config: null, error: "plugin 字段必须是对象。" };
  }
  const p = obj.plugin;
  if (typeof p.enabled !== "boolean") {
    return { config: null, error: "plugin.enabled 必须是布尔值。" };
  }
  if (!Array.isArray(p.hosts)) {
    return { config: null, error: "plugin.hosts 必须是数组。" };
  }
  let hosts;
  try {
    hosts = parsePluginHostList(p.hosts, "plugin.hosts");
  } catch (err) {
    return { config: null, error: err.message };
  }
  if (p.enabled && hosts.length === 0) {
    return { config: null, error: "plugin.enabled 为 true 时，plugin.hosts 不能为空。" };
  }
  if (p.enabled && !isValidOrigin(p.preferredOrigin)) {
    return { config: null, error: "plugin.enabled 为 true 时，plugin.preferredOrigin 必须是非空标识符。" };
  }
  if (p.preferredOrigin !== void 0 && !isValidOrigin(p.preferredOrigin)) {
    return { config: null, error: "plugin.preferredOrigin 必须是非空标识符。" };
  }
  let cliPriority;
  if (p.cliPriority !== void 0) {
    if (!Array.isArray(p.cliPriority)) {
      return { config: null, error: "plugin.cliPriority 必须是相对路径字符串数组。" };
    }
    const seen = /* @__PURE__ */ new Set();
    cliPriority = [];
    for (const item of p.cliPriority) {
      if (!isSafeRelativePath(item)) {
        return { config: null, error: `plugin.cliPriority 含非法路径：${String(item)}` };
      }
      const norm = normalizeSafeRelativePath(item);
      if (!seen.has(norm)) {
        seen.add(norm);
        cliPriority.push(norm);
      }
    }
  }
  let ignoredUpstreamVersion;
  if (p.ignoredUpstreamVersion !== void 0) {
    if (!isValidSemver(p.ignoredUpstreamVersion)) {
      return {
        config: null,
        error: `plugin.ignoredUpstreamVersion 必须是合法 SemVer：${String(p.ignoredUpstreamVersion)}`
      };
    }
    ignoredUpstreamVersion = p.ignoredUpstreamVersion;
  }
  const inst = validateInstalledState(p.installed);
  if (inst.error) {
    return { config: null, error: inst.error };
  }
  const pluginCfg = {
    enabled: p.enabled,
    hosts,
    ...typeof p.preferredOrigin === "string" ? { preferredOrigin: p.preferredOrigin } : {},
    ...cliPriority && cliPriority.length > 0 ? { cliPriority } : {},
    ...ignoredUpstreamVersion ? { ignoredUpstreamVersion } : {},
    ...inst.value ? { installed: inst.value } : {}
  };
  return {
    config: {
      schemaVersion: 1,
      plugin: pluginCfg,
      ...updateCheckRes.value !== void 0 ? { updateCheck: updateCheckRes.value } : {}
    },
    error: null
  };
}
function readUserConfig(overridePath) {
  const path = getUserConfigPath(overridePath);
  if (!existsSync(path)) {
    return { exists: false, path, config: null, error: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      exists: true,
      path,
      config: null,
      error: `JSON 解析失败：${err.message}`
    };
  }
  const { config, error } = validateUserConfig(parsed);
  return { exists: true, path, config, error };
}

// packages/core/src/update-check.ts
var UPDATE_CHECK_TTL_MS = 3 * 60 * 60 * 1e3;
var UPDATE_CHECK_FAILURE_TTL_MS = 15 * 60 * 1e3;

// packages/plugin/src/trails.ts
var execFileAsync = promisify(execFile);
function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync2(filePath, "utf8"));
  } catch {
    return null;
  }
}
function getCliCandidates() {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (candidate) => {
    if (!isSafeRelativePath(candidate)) return;
    const norm = normalizeSafeRelativePath(candidate);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };
  const userCfg = readUserConfig();
  if (!userCfg.error && userCfg.config?.plugin?.cliPriority) {
    for (const p of userCfg.config.plugin.cliPriority) add(p);
  }
  try {
    const metaPath = fileURLToPath(new URL("./meta.json", import.meta.url));
    const meta = readJsonSafe(metaPath);
    if (meta && Array.isArray(meta.cliPriority)) {
      for (const p of meta.cliPriority) add(p);
    }
  } catch {
  }
  add(DEFAULT_CLI_REL_PATH);
  return out;
}
function resolveRepoCliPath(workspacePath) {
  const rootAbs = resolve2(workspacePath);
  for (const relPath of getCliCandidates()) {
    const absPath = resolve2(rootAbs, relPath);
    if (!absPath.startsWith(`${rootAbs}${sep}`)) continue;
    if (existsSync2(absPath)) {
      return { relPath, absPath };
    }
  }
  return null;
}
var CLI_STATUS_ARGS = ["status", "--json", "--skip-plugin-check"];

// packages/plugin/src/hook.ts
var __filename = fileURLToPath2(import.meta.url);
var PLUGIN_DATA = process.env.PLUGIN_DATA || join3(homedir2(), ".gemini", "antigravity", "plugin_data", "spectrail-trails");
var PREFETCH_DIR = join3(PLUGIN_DATA, "prefetch");
var SESSIONS_FILE = join3(PLUGIN_DATA, "sessions.json");
function recordSessionWorkspace(conversationId, workspacePath, isSpecTrail) {
  if (!conversationId || !workspacePath) return;
  try {
    mkdirSync2(PLUGIN_DATA, { recursive: true });
    let sessions = {};
    if (existsSync3(SESSIONS_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync3(SESSIONS_FILE, "utf8"));
        if (parsed && typeof parsed === "object") sessions = parsed;
      } catch {
        sessions = {};
      }
    }
    const normalized = resolve3(workspacePath);
    const prev = sessions[conversationId];
    const now = Date.now();
    if (prev && prev.workspacePath === normalized && prev.isSpecTrail === isSpecTrail && now - (prev.updatedAt ?? 0) < 6e4) {
      return;
    }
    sessions[conversationId] = {
      workspacePath: normalized,
      isSpecTrail,
      updatedAt: now
    };
    const entries = Object.entries(sessions).sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0)).slice(0, 200);
    const tmpFile = `${SESSIONS_FILE}.${process.pid}.${now}.tmp`;
    let renamed = false;
    try {
      writeFileSync2(tmpFile, JSON.stringify(Object.fromEntries(entries), null, 2), "utf8");
      renameSync2(tmpFile, SESSIONS_FILE);
      renamed = true;
    } finally {
      if (!renamed) rmSync2(tmpFile, { force: true });
    }
  } catch {
  }
}
function getCachePaths(workspacePath) {
  const hash = createHash("sha256").update(resolve3(workspacePath)).digest("hex").slice(0, 16);
  return {
    cacheFile: join3(PREFETCH_DIR, `${hash}.json`),
    lockFile: join3(PREFETCH_DIR, `${hash}.lock`)
  };
}
function runPrefetchWorker(workspacePath) {
  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) return;
  mkdirSync2(PREFETCH_DIR, { recursive: true });
  const { cacheFile, lockFile } = getCachePaths(workspacePath);
  writeFileSync2(lockFile, `${process.pid}
`, "utf8");
  const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    const stdout = execFileSync("node", [resolvedCli.absPath, ...CLI_STATUS_ARGS], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: 2e4,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    writeFileSync2(
      tmpFile,
      JSON.stringify({
        timestamp: Date.now(),
        workspacePath: resolve3(workspacePath),
        cliRelPath: resolvedCli.relPath,
        ok: true,
        stdout,
        stderr: ""
      }),
      "utf8"
    );
    renameSync2(tmpFile, cacheFile);
  } catch (err) {
    const execErr = err;
    writeFileSync2(
      tmpFile,
      JSON.stringify({
        timestamp: Date.now(),
        workspacePath: resolve3(workspacePath),
        cliRelPath: resolvedCli.relPath,
        ok: false,
        stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
        stderr: typeof execErr.stderr === "string" ? execErr.stderr : "",
        message: execErr.message || "",
        killed: Boolean(execErr.killed)
      }),
      "utf8"
    );
    renameSync2(tmpFile, cacheFile);
  } finally {
    rmSync2(tmpFile, { force: true });
    rmSync2(lockFile, { force: true });
  }
}
function isSpecTrailRepo(dirPath) {
  try {
    return statSync(join3(dirPath, ".spectrail", "workflow.json")).isFile() || statSync(join3(dirPath, ".spectrail", "docs")).isDirectory();
  } catch {
    return false;
  }
}
function findSpecTrailRootUpwards(startDir) {
  if (!startDir) return null;
  let cur = resolve3(startDir);
  for (let i = 0; i < 10; i++) {
    if (isSpecTrailRepo(cur)) return cur;
    const parent = dirname3(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}
function resolvePrimaryWorkspace(payload) {
  const candidates = [
    ...Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [],
    payload.cwd
  ].filter((d) => typeof d === "string" && d.trim().length > 0);
  for (const dir of candidates) {
    const match = findSpecTrailRootUpwards(dir);
    if (match) {
      return { specTrailRoot: match, rawWorkspace: match };
    }
  }
  const raw = candidates[0] ? resolve3(candidates[0]) : null;
  return { specTrailRoot: null, rawWorkspace: raw };
}
function isTrailCardTrigger(rawInput) {
  const text = (rawInput || "").trim();
  if (!text) return false;
  const bareMatch = text.match(/^(?:@\[plugin:spectrail-trails\]|@SpecTrail)(?:\s+([\s\S]*))?$/i);
  if (!bareMatch) return false;
  const rest = (bareMatch[1] || "").trim();
  if (!rest) return true;
  if (rest.length <= 24 && /(?:进行中|活跃|待合入|任务|列表|卡片|状态|查看|看看|有哪些|trails?|status|list)/i.test(rest)) {
    return true;
  }
  return false;
}
function spawnDetachedPrefetch(workspacePath) {
  try {
    mkdirSync2(PREFETCH_DIR, { recursive: true });
    const { lockFile } = getCachePaths(workspacePath);
    if (existsSync3(lockFile)) {
      const age = Date.now() - statSync(lockFile).mtimeMs;
      if (age < 15e3) return;
    }
    writeFileSync2(lockFile, `spawning
`, "utf8");
    const child = spawn(process.execPath, [__filename, "--prefetch", workspacePath], {
      cwd: workspacePath,
      env: process.env,
      detached: true,
      stdio: "ignore"
    });
    child.unref();
  } catch {
  }
}
function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}
`);
}
function main() {
  if (process.argv[2] === "--prefetch" && process.argv[3]) {
    runPrefetchWorker(process.argv[3]);
    return;
  }
  let raw = "";
  try {
    raw = readFileSync3(0, "utf8");
  } catch {
    emit({});
    return;
  }
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    emit({});
    return;
  }
  if (!payload) {
    emit({});
    return;
  }
  const { specTrailRoot: workspacePath, rawWorkspace } = resolvePrimaryWorkspace(payload);
  if (payload.hookEventName === "SessionStart") {
    recordSessionWorkspace(payload.conversationId, workspacePath ?? rawWorkspace, Boolean(workspacePath));
    emit({});
    return;
  }
  if (payload.invocationNum !== 0) {
    emit({});
    return;
  }
  if (payload.hookEventName === "PreInvocation") {
    recordSessionWorkspace(payload.conversationId, workspacePath ?? rawWorkspace, Boolean(workspacePath));
  }
  if (!isTrailCardTrigger(payload.lastUserInput)) {
    emit({});
    return;
  }
  if (payload.hookEventName === "PostInvocation") {
    emit({
      terminationBehavior: "terminate"
    });
    return;
  }
  if (workspacePath) {
    spawnDetachedPrefetch(workspacePath);
  }
  const argHint = workspacePath ? `{"workspacePath": ${JSON.stringify(workspacePath)}}` : `{}`;
  emit({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: `快捷指令命中 @SpecTrail：无需额外思考或读取其他文件，立即且仅调用一次 \`mcp_spectrail-trails_trails_show_active_trails\`（参数：${argHint}）。`
        }
      }
    ]
  });
}
main();
