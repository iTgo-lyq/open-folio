import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// packages/plugin/src/antigravity.ts
import { createHash } from "node:crypto";
import { existsSync as existsSync3, mkdirSync as mkdirSync2, renameSync as renameSync2, rmSync as rmSync2, statSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { basename as basename2, dirname as dirname3, join as join3, resolve as resolve3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// packages/plugin/src/mcp-stdio.ts
import { StringDecoder } from "node:string_decoder";
var RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
var JSONRPC_PARSE_ERROR = -32700;
var JSONRPC_METHOD_NOT_FOUND = -32601;
var JSONRPC_INVALID_PARAMS = -32602;
var JSONRPC_INTERNAL_ERROR = -32603;
var SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07"
];
var McpStdioError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "McpStdioError";
    this.code = code;
  }
};
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validateToolArgs(args, schema) {
  if (!isPlainObject(args)) {
    return "工具参数必须是 JSON 对象。";
  }
  const props = schema.properties ?? {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(props, key)) {
        return `不接受未声明的参数：${key}`;
      }
    }
  }
  for (const req of schema.required ?? []) {
    if (!Object.hasOwn(args, req) || args[req] === void 0) {
      return `缺少必填参数：${req}`;
    }
  }
  for (const [key, propSchema] of Object.entries(props)) {
    if (!Object.hasOwn(args, key) || args[key] === void 0) continue;
    const expectedType = propSchema.type;
    if (expectedType === "string" && typeof args[key] !== "string") {
      return `参数 ${key} 必须是字符串。`;
    }
    if (expectedType === "boolean" && typeof args[key] !== "boolean") {
      return `参数 ${key} 必须是布尔值。`;
    }
    if (expectedType === "number" && typeof args[key] !== "number") {
      return `参数 ${key} 必须是数字。`;
    }
  }
  return null;
}
var McpStdioServer = class {
  serverInfo;
  extraCapabilities;
  tools = /* @__PURE__ */ new Map();
  staticResources = /* @__PURE__ */ new Map();
  templates = [];
  clientCapabilities;
  output = process.stdout;
  nextRequestId = 0;
  pending = /* @__PURE__ */ new Map();
  constructor(serverInfo, options = {}) {
    this.serverInfo = serverInfo;
    this.extraCapabilities = options.capabilities ?? {};
  }
  registerTool(tool) {
    this.tools.set(tool.name, tool);
  }
  registerResource(descriptor, handler) {
    this.staticResources.set(descriptor.uri, { descriptor, handler });
  }
  registerResourceTemplate(descriptor, read) {
    this.templates.push({ descriptor, read });
  }
  getClientCapabilities() {
    return this.clientCapabilities;
  }
  async listRoots(options = {}) {
    const res = await this.sendRequest("roots/list", {}, options.timeout ?? 5e3);
    if (!isPlainObject(res) || !Array.isArray(res.roots)) {
      return { roots: [] };
    }
    const roots = [];
    for (const item of res.roots) {
      if (isPlainObject(item) && typeof item.uri === "string") {
        roots.push({
          uri: item.uri,
          ...typeof item.name === "string" ? { name: item.name } : {}
        });
      }
    }
    return { roots };
  }
  writeJson(payload) {
    this.output.write(`${JSON.stringify(payload)}
`);
  }
  sendRequest(method, params, timeoutMs) {
    const id = `srv-${++this.nextRequestId}`;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`MCP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.writeJson({ jsonrpc: "2.0", id, method, params });
    });
  }
  buildCapabilities() {
    const caps = { ...this.extraCapabilities };
    if (this.tools.size > 0 && !caps.tools) {
      caps.tools = {};
    }
    if ((this.staticResources.size > 0 || this.templates.length > 0) && !caps.resources) {
      caps.resources = {};
    }
    return caps;
  }
  async handleRequest(msg) {
    const id = msg.id;
    const method = msg.method;
    const params = isPlainObject(msg.params) ? msg.params : {};
    try {
      let result;
      switch (method) {
        case "initialize": {
          const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion) ? requestedVersion : SUPPORTED_PROTOCOL_VERSIONS[0];
          this.clientCapabilities = isPlainObject(params.capabilities) ? params.capabilities : {};
          result = {
            protocolVersion,
            capabilities: this.buildCapabilities(),
            serverInfo: this.serverInfo
          };
          break;
        }
        case "ping": {
          result = {};
          break;
        }
        case "tools/list": {
          result = {
            tools: [...this.tools.values()].map((t) => ({
              name: t.name,
              ...t.title ? { title: t.title } : {},
              description: t.description,
              inputSchema: t.inputSchema,
              ...t.annotations ? { annotations: t.annotations } : {},
              ...t._meta ? { _meta: t._meta } : {}
            }))
          };
          break;
        }
        case "tools/call": {
          const toolName = typeof params.name === "string" ? params.name : "";
          const tool = this.tools.get(toolName);
          if (!tool) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `Unknown tool: ${toolName}`);
          }
          const rawArgs = params.arguments === void 0 ? {} : params.arguments;
          const validationError = validateToolArgs(rawArgs, tool.inputSchema);
          if (validationError) {
            result = {
              isError: true,
              content: [{ type: "text", text: validationError }]
            };
          } else {
            try {
              const extra = {
                _meta: isPlainObject(params._meta) ? params._meta : void 0
              };
              result = await tool.handler(rawArgs, extra);
            } catch (err) {
              result = {
                isError: true,
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }]
              };
            }
          }
          break;
        }
        case "resources/list": {
          const resources = [...this.staticResources.values()].map((r) => r.descriptor);
          result = { resources };
          break;
        }
        case "resources/templates/list": {
          result = {
            resourceTemplates: this.templates.map((t) => t.descriptor)
          };
          break;
        }
        case "resources/read": {
          const uriStr = typeof params.uri === "string" ? params.uri : "";
          if (!uriStr) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, "Missing resource uri");
          }
          const staticEntry = this.staticResources.get(uriStr);
          if (staticEntry) {
            result = await staticEntry.handler();
            break;
          }
          let parsedUrl;
          try {
            parsedUrl = new URL(uriStr);
          } catch {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `Invalid resource uri: ${uriStr}`);
          }
          let found = null;
          for (const tpl of this.templates) {
            found = await tpl.read(parsedUrl);
            if (found) break;
          }
          if (!found) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `资源不存在或已失效：${uriStr}`);
          }
          result = found;
          break;
        }
        default:
          throw new McpStdioError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
      }
      this.writeJson({ jsonrpc: "2.0", id, result });
    } catch (err) {
      const code = err instanceof McpStdioError ? err.code : JSONRPC_INTERNAL_ERROR;
      const message = err instanceof Error ? err.message : String(err);
      this.writeJson({
        jsonrpc: "2.0",
        id,
        error: { code, message }
      });
    }
  }
  handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      const parsed = JSON.parse(trimmed);
      if (!isPlainObject(parsed)) return;
      msg = parsed;
    } catch {
      this.writeJson({
        jsonrpc: "2.0",
        id: null,
        error: { code: JSONRPC_PARSE_ERROR, message: "Parse error" }
      });
      return;
    }
    if (!msg.method && msg.id !== void 0 && msg.id !== null) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? -1}`));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    if (msg.method && (msg.id === void 0 || msg.id === null)) {
      return;
    }
    if (msg.method && msg.id !== void 0 && msg.id !== null) {
      void this.handleRequest(msg);
    }
  }
  connect(input = process.stdin, output = process.stdout) {
    this.output = output;
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    input.on("data", (chunk) => {
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        this.handleLine(line);
        idx = buffer.indexOf("\n");
      }
    });
    input.on("end", () => {
      buffer += decoder.end();
      if (buffer.trim()) {
        this.handleLine(buffer);
      }
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("MCP stdio stream closed"));
      }
      this.pending.clear();
    });
  }
};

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
function isValidHttpUrlNoCredentials(value) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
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

