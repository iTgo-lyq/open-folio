import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const CLI_REL_PATH = join(".agents", "skills", "spec-trail", "cli.mjs");

type TrailKind = "change" | "topic" | "spike";
type TrailGroup = "active" | "pending_merge";

export interface SyncIssue {
  severity: "error" | "warning";
  title: string;
  detail: string;
  nextCommand?: string;
}

export interface TrailItem {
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

export function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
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

export function parseCliExecResult(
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

export async function runCliStatus(workspacePath: string) {
  const cliPath = join(workspacePath, CLI_REL_PATH);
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

export function loadLocalSnapshotItems(workspacePath: string): TrailItem[] {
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
