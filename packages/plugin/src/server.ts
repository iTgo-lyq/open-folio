import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod/v4";

declare const __PLUGIN_VERSION__: string | undefined;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "0.0.0";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || resolve(__dirname, "..");
const PLUGIN_DATA =
  process.env.PLUGIN_DATA ||
  join(homedir(), ".gemini", "antigravity", "plugin_data", "spectrail-trails");
const PREFETCH_DIR = join(PLUGIN_DATA, "prefetch");
const SESSIONS_FILE = join(PLUGIN_DATA, "sessions.json");
const INLINE_APP_URI = "ui://spectrail/inline.html";
const PANE_APP_URI = "ui://spectrail/pane.html";
const CLI_REL_PATH = join(".agents", "skills", "spec-trail", "cli.mjs");

type SurfaceMode = "inline" | "pane";

interface ToolExtraLike {
  _meta?: Record<string, unknown>;
  sessionId?: string;
}

interface SessionRecord {
  workspacePath: string;
  isSpecTrail?: boolean;
  updatedAt: number;
}

interface KnownWorkspaceOption {
  path: string;
  name: string;
}

interface ResolvedWorkspaceResult {
  workspacePath: string | null;
  nonSpecTrailWorkspace: string | null;
  conversationId: string | null;
}

interface PrefetchCachePayload {
  timestamp: number;
  workspacePath: string;
  ok: boolean;
  stdout: string;
  stderr: string;
  message?: string;
  killed?: boolean;
}

type TrailKind = "change" | "topic" | "spike";
type TrailGroup = "active" | "pending_merge";

interface SyncIssue {
  severity: "error" | "warning";
  title: string;
  detail: string;
  nextCommand?: string;
}

interface TrailItem {
  key: string;
  kind: TrailKind;
  group: TrailGroup;
  id: string;
  title: string;
  status: string;
  stage?: string;
  stageLabel: string;
  branch?: string;
  pr?: string;
  prState?: string;
  topic?: string;
  parent?: string;
  milestone?: string;
  relDir: string;
  pillLabel: string;
  attachContextText: string;
  inspectPrompt: string;
  inspectButtonLabel: string;
}