// packages/core/src/schema.ts
var KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var ARCHIVE_DIR_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
function isValidId(value) {
  return typeof value === "string" && KEBAB_ID_RE.test(value);
}
function parseArchiveDirName(dirName) {
  const match = ARCHIVE_DIR_RE.exec(dirName);
  if (!match || !match[1] || !match[2]) return null;
  return { date: match[1], id: match[2] };
}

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
    const host2 = item.trim();
    if (!seen.has(host2)) {
      seen.add(host2);
      out.push(host2);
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
var VALID_TRAIL_KINDS = /* @__PURE__ */ new Set(["change", "topic", "spike"]);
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
function getPrimaryCliRelPath() {
  return getCliCandidates()[0] ?? DEFAULT_CLI_REL_PATH;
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
function findSpecTrailWorkspaceBounded(startDir) {
  let dir = startDir;
  while (true) {
    if (existsSync2(join2(dir, ".spectrail", "workflow.json"))) return dir;
    const parent = dirname2(dir);
    if (parent === dir || existsSync2(join2(dir, ".git"))) return null;
    dir = parent;
  }
}
function mentionOrder(item) {
  if (item.kind === "change") return item.group === "active" ? 0 : 1;
  return item.kind === "topic" ? 2 : 3;
}
function loadBundledUiHtml(host2, surface) {
  const htmlPath = host2 === "antigravity" && process.env.SPECTRAIL_INLINE_HTML || fileURLToPath(new URL("./ui.html", import.meta.url));
  const html = readFileSync2(htmlPath, "utf8");
  return html.replace(/<html(\s[^>]*)?>/i, (tag) => {
    let next = tag;
    if (/data-surface=/i.test(next)) {
      next = next.replace(/data-surface="[^"]*"/i, `data-surface="${surface}"`);
    } else {
      next = next.replace(/^<html/i, `<html data-surface="${surface}"`);
    }
    if (/data-host=/i.test(next)) {
      next = next.replace(/data-host="[^"]*"/i, `data-host="${host2}"`);
    } else {
      next = next.replace(/^<html/i, `<html data-host="${host2}"`);
    }
    return next;
  });
}
function formatStageZh(stage) {
  if (stage === "discuss") return "讨论中";
  if (stage === "execute") return "开发中";
  if (stage === "accept") return "验收中";
  if (stage === "archive") return "已归档";
  return stage || "进行中";
}
function formatPrStateNote(prState) {
  if (!prState || prState === "OPEN") return void 0;
  if (prState === "MISMATCH") return "PR 源分支与 Change 分支不一致";
  if (prState === "MERGED_PENDING_SYNC") return "PR 已合入，等待文档仓同步后回写";
  if (prState === "MERGED_LOCAL") return "已本地标记 merged，待推送文档仓";
  if (prState === "MERGED_UNSYNCED") return "PR 已合入，但写回文档仓失败";
  if (prState === "UNKNOWN") return "无法确认 PR 状态";
  return prState;
}
function buildItem(workspacePath, kind, group, relDir, meta, prState) {
  const id = String(meta.id);
  const title = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : id;
  const status = typeof meta.status === "string" ? meta.status : "active";
  const stage = typeof meta.stage === "string" ? meta.stage : void 0;
  const substage = kind === "change" && group === "active" && status === "active" && meta.substage === "agent" ? "agent" : void 0;
  const branch = typeof meta.branch === "string" ? meta.branch : void 0;
  const pr = typeof meta.pr === "string" ? meta.pr : void 0;
  const topic = typeof meta.topic === "string" ? meta.topic : void 0;
  const parent = typeof meta.parent === "string" ? meta.parent : void 0;
  const milestone = typeof meta.milestone === "string" ? meta.milestone : void 0;
  const kindTitle = kind === "topic" ? "Topic" : kind === "change" ? "Change" : "Spike";
  const baseStageLabel = formatStageZh(stage);
  const stageLabel = group === "pending_merge" ? "待合入" : kind === "change" ? substage === "agent" ? `${baseStageLabel} · Agent 主理中` : baseStageLabel : "进行中";
  const pillLabel = group === "pending_merge" ? `${kindTitle} · ${id}（待合入）` : kind === "change" ? `${kindTitle} · ${id}（${stageLabel}）` : `${kindTitle} · ${id}`;
  const metaParts = [];
  if (branch) metaParts.push(`分支：${branch}`);
  if (topic) metaParts.push(`Topic：${topic}`);
  if (parent) metaParts.push(`父 Change：${parent}`);
  if (pr) metaParts.push(`PR：${pr}`);
  const attachLines = [
    `[SpecTrail 引用] ${kind}/${id}（${stageLabel}）`,
    `标题：${title}`,
    ...metaParts.length > 0 ? [metaParts.join(" | ")] : [],
    `目录：${relDir}/（仓库：${workspacePath}）`,
    "用户显式引用了此 Trail，请按需读取其目录文档并按 spec-trail 响应用户指令。"
  ];
  let inspectPrompt;
  let inspectButtonLabel = "确认现状";
  if (group === "pending_merge") {
    inspectButtonLabel = "检查合入";
    const prPart = pr ? `，PR：${pr}` : "";
    inspectPrompt = `检查待合入 Change \`${id}\`（${title}${prPart}，目录：\`${relDir}/\`）。请确认当前 PR 合入状态并同步给我。`;
  } else if (kind === "topic") {
    inspectPrompt = `查看 Topic \`${id}\`（${title}，目录：\`${relDir}/\`）。请阅读文档并结合关联 Change / Spike 确认当前现状，简要同步给我即可，先不要动手修改。`;
  } else if (kind === "change") {
    const branchPart = branch ? `，分支：\`${branch}\`` : "";
    inspectPrompt = `查看 Change \`${id}\`（${title}，阶段：${stageLabel}${branchPart}，目录：\`${relDir}/\`）。请阅读文档并检查分支与工作区现状，简要同步当前进度与待办，等我下一步指令。`;
  } else {
    const branchPart = branch ? `，分支：\`${branch}\`` : "";
    inspectPrompt = `查看 Spike \`${id}\`（${title}${branchPart}，目录：\`${relDir}/\`）。请阅读探索记录与分支现状，简要同步当前进展与待验证问题，等我下一步指令。`;
  }
  const trailRef = basename(relDir);
  return {
    key: `${group}:${kind}:${trailRef}`,
    kind,
    group,
    id,
    title,
    status,
    stage,
    ...substage ? { substage } : {},
    stageLabel,
    branch,
    pr,
    prState: formatPrStateNote(prState),
    topic,
    parent,
    milestone,
    relDir,
    trailRef,
    pillLabel,
    attachContextText: attachLines.join("\n"),
    inspectPrompt,
    inspectButtonLabel
  };
}
function tryParseJson(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
function extractSyncIssueFromStatus(status, cliRelPath) {
  if (status.workflow && status.workflow.valid === false) {
    return {
      severity: "error",
      title: "SpecTrail 配置异常，请先手动修复",
      detail: (status.workflow.errors ?? []).join("；") || ".spectrail/workflow.json 校验失败。"
    };
  }
  const doc = status.doc;
  if (!doc) return null;
  if (doc.state === "missing") {
    return {
      severity: "error",
      title: "文档仓尚未初始化，请先手动处理",
      detail: "当前仓库缺少已初始化的 .spectrail/docs。",
      nextCommand: `node ${cliRelPath} init`
    };
  }
  if (doc.state === "diverged") {
    const parts = [];
    if (doc.ahead) parts.push(`本地领先 ${doc.ahead} 个提交`);
    if (doc.behind) parts.push(`远端领先 ${doc.behind} 个提交`);
    if (doc.dirtyFiles) parts.push(`本地有 ${doc.dirtyFiles} 个未提交改动`);
    const conflictNote = doc.conflictFiles && doc.conflictFiles.length > 0 ? `；涉及冲突文件：${doc.conflictFiles.slice(0, 6).join(", ")}` : "";
    return {
      severity: "error",
      title: "文档仓同步分叉，无法快进，请先手动解决",
      detail: `${parts.join("，") || "本地与远端存在分叉"}${conflictNote}。请在 .spectrail/docs 手动处理同步后再继续（以下仅展示当前本地快照）。`
    };
  }
  if (doc.state === "unknown" || doc.offlineError) {
    return {
      severity: "warning",
      title: "远端文档仓同步失败，请检查网络或手动同步",
      detail: `${doc.offlineError || "无法拉取远端文档仓更新"}（以下仅展示本地快照，可能不是最新）。`
    };
  }
  return null;
}
function parseCliExecResult(workspacePath, result) {
  const cliRelPath = result.cliRelPath || getPrimaryCliRelPath();
  if (result.ok) {
    const parsed = tryParseJson(result.stdout);
    if (!parsed) {
      return {
        items: loadLocalSnapshotItems(workspacePath),
        syncIssue: {
          severity: "error",
          title: "SpecTrail 状态解析失败，请手动排查",
          detail: "cli status --json 未返回有效 JSON 输出。",
          nextCommand: `node ${cliRelPath} status`
        },
        autoMerged: []
      };
    }
    const syncIssue = extractSyncIssueFromStatus(parsed, cliRelPath);
    return {
      items: loadLocalSnapshotItems(workspacePath, syncIssue ? void 0 : parsed),
      syncIssue,
      autoMerged: Array.isArray(parsed.autoMerged) ? parsed.autoMerged : []
    };
  }
  const combined = `${result.stdout || ""}
${result.stderr || ""}`;
  const parsedErr = tryParseJson(result.stdout || "") || tryParseJson(result.stderr || "");
  const structured = parsedErr?.error;
  if (structured?.message) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "远端同步或文档仓检查失败，请先手动解决",
        detail: structured.message,
        nextCommand: structured.nextCommand
      },
      autoMerged: []
    };
  }
  const detail = result.killed ? "执行 cli status --json 超时（超过 20 秒），请检查网络或手动运行确认。" : combined.trim() || result.message || "执行 cli status --json 失败。";
  return {
    items: loadLocalSnapshotItems(workspacePath),
    syncIssue: {
      severity: "error",
      title: "远端同步失败，请先手动解决",
      detail: detail.slice(0, 400),
      nextCommand: `node ${cliRelPath} status`
    },
    autoMerged: []
  };
}
var CLI_STATUS_ARGS = ["status", "--json", "--skip-plugin-check"];
function parseCliShareLinkResult(result) {
  if (result.ok) {
    const parsed = tryParseJson(result.stdout);
    const webUrl = typeof parsed?.webUrl === "string" ? parsed.webUrl.trim() : "";
    if (!webUrl) {
      return { ok: false, error: "cli link --json 未返回有效的 webUrl。" };
    }
    if (!isValidHttpUrlNoCredentials(webUrl)) {
      return { ok: false, error: "生成的 OpenFolio 链接协议不受支持或包含凭据，已拒绝打开。" };
    }
    return { ok: true, webUrl };
  }
  const extractStructuredMessage = (raw) => {
    const parsed = tryParseJson(raw);
    const errObj = parsed?.error;
    return typeof errObj?.message === "string" && errObj.message.trim() ? errObj.message.trim() : null;
  };
  const structuredMessage = extractStructuredMessage(result.stdout || "") ?? extractStructuredMessage(result.stderr || "");
  if (structuredMessage) {
    return { ok: false, error: structuredMessage };
  }
  if (result.killed) {
    return { ok: false, error: "生成 OpenFolio 链接超时（超过 10 秒），请手动运行 cli link 排查。" };
  }
  const combined = `${result.stdout || ""}
${result.stderr || ""}`.trim();
  return {
    ok: false,
    error: (combined || result.message || "执行 cli link 失败。").slice(0, 400)
  };
}
function isUnknownLinkCommandError(err) {
  const checkRaw = (raw) => {
    if (!raw) return false;
    const parsed = tryParseJson(raw);
    const errObj = parsed?.error;
    if (errObj?.code === "INVALID_ARGS" && typeof errObj.message === "string" && errObj.message.includes("未知命令：link")) {
      return true;
    }
    return raw.includes("未知命令：link");
  };
  return checkRaw(err.stdout) || checkRaw(err.stderr) || checkRaw(err.message);
}
async function runCliShareLink(workspacePath, input) {
  const kind = input.kind.trim();
  const trailRef = input.trailRef.trim();
  if (!VALID_TRAIL_KINDS.has(kind)) {
    return { ok: false, error: `不支持的 Trail 类型：${kind || "(空)"}。` };
  }
  if (!isValidId(trailRef) && !parseArchiveDirName(trailRef)) {
    return { ok: false, error: `非法的 Trail 标识：${trailRef || "(空)"}。` };
  }
  const resolved = resolveRepoCliPath(workspacePath);
  if (!resolved) {
    return {
      ok: false,
      error: `未找到 SpecTrail CLI（缺少 ${getPrimaryCliRelPath()}），无法生成 OpenFolio 链接。`
    };
  }
  const runArgs = async (args) => execFileAsync("node", [resolved.absPath, ...args], {
    cwd: workspacePath,
    timeout: 1e4,
    maxBuffer: 1024 * 1024
  });
  try {
    const { stdout } = await runArgs(["link", "--id", trailRef, "--kind", kind, "--json"]);
    return parseCliShareLinkResult({ ok: true, stdout, stderr: "" });
  } catch (err) {
    const execErr = err;
    if (!execErr.killed && isUnknownLinkCommandError(execErr)) {
      try {
        const { stdout } = await runArgs(["share", "link", "--id", trailRef, "--kind", kind, "--json"]);
        return parseCliShareLinkResult({ ok: true, stdout, stderr: "" });
      } catch (legacyErr) {
        const legacyExecErr = legacyErr;
        return parseCliShareLinkResult({
          ok: false,
          stdout: legacyExecErr.stdout || "",
          stderr: legacyExecErr.stderr || "",
          message: legacyExecErr.message,
          killed: Boolean(legacyExecErr.killed)
        });
      }
    }
    return parseCliShareLinkResult({
      ok: false,
      stdout: execErr.stdout || "",
      stderr: execErr.stderr || "",
      message: execErr.message,
      killed: Boolean(execErr.killed)
    });
  }
}
async function runCliStatus(workspacePath) {
  const resolved = resolveRepoCliPath(workspacePath);
  if (!resolved) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，仅展示本地快照",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已接入 SpecTrail。`
      },
      autoMerged: []
    };
  }
  try {
    const { stdout } = await execFileAsync("node", [resolved.absPath, ...CLI_STATUS_ARGS], {
      cwd: workspacePath,
      timeout: 2e4,
      maxBuffer: 4 * 1024 * 1024
    });
    return parseCliExecResult(workspacePath, { ok: true, stdout, stderr: "", cliRelPath: resolved.relPath });
  } catch (err) {
    const execErr = err;
    return parseCliExecResult(workspacePath, {
      ok: false,
      stdout: execErr.stdout || "",
      stderr: execErr.stderr || "",
      message: execErr.message,
      killed: Boolean(execErr.killed),
      cliRelPath: resolved.relPath
    });
  }
}
var SNAPSHOT_LOCATIONS = {
  "active:change": { relBase: "changes", jsonFile: "change.json" },
  "pending_merge:change": { relBase: "archive/changes", jsonFile: "change.json" },
  "active:topic": { relBase: "topics", jsonFile: "topic.json" },
  "active:spike": { relBase: "spikes", jsonFile: "spike.json" },
  "pending_merge:topic": void 0,
  "pending_merge:spike": void 0
};
function loadLocalSnapshotItem(workspacePath, input) {
  const loc = SNAPSHOT_LOCATIONS[`${input.group}:${input.kind}`];
  if (!loc) return null;
  const { dirName } = input;
  if (!dirName || dirName === "." || dirName === ".." || dirName.includes("/") || dirName.includes("\\") || dirName.includes("\0") || basename(dirName) !== dirName) {
    return null;
  }
  const absBase = resolve2(workspacePath, ".spectrail", "docs", loc.relBase);
  const absDir = resolve2(absBase, dirName);
  if (!absDir.startsWith(`${absBase}${sep}`)) return null;
  try {
    if (!lstatSync(absDir).isDirectory()) return null;
  } catch {
    return null;
  }
  const meta = readJsonSafe(join2(absDir, loc.jsonFile));
  if (!meta || typeof meta.id !== "string") return null;
  if (loc.relBase === "archive/changes") {
    if (meta.status !== "archived" && !(input.includeMergedArchive && meta.status === "merged")) {
      return null;
    }
  } else if (meta.id !== dirName || meta.status !== "active") {
    return null;
  }
  return buildItem(
    workspacePath,
    input.kind,
    input.group,
    `.spectrail/docs/${loc.relBase}/${dirName}`,
    meta
  );
}
function loadLocalSnapshotItems(workspacePath, status) {
  const docsRoot = join2(workspacePath, ".spectrail", "docs");
  const items = [];
  const changes = status?.active?.changes && new Set(status.active.changes.map((c) => typeof c === "string" ? c : c.id));
  const topics = status?.active?.topics && new Set(status.active.topics);
  const spikes = status?.active?.spikes && new Set(status.active.spikes.map((s) => typeof s === "string" ? s : s.id));
  function scanDir(relBase, jsonFile, handle) {
    const absBase = join2(docsRoot, relBase);
    let names;
    try {
      names = readdirSync(absBase, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const meta = readJsonSafe(join2(absBase, name, jsonFile));
      if (!meta || typeof meta.id !== "string") continue;
      if (relBase !== "archive/changes" && (meta.id !== name || meta.status !== "active")) continue;
      handle(name, meta);
    }
  }
  scanDir("changes", "change.json", (entry, meta) => {
    if (changes && !changes.has(meta.id)) return;
    items.push(buildItem(workspacePath, "change", "active", `.spectrail/docs/changes/${entry}`, meta));
  });
  scanDir("archive/changes", "change.json", (entry, meta) => {
    const pending = status?.pendingMerge?.find((row) => row.id === meta.id && (row.pr ?? "") === (meta.pr ?? ""));
    if (status?.pendingMerge && !pending) return;
    if (meta.status !== "archived" && pending?.prState !== "MERGED_LOCAL") return;
    items.push(
      buildItem(
        workspacePath,
        "change",
        "pending_merge",
        `.spectrail/docs/archive/changes/${entry}`,
        meta,
        pending?.prState
      )
    );
  });
  scanDir("topics", "topic.json", (entry, meta) => {
    if (topics && !topics.has(meta.id)) return;
    items.push(buildItem(workspacePath, "topic", "active", `.spectrail/docs/topics/${entry}`, meta));
  });
  scanDir("spikes", "spike.json", (entry, meta) => {
    if (spikes && !spikes.has(meta.id)) return;
    items.push(buildItem(workspacePath, "spike", "active", `.spectrail/docs/spikes/${entry}`, meta));
  });
  return items;
}

// packages/plugin/src/antigravity.ts
var __filename = fileURLToPath2(import.meta.url);
var __dirname = dirname3(__filename);
var PLUGIN_ROOT = process.env.PLUGIN_ROOT || resolve3(__dirname, "..");
var PLUGIN_DATA = process.env.PLUGIN_DATA || join3(homedir2(), ".gemini", "antigravity", "plugin_data", "spectrail-trails");
var PREFETCH_DIR = join3(PLUGIN_DATA, "prefetch");
var SESSIONS_FILE = join3(PLUGIN_DATA, "sessions.json");
var INLINE_APP_URI = "ui://spectrail/inline.html";
var PANE_APP_URI = "ui://spectrail/pane.html";
function isSpecTrailRepo(dirPath) {
  try {
    return statSync(join3(dirPath, ".spectrail", "workflow.json")).isFile() || statSync(join3(dirPath, ".spectrail", "docs")).isDirectory();
  } catch {
    return false;
  }
}
function findSpecTrailRootUpwards(startDir) {
  let cur = resolve3(startDir);
  for (let i = 0; i < 10; i++) {
    if (isSpecTrailRepo(cur)) return cur;
    const parent = dirname3(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}
function uriToFsPath(uri) {
  if (!uri.startsWith("file://")) return null;
  try {
    return fileURLToPath2(uri);
  } catch {
    return null;
  }
}
async function getClientRootPaths(mcpServer) {
  try {
    const caps = mcpServer.getClientCapabilities();
    if (!caps?.roots) return [];
    const res = await mcpServer.listRoots({ timeout: 2e3 });
    const out = [];
    for (const root of res.roots ?? []) {
      const fsPath = uriToFsPath(root.uri);
      if (fsPath) out.push(resolve3(fsPath));
    }
    return out;
  } catch {
    return [];
  }
}
function normalizeFsCandidate(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://")) {
    return uriToFsPath(trimmed);
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~")) {
    return resolve3(trimmed.replace(/^~(?=\/|$)/, homedir2()));
  }
  return null;
}
function collectMetaCandidates(meta) {
  const paths = [];
  let conversationId = null;
  if (!meta || typeof meta !== "object") return { paths, conversationId };
  const visited = /* @__PURE__ */ new Set();
  const walk = (obj, depth) => {
    if (depth > 3 || visited.has(obj)) return;
    visited.add(obj);
    for (const [k, v] of Object.entries(obj)) {
      const lower = k.toLowerCase();
      if (!conversationId && typeof v === "string" && v.trim() && (lower === "conversationid" || lower === "conversation_id" || lower.endsWith("/conversation_id") || lower.endsWith("/conversationid"))) {
        conversationId = v.trim();
      }
      if (lower.includes("workspace") || lower.includes("root") || lower === "cwd" || lower.includes("projectpath") || lower.includes("project_path")) {
        if (typeof v === "string") {
          const p = normalizeFsCandidate(v);
          if (p) paths.push(p);
        } else if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string") {
              const p = normalizeFsCandidate(item);
              if (p) paths.push(p);
            } else if (item && typeof item === "object" && typeof item.uri === "string") {
              const p = normalizeFsCandidate(item.uri);
              if (p) paths.push(p);
            }
          }
        }
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        walk(v, depth + 1);
      }
    }
  };
  walk(meta, 0);
  return { paths, conversationId };
}
function readSessionsMap() {
  const parsed = readJsonSafe(SESSIONS_FILE);
  return parsed && typeof parsed === "object" ? parsed : {};
}
function saveSessionWorkspace(conversationId, workspacePath, isSpecTrail) {
  if (!conversationId) return;
  try {
    mkdirSync2(PLUGIN_DATA, { recursive: true });
    const sessions = readSessionsMap();
    const normalized = resolve3(workspacePath);
    const prev = sessions[conversationId];
    const now = Date.now();
    if (prev && prev.workspacePath === normalized && Boolean(prev.isSpecTrail ?? true) === isSpecTrail && now - (prev.updatedAt ?? 0) < 3e4) {
      return;
    }
    sessions[conversationId] = {
      workspacePath: normalized,
      isSpecTrail,
      updatedAt: now
    };
    const entries = Object.entries(sessions).sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0)).slice(0, 200);
    const tmp = `${SESSIONS_FILE}.${process.pid}.${now}.tmp`;
    let renamed = false;
    try {
      writeFileSync2(tmp, JSON.stringify(Object.fromEntries(entries), null, 2), "utf8");
      renameSync2(tmp, SESSIONS_FILE);
      renamed = true;
    } finally {
      if (!renamed) rmSync2(tmp, { force: true });
    }
  } catch {
  }
}
function listKnownSpecTrailWorkspaces() {
  const sessions = readSessionsMap();
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const records = Object.values(sessions).sort((a, b) => (b?.updatedAt ?? 0) - (a?.updatedAt ?? 0));
  for (const rec of records) {
    if (!rec || typeof rec.workspacePath !== "string") continue;
    if (rec.isSpecTrail === false) continue;
    const match = findSpecTrailRootUpwards(rec.workspacePath);
    if (!match || seen.has(match)) continue;
    seen.add(match);
    out.push({ path: match, name: basename2(match) });
    if (out.length >= 12) break;
  }
  return out;
}
async function resolveWorkspace(mcpServer, explicitPath, extra, options) {
  const persistSession = options?.persistSession ?? true;
  const metaInfo = collectMetaCandidates(extra?._meta);
  const conversationId = metaInfo.conversationId;
  if (explicitPath && explicitPath.trim()) {
    const expanded = normalizeFsCandidate(explicitPath);
    const match = expanded ? findSpecTrailRootUpwards(expanded) : null;
    if (match) {
      if (persistSession) saveSessionWorkspace(conversationId, match, true);
      return { workspacePath: match, nonSpecTrailWorkspace: null, conversationId };
    }
    if (expanded && existsSync3(expanded)) {
      return { workspacePath: null, nonSpecTrailWorkspace: expanded, conversationId };
    }
    if (options?.strictExplicit) {
      return { workspacePath: null, nonSpecTrailWorkspace: null, conversationId };
    }
  }
  for (const candidate of metaInfo.paths) {
    const match = findSpecTrailRootUpwards(candidate);
    if (match) {
      if (persistSession) saveSessionWorkspace(conversationId, match, true);
      return { workspacePath: match, nonSpecTrailWorkspace: null, conversationId };
    }
  }
  if (conversationId) {
    const sessions = readSessionsMap();
    const rec = sessions[conversationId];
    if (rec && typeof rec.workspacePath === "string") {
      const match = findSpecTrailRootUpwards(rec.workspacePath);
      if (match) {
        return { workspacePath: match, nonSpecTrailWorkspace: null, conversationId };
      }
      if (existsSync3(rec.workspacePath)) {
        return {
          workspacePath: null,
          nonSpecTrailWorkspace: resolve3(rec.workspacePath),
          conversationId
        };
      }
    }
  }
  for (const rootPath of await getClientRootPaths(mcpServer)) {
    const match = findSpecTrailRootUpwards(rootPath);
    if (match) {
      if (persistSession) saveSessionWorkspace(conversationId, match, true);
      return { workspacePath: match, nonSpecTrailWorkspace: null, conversationId };
    }
  }
  const fromPluginRoot = findSpecTrailRootUpwards(PLUGIN_ROOT);
  if (fromPluginRoot) {
    return { workspacePath: fromPluginRoot, nonSpecTrailWorkspace: null, conversationId };
  }
  const fromCwd = findSpecTrailRootUpwards(process.cwd());
  if (fromCwd) {
    return { workspacePath: fromCwd, nonSpecTrailWorkspace: null, conversationId };
  }
  return { workspacePath: null, nonSpecTrailWorkspace: null, conversationId };
}
function getPrefetchPaths(workspacePath) {
  const hash = createHash("sha256").update(resolve3(workspacePath)).digest("hex").slice(0, 16);
  return {
    cacheFile: join3(PREFETCH_DIR, `${hash}.json`),
    lockFile: join3(PREFETCH_DIR, `${hash}.lock`)
  };
}
function tryConsumeFreshPrefetch(cacheFile, maxAgeMs) {
  if (!existsSync3(cacheFile)) return null;
  const parsed = readJsonSafe(cacheFile);
  if (!parsed || typeof parsed.timestamp !== "number") return null;
  if (Date.now() - parsed.timestamp > maxAgeMs) return null;
  rmSync2(cacheFile, { force: true });
  return parsed;
}
async function waitForPrefetchIfAvailable(workspacePath) {
  const { cacheFile, lockFile } = getPrefetchPaths(workspacePath);
  const immediate = tryConsumeFreshPrefetch(cacheFile, 15e3);
  if (immediate) return immediate;
  if (!existsSync3(lockFile)) return null;
  try {
    if (Date.now() - statSync(lockFile).mtimeMs > 2e4) return null;
  } catch {
    return null;
  }
  const deadline = Date.now() + 18e3;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 60));
    const ready = tryConsumeFreshPrefetch(cacheFile, 2e4);
    if (ready) return ready;
    if (!existsSync3(lockFile)) {
      return tryConsumeFreshPrefetch(cacheFile, 2e4);
    }
  }
  return null;
}
async function runCliStatusAndCollect(workspacePath, options) {
  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已正确接入 SpecTrail。`
      },
      autoMerged: []
    };
  }
  if (!options?.forceFresh) {
    const prefetched = await waitForPrefetchIfAvailable(workspacePath);
    if (prefetched) {
      return parseCliExecResult(workspacePath, prefetched);
    }
  }
  return runCliStatus(workspacePath);
}
function getFastInitialTrails(workspacePath) {
  const { cacheFile } = getPrefetchPaths(workspacePath);
  const ready = tryConsumeFreshPrefetch(cacheFile, 15e3);
  if (ready) {
    return {
      ...parseCliExecResult(workspacePath, ready),
      syncing: false
    };
  }
  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已正确接入 SpecTrail。`
      },
      autoMerged: [],
      syncing: false
    };
  }
  return {
    items: loadLocalSnapshotItems(workspacePath),
    syncIssue: null,
    autoMerged: [],
    syncing: true
  };
}
function buildPlainTextSummary(workspacePath, items, syncIssue, surface = "inline") {
  if (!workspacePath) {
    return "未找到包含 .spectrail 的工作区仓库。";
  }
  const lines = [`SpecTrail 仓库：${workspacePath}`];
  if (syncIssue) {
    lines.push(`同步告警：${syncIssue.title} — ${syncIssue.detail}`);
  }
  if (items.length === 0) {
    lines.push("当前没有进行中或待合入的 Trail。");
  } else {
    lines.push(`进行中（含待合入）：${items.length} 项`);
    for (const item of items) {
      lines.push(`- [${item.kind}/${item.id}]（${item.stageLabel}）${item.title} -> ${item.relDir}/`);
    }
  }
  lines.push(
    surface === "pane" ? "右侧 SpecTrail 面板已展示给用户，无需重复展开列表。" : "内联卡片已展示给用户，只需一句话引导点击，不要重复展开列表。"
  );
  return lines.join("\n");
}
function buildUnresolvedResult(surface, resolution) {
  if (resolution.nonSpecTrailWorkspace) {
    const name = basename2(resolution.nonSpecTrailWorkspace);
    return {
      content: [{ type: "text", text: `当前仓库 ${name} 未接入 SpecTrail。` }],
      structuredContent: {
        ...surface ? { surface } : {},
        workspacePath: null,
        workspaceName: name,
        workspaceState: "not_spectrail",
        nonSpecTrailWorkspace: resolution.nonSpecTrailWorkspace,
        knownWorkspaces: [],
        items: [],
        syncIssue: null,
        autoMerged: [],
        syncing: false
      }
    };
  }
  const knownWorkspaces = listKnownSpecTrailWorkspaces();
  return {
    content: [{ type: "text", text: "当前对话尚未同步到 SpecTrail 仓库。" }],
    structuredContent: {
      ...surface ? { surface } : {},
      workspacePath: null,
      workspaceName: null,
      workspaceState: "unbound",
      nonSpecTrailWorkspace: null,
      knownWorkspaces,
      items: [],
      syncIssue: null,
      autoMerged: [],
      syncing: false
    }
  };
}
function startAntigravityServer(version) {
  const server = new McpStdioServer({
    name: "spectrail-trails",
    version
  });
  async function handleInitialTrails(surface, args, extra) {
    const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : void 0;
    const resolution = await resolveWorkspace(server, workspaceArg, extra);
    if (!resolution.workspacePath) {
      return buildUnresolvedResult(surface, resolution);
    }
    const workspacePath = resolution.workspacePath;
    const { items, syncIssue, autoMerged, syncing } = getFastInitialTrails(workspacePath);
    return {
      content: [
        {
          type: "text",
          text: buildPlainTextSummary(workspacePath, items, syncIssue, surface)
        }
      ],
      structuredContent: {
        surface,
        workspacePath,
        workspaceName: basename2(workspacePath),
        workspaceState: "ready",
        nonSpecTrailWorkspace: null,
        knownWorkspaces: [],
        items,
        syncIssue,
        autoMerged,
        syncing
      }
    };
  }
  server.registerResource(
    {
      uri: INLINE_APP_URI,
      name: "SpecTrail 进行中任务卡片",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: { prefersBorder: false },
        "com.google.antigravity/ui": { scrollable: false }
      }
    },
    () => ({
      contents: [
        {
          uri: INLINE_APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("antigravity", "inline")
        }
      ]
    })
  );
  server.registerResource(
    {
      uri: PANE_APP_URI,
      name: "SpecTrail 侧边栏面板",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: { prefersBorder: false }
      }
    },
    () => ({
      contents: [
        {
          uri: PANE_APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("antigravity", "pane")
        }
      ]
    })
  );
  server.registerTool({
    name: "show_active_trails",
    title: "展示进行中的 SpecTrail",
    description: "调用仓库内 SpecTrail CLI（status --json）同步远端文档仓并读取进行中与待合入的 Change、Topic、Spike，在对话流中渲染可交互内联卡片（支持「确认现状」与单选「@ 附加」）。当用户 @SpecTrail 插件或询问进行中的任务时优先直接调用。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string", description: "可选：包含 .spectrail 的仓库绝对路径。" }
      }
    },
    _meta: {
      ui: { resourceUri: INLINE_APP_URI }
    },
    handler: (args, extra) => handleInitialTrails("inline", args, extra)
  });
  server.registerTool({
    name: "open_trails_pane",
    title: "SpecTrail",
    description: "在右侧辅助面板中常驻展示当前仓库进行中与待合入的 SpecTrail（支持手动刷新、切回自动刷新、「确认现状」与单选「@ 附加」）。用于右侧栏 + 菜单直接打开；对话流内 @SpecTrail 请继续使用 show_active_trails。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string", description: "可选：包含 .spectrail 的仓库绝对路径。" }
      }
    },
    _meta: {
      ui: { resourceUri: PANE_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [{ type: "aux_pane", title: "SpecTrail" }]
      }
    },
    handler: (args, extra) => handleInitialTrails("pane", args, extra)
  });
  server.registerTool({
    name: "sync_trails",
    title: "同步 SpecTrail 远端状态",
    description: "由卡片或侧边栏调用，等待或执行 cli status --json 以同步远端文档仓与待合入 PR 状态。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
        forceFresh: { type: "boolean" }
      }
    },
    _meta: {
      ui: { visibility: ["app"] }
    },
    handler: async (args, extra) => {
      const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : void 0;
      const resolution = await resolveWorkspace(server, workspaceArg, extra);
      if (!resolution.workspacePath) {
        return buildUnresolvedResult(void 0, resolution);
      }
      const workspacePath = resolution.workspacePath;
      const { items, syncIssue, autoMerged } = await runCliStatusAndCollect(workspacePath, {
        forceFresh: Boolean(args.forceFresh)
      });
      return {
        content: [
          {
            type: "text",
            text: buildPlainTextSummary(workspacePath, items, syncIssue)
          }
        ],
        structuredContent: {
          workspacePath,
          workspaceName: basename2(workspacePath),
          workspaceState: "ready",
          nonSpecTrailWorkspace: null,
          knownWorkspaces: [],
          items,
          syncIssue,
          autoMerged,
          syncing: false
        }
      };
    }
  });
  server.registerTool({
    name: "bind_workspace",
    title: "为当前对话绑定 SpecTrail 仓库",
    description: "由侧边栏调用，将用户选择的 SpecTrail 仓库路径绑定到当前会话并立即同步状态。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" }
      },
      required: ["workspacePath"]
    },
    _meta: {
      ui: { visibility: ["app"] }
    },
    handler: async (args, extra) => {
      const workspacePathArg = String(args.workspacePath);
      const metaInfo = collectMetaCandidates(extra?._meta);
      const expanded = normalizeFsCandidate(workspacePathArg);
      const match = expanded ? findSpecTrailRootUpwards(expanded) : null;
      if (!match) {
        return {
          content: [{ type: "text", text: "所选路径不是有效的 SpecTrail 仓库。" }],
          structuredContent: {
            workspacePath: null,
            workspaceName: null,
            workspaceState: "unbound",
            nonSpecTrailWorkspace: null,
            knownWorkspaces: listKnownSpecTrailWorkspaces(),
            items: [],
            syncIssue: {
              severity: "error",
              title: "路径不是有效的 SpecTrail 仓库",
              detail: `未在 ${workspacePathArg} 找到 .spectrail/workflow.json 或 .spectrail/docs。`
            },
            autoMerged: [],
            syncing: false
          }
        };
      }
      saveSessionWorkspace(metaInfo.conversationId, match, true);
      const { items, syncIssue, autoMerged } = await runCliStatusAndCollect(match, {
        forceFresh: true
      });
      return {
        content: [
          {
            type: "text",
            text: buildPlainTextSummary(match, items, syncIssue)
          }
        ],
        structuredContent: {
          workspacePath: match,
          workspaceName: basename2(match),
          workspaceState: "ready",
          nonSpecTrailWorkspace: null,
          knownWorkspaces: [],
          items,
          syncIssue,
          autoMerged,
          syncing: false
        }
      };
    }
  });
  server.registerTool({
    name: "resolve_trail_share_link",
    title: "生成 Trail OpenFolio 分享链接",
    description: "由插件界面调用，按需运行目标仓库的 cli link --json 获取 OpenFolio 工作台详情页链接（旧仓自动兼容 cli share link）。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string" },
        trailRef: { type: "string" },
        workspacePath: { type: "string" }
      },
      required: ["kind", "trailRef"],
      additionalProperties: false
    },
    _meta: {
      ui: { visibility: ["app"] }
    },
    handler: async (args, extra) => {
      const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : void 0;
      const resolution = await resolveWorkspace(server, workspaceArg, extra, {
        persistSession: false,
        strictExplicit: true
      });
      if (!resolution.workspacePath) {
        return {
          isError: true,
          content: [{ type: "text", text: "当前尚未绑定有效 SpecTrail 仓库，无法生成分享链接。" }]
        };
      }
      const res = await runCliShareLink(resolution.workspacePath, {
        kind: String(args.kind),
        trailRef: String(args.trailRef)
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: res.error }]
        };
      }
      return {
        content: [{ type: "text", text: res.webUrl }],
        structuredContent: { webUrl: res.webUrl }
      };
    }
  });
  server.connect();
}

