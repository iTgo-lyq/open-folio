import { basename } from "node:path";
import { projectId } from "./codex-projects.ts";
import { JSONRPC_INVALID_PARAMS, McpStdioError, McpStdioServer } from "./mcp-stdio.ts";
import {
  findSpecTrailWorkspaceBounded,
  loadLocalSnapshotItems,
  mentionOrder,
  type TrailItem,
} from "./trails.ts";

export function startClaudeServer(version: string): void {
  const workspace = findSpecTrailWorkspaceBounded(process.cwd());
  const workspaceId = workspace ? projectId(workspace) : null;

  const server = new McpStdioServer(
    { name: "spectrail-trails", title: "SpecTrail", version },
    { capabilities: { resources: {} } },
  );

  function resourceUri(item: TrailItem): string {
    return `spectrail://trails/${workspaceId}/${item.group}/${item.kind}/${encodeURIComponent(basename(item.relDir))}`;
  }

  function currentItems(): TrailItem[] {
    if (!workspace || !workspaceId) return [];
    return loadLocalSnapshotItems(workspace).sort((a, b) => mentionOrder(a) - mentionOrder(b));
  }

  server.setDynamicResources({
    list: () =>
      currentItems().map((item) => ({
        uri: resourceUri(item),
        name: `${item.pillLabel} · ${item.title}`,
        description: item.branch ? `${item.relDir} (${item.branch})` : item.relDir,
        mimeType: "text/plain",
      })),
    read: (uri: URL) => {
      if (uri.protocol !== "spectrail:" || uri.host !== "trails") return null;
      const item = currentItems().find((candidate) => resourceUri(candidate) === uri.href);
      if (!item) {
        throw new McpStdioError(JSONRPC_INVALID_PARAMS, "该引用已失效或不属于当前工作区，请重新选择。");
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: item.attachContextText,
          },
        ],
      };
    },
  });

  server.connect();
}