interface CliStatusJson {
  branch?: string;
  workflow?: {
    path?: string;
    valid?: boolean;
    errors?: string[];
  };
  doc?: {
    path?: string;
    state?: string;
    dirtyFiles?: number;
    ahead?: number;
    behind?: number;
    offlineError?: string;
    conflictFiles?: string[];
  };
  active?: {
    topics?: string[];
    changes?: string[];
    spikes?: string[];
  };
  pendingMerge?: Array<{
    id: string;
    dirName: string;
    pr?: string;
    prState?: string;
  }>;
  autoMerged?: string[];
  actions?: string[];
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function isSpecTrailRepo(dirPath: string): boolean {
  try {
    return (
      statSync(join(dirPath, ".spectrail", "workflow.json")).isFile() ||
      statSync(join(dirPath, ".spectrail", "docs")).isDirectory()
    );
  } catch {
    return false;
  }
}

function findSpecTrailRootUpwards(startDir: string): string | null {
  let cur = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    if (isSpecTrailRepo(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function uriToFsPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

async function getClientRootPaths(mcpServer: McpServer): Promise<string[]> {
  try {
    const caps = mcpServer.server.getClientCapabilities();
    if (!caps?.roots) return [];
    const res = await mcpServer.server.listRoots();
    const out: string[] = [];
    for (const root of res.roots ?? []) {
      const fsPath = uriToFsPath(root.uri);
      if (fsPath) out.push(resolve(fsPath));
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeFsCandidate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://")) {
    return uriToFsPath(trimmed);
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~")) {
    return resolve(trimmed.replace(/^~(?=\/|$)/, homedir()));
  }
  return null;
}

function collectMetaCandidates(meta: Record<string, unknown> | undefined): {
  paths: string[];
  conversationId: string | null;
} {
  const paths: string[] = [];
  let conversationId: string | null = null;
  if (!meta || typeof meta !== "object") return { paths, conversationId };

  const visited = new Set<unknown>();
  const walk = (obj: Record<string, unknown>, depth: number) => {
    if (depth > 3 || visited.has(obj)) return;
    visited.add(obj);
    for (const [k, v] of Object.entries(obj)) {
      const lower = k.toLowerCase();
      if (
        !conversationId &&
        typeof v === "string" &&
        v.trim() &&
        (lower === "conversationid" ||
          lower === "conversation_id" ||
          lower.endsWith("/conversation_id") ||
          lower.endsWith("/conversationid"))
      ) {
        conversationId = v.trim();
      }
      if (
        lower.includes("workspace") ||
        lower.includes("root") ||
        lower === "cwd" ||
        lower.includes("projectpath") ||
        lower.includes("project_path")
      ) {
        if (typeof v === "string") {
          const p = normalizeFsCandidate(v);
          if (p) paths.push(p);
        } else if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string") {
              const p = normalizeFsCandidate(item);
              if (p) paths.push(p);
            } else if (item && typeof item === "object" && typeof (item as { uri?: unknown }).uri === "string") {
              const p = normalizeFsCandidate((item as { uri: string }).uri);
              if (p) paths.push(p);
            }
          }
        }
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        walk(v as Record<string, unknown>, depth + 1);
      }
    }
  };
  walk(meta, 0);
  return { paths, conversationId };
}

function readSessionsMap(): Record<string, SessionRecord> {
  const parsed = readJsonSafe<Record<string, SessionRecord>>(SESSIONS_FILE);
  return parsed && typeof parsed === "object" ? parsed : {};
}

function saveSessionWorkspace(
  conversationId: string | null,
  workspacePath: string,
  isSpecTrail: boolean
): void {
  if (!conversationId) return;
  try {
    mkdirSync(PLUGIN_DATA, { recursive: true });
    const sessions = readSessionsMap();
    const normalized = resolve(workspacePath);
    const prev = sessions[conversationId];
    const now = Date.now();
    if (
      prev &&
      prev.workspacePath === normalized &&
      Boolean(prev.isSpecTrail ?? true) === isSpecTrail &&
      now - (prev.updatedAt ?? 0) < 30_000
    ) {
      return;
    }
    sessions[conversationId] = {
      workspacePath: normalized,
      isSpecTrail,
      updatedAt: now,
    };
    const entries = Object.entries(sessions)
      .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      .slice(0, 200);
    const tmp = `${SESSIONS_FILE}.${process.pid}.${now}.tmp`;
    let renamed = false;
    try {
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries), null, 2), "utf8");
      renameSync(tmp, SESSIONS_FILE);
      renamed = true;
    } finally {
      if (!renamed) rmSync(tmp, { force: true });
    }
  } catch {
    // Non-fatal
  }
}

function listKnownSpecTrailWorkspaces(): KnownWorkspaceOption[] {
  const sessions = readSessionsMap();
  const seen = new Set<string>();
  const out: KnownWorkspaceOption[] = [];
  const records = Object.values(sessions).sort((a, b) => (b?.updatedAt ?? 0) - (a?.updatedAt ?? 0));
  for (const rec of records) {
    if (!rec || typeof rec.workspacePath !== "string") continue;
    if (rec.isSpecTrail === false) continue;
    const match = findSpecTrailRootUpwards(rec.workspacePath);
    if (!match || seen.has(match)) continue;
    seen.add(match);
    out.push({ path: match, name: basename(match) });
    if (out.length >= 12) break;
  }
  return out;
}