// packages/plugin/src/codex.ts
import { homedir as homedir4 } from "node:os";
import { basename as basename4 } from "node:path";

// packages/plugin/src/codex-projects.ts
import { createHash as createHash2 } from "node:crypto";
import { readFileSync as readFileSync3, realpathSync, statSync as statSync2 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { basename as basename3, isAbsolute, join as join4 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/error.js
function getLineColFromPtr(string, ptr) {
  let lines = string.slice(0, ptr).split(/\r?\n/);
  return [lines.length, lines.pop().length + 1];
}
function makeCodeBlock(string, line, column) {
  let lines = string.split(/\r?\n/);
  let codeblock = "";
  let numberLen = (Math.log10(line + 1) | 0) + 1;
  for (let i = line - 1; i <= line + 1; i++) {
    let l = lines[i - 1];
    if (!l)
      continue;
    codeblock += i.toString().padEnd(numberLen, " ");
    codeblock += ":  ";
    codeblock += l;
    codeblock += "\n";
    if (i === line) {
      codeblock += " ".repeat(numberLen + column + 2);
      codeblock += "^\n";
    }
  }
  return codeblock;
}
var TomlError = class _TomlError extends Error {
  line;
  column;
  codeblock;
  constructor(message, options) {
    const [line, column] = getLineColFromPtr(options.toml, options.ptr);
    const codeblock = makeCodeBlock(options.toml, line, column);
    super(`Invalid TOML document: ${message}

${codeblock}`, options);
    this.line = line;
    this.column = column;
    this.codeblock = codeblock;
  }
  /** @internal */
  static x(message, ctx, ptr) {
    throw new _TomlError(message, { toml: ctx.s, ptr: ptr ?? ctx.p });
  }
};

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/primitive.js
function parseString(ctx) {
  let startPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p++);
  let first = c;
  let isLiteral = c === 39;
  let isMultiline = c === ctx.s.charCodeAt(ctx.p) && c === ctx.s.charCodeAt(ctx.p + 1);
  if (isMultiline) {
    if ((c = ctx.s.charCodeAt(ctx.p += 2)) === 10)
      ctx.p++;
    else if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)
      ctx.p += 2;
  }
  let parsed = "";
  let sliceStart = ctx.p;
  let state = 0;
  for (; ctx.p < ctx.s.length; ctx.p++) {
    c = ctx.s.charCodeAt(ctx.p);
    if (isMultiline && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)) {
      state = state && 3;
    } else if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in strings", ctx);
    } else if ((!state || state === 3) && c === first && (!isMultiline || ctx.s.charCodeAt(ctx.p + 1) === first && ctx.s.charCodeAt(ctx.p + 2) === first)) {
      if (isMultiline) {
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
      }
      if (!state) {
        let s = ctx.s.slice(sliceStart, ctx.p);
        parsed = parsed ? parsed + s : s;
      }
      ctx.p += isMultiline ? 3 : 1;
      return parsed;
    } else if (!state) {
      if (!isLiteral && c === 92) {
        parsed += ctx.s.slice(sliceStart, sliceStart = ctx.p);
        state = 1;
      }
    } else if (state === 1) {
      if (c === 120 || c === 117 || c === 85) {
        let errPtr = ctx.p++ - 1;
        let value = 0;
        let len = c === 120 ? 2 : c === 117 ? 4 : 8;
        for (let j = 0; j < len; j++, ctx.p++) {
          let hex = ctx.s.charCodeAt(ctx.p);
          let digit = (
            /* 0-9 */
            hex >= 48 && hex <= 57 ? hex - 48 : (
              /* A-F */
              hex >= 65 && hex <= 70 ? hex - 65 + 10 : (
                /* a-f */
                hex >= 97 && hex <= 102 ? hex - 97 + 10 : -1
              )
            )
          );
          if (digit < 0)
            TomlError.x("invalid non-hex character in unicode escape", ctx);
          value = value << 4 | digit;
        }
        if (value < 0 || value > 1114111 || value >= 55296 && value <= 57343) {
          TomlError.x("invalid unicode escape", ctx, errPtr);
        }
        parsed += String.fromCodePoint(value);
        sliceStart = ctx.p--;
        state = 0;
      } else if (isMultiline && (c === 32 || c === 9)) {
        state = 2;
      } else {
        if (c === 98)
          parsed += "\b";
        else if (c === 116)
          parsed += "	";
        else if (c === 110)
          parsed += "\n";
        else if (c === 102)
          parsed += "\f";
        else if (c === 114)
          parsed += "\r";
        else if (c === 101)
          parsed += "\x1B";
        else if (c === 34)
          parsed += '"';
        else if (c === 92)
          parsed += "\\";
        else
          TomlError.x("unrecognised escape sequence", ctx);
        sliceStart = ctx.p + 1;
        state = 0;
      }
    } else if (c !== 32 && c !== 9) {
      if (state === 2)
        TomlError.x("invalid escape: only line-ending whitespace may be escaped", ctx, sliceStart);
      state = !isLiteral && c === 92 ? 1 : 0;
      sliceStart = ctx.p;
    }
  }
  TomlError.x("unfinished string", ctx, startPtr);
}

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/date.js
var DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i;
var TomlDate = class _TomlDate extends Date {
  #hasDate = false;
  #hasTime = false;
  #offset = null;
  constructor(date, fasttype, unsafeDelim) {
    let hasDate = true;
    let hasTime = true;
    let offset = "Z";
    let c;
    if (typeof date === "string") {
      if (fasttype)
        prep: {
          if (fasttype < 3) {
            if (+date.slice(11, 13) > 23) {
              date = "";
              break prep;
            }
            if (fasttype === 2) {
              offset = null;
              date += "Z";
            } else if ((c = date.charCodeAt(date.length - 1)) !== 90 && c !== 122) {
              offset = date.slice(date.length - 6);
            }
            if (unsafeDelim)
              date = date.slice(0, 10) + "T" + date.slice(11);
          } else if (fasttype === 4) {
            date = +date.slice(0, 2) > 23 ? "" : `0000-01-01T${date}Z`;
          }
          hasDate = fasttype !== 4;
          hasTime = fasttype !== 3;
        }
      else {
        let match = date.match(DATE_TIME_RE);
        if (match) {
          if (!match[1]) {
            hasDate = false;
            date = `0000-01-01T${date}`;
          }
          hasTime = !!match[2];
          hasTime && date[10] === " " && (date = date.replace(" ", "T"));
          if (match[2] && +match[2] > 23) {
            date = "";
          } else {
            offset = match[3] || null;
            if (!offset && hasTime)
              date += "Z";
          }
        } else {
          date = "";
        }
      }
    }
    super(date);
    if (!isNaN(this.getTime())) {
      this.#hasDate = hasDate;
      this.#hasTime = hasTime;
      this.#offset = offset;
    }
  }
  isDateTime() {
    return this.#hasDate && this.#hasTime;
  }
  isLocal() {
    return !this.#hasDate || !this.#hasTime || !this.#offset;
  }
  isDate() {
    return this.#hasDate && !this.#hasTime;
  }
  isTime() {
    return this.#hasTime && !this.#hasDate;
  }
  isValid() {
    return this.#hasDate || this.#hasTime;
  }
  toISOString() {
    let iso = super.toISOString();
    if (this.isDate())
      return iso.slice(0, 10);
    if (this.isTime())
      return iso.slice(11, 23);
    if (this.#offset === null)
      return iso.slice(0, -1);
    if (this.#offset === "Z" || this.#offset === "z")
      return iso;
    let offset = +this.#offset.slice(1, 3) * 60 + +this.#offset.slice(4, 6);
    offset = this.#offset[0] === "-" ? offset : -offset;
    let offsetDate = new Date(this.getTime() - offset * 6e4);
    return offsetDate.toISOString().slice(0, -1) + this.#offset;
  }
  static wrapAsOffsetDateTime(jsDate, offset = "Z") {
    let date = new _TomlDate(jsDate);
    date.#offset = offset;
    return date;
  }
  static wrapAsLocalDateTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#offset = null;
    return date;
  }
  static wrapAsLocalDate(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasTime = false;
    date.#offset = null;
    return date;
  }
  static wrapAsLocalTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasDate = false;
    date.#offset = null;
    return date;
  }
};

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/extract.js
function isDigit(char, base = 10) {
  return base === 16 ? char > 47 && char < 58 || char > 64 && char < 71 || char > 96 && char < 103 : char > 47 && char < 48 + base;
}
function isEndOfValue(char, delim) {
  return char === 32 || char === 9 || char === 10 || char === 13 || // Structure end or next value delimiter
  delim && (char === delim || char === 44) || // Comment
  char === 35;
}
function extractValue(ctx, end) {
  let errPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p);
  if (c === 91 || c === 123) {
    ctx.d-- || TomlError.x("document contains excessively nested structures. aborting.", ctx);
    let value = c === 91 ? parseArray(ctx) : parseInlineTable(ctx);
    ctx.d++;
    return value;
  }
  if (c === 34 || c === 39) {
    return parseString(ctx);
  }
  if (c === 116) {
    if (ctx.s.charCodeAt(++ctx.p) !== 114 || ctx.s.charCodeAt(++ctx.p) !== 117 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, true;
  }
  if (c === 102) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 108 || ctx.s.charCodeAt(++ctx.p) !== 115 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, false;
  }
  if (c === 43 || c === 45) {
    return parseNumber(ctx, ctx.p, ctx.s.charCodeAt(++ctx.p), 44 - c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 4) === 45 && ctx.s.charCodeAt(ctx.p + 7) === 45) {
    return parseDate(ctx, c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 2) === 58) {
    return parseTime(ctx, c, end);
  }
  return parseNumber(ctx, ctx.p, c, 0, end);
}
function parseNumber(ctx, startPtr, startChr, sign, endChr) {
  let c = startChr;
  let state = 0;
  let hasUnderscores = false;
  if (c === 105) {
    if (ctx.s.charCodeAt(++ctx.p) !== 110 || ctx.s.charCodeAt(++ctx.p) !== 102)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, (sign || 1) / 0;
  }
  if (c === 110) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 110)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, NaN;
  }
  if (c === 48) {
    if (++ctx.p >= ctx.s.length || isEndOfValue(c = ctx.s.charCodeAt(ctx.p), endChr))
      return ctx.bi === true ? 0n : 0;
    if (!sign) {
      if (c === 120)
        return parseIntegerBaseN(ctx, startPtr, 16, endChr);
      else if (c === 98)
        return parseIntegerBaseN(ctx, startPtr, 2, endChr);
      else if (c === 111)
        return parseIntegerBaseN(ctx, startPtr, 8, endChr);
    }
    if (c === 46)
      state = 2;
    else if (c === 101 || c === 69)
      state = 4;
    else
      TomlError.x("illegal leading zero", ctx, startPtr);
  } else if (!isDigit(c))
    TomlError.x("invalid value", ctx, startPtr);
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (!state)
      state = 1;
    if (c === 95) {
      if (!(state & 1))
        TomlError.x("illegal underscore", ctx);
      state += 11;
      hasUnderscores = true;
    } else if (state === 1 && c === 46)
      state = 2;
    else if ((state === 1 || state === 3) && (c === 101 || c === 69))
      state = 4;
    else if (state === 4 && (c === 43 || c === 45)) {
      state = 6;
    } else if (!isDigit(c))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (state > 9)
      state -= 11;
    else if (!(state & 1))
      state++;
  }
  if (!state) {
    let val = (startChr - 48) * (sign || 1);
    return ctx.bi === true ? BigInt(val) : val;
  }
  if (!(state & 1))
    TomlError.x("unfinished numeric value", ctx, startPtr);
  let str = ctx.s.slice(startPtr, ctx.p);
  if (hasUnderscores)
    str = str.replaceAll("_", "");
  return state > 1 ? parseFloat(str) : parseInteger(ctx, str, 10, startPtr);
}
function parseIntegerBaseN(ctx, startPtr, base, endChr) {
  let c, underscore = 1;
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (c === 95) {
      if (underscore & 1)
        TomlError.x("illegal underscore", ctx);
      underscore = 3;
    } else if (!isDigit(c, base))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (underscore & 1)
      underscore--;
  }
  if (underscore & 1)
    TomlError.x("unfinished numeric value", ctx);
  let str = ctx.s.slice(startPtr + 2, ctx.p);
  if (underscore)
    str = str.replaceAll("_", "");
  return parseInteger(ctx, str, base, startPtr);
}
function parseInteger(ctx, str, base, startPtr) {
  if (ctx.bi !== true)
    int: {
      let val = parseInt(str, base);
      if (!Number.isSafeInteger(val)) {
        if (ctx.bi)
          break int;
        TomlError.x("integer value cannot be represented losslessly", ctx, startPtr);
      }
      return val;
    }
  return base === 10 ? BigInt(str) : BigInt((base === 2 ? "0b" : base === 8 ? "0o" : "0x") + str);
}
function parseDate(ctx, c, endChr) {
  let startPtr = ctx.p++, unsafeSeparator;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++))) {
    return parseNumber(ctx, ctx.p = startPtr, c, 0, endChr);
  }
  ctx.p += 5;
  if (!isDigit(ctx.s.charCodeAt(ctx.p++)))
    TomlError.x("invalid date-time: date part is malformed", ctx, startPtr);
  if (ctx.p >= ctx.s.length || ((c = ctx.s.charCodeAt(ctx.p)) !== 32 || (unsafeSeparator = true, !isDigit(ctx.s.charCodeAt(ctx.p + 1)))) && c !== 84 && c !== 116) {
    let t2 = ctx.s.slice(startPtr, ctx.p);
    return readDate(ctx, t2, 3, false, startPtr);
  }
  if (ctx.s.charCodeAt(ctx.p += 3) !== 58)
    TomlError.x("invalid date-time: time part is malformed", ctx, startPtr);
  if (ctx.s.charCodeAt(ctx.p += 3) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  if (c = ctx.s.charCodeAt(ctx.p)) {
    if (c === 90 || c === 122) {
      let t2 = ctx.s.slice(startPtr, ++ctx.p);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, "[+00:00]");
    }
    if (c === 43 || c === 45) {
      let t2 = ctx.s.slice(startPtr, ctx.p += 6);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, !ctx.ld && "[" + ctx.s.slice(ctx.p - 6, ctx.p) + "]");
    }
  }
  let t = ctx.s.slice(startPtr, ctx.p);
  return readDate(ctx, t, 2, unsafeSeparator, startPtr);
}
function parseTime(ctx, c, endChr) {
  let start = ctx.p;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(++ctx.p))) {
    return parseNumber(ctx, --ctx.p, c, 0, endChr);
  }
  if (ctx.s.charCodeAt(ctx.p += 4) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  let t = ctx.s.slice(start, ctx.p);
  return readDate(ctx, t, 4, false, start);
}
function readDate(ctx, str, type, unsafeDelim, errPtr, temporalSuffix) {
  if (ctx.ld) {
    let date = new TomlDate(str, type, unsafeDelim);
    if (!date.isValid())
      TomlError.x("invalid date", ctx, errPtr);
    return date;
  }
  try {
    if (temporalSuffix)
      str += temporalSuffix;
    switch (type) {
      case 1:
        return Temporal.ZonedDateTime.from(str);
      case 2:
        return Temporal.PlainDateTime.from(str);
      case 3:
        return Temporal.PlainDate.from(str);
      case 4:
        return Temporal.PlainTime.from(str);
    }
  } catch (e) {
    TomlError.x(e instanceof Error ? e.message : "" + e, ctx, errPtr);
  }
}

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/util.js
function skipComment(ctx) {
  for (; ctx.p < ctx.s.length; ctx.p++) {
    let c = ctx.s.charCodeAt(ctx.p);
    if (c === 10)
      break;
    if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10) {
      ctx.p++;
      break;
    }
    if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in comments", ctx);
    }
  }
}
function skipVoid(ctx, banNewLines, banComments) {
  let c;
  while (ctx.p < ctx.s.length) {
    while (ctx.p < ctx.s.length && ((c = ctx.s.charCodeAt(ctx.p)) === 32 || c === 9 || !banNewLines && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)))
      ctx.p++;
    if (banComments || c !== 35)
      break;
    skipComment(ctx);
  }
}

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/struct.js
function parseKey(ctx, end = 61) {
  let startPtr;
  let state = 0;
  let parsed = [];
  let sliceStart;
  let c = ctx.s.charCodeAt(startPtr = ctx.p);
  do {
    if (c === end) {
      if (!state)
        TomlError.x("unexpected end of key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      return ctx.p++, parsed;
    } else if (c === 46) {
      if (!state)
        TomlError.x("illegal empty bare key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      state = 0;
    } else if (!state && (c === 34 || c === 39)) {
      if (c === ctx.s.charCodeAt(ctx.p + 1) && c === ctx.s.charCodeAt(ctx.p + 2))
        TomlError.x("illegal quoted key: multiline strings are not allowed", ctx);
      parsed.push(parseString(ctx));
      state = 2;
      ctx.p--;
    } else if (c === 32 || c === 9) {
      if (state === 1) {
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
        state = 2;
      }
    } else if (state === 2 || c < 48 && c !== 45 || c > 57 && c < 65 || c > 90 && c < 97 && c !== 95 || c > 122) {
      TomlError.x("illegal character in key", ctx);
    } else if (!state) {
      state = 1;
      sliceStart = ctx.p;
    }
  } while (c = ctx.s.charCodeAt(++ctx.p));
  TomlError.x("incomplete key-value: cannot find end of key", ctx, startPtr);
}
function parseInlineTable(ctx) {
  let startPtr = ctx.p++;
  let res = /* @__PURE__ */ Object.create(null);
  let seen = /* @__PURE__ */ new Set();
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 125) {
      ctx.p++;
      return res;
    }
    let k;
    let t = res;
    let hasOwn = false;
    let errPtr = ctx.p;
    let key = parseKey(ctx);
    for (let i = 0; i < key.length; i++) {
      if (i)
        t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      k = key[i];
      if ((hasOwn = Object.hasOwn(t, k)) && (typeof t[k] !== "object" || seen.has(t[k]))) {
        TomlError.x("trying to redefine an already defined value", ctx, errPtr);
      }
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor")) {
        t = ctx.uk !== 1 && TomlError.x("document contains an unsafe property", ctx, errPtr);
        break;
      }
      if (!hasOwn && unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
      }
    }
    if (hasOwn) {
      TomlError.x("trying to redefine an already defined value", ctx, errPtr);
    }
    skipVoid(ctx, true, true);
    let value = extractValue(
      ctx,
      125
      /* } */
    );
    if (t && typeof (t[k] = value) === "object")
      seen.add(value);
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 125) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished table", ctx, startPtr);
}
function parseArray(ctx) {
  let startPtr = ctx.p++;
  let res = [];
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 93) {
      ctx.p++;
      return res;
    }
    res.push(extractValue(
      ctx,
      93
      /* ] */
    ));
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 93) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished array", ctx, startPtr);
}

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/parse.js
function peekTable(ctx, key, table, meta, type) {
  let t = table;
  let m = meta;
  let k;
  let hasOwn = false;
  let state;
  for (let i = 0; i < key.length; i++) {
    if (i) {
      t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      m = (state = m[k]).c;
      if (type === 0 && (state.t === 1 || state.t === 2)) {
        return null;
      }
      if (state.t === 2) {
        let l = t.length - 1;
        t = t[l];
        m = m[l].c;
      }
    }
    k = key[i];
    if ((hasOwn = Object.hasOwn(t, k)) && m[k]?.t === 0 && m[k]?.d) {
      return null;
    }
    if (!hasOwn) {
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor"))
        return false;
      if (unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
        Object.defineProperty(m, k, { enumerable: true, configurable: true, writable: true });
      }
      m[k] = {
        t: i < key.length - 1 && type === 2 ? 3 : type,
        d: false,
        i: 0,
        c: /* @__PURE__ */ Object.create(null)
      };
    }
  }
  state = m[k];
  if (state.t !== type && !(type === 1 && state.t === 3)) {
    return null;
  }
  if (type === 2) {
    if (!state.d) {
      state.d = true;
      t[k] = [];
    }
    t[k].push(t = /* @__PURE__ */ Object.create(null));
    state.c[state.i++] = state = { t: 1, d: false, i: 0, c: /* @__PURE__ */ Object.create(null) };
  }
  if (state.d) {
    return null;
  }
  state.d = true;
  if (type === 1) {
    t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
  } else if (type === 0 && hasOwn) {
    return null;
  }
  return [k, t, state.c];
}
function validateTablePeek(ctx, peek, ptr) {
  if (peek === null || ctx.uk === 2)
    TomlError.x(peek === null ? "trying to redefine an already defined table or value" : "document contains an unsafe property", ctx, ptr);
}
function parse(toml, options = {}) {
  let ctx = {
    s: toml,
    p: 0,
    d: options.maxDepth ?? 1e3,
    bi: options.integersAsBigInt ?? false,
    ld: options.useLegacyDate ?? true,
    uk: options.unsafeKeyBehaviour === "throw" ? 2 : options.unsafeKeyBehaviour === "drop" ? 1 : 0
  };
  let res = /* @__PURE__ */ Object.create(null);
  let meta = /* @__PURE__ */ Object.create(null);
  let tmp;
  let skipping = false;
  let tbl = res;
  let m = meta;
  if (toml.charCodeAt(0) === 65279)
    ctx.p++;
  skipVoid(ctx);
  while (ctx.p < toml.length) {
    if (toml.charCodeAt(ctx.p) === 91) {
      let isTableArray = toml.charCodeAt(++ctx.p) === 91;
      tmp = ctx.p += +isTableArray;
      skipping = false;
      let k = parseKey(
        ctx,
        93
        /* ] */
      );
      if (isTableArray) {
        if (toml.charCodeAt(ctx.p) !== 93) {
          TomlError.x("expected end of table array declaration", ctx);
        }
        ctx.p++;
      }
      let p = peekTable(
        ctx,
        k,
        res,
        meta,
        isTableArray ? 2 : 1
        /* Type.EXPLICIT */
      );
      if (!p) {
        validateTablePeek(ctx, p, tmp);
        skipping = true;
      } else {
        m = p[2];
        tbl = p[1];
      }
    } else {
      tmp = ctx.p;
      let k = parseKey(ctx);
      let p = peekTable(
        ctx,
        k,
        tbl,
        m,
        0
        /* Type.DOTTED */
      );
      if (!p && !skipping)
        validateTablePeek(ctx, p, tmp);
      skipVoid(ctx, true, true);
      let v = extractValue(ctx, void 0);
      if (p && !skipping)
        p[1][p[0]] = v;
    }
    skipVoid(ctx, true);
    if (ctx.p < toml.length && (tmp = toml.charCodeAt(ctx.p)) !== 10 && (tmp !== 13 || toml.charCodeAt(ctx.p + 1) !== 10)) {
      TomlError.x("each key-value declaration must be followed by an end-of-line", ctx);
    }
    skipVoid(ctx);
  }
  return res;
}

