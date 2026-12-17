import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod/v4";
import { CLI_REL_PATH, loadLocalSnapshotItems, runCliStatus, type TrailItem } from "./trails.js";

declare const __PLUGIN_VERSION__: string;

// Codex launches stdio in the thread's cwd. Never resolve a repository relative
// to this bundle or accept a path from a search query or a resource URI.
function findWorkspace(dir: string): string | null {
  while (true) {
    if (existsSync(join(dir, ".spectrail", "workflow.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir || existsSync(join(dir, ".git"))) return null;
    dir = parent;
  }
}

const workspace = findWorkspace(process.cwd());
const workspaceId = workspace && createHash("sha256").update(workspace).digest("hex").slice(0, 16);
const searchTool = "search_trails";
const server = new McpServer(
  { name: "spectrail-trails", title: "SpecTrail", version: __PLUGIN_VERSION__ },
  {
    capabilities: {
      extensions: { "openai/mentions": { searchTool, searchHint: "Change、Topic、Spike" } },
    },
  },
);

function snapshot() {
  return workspace ? loadLocalSnapshotItems(workspace) : [];
}

function mentionUri(item: TrailItem) {
  return `spectrail://trails/${workspaceId}/${item.group}/${item.kind}/${encodeURIComponent(basename(item.relDir))}`;
}

server.registerTool(
  searchTool,
  {
    title: "SpecTrail",
    description: "在当前工作区的本地快照中搜索进行中与待合入的 Trail。",
    inputSchema: z.strictObject({ query: z.string() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  ({ query }) => {
    const terms = query.trim().toLowerCase().split(/\s+/);
    const items = snapshot()
      .filter((item) => {
        const text = [item.pillLabel, item.title, item.branch, item.topic, item.stage, item.stageLabel, item.pr]
          .join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .map((item) => ({
        type: "resource_link" as const,
        uri: mentionUri(item),
        name: `${item.pillLabel} · ${item.title}`,
        description: item.relDir,
        mimeType: "text/plain",
      }));
    return { content: [], structuredContent: { items } };
  },
);

server.registerResource(
  "SpecTrail 引用",
  new ResourceTemplate("spectrail://trails/{workspace}/{group}/{kind}/{directory}", { list: undefined }),
  { mimeType: "text/plain" },
  (uri) => {
    const item = snapshot().find((candidate) => mentionUri(candidate) === uri.href);
    if (!item) throw new McpError(ErrorCode.InvalidParams, "该引用已失效或不属于当前工作区，请重新选择。");
    return { contents: [{ uri: uri.href, mimeType: "text/plain", text: item.attachContextText }] };
  },
);

const paneUri = "ui://spectrail/pane.html";
registerAppResource(server, "SpecTrail", paneUri, { _meta: { ui: { prefersBorder: false } } }, () => ({
  contents: [{
    uri: paneUri,
    mimeType: RESOURCE_MIME_TYPE,
    text: readFileSync(new URL("./pane.html", import.meta.url), "utf8"),
  }],
}));

async function paneResult(sync: boolean) {
  const hasCli = workspace && existsSync(join(workspace, CLI_REL_PATH));
  const result = workspace && hasCli && sync
    ? await runCliStatus(workspace)
    : {
        items: snapshot(),
        autoMerged: [],
        syncIssue: workspace && !hasCli ? {
          severity: "error",
          title: "未找到 SpecTrail CLI，仅展示本地快照",
          detail: `缺少 ${CLI_REL_PATH}，请确认当前仓库已接入 SpecTrail。`,
        } : null,
      };
  return {
    content: [],
    structuredContent: {
      ...result,
      surface: "pane",
      workspacePath: workspace,
      workspaceName: basename(workspace ?? process.cwd()),
      workspaceState: workspace ? "ready" : "not_spectrail",
      items: result.items.map((item) => ({ ...item, key: mentionUri(item) })),
      syncing: Boolean(hasCli && !sync),
    },
  };
}

registerAppTool(server, "open_trails_pane", {
  title: "SpecTrail",
  description: "在当前对话的侧面板查看进行中和待合入的任务。",
  inputSchema: z.strictObject({}),
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: {
    ui: { resourceUri: paneUri, visibility: ["app"] },
    "openai/ui": { entrypoints: [{ type: "thread" }] },
  },
}, () => paneResult(false));

registerAppTool(server, "sync_trails", {
  title: "同步 SpecTrail",
  description: "运行当前工作区的 status --json，同步文档仓与 PR，可能写回已合入标记。",
  inputSchema: z.strictObject({}),
  annotations: { readOnlyHint: false, destructiveHint: false },
  _meta: { ui: { visibility: ["app"] } },
}, () => paneResult(true));

await server.connect(new StdioServerTransport());