async function resolveWorkspace(
  mcpServer: McpServer,
  explicitPath: string | undefined,
  extra: ToolExtraLike | undefined
): Promise<ResolvedWorkspaceResult> {
  const metaInfo = collectMetaCandidates(extra?._meta);
  const conversationId = metaInfo.conversationId;

  if (explicitPath && explicitPath.trim()) {
    const expanded = normalizeFsCandidate(explicitPath);
    const match = expanded ? findSpecTrailRootUpwards(expanded) : null;
    if (match) {
      saveSessionWorkspace(conversationId, match, true);
      return { workspacePath: match, nonSpecTrailWorkspace: null, conversationId };
    }
    if (expanded && existsSync(expanded)) {
      return { workspacePath: null, nonSpecTrailWorkspace: expanded, conversationId };
    }
  }

  for (const candidate of metaInfo.paths) {
    const match = findSpecTrailRootUpwards(candidate);
    if (match) {
      saveSessionWorkspace(conversationId, match, true);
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
      if (existsSync(rec.workspacePath)) {
        return {
          workspacePath: null,
          nonSpecTrailWorkspace: resolve(rec.workspacePath),
          conversationId,
        };
      }
    }
  }

  for (const rootPath of await getClientRootPaths(mcpServer)) {
    const match = findSpecTrailRootUpwards(rootPath);
    if (match) {
      saveSessionWorkspace(conversationId, match, true);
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

function formatStageZh(stage?: string): string {
  if (stage === "discuss") return "讨论中";
  if (stage === "execute") return "开发中";
  if (stage === "accept") return "验收中";
  if (stage === "archive") return "已归档";
  return stage || "进行中";
}

function formatPrStateNote(prState?: string): string | undefined {
  if (!prState || prState === "OPEN") return undefined;
  if (prState === "MISMATCH") return "PR 源分支与 Change 分支不一致";
  if (prState === "MERGED_PENDING_SYNC") return "PR 已合入，等待文档仓同步后回写";
  if (prState === "MERGED_LOCAL") return "已本地标记 merged，待推送文档仓";
  if (prState === "MERGED_UNSYNCED") return "PR 已合入，但写回文档仓失败";
  if (prState === "UNKNOWN") return "无法确认 PR 状态";
  return prState;
}

function buildItem(
  workspacePath: string,
  kind: TrailKind,
  group: TrailGroup,
  relDir: string,
  meta: Record<string, unknown>,
  prState?: string
): TrailItem {
  const id = String(meta.id);
  const title = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : id;
  const status = typeof meta.status === "string" ? meta.status : "active";
  const stage = typeof meta.stage === "string" ? meta.stage : undefined;
  const branch = typeof meta.branch === "string" ? meta.branch : undefined;
  const pr = typeof meta.pr === "string" ? meta.pr : undefined;
  const topic = typeof meta.topic === "string" ? meta.topic : undefined;
  const parent = typeof meta.parent === "string" ? meta.parent : undefined;
  const milestone = typeof meta.milestone === "string" ? meta.milestone : undefined;

  const kindTitle = kind === "topic" ? "Topic" : kind === "change" ? "Change" : "Spike";
  const stageLabel =
    group === "pending_merge"
      ? "待合入"
      : kind === "change"
        ? formatStageZh(stage)
        : "进行中";

  const pillLabel =
    group === "pending_merge"
      ? `${kindTitle} · ${id}（待合入）`
      : kind === "change"
        ? `${kindTitle} · ${id}（${stageLabel}）`
        : `${kindTitle} · ${id}`;

  // Concise hidden context attached via `@ 附加` (4-5 lines, omitting empty fields)
  const metaParts: string[] = [];
  if (branch) metaParts.push(`分支：${branch}`);
  if (topic) metaParts.push(`Topic：${topic}`);
  if (parent) metaParts.push(`父 Change：${parent}`);
  if (pr) metaParts.push(`PR：${pr}`);

  const attachLines = [
    `[SpecTrail 引用] ${kind}/${id}（${stageLabel}）`,
    `标题：${title}`,
    ...(metaParts.length > 0 ? [metaParts.join(" | ")] : []),
    `目录：${relDir}/（仓库：${workspacePath}）`,
    "用户显式引用了此 Trail，请按需读取其目录文档并按 spec-trail 响应用户指令。",
  ];

  // Natural user message sent when clicking `确认现状` / `检查合入`
  let inspectPrompt: string;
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

  return {
    key: `${group}:${kind}:${id}`,
    kind,
    group,
    id,
    title,
    status,
    stage,
    stageLabel,
    branch,
    pr,
    prState: formatPrStateNote(prState),
    topic,
    parent,
    milestone,
    relDir,
    pillLabel,
    attachContextText: attachLines.join("\n"),
    inspectPrompt,
    inspectButtonLabel,
  };
}

function tryParseJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractSyncIssueFromStatus(status: CliStatusJson): SyncIssue | null {
  if (status.workflow && status.workflow.valid === false) {
    return {
      severity: "error",
      title: "SpecTrail 配置异常，请先手动修复",
      detail: (status.workflow.errors ?? []).join("；") || ".spectrail/workflow.json 校验失败。",
    };
  }

  const doc = status.doc;
  if (!doc) return null;

  if (doc.state === "missing") {
    return {
      severity: "error",
      title: "文档仓尚未初始化，请先手动处理",
      detail: "当前仓库缺少已初始化的 .spectrail/docs。",
      nextCommand: "node .agents/skills/spec-trail/cli.mjs init",
    };
  }

  if (doc.state === "diverged") {
    const parts: string[] = [];
    if (doc.ahead) parts.push(`本地领先 ${doc.ahead} 个提交`);
    if (doc.behind) parts.push(`远端领先 ${doc.behind} 个提交`);
    if (doc.dirtyFiles) parts.push(`本地有 ${doc.dirtyFiles} 个未提交改动`);
    const conflictNote =
      doc.conflictFiles && doc.conflictFiles.length > 0
        ? `；涉及冲突文件：${doc.conflictFiles.slice(0, 6).join(", ")}`
        : "";
    return {
      severity: "error",
      title: "文档仓同步分叉，无法快进，请先手动解决",
      detail: `${parts.join("，") || "本地与远端存在分叉"}${conflictNote}。请在 .spectrail/docs 手动处理同步后再继续（以下仅展示当前本地快照）。`,
    };
  }

  if (doc.state === "unknown" || doc.offlineError) {
    return {
      severity: "warning",
      title: "远端文档仓同步失败，请检查网络或手动同步",
      detail: `${doc.offlineError || "无法拉取远端文档仓更新"}（以下仅展示本地快照，可能不是最新）。`,
    };
  }

  return null;
}

function loadItemsFromStatus(workspacePath: string, status: CliStatusJson): TrailItem[] {
  const docsRoot = join(workspacePath, ".spectrail", "docs");
  const items: TrailItem[] = [];

  for (const id of status.active?.changes ?? []) {
    const relDir = `.spectrail/docs/changes/${id}`;
    const meta = readJsonSafe<Record<string, unknown>>(join(docsRoot, "changes", id, "change.json"));
    if (meta) items.push(buildItem(workspacePath, "change", "active", relDir, meta));
  }

  for (const pm of status.pendingMerge ?? []) {
    const relDir = `.spectrail/docs/archive/changes/${pm.dirName}`;
    const meta = readJsonSafe<Record<string, unknown>>(
      join(docsRoot, "archive", "changes", pm.dirName, "change.json")
    );
    if (meta) {
      items.push(buildItem(workspacePath, "change", "pending_merge", relDir, meta, pm.prState));
    }
  }

  for (const id of status.active?.topics ?? []) {
    const relDir = `.spectrail/docs/topics/${id}`;
    const meta = readJsonSafe<Record<string, unknown>>(join(docsRoot, "topics", id, "topic.json"));
    if (meta) items.push(buildItem(workspacePath, "topic", "active", relDir, meta));
  }

  for (const id of status.active?.spikes ?? []) {
    const relDir = `.spectrail/docs/spikes/${id}`;
    const meta = readJsonSafe<Record<string, unknown>>(join(docsRoot, "spikes", id, "spike.json"));
    if (meta) items.push(buildItem(workspacePath, "spike", "active", relDir, meta));
  }

  return items;
}

function getPrefetchPaths(workspacePath: string): { cacheFile: string; lockFile: string } {
  const hash = createHash("sha256").update(resolve(workspacePath)).digest("hex").slice(0, 16);
  return {
    cacheFile: join(PREFETCH_DIR, `${hash}.json`),
    lockFile: join(PREFETCH_DIR, `${hash}.lock`),
  };
}

function tryConsumeFreshPrefetch(cacheFile: string, maxAgeMs: number): PrefetchCachePayload | null {
  if (!existsSync(cacheFile)) return null;
  const parsed = readJsonSafe<PrefetchCachePayload>(cacheFile);
  if (!parsed || typeof parsed.timestamp !== "number") return null;
  if (Date.now() - parsed.timestamp > maxAgeMs) return null;
  rmSync(cacheFile, { force: true });
  return parsed;
}

async function waitForPrefetchIfAvailable(workspacePath: string): Promise<PrefetchCachePayload | null> {
  const { cacheFile, lockFile } = getPrefetchPaths(workspacePath);
  const immediate = tryConsumeFreshPrefetch(cacheFile, 15_000);
  if (immediate) return immediate;

  if (!existsSync(lockFile)) return null;
  try {
    if (Date.now() - statSync(lockFile).mtimeMs > 20_000) return null;
  } catch {
    return null;
  }

  const deadline = Date.now() + 18_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 60));
    const ready = tryConsumeFreshPrefetch(cacheFile, 20_000);
    if (ready) return ready;
    if (!existsSync(lockFile)) {
      return tryConsumeFreshPrefetch(cacheFile, 20_000);
    }
  }
  return null;
}