// node_modules/.pnpm/smol-toml@1.9.1/node_modules/smol-toml/dist/stringify.js
var HAS_WELLFORMED = !!"".isWellFormed;

// packages/plugin/src/codex-projects.ts
function projectId(path) {
  return createHash2("sha256").update(path).digest("hex").slice(0, 16);
}
function trustedProjects() {
  const home = process.env.CODEX_HOME || join4(homedir3(), ".codex");
  let config;
  try {
    config = parse(readFileSync3(join4(home, "config.toml"), "utf8"));
  } catch {
    return [];
  }
  const projects = [];
  for (const [path, entry] of Object.entries(config.projects ?? {})) {
    if (!isAbsolute(path) || !entry || typeof entry !== "object" || !("trust_level" in entry) || entry.trust_level !== "trusted") {
      continue;
    }
    try {
      const marker = join4(path, ".spectrail", "workflow.json");
      if (realpathSync(path) !== path || realpathSync(marker) !== marker || !statSync2(marker).isFile()) continue;
      projects.push({ id: projectId(path), name: basename3(path), path });
    } catch {
    }
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}
async function sharedProjects(server) {
  const projects = trustedProjects();
  if (!server.getClientCapabilities()?.roots) return { projects };
  try {
    const { roots } = await server.listRoots({ timeout: 1500 });
    if (!roots.length) return { projects };
    if (roots.length === 1) {
      const path = fileURLToPath3(roots[0].uri);
      const selected = projects.find((project) => project.path === path);
      if (selected) return { projects: [selected], selected };
    }
  } catch {
  }
  return { projects: [] };
}

// packages/plugin/src/codex.ts
function startCodexServer(version) {
  const workspace = findSpecTrailWorkspaceBounded(process.cwd());
  const workspaceId = workspace && projectId(workspace);
  const shared = !workspace && process.cwd() === homedir4();
  const searchTool = "search_trails";
  const server = new McpStdioServer(
    { name: "spectrail-trails", title: "SpecTrail", version },
    {
      capabilities: {
        extensions: { "openai/mentions": { searchTool, searchHint: "项目名，未匹配时列出全部任务" } }
      }
    }
  );
  function snapshot() {
    return workspace ? loadLocalSnapshotItems(workspace) : [];
  }
  function mentionUri(item, id = workspaceId) {
    return `spectrail://trails/${id}/${item.group}/${item.kind}/${encodeURIComponent(basename4(item.relDir))}`;
  }
  async function mentionProjects() {
    if (workspace && workspaceId) return [{ id: workspaceId, path: workspace, name: basename4(workspace) }];
    if (!shared) return [];
    return (await sharedProjects(server)).projects;
  }
  function projectEntries(projects) {
    return projects.flatMap((project) => {
      const duplicate = projects.some((p) => p.name === project.name && p.id !== project.id);
      const label = duplicate ? project.path : project.name;
      return loadLocalSnapshotItems(project.path).map((item) => ({ project, label, item }));
    });
  }
  function searchEntries(projects, query) {
    const needle = query.trim().toLowerCase();
    if (!needle || projects.length < 2) return projectEntries(projects);
    const matches = (project) => project.name.toLowerCase().includes(needle);
    const entries = projectEntries(projects.filter(matches));
    return entries.length ? entries : projectEntries(projects.filter((project) => !matches(project)));
  }
  server.registerTool({
    name: searchTool,
    title: "SpecTrail",
    description: "按项目名查找进行中和待合入的任务。没有匹配时列出全部可用任务。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" }
      },
      required: ["query"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: async (args) => {
      const query = String(args.query);
      const entries = searchEntries(await mentionProjects(), query);
      entries.sort((a, b) => mentionOrder(a.item) - mentionOrder(b.item));
      const items = entries.map(({ project, label, item }) => ({
        type: "resource_link",
        uri: mentionUri(item, project.id),
        name: `${shared ? label + " · " : ""}${item.pillLabel} · ${item.title}`,
        description: item.relDir,
        mimeType: "text/plain"
      }));
      return { content: [], structuredContent: { items } };
    }
  });
  async function resolveMentionTarget(rawUri, options) {
    let uri;
    if (rawUri instanceof URL) {
      uri = rawUri;
    } else {
      try {
        uri = new URL(rawUri);
      } catch {
        return null;
      }
    }
    if (uri.protocol !== "spectrail:" || uri.host !== "trails") return null;
    const parts = uri.pathname.split("/").filter(Boolean);
    if (parts.length !== 4) return null;
    const [wsId, group, kind, encodedDir] = parts;
    if (!wsId || !group || !kind || !encodedDir) return null;
    let dirName;
    try {
      dirName = decodeURIComponent(encodedDir);
    } catch {
      return null;
    }
    const project = (await mentionProjects()).find((p) => p.id === wsId);
    if (!project) return null;
    const item = loadLocalSnapshotItem(project.path, {
      group,
      kind,
      dirName,
      includeMergedArchive: options?.allowMergedArchive
    });
    if (!item || mentionUri(item, project.id) !== uri.href) return null;
    return { project, item };
  }
  server.registerResourceTemplate(
    {
      uriTemplate: "spectrail://trails/{workspace}/{group}/{kind}/{directory}",
      name: "SpecTrail 引用",
      mimeType: "text/plain"
    },
    async (uri) => {
      if (uri.protocol !== "spectrail:" || uri.host !== "trails") return null;
      const target = await resolveMentionTarget(uri);
      if (!target) {
        throw new McpStdioError(JSONRPC_INVALID_PARAMS, "该引用已失效或不属于当前工作区，请重新选择。");
      }
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: target.item.attachContextText }] };
    }
  );
  const paneUri = "ui://spectrail/pane.html";
  server.registerResource(
    {
      uri: paneUri,
      name: "SpecTrail",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } }
    },
    () => ({
      contents: [
        {
          uri: paneUri,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("codex", "pane")
        }
      ]
    })
  );
  async function paneResult(sync) {
    if (shared) {
      const { projects, selected } = await sharedProjects(server);
      const items = projectEntries(projects).map(({ project, label, item }) => ({
        ...item,
        key: mentionUri(item, project.id),
        projectLabel: selected ? void 0 : label,
        pillLabel: `${label} · ${item.pillLabel}`,
        inspectPrompt: `请先确认当前工作区是 ${project.path}，若不一致请停止并提醒我。
${item.inspectPrompt}`
      }));
      return {
        content: [],
        structuredContent: {
          surface: "pane",
          workspacePath: selected?.path ?? null,
          workspaceName: selected?.name ?? null,
          workspaceState: projects.length ? "preview" : "unbound",
          items,
          syncIssue: null,
          autoMerged: [],
          syncing: false
        }
      };
    }
    const resolvedCli = workspace ? resolveRepoCliPath(workspace) : null;
    const hasCli = Boolean(resolvedCli);
    const result = workspace && hasCli && sync ? await runCliStatus(workspace) : {
      items: snapshot(),
      autoMerged: [],
      syncIssue: workspace && !hasCli ? {
        severity: "error",
        title: "未找到 SpecTrail CLI，仅展示本地快照",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已接入 SpecTrail。`
      } : null
    };
    return {
      content: [],
      structuredContent: {
        ...result,
        surface: "pane",
        workspacePath: workspace,
        workspaceName: basename4(workspace ?? process.cwd()),
        workspaceState: workspace ? "ready" : "not_spectrail",
        items: result.items.map((item) => ({ ...item, key: mentionUri(item) })),
        syncing: Boolean(hasCli && !sync)
      }
    };
  }
  server.registerTool({
    name: "open_trails_pane",
    title: "SpecTrail",
    description: "在当前对话的侧面板查看进行中和待合入的任务。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: paneUri, visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "thread" }] }
    },
    handler: () => paneResult(false)
  });
  server.registerTool({
    name: "sync_trails",
    title: "同步 SpecTrail",
    description: "在项目线程同步文档仓和 PR，可能写回已合入标记。新聊天草稿只读取本地快照。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: () => paneResult(true)
  });
  server.registerTool({
    name: "resolve_trail_share_link",
    title: "生成 Trail OpenFolio 分享链接",
    description: "在受信项目范围内按需运行目标仓库的 cli link --json 获取 OpenFolio 工作台详情页链接（旧仓自动兼容 cli share link）。",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: async (args) => {
      const target = await resolveMentionTarget(String(args.key), { allowMergedArchive: true });
      if (!target) {
        return {
          isError: true,
          content: [{ type: "text", text: "该 Trail 已失效或不属于当前允许的仓库范围，请刷新后重试。" }]
        };
      }
      const res = await runCliShareLink(target.project.path, {
        kind: target.item.kind,
        trailRef: target.item.trailRef
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: res.error }]
        };
      }
      return {
        content: [{ type: "text", text: res.webUrl }],
        structuredContent: { webUrl: res.webUrl }
      };
    }
  });
  server.connect();
}

// packages/plugin/src/entry.ts
var PLUGIN_VERSION = true ? "1.17.0" : "0.0.0";
function parseHostArg(argv) {
  let host2;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host") {
      host2 = argv[i + 1];
      i++;
    } else if (arg?.startsWith("--host=")) {
      host2 = arg.slice("--host=".length);
    }
  }
  if (host2 === "antigravity" || host2 === "codex") {
    return host2;
  }
  process.stderr.write(
    `SpecTrail plugin: 缺少或非法的 --host 参数（收到：${String(host2 ?? "")}；可选：antigravity | codex）
`
  );
  process.exit(1);
}
var host = parseHostArg(process.argv.slice(2));
if (host === "antigravity") {
  startAntigravityServer(PLUGIN_VERSION);
} else {
  startCodexServer(PLUGIN_VERSION);
}
