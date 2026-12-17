import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod/v4";
import { draftProject, projectId, type Project } from "./codex-projects.js";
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
const workspaceId = workspace && projectId(workspace);
const shared = !workspace && process.cwd() === homedir();
const searchTool = "search_trails";
const server = new McpServer(
  { name: "spectrail-trails", title: "SpecTrail", version: __PLUGIN_VERSION__ },
  {
    capabilities: {
      extensions: { "openai/mentions": { searchTool, searchHint: "项目名，未匹配时列出全部任务" } },
    },
  },
);

function snapshot() {
  return workspace ? loadLocalSnapshotItems(workspace) : [];
}

function mentionUri(item: TrailItem, id = workspaceId) {
  return `spectrail://trails/${id}/${item.group}/${item.kind}/${encodeURIComponent(basename(item.relDir))}`;
}

// Desktop can route mentions through its shared HOME thread even inside an
// existing project chat. Never borrow another panel's manual selection.
async function mentionProjects() {
  if (workspace && workspaceId) return [{ id: workspaceId, path: workspace, name: basename(workspace) }];
  if (!shared) return [];
  const { projects, selected, unscoped } = await draftProject(server);
  if (selected) return [selected];
  return unscoped ? projects : [];
}

function projectEntries(projects: Project[]) {
  return projects.flatMap((project) => {
    const duplicate = projects.some((p) => p.name === project.name && p.id !== project.id);
    const label = duplicate ? project.path : project.name;
    return loadLocalSnapshotItems(project.path).map((item) => ({ project, label, item }));
  });
}

function searchEntries(projects: Project[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle || projects.length < 2) return projectEntries(projects);

  // Read matching projects first. A project with no local tasks should not
  // leave the composer empty when the other projects have candidates.
  const matches = (project: Project) => project.name.toLowerCase().includes(needle);
  const entries = projectEntries(projects.filter(matches));
  return entries.length ? entries : projectEntries(projects.filter((project) => !matches(project)));
}

function mentionOrder(item: TrailItem) {
  if (item.kind === "change") return item.group === "active" ? 0 : 1;
  return item.kind === "topic" ? 2 : 3;
}

server.registerTool(
  searchTool,
  {
    title: "SpecTrail",
    description: "按项目名查找进行中和待合入的任务。没有匹配时列出全部可用任务。",
    inputSchema: z.strictObject({ query: z.string() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ query }: { query: string }) => {
    const entries = searchEntries(await mentionProjects(), query);
    entries.sort((a, b) => mentionOrder(a.item) - mentionOrder(b.item));
    const items = entries.map(({ project, label, item }) => ({
      type: "resource_link" as const,
      uri: mentionUri(item, project.id),
      name: `${shared ? label + " · " : ""}${item.pillLabel} · ${item.title}`,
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
  async (uri, variables) => {
    // Resolve only the requested project, rechecking trust for shared links.
    const project = (await mentionProjects()).find((p) => p.id === variables.workspace);
    const item = project && loadLocalSnapshotItems(project.path)
      .find((candidate) => mentionUri(candidate, project.id) === uri.href);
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

async function paneResult(sync: boolean, previewId?: string) {
  if (shared) {
    const { projects, selected } = await draftProject(server, previewId);
    const items = selected ? loadLocalSnapshotItems(selected.path).map((item) => ({
      ...item,
      key: mentionUri(item, selected.id),
      inspectPrompt: `请先确认当前工作区是 ${selected.path}，若不一致请停止并提醒我。\n${item.inspectPrompt}`,
    })) : [];
    return {
      content: [],
      structuredContent: {
        surface: "pane",
        workspacePath: selected?.path ?? null,
        workspaceName: selected?.name ?? null,
        workspaceState: selected ? "preview" : "unbound",
        previewId: selected ? previewId : undefined,
        knownWorkspaces: selected ? [] : projects,
        items,
        syncIssue: null,
        autoMerged: [],
        syncing: false,
      },
    };
  }

  if (previewId) throw new Error("项目会话不支持切换预览，请重新打开面板。");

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
  description: "在项目线程同步文档仓和 PR，可能写回已合入标记。新聊天草稿只读取本地快照。",
  inputSchema: z.strictObject({ previewId: z.string().regex(/^[a-f0-9]{16}$/).optional() }),
  annotations: { readOnlyHint: false, destructiveHint: false },
  _meta: { ui: { visibility: ["app"] } },
}, ({ previewId }: { previewId?: string }) => paneResult(true, previewId));

await server.connect(new StdioServerTransport());