function parseCliExecResult(
  workspacePath: string,
  result: { ok: boolean; stdout: string; stderr: string; message?: string; killed?: boolean }
): {
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
} {
  if (result.ok) {
    const parsed = tryParseJson(result.stdout) as CliStatusJson | null;
    if (!parsed) {
      return {
        items: loadLocalSnapshotItems(workspacePath),
        syncIssue: {
          severity: "error",
          title: "SpecTrail 状态解析失败，请手动排查",
          detail: "cli status --json 未返回有效 JSON 输出。",
          nextCommand: "node .agents/skills/spec-trail/cli.mjs status",
        },
        autoMerged: [],
      };
    }

    return {
      items: loadItemsFromStatus(workspacePath, parsed),
      syncIssue: extractSyncIssueFromStatus(parsed),
      autoMerged: parsed.autoMerged ?? [],
    };
  }

  const combined = `${result.stdout || ""}\n${result.stderr || ""}`;
  const parsedErr = tryParseJson(result.stdout || "") || tryParseJson(result.stderr || "");
  const structured = parsedErr?.error as
    | { code?: string; message?: string; nextCommand?: string }
    | undefined;

  if (structured?.message) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "远端同步或文档仓检查失败，请先手动解决",
        detail: structured.message,
        nextCommand: structured.nextCommand,
      },
      autoMerged: [],
    };
  }

  const detail = result.killed
    ? "执行 cli status --json 超时（超过 20 秒），请检查网络或手动运行确认。"
    : combined.trim() || result.message || "执行 cli status --json 失败。";

  return {
    items: loadLocalSnapshotItems(workspacePath),
    syncIssue: {
      severity: "error",
      title: "远端同步失败，请先手动解决",
      detail: detail.slice(0, 400),
      nextCommand: "node .agents/skills/spec-trail/cli.mjs status",
    },
    autoMerged: [],
  };
}

