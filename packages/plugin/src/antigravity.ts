import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpStdioServer, RESOURCE_MIME_TYPE, type ToolExtra } from "./mcp-stdio.ts";
import {
  getPrimaryCliRelPath,
  loadBundledUiHtml,
  loadLocalSnapshotItems,
  parseCliExecResult,
  readJsonSafe,
  resolveRepoCliPath,
  runCliShareLink,
  runCliStatus,
  type SyncIssue,
  type TrailItem,
} from "./trails.ts";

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

type SurfaceMode = "inline" | "pane";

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
  cliRelPath?: string;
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

async function getClientRootPaths(mcpServer: McpStdioServer): Promise<string[]> {
  try {
    const caps = mcpServer.getClientCapabilities();
    if (!caps?.roots) return [];
    const res = await mcpServer.listRoots({ timeout: 2_000 });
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

function saveSessionWorkspace(conversationId: string | null, workspacePath: string, isSpecTrail: boolean): void {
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
  mcpServer: McpStdioServer,
  explicitPath: string | undefined,
  extra: ToolExtra | undefined,
  options?: { persistSession?: boolean; strictExplicit?: boolean },
): Promise<ResolvedWorkspaceResult> {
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
    if (expanded && existsSync(expanded)) {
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

async function runCliStatusAndCollect(
  workspacePath: string,
  options?: { forceFresh?: boolean },
): Promise<{
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
}> {
  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已正确接入 SpecTrail。`,
      },
      autoMerged: [],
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

function getFastInitialTrails(workspacePath: string): {
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
  syncing: boolean;
} {
  const { cacheFile } = getPrefetchPaths(workspacePath);
  const ready = tryConsumeFreshPrefetch(cacheFile, 15_000);
  if (ready) {
    return {
      ...parseCliExecResult(workspacePath, ready),
      syncing: false,
    };
  }

  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) {
    return {
      items: loadLocalSnapshotItems(workspacePath),
      syncIssue: {
        severity: "error",
        title: "未找到 SpecTrail CLI，无法同步状态",
        detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已正确接入 SpecTrail。`,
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
  surface: SurfaceMode = "inline",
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
      : "内联卡片已展示给用户，只需一句话引导点击，不要重复展开列表。",
  );
  return lines.join("\n");
}

function buildUnresolvedResult(surface: SurfaceMode | undefined, resolution: ResolvedWorkspaceResult) {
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

export function startAntigravityServer(version: string): void {
  const server = new McpStdioServer({
    name: "spectrail-trails",
    version,
  });

  async function handleInitialTrails(
    surface: SurfaceMode,
    args: Record<string, unknown>,
    extra: ToolExtra | undefined,
  ) {
    const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : undefined;
    const resolution = await resolveWorkspace(server, workspaceArg, extra);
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

  server.registerResource(
    {
      uri: INLINE_APP_URI,
      name: "SpecTrail 进行中任务卡片",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: { prefersBorder: false },
        "com.google.antigravity/ui": { scrollable: false },
      },
    },
    () => ({
      contents: [
        {
          uri: INLINE_APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("antigravity", "inline"),
        },
      ],
    }),
  );

  server.registerResource(
    {
      uri: PANE_APP_URI,
      name: "SpecTrail 侧边栏面板",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: { prefersBorder: false },
      },
    },
    () => ({
      contents: [
        {
          uri: PANE_APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("antigravity", "pane"),
        },
      ],
    }),
  );

  server.registerTool({
    name: "show_active_trails",
    title: "展示进行中的 SpecTrail",
    description:
      "调用仓库内 SpecTrail CLI（status --json）同步远端文档仓并读取进行中与待合入的 Change、Topic、Spike，在对话流中渲染可交互内联卡片（支持「确认现状」与单选「@ 附加」）。当用户 @SpecTrail 插件或询问进行中的任务时优先直接调用。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string", description: "可选：包含 .spectrail 的仓库绝对路径。" },
      },
    },
    _meta: {
      ui: { resourceUri: INLINE_APP_URI },
    },
    handler: (args, extra) => handleInitialTrails("inline", args, extra),
  });

  server.registerTool({
    name: "open_trails_pane",
    title: "SpecTrail",
    description:
      "在右侧辅助面板中常驻展示当前仓库进行中与待合入的 SpecTrail（支持手动刷新、切回自动刷新、「确认现状」与单选「@ 附加」）。用于右侧栏 + 菜单直接打开；对话流内 @SpecTrail 请继续使用 show_active_trails。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string", description: "可选：包含 .spectrail 的仓库绝对路径。" },
      },
    },
    _meta: {
      ui: { resourceUri: PANE_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [{ type: "aux_pane", title: "SpecTrail" }],
      },
    },
    handler: (args, extra) => handleInitialTrails("pane", args, extra),
  });

  server.registerTool({
    name: "sync_trails",
    title: "同步 SpecTrail 远端状态",
    description: "由卡片或侧边栏调用，等待或执行 cli status --json 以同步远端文档仓与待合入 PR 状态。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
        forceFresh: { type: "boolean" },
      },
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
    handler: async (args, extra) => {
      const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : undefined;
      const resolution = await resolveWorkspace(server, workspaceArg, extra);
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
    },
  });

  server.registerTool({
    name: "bind_workspace",
    title: "为当前对话绑定 SpecTrail 仓库",
    description: "由侧边栏调用，将用户选择的 SpecTrail 仓库路径绑定到当前会话并立即同步状态。",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: { type: "string" },
      },
      required: ["workspacePath"],
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
    handler: async (args, extra) => {
      const workspacePathArg = String(args.workspacePath);
      const metaInfo = collectMetaCandidates(extra?._meta);
      const expanded = normalizeFsCandidate(workspacePathArg);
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
              detail: `未在 ${workspacePathArg} 找到 .spectrail/workflow.json 或 .spectrail/docs。`,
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
    },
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
        workspacePath: { type: "string" },
      },
      required: ["kind", "trailRef"],
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
    handler: async (args, extra) => {
      const workspaceArg = typeof args.workspacePath === "string" ? args.workspacePath : undefined;
      const resolution = await resolveWorkspace(server, workspaceArg, extra, {
        persistSession: false,
        strictExplicit: true,
      });
      if (!resolution.workspacePath) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: "当前尚未绑定有效 SpecTrail 仓库，无法生成分享链接。" }],
        };
      }
      const res = await runCliShareLink(resolution.workspacePath, {
        kind: String(args.kind),
        trailRef: String(args.trailRef),
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: res.error }],
        };
      }
      return {
        content: [{ type: "text" as const, text: res.webUrl }],
        structuredContent: { webUrl: res.webUrl },
      };
    },
  });

  server.connect();
}
