import { homedir } from "node:os";
import { basename } from "node:path";
import { projectId, sharedProjects, type Project } from "./codex-projects.ts";
import { JSONRPC_INVALID_PARAMS, McpStdioError, McpStdioServer, RESOURCE_MIME_TYPE } from "./mcp-stdio.ts";
import {
  findSpecTrailWorkspaceBounded,
  getPrimaryCliRelPath,
  loadBundledUiHtml,
  loadLocalSnapshotItem,
  loadLocalSnapshotItems,
  mentionOrder,
  resolveRepoCliPath,
  runCliShareLink,
  runCliStatus,
  type TrailItem,
} from "./trails.ts";

export function startCodexServer(version: string): void {
  const workspace = findSpecTrailWorkspaceBounded(process.cwd());
  const workspaceId = workspace && projectId(workspace);
  const shared = !workspace && process.cwd() === homedir();
  const searchTool = "search_trails";

  const server = new McpStdioServer(
    { name: "spectrail-trails", title: "SpecTrail", version },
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

  async function mentionProjects() {
    if (workspace && workspaceId) return [{ id: workspaceId, path: workspace, name: basename(workspace) }];
    if (!shared) return [];
    return (await sharedProjects(server)).projects;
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

    const matches = (project: Project) => project.name.toLowerCase().includes(needle);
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
        query: { type: "string" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: async (args) => {
      const query = String(args.query);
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
  });

  async function resolveMentionTarget(
    rawUri: string | URL,
    options?: { allowMergedArchive?: boolean },
  ): Promise<{ project: Project; item: TrailItem } | null> {
    let uri: URL;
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
    let dirName: string;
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
      includeMergedArchive: options?.allowMergedArchive,
    });
    if (!item || mentionUri(item, project.id) !== uri.href) return null;
    return { project, item };
  }

  server.registerResourceTemplate(
    {
      uriTemplate: "spectrail://trails/{workspace}/{group}/{kind}/{directory}",
      name: "SpecTrail 引用",
      mimeType: "text/plain",
    },
    async (uri) => {
      if (uri.protocol !== "spectrail:" || uri.host !== "trails") return null;
      const target = await resolveMentionTarget(uri);
      if (!target) {
        throw new McpStdioError(JSONRPC_INVALID_PARAMS, "该引用已失效或不属于当前工作区，请重新选择。");
      }
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: target.item.attachContextText }] };
    },
  );

  const paneUri = "ui://spectrail/pane.html";
  server.registerResource(
    {
      uri: paneUri,
      name: "SpecTrail",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } },
    },
    () => ({
      contents: [
        {
          uri: paneUri,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadBundledUiHtml("codex", "pane"),
        },
      ],
    }),
  );

  async function paneResult(sync: boolean) {
    if (shared) {
      const { projects, selected } = await sharedProjects(server);
      const items = projectEntries(projects).map(({ project, label, item }) => ({
        ...item,
        key: mentionUri(item, project.id),
        projectLabel: selected ? undefined : label,
        pillLabel: `${label} · ${item.pillLabel}`,
        inspectPrompt: `请先确认当前工作区是 ${project.path}，若不一致请停止并提醒我。\n${item.inspectPrompt}`,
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
          syncing: false,
        },
      };
    }

    const resolvedCli = workspace ? resolveRepoCliPath(workspace) : null;
    const hasCli = Boolean(resolvedCli);
    const result =
      workspace && hasCli && sync
        ? await runCliStatus(workspace)
        : {
            items: snapshot(),
            autoMerged: [],
            syncIssue:
              workspace && !hasCli
                ? {
                    severity: "error",
                    title: "未找到 SpecTrail CLI，仅展示本地快照",
                    detail: `缺少 ${getPrimaryCliRelPath()}，请确认当前仓库已接入 SpecTrail。`,
                  }
                : null,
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

  server.registerTool({
    name: "open_trails_pane",
    title: "SpecTrail",
    description: "在当前对话的侧面板查看进行中和待合入的任务。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: paneUri, visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "thread" }] },
    },
    handler: () => paneResult(false),
  });

  server.registerTool({
    name: "sync_trails",
    title: "同步 SpecTrail",
    description: "在项目线程同步文档仓和 PR，可能写回已合入标记。新聊天草稿只读取本地快照。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: () => paneResult(true),
  });

  server.registerTool({
    name: "resolve_trail_share_link",
    title: "生成 Trail OpenFolio 分享链接",
    description: "在受信项目范围内按需运行目标仓库的 cli link --json 获取 OpenFolio 工作台详情页链接（旧仓自动兼容 cli share link）。",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
    handler: async (args) => {
      const target = await resolveMentionTarget(String(args.key), { allowMergedArchive: true });
      if (!target) {
        return {
          isError: true,
          content: [{ type: "text", text: "该 Trail 已失效或不属于当前允许的仓库范围，请刷新后重试。" }],
        };
      }
      const res = await runCliShareLink(target.project.path, {
        kind: target.item.kind,
        trailRef: target.item.trailRef,
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: res.error }],
        };
      }
      return {
        content: [{ type: "text", text: res.webUrl }],
        structuredContent: { webUrl: res.webUrl },
      };
    },
  });

  server.connect();
}