async function runCliStatusAndCollect(
  workspacePath: string,
  options?: { forceFresh?: boolean }
): Promise<{
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
}> {
  const cliPath = join(workspacePath, CLI_REL_PATH);
  if (!existsSync(cliPath)) {
    return {
      items: [],
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${CLI_REL_PATH}，请确认当前仓库已正确接入 SpecTrail。`,
      },
      autoMerged: [],
    };
  }

  // Reuse in-flight or just-finished background prefetch started by PreInvocation hook unless forced fresh
  if (!options?.forceFresh) {
    const prefetched = await waitForPrefetchIfAvailable(workspacePath);
    if (prefetched) {
      return parseCliExecResult(workspacePath, prefetched);
    }
  }

  try {
    const { stdout } = await execFileAsync("node", [cliPath, "status", "--json"], {
      cwd: workspacePath,
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return parseCliExecResult(workspacePath, { ok: true, stdout, stderr: "" });
  } catch (err: unknown) {
    const execErr = err as {
      stdout?: string;
      stderr?: string;
      message?: string;
      killed?: boolean;
    };
    return parseCliExecResult(workspacePath, {
      ok: false,
      stdout: execErr.stdout || "",
      stderr: execErr.stderr || "",
      message: execErr.message,
      killed: Boolean(execErr.killed),
    });
  }
}

function loadLocalSnapshotItems(workspacePath: string): TrailItem[] {
  const docsRoot = join(workspacePath, ".spectrail", "docs");
  const items: TrailItem[] = [];

  const scanDir = (relBase: string, jsonFile: string, handler: (entry: string, meta: Record<string, unknown>) => void) => {
    const absBase = join(docsRoot, relBase);
    if (!existsSync(absBase)) return;
    let entries: string[];
    try {
      entries = readdirSync(absBase).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      const absDir = join(absBase, entry);
      try {
        if (!statSync(absDir).isDirectory()) continue;
      } catch {
        continue;
      }
      const meta = readJsonSafe<Record<string, unknown>>(join(absDir, jsonFile));
      if (meta && typeof meta.id === "string") handler(entry, meta);
    }
  };

  scanDir("changes", "change.json", (entry, meta) => {
    items.push(buildItem(workspacePath, "change", "active", `.spectrail/docs/changes/${entry}`, meta));
  });
  scanDir(join("archive", "changes"), "change.json", (entry, meta) => {
    if (meta.status === "archived") {
      items.push(buildItem(workspacePath, "change", "pending_merge", `.spectrail/docs/archive/changes/${entry}`, meta));
    }
  });
  scanDir("topics", "topic.json", (entry, meta) => {
    items.push(buildItem(workspacePath, "topic", "active", `.spectrail/docs/topics/${entry}`, meta));
  });
  scanDir("spikes", "spike.json", (entry, meta) => {
    items.push(buildItem(workspacePath, "spike", "active", `.spectrail/docs/spikes/${entry}`, meta));
  });

  return items;
}

function getFastInitialTrails(workspacePath: string): {
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
  syncing: boolean;
} {
  // If background prefetch from PreInvocation hook already finished, use it immediately (0ms).
  const { cacheFile } = getPrefetchPaths(workspacePath);
  const ready = tryConsumeFreshPrefetch(cacheFile, 15_000);
  if (ready) {
    return {
      ...parseCliExecResult(workspacePath, ready),
      syncing: false,
    };
  }

  // Otherwise return local .spectrail/docs snapshot immediately (~5ms); the card finishes remote sync asynchronously via `sync_trails`.
  const cliPath = join(workspacePath, CLI_REL_PATH);
  if (!existsSync(cliPath)) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${CLI_REL_PATH}，请确认当前仓库已正确接入 SpecTrail。`,
      },
      autoMerged: [],
      syncing: false,
    };
  }

  return {
    items: loadLocalSnapshotItems(workspacePath),
    syncIssue: null,
    autoMerged: [],
    syncing: true,
  };
}

function buildPlainTextSummary(
  workspacePath: string | null,
  items: TrailItem[],
  syncIssue: SyncIssue | null,
  surface: SurfaceMode = "inline"
): string {
  if (!workspacePath) {
    return "未找到包含 .spectrail 的工作区仓库。";
  }

  const lines: string[] = [`SpecTrail 仓库：${workspacePath}`];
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
    surface === "pane"
      ? "右侧 SpecTrail 面板已展示给用户，无需重复展开列表。"
      : "内联卡片已展示给用户，只需一句话引导点击，不要重复展开列表。"
  );
  return lines.join("\n");
}

function loadAppHtml(surface: SurfaceMode): string {
  const htmlPath = process.env.SPECTRAIL_INLINE_HTML || join(PLUGIN_ROOT, "dist", "inline.html");
  const html = readFileSync(htmlPath, "utf8");
  return html.replace(/<html(\s[^>]*)?>/i, (tag) => {
    if (/data-surface=/i.test(tag)) {
      return tag.replace(/data-surface="[^"]*"/i, `data-surface="${surface}"`);
    }
    return tag.replace(/^<html/i, `<html data-surface="${surface}"`);
  });
}

function buildUnresolvedResult(
  surface: SurfaceMode | undefined,
  resolution: ResolvedWorkspaceResult
) {
  if (resolution.nonSpecTrailWorkspace) {
    const name = basename(resolution.nonSpecTrailWorkspace);
    return {
      content: [{ type: "text" as const, text: `当前仓库 ${name} 未接入 SpecTrail。` }],
      structuredContent: {
        ...(surface ? { surface } : {}),
        workspacePath: null,
        workspaceName: name,
        workspaceState: "not_spectrail" as const,
        nonSpecTrailWorkspace: resolution.nonSpecTrailWorkspace,
        knownWorkspaces: [],
        items: [],
        syncIssue: null,
        autoMerged: [],
        syncing: false,
      },
    };
  }

  const knownWorkspaces = listKnownSpecTrailWorkspaces();
  return {
    content: [{ type: "text" as const, text: "当前对话尚未同步到 SpecTrail 仓库。" }],
    structuredContent: {
      ...(surface ? { surface } : {}),
      workspacePath: null,
      workspaceName: null,
      workspaceState: "unbound" as const,
      nonSpecTrailWorkspace: null,
      knownWorkspaces,
      items: [],
      syncIssue: null,
      autoMerged: [],
      syncing: false,
    },
  };
}

async function handleInitialTrails(
  surface: SurfaceMode,
  args: { workspacePath?: string },
  extra: ToolExtraLike | undefined
) {
  const resolution = await resolveWorkspace(server, args.workspacePath, extra);
  if (!resolution.workspacePath) {
    return buildUnresolvedResult(surface, resolution);
  }

  const workspacePath = resolution.workspacePath;
  const { items, syncIssue, autoMerged, syncing } = getFastInitialTrails(workspacePath);
  return {
    content: [
      {
        type: "text" as const,
        text: buildPlainTextSummary(workspacePath, items, syncIssue, surface),
      },
    ],
    structuredContent: {
      surface,
      workspacePath,
      workspaceName: basename(workspacePath),
      workspaceState: "ready" as const,
      nonSpecTrailWorkspace: null,
      knownWorkspaces: [],
      items,
      syncIssue,
      autoMerged,
      syncing,
    },
  };
}

const server = new McpServer({
  name: "spectrail-trails",
  version: PLUGIN_VERSION,
});

registerAppResource(
  server,
  "SpecTrail 进行中任务卡片",
  INLINE_APP_URI,
  {
    _meta: {
      ui: {
        prefersBorder: false,
      },
      "com.google.antigravity/ui": {
        scrollable: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: INLINE_APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadAppHtml("inline"),
      },
    ],
  })
);

registerAppResource(
  server,
  "SpecTrail 侧边栏面板",
  PANE_APP_URI,
  {
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: PANE_APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadAppHtml("pane"),
      },
    ],
  })
);

registerAppTool(
  server,
  "show_active_trails",
  {
    title: "展示进行中的 SpecTrail",
    description:
      "调用仓库内 SpecTrail CLI（status --json）同步远端文档仓并读取进行中与待合入的 Change、Topic、Spike，在对话流中渲染可交互内联卡片（支持「确认现状」与单选「@ 附加」）。当用户 @SpecTrail 插件或询问进行中的任务时优先直接调用。",
    inputSchema: z.object({
      workspacePath: z
        .string()
        .optional()
        .describe("可选：包含 .spectrail 的仓库绝对路径。"),
    }),
    _meta: {
      ui: {
        resourceUri: INLINE_APP_URI,
      },
    },
  },
  async (args: { workspacePath?: string }, extra: unknown) =>
    handleInitialTrails("inline", args, extra as ToolExtraLike)
);

registerAppTool(
  server,
  "open_trails_pane",
  {
    title: "SpecTrail",
    description:
      "在右侧辅助面板中常驻展示当前仓库进行中与待合入的 SpecTrail（支持手动刷新、切回自动刷新、「确认现状」与单选「@ 附加」）。用于右侧栏 + 菜单直接打开；对话流内 @SpecTrail 请继续使用 show_active_trails。",
    inputSchema: z.object({
      workspacePath: z
        .string()
        .optional()
        .describe("可选：包含 .spectrail 的仓库绝对路径。"),
    }),
    _meta: {
      ui: {
        resourceUri: PANE_APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          {
            type: "aux_pane",
            title: "SpecTrail",
          },
        ],
      },
    },
  },
  async (args: { workspacePath?: string }, extra: unknown) =>
    handleInitialTrails("pane", args, extra as ToolExtraLike)
);

registerAppTool(
  server,
  "sync_trails",
  {
    title: "同步 SpecTrail 远端状态",
    description: "由卡片或侧边栏调用，等待或执行 cli status --json 以同步远端文档仓与待合入 PR 状态。",
    inputSchema: z.object({
      workspacePath: z.string().optional(),
      forceFresh: z.boolean().optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args: { workspacePath?: string; forceFresh?: boolean }, extra: unknown) => {
    const resolution = await resolveWorkspace(server, args.workspacePath, extra as ToolExtraLike);
    if (!resolution.workspacePath) {
      return buildUnresolvedResult(undefined, resolution);
    }

    const workspacePath = resolution.workspacePath;
    const { items, syncIssue, autoMerged } = await runCliStatusAndCollect(workspacePath, {
      forceFresh: Boolean(args.forceFresh),
    });
    return {
      content: [
        {
          type: "text" as const,
          text: buildPlainTextSummary(workspacePath, items, syncIssue),
        },
      ],
      structuredContent: {
        workspacePath,
        workspaceName: basename(workspacePath),
        workspaceState: "ready" as const,
        nonSpecTrailWorkspace: null,
        knownWorkspaces: [],
        items,
        syncIssue,
        autoMerged,
        syncing: false,
      },
    };
  }
);

registerAppTool(
  server,
  "bind_workspace",
  {
    title: "为当前对话绑定 SpecTrail 仓库",
    description: "由侧边栏调用，将用户选择的 SpecTrail 仓库路径绑定到当前会话并立即同步状态。",
    inputSchema: z.object({
      workspacePath: z.string(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args: { workspacePath: string }, extra: unknown) => {
    const extraObj = extra as ToolExtraLike | undefined;
    const metaInfo = collectMetaCandidates(extraObj?._meta);
    const expanded = normalizeFsCandidate(args.workspacePath);
    const match = expanded ? findSpecTrailRootUpwards(expanded) : null;
    if (!match) {
      return {
        content: [{ type: "text" as const, text: "所选路径不是有效的 SpecTrail 仓库。" }],
        structuredContent: {
          workspacePath: null,
          workspaceName: null,
          workspaceState: "unbound" as const,
          nonSpecTrailWorkspace: null,
          knownWorkspaces: listKnownSpecTrailWorkspaces(),
          items: [],
          syncIssue: {
            severity: "error" as const,
            title: "路径不是有效的 SpecTrail 仓库",
            detail: `未在 ${args.workspacePath} 找到 .spectrail/workflow.json 或 .spectrail/docs。`,
          },
          autoMerged: [],
          syncing: false,
        },
      };
    }

    saveSessionWorkspace(metaInfo.conversationId, match, true);
    const { items, syncIssue, autoMerged } = await runCliStatusAndCollect(match, {
      forceFresh: true,
    });
    return {
      content: [
        {
          type: "text" as const,
          text: buildPlainTextSummary(match, items, syncIssue),
        },
      ],
      structuredContent: {
        workspacePath: match,
        workspaceName: basename(match),
        workspaceState: "ready" as const,
        nonSpecTrailWorkspace: null,
        knownWorkspaces: [],
        items,
        syncIssue,
        autoMerged,
        syncing: false,
      },
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
