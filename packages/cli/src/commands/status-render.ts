import {
  DOCS_REL_DIR,
  WORKFLOW_REL_PATH,
  getUpstreamTrailDirs,
  resolveChangeTargetBranch,
  type ChangeState,
  type CodeRepoInspection,
  type CodeRepoState,
  type DocRepoState,
  type LoadedStore,
  type PluginStatusSummary,
  type ShareLinksResult,
  type SpikeState,
  type StoredRecord,
  type SyncDocResult,
  type TopicState,
  type UpdateCheckSummary,
  type WorkflowConfig,
} from "@open-folio/core";
import type { CommandOutput } from "../context.js";

export const RECENT_LIMIT = 20;

export type FocusRecord = StoredRecord<TopicState> | StoredRecord<ChangeState> | StoredRecord<SpikeState>;

export interface PendingSubmodulePrItem {
  path: string;
  pr: string;
  prState: string;
  mergeCommit?: string;
}

export interface PendingMergeItem {
  id: string;
  dirName: string;
  pr: string;
  prState: string;
  submodulePrs?: PendingSubmodulePrItem[];
}

export interface RecentMergedItem {
  dir: string;
  id: string;
  title: string;
  topic: string | null;
}

export interface CleanupWorktreeItem {
  kind: "change" | "spike";
  id: string;
  status: "merged" | "cancelled" | "settled" | "dropped";
  branch: string;
  worktree: string;
  current: boolean;
  submoduleBranches?: string[];
}

export interface StatusRenderInput {
  repoInfo: CodeRepoInspection;
  workflow: WorkflowConfig;
  docSync: SyncDocResult;
  primaryDocSyncBlocked: boolean;
  store: LoadedStore;
  pendingMerge: PendingMergeItem[];
  autoMerged: string[];
  cleanupWorktrees: CleanupWorktreeItem[];
  plugin: PluginStatusSummary | null;
  pluginStatusLine?: string;
  update?: UpdateCheckSummary | null;
  showRecent: boolean;
  recentMerged?: RecentMergedItem[];
  focusRecord?: FocusRecord;
  focusShare?: ShareLinksResult | null;
  actions: string[];
}

function toRepoJson(repoInfo: CodeRepoInspection) {
  return {
    state: repoInfo.state,
    dirtyFiles: repoInfo.dirtyFiles,
    ahead: repoInfo.ahead,
    behind: repoInfo.behind,
    hasUpstream: repoInfo.hasUpstream,
  };
}

export function formatCodeStateLabel(info: {
  state: CodeRepoState;
  dirtyFiles: number;
  ahead: number;
  behind: number;
}): string {
  switch (info.state) {
    case "synced":
      return "已同步";
    case "dirty":
      return `未提交：${info.dirtyFiles} 个文件`;
    case "unpushed":
      return `未推送：${info.ahead} 个提交`;
    case "dirty+unpushed":
      return `未提交：${info.dirtyFiles} 个文件，未推送：${info.ahead} 个提交`;
    case "behind":
      return `落后：${info.behind} 个提交${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
    case "diverged":
      return `分叉：领先 ${info.ahead} / 落后 ${info.behind}${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
    case "no-upstream":
      return `未推远端分支${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
    case "upstream-gone":
      return `远端分支已删除${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
    case "unknown":
      return `远端状态未知${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
  }
}

export function formatDocStateLabel(info: {
  state: DocRepoState;
  dirtyFiles: number;
  ahead: number;
  behind: number;
}): string {
  switch (info.state) {
    case "synced":
      return "已同步";
    case "dirty":
      return `未提交：${info.dirtyFiles} 个文件`;
    case "unpushed":
      return `未推送：${info.ahead} 个提交`;
    case "dirty+unpushed":
      return `未提交：${info.dirtyFiles} 个文件，未推送：${info.ahead} 个提交`;
    case "diverged":
      return `无法快进（本地领先 ${info.ahead} / 远端领先 ${info.behind}${info.dirtyFiles > 0 ? `，未提交 ${info.dirtyFiles} 个文件` : ""}）`;
    case "missing":
      return "未初始化";
    case "unknown":
      return `远端状态未知${info.dirtyFiles > 0 ? `，未提交：${info.dirtyFiles} 个文件` : ""}`;
  }
}

export function renderActiveTree(store: LoadedStore): string[] {
  const lines: string[] = [];
  const activeChangeIds = new Set(store.activeChanges.map((c) => c.id));
  const activeTopicIds = new Set(store.activeTopics.map((t) => t.id));

  const renderChangeSubtree = (ch: StoredRecord<ChangeState>, indent: string) => {
    const subTag = ch.state.substage === "agent" ? " · Agent 主理中" : "";
    lines.push(`${indent}- Change \`${ch.id}\`（${ch.state.stage}${subTag}）`);
    const children = store.activeChanges.filter((c) => c.state.parent === ch.id);
    for (const child of children) {
      renderChangeSubtree(child, `${indent}  `);
    }
    const spikes = store.activeSpikes.filter((s) => s.state.change === ch.id);
    for (const sp of spikes) {
      lines.push(`${indent}  - Spike \`${sp.id}\``);
    }
  };

  for (const topic of store.activeTopics) {
    lines.push(`  - Topic \`${topic.id}\``);
    const topicTopChanges = store.activeChanges.filter(
      (c) => c.state.topic === topic.id && (!c.state.parent || !activeChangeIds.has(c.state.parent)),
    );
    for (const ch of topicTopChanges) {
      renderChangeSubtree(ch, "    ");
    }
    const topicOnlySpikes = store.activeSpikes.filter(
      (s) => s.state.topic === topic.id && (!s.state.change || !activeChangeIds.has(s.state.change)),
    );
    for (const sp of topicOnlySpikes) {
      lines.push(`    - Spike \`${sp.id}\``);
    }
  }

  const standaloneChanges = store.activeChanges.filter(
    (c) => (!c.state.topic || !activeTopicIds.has(c.state.topic)) && (!c.state.parent || !activeChangeIds.has(c.state.parent)),
  );
  for (const ch of standaloneChanges) {
    renderChangeSubtree(ch, "  ");
  }

  const standaloneSpikes = store.activeSpikes.filter(
    (s) => (!s.state.topic || !activeTopicIds.has(s.state.topic)) && (!s.state.change || !activeChangeIds.has(s.state.change)),
  );
  for (const sp of standaloneSpikes) {
    lines.push(`  - Spike \`${sp.id}\``);
  }

  return lines;
}

function buildFocusView(
  focusRecord: FocusRecord,
  store: LoadedStore,
  workflow: WorkflowConfig,
): { lines: string[]; json: Record<string, unknown> } {
  const trailDir = `${DOCS_REL_DIR}/${focusRecord.relDir}`;
  const upstreamTrails = getUpstreamTrailDirs(focusRecord, store);
  const upstreamSuffix =
    upstreamTrails.length > 0 ? `；上游 Trail：${upstreamTrails.map((p) => `\`${p}\``).join("、")}` : "";

  if (focusRecord.kind === "change") {
    const ch = focusRecord.state as ChangeState;
    const targetBranch = resolveChangeTargetBranch(ch, store, workflow);
    const parts = [`阶段：\`${ch.stage}\``];
    if (ch.substage === "agent") parts.push("子状态：`Agent 主理中`");
    if (ch.status !== "active") parts.push(`状态：\`${ch.status}\``);
    if (ch.topic) parts.push(`Topic：\`${ch.topic}\``);
    if (ch.parent) parts.push(`父 Change：\`${ch.parent}\``);
    parts.push(`目标分支：\`${targetBranch}\``);
    parts.push(`PR：${ch.pr ?? "未登记"}`);
    if (ch.submodulePrs && Object.keys(ch.submodulePrs).length > 0) {
      parts.push(`子模块 PR：${Object.keys(ch.submodulePrs).length} 个`);
    }
    return {
      lines: [
        `- 当前聚焦：Change \`${ch.id}\`（${parts.join("，")}）`,
        `- Trail 目录：\`${trailDir}\`（查看此目录了解当前进展${upstreamSuffix}）`,
      ],
      json: {
        kind: "change",
        id: ch.id,
        stage: ch.stage,
        substage: ch.substage ?? null,
        status: ch.status,
        topic: ch.topic ?? null,
        parent: ch.parent ?? null,
        targetBranch,
        trailDir,
        upstreamTrails,
        pr: ch.pr ?? null,
        ...(ch.submodulePrs ? { submodulePrs: ch.submodulePrs } : {}),
      },
    };
  }

  if (focusRecord.kind === "spike") {
    const sp = focusRecord.state as SpikeState;
    const parts = [sp.title];
    if (sp.topic) parts.push(`Topic：\`${sp.topic}\``);
    if (sp.change) parts.push(`关联 Change：\`${sp.change}\``);
    return {
      lines: [
        `- 当前聚焦：Spike \`${sp.id}\`（${parts.join("，")}）`,
        `- Trail 目录：\`${trailDir}\`（查看此目录了解当前进展${upstreamSuffix}）`,
      ],
      json: {
        kind: "spike",
        id: sp.id,
        title: sp.title,
        status: sp.status,
        topic: sp.topic ?? null,
        change: sp.change ?? null,
        trailDir,
        upstreamTrails,
      },
    };
  }

  const tp = focusRecord.state as TopicState;
  const activeChildren = store.activeChanges.filter((c) => c.state.topic === tp.id).length;
  const changePrs = [...store.activeChanges, ...store.archivedChanges].filter(
    (c) => c.state.topic === tp.id && c.state.pr,
  ).length;
  const totalPrs = (tp.prs?.length ?? 0) + changePrs;
  const branchDesc = tp.branch ? `分支：\`${tp.branch}\`` : `分支：无（沿用 \`${workflow.integrationBranch}\`）`;
  return {
    lines: [
      `- 当前聚焦：Topic \`${tp.id}\`（里程碑："${tp.milestone}"，${branchDesc}，活跃 Change：${activeChildren}，PR：${totalPrs}）`,
      `- Trail 目录：\`${trailDir}\`（查看此目录了解当前进展）`,
    ],
    json: {
      kind: "topic",
      id: tp.id,
      title: tp.title,
      milestone: tp.milestone,
      branch: tp.branch ?? null,
      status: tp.status,
      activeChanges: activeChildren,
      totalPrs,
      trailDir,
      upstreamTrails: [],
    },
  };
}

function formatUpdateLine(update: UpdateCheckSummary | null | undefined): string | null {
  if (update?.state !== "update-available" || !update.latestVersion) return null;
  return `- 更新：发现 SpecTrail 新版本 \`${update.latestVersion}\`（当前 \`${update.currentVersion}\`）`;
}

export function renderMissingWorkflowOutput(
  repoInfo: CodeRepoInspection,
  exists: boolean,
  errors: string[],
  actions: string[],
  plugin: PluginStatusSummary | null = null,
  pluginStatusLine?: string,
  update: UpdateCheckSummary | null = null,
): CommandOutput {
  const label = exists ? "校验失败" : "缺失";
  const updateLine = formatUpdateLine(update);
  const lines = [
    "# SpecTrail 状态",
    "",
    `- 分支：\`${repoInfo.branch ?? "(detached)"}\`（${formatCodeStateLabel(repoInfo)}）`,
    `- 配置文件：\`${WORKFLOW_REL_PATH}\`（${label}）`,
    ...(pluginStatusLine ? [`- 插件：${pluginStatusLine}`] : []),
    ...(updateLine ? [updateLine] : []),
    ...actions.map((a) => `- 待办：${a}`),
  ];
  return {
    text: lines.join("\n"),
    json: {
      branch: repoInfo.branch,
      repo: toRepoJson(repoInfo),
      workflow: {
        path: WORKFLOW_REL_PATH,
        valid: false,
        specsPath: null,
        errors,
      },
      doc: null,
      active: null,
      pendingMerge: [],
      autoMerged: [],
      cleanupWorktrees: [],
      plugin,
      update,
      focus: null,
      actions,
    },
  };
}

export function renderMissingDocOutput(
  repoInfo: CodeRepoInspection,
  workflow: WorkflowConfig,
  actions: string[],
  plugin: PluginStatusSummary | null = null,
  pluginStatusLine?: string,
  update: UpdateCheckSummary | null = null,
): CommandOutput {
  const updateLine = formatUpdateLine(update);
  const lines = [
    "# SpecTrail 状态",
    "",
    `- 分支：\`${repoInfo.branch ?? "(detached)"}\`（${formatCodeStateLabel(repoInfo)}）`,
    `- 文档仓：\`${DOCS_REL_DIR}\`（未初始化）`,
    `- 业务仓 Specs：\`${workflow.specsPath}\`（查看此目录了解当前业务仓现状）`,
    ...(workflow.mediaStorage
      ? [
          `- 媒体存储：已开启（\`${workflow.mediaStorage.provider}\`，图片/视频等静态媒体资源优先通过 \`cli media upload\` 上传并引用外链）`,
        ]
      : []),
    ...(pluginStatusLine ? [`- 插件：${pluginStatusLine}`] : []),
    ...(updateLine ? [updateLine] : []),
    ...actions.map((a) => `- 待办：${a}`),
  ];
  return {
    text: lines.join("\n"),
    json: {
      branch: repoInfo.branch,
      repo: toRepoJson(repoInfo),
      workflow: {
        path: WORKFLOW_REL_PATH,
        valid: true,
        specsPath: workflow.specsPath,
        mediaStorage: workflow.mediaStorage ? { provider: workflow.mediaStorage.provider } : null,
        submodules: workflow.submodules ? { enabled: workflow.submodules.enabled } : null,
        errors: [],
      },
      doc: {
        path: DOCS_REL_DIR,
        state: "missing",
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        remoteUpdatedTrailFiles: [],
      },
      active: null,
      pendingMerge: [],
      autoMerged: [],
      cleanupWorktrees: [],
      plugin,
      update,
      focus: null,
      actions,
    },
  };
}

export function renderStatusOutput(input: StatusRenderInput): CommandOutput {
  const {
    repoInfo,
    workflow,
    docSync,
    primaryDocSyncBlocked,
    store,
    pendingMerge,
    autoMerged,
    cleanupWorktrees,
    plugin,
    pluginStatusLine,
    update = null,
    showRecent,
    recentMerged,
    focusRecord,
    actions,
  } = input;
  const lines: string[] = [];

  const primaryDocSyncBlocker = primaryDocSyncBlocked
    ? `主工作区文档仓 \`${DOCS_REL_DIR}\` 无法快进同步。请暂停当前任务，询问用户是否要先处理，并等待答复。`
    : null;
  if (primaryDocSyncBlocker) {
    lines.push(`阻塞：${primaryDocSyncBlocker}`, "");
  }

  if (docSync.remoteUpdatedTrailFiles.length > 0) {
    lines.push("提醒：远端文档仓已快进更新，以下目标 Trail 文件在远端有修改，请先查阅核对：");
    for (const f of docSync.remoteUpdatedTrailFiles) lines.push(`  - ${f}`);
    lines.push("");
  }

  lines.push("# SpecTrail 状态", "");
  lines.push(`- 分支：\`${repoInfo.branch ?? "(detached)"}\`（${formatCodeStateLabel(repoInfo)}）`);
  lines.push(`- 文档仓：\`${DOCS_REL_DIR}\`（${formatDocStateLabel(docSync)}）`);
  lines.push(`- 业务仓 Specs：\`${workflow.specsPath}\`（查看此目录了解当前业务仓现状）`);
  if (workflow.mediaStorage) {
    lines.push(
      `- 媒体存储：已开启（\`${workflow.mediaStorage.provider}\`，图片/视频等静态媒体资源优先通过 \`cli media upload\` 上传并引用外链）`,
    );
  }
  const treeLines = renderActiveTree(store);
  if (treeLines.length === 0) {
    lines.push("- 活跃项：无");
  } else {
    lines.push("- 活跃项：", ...treeLines);
  }

  if (pendingMerge.length > 0) {
    lines.push("- 已归档待合入：");
    for (const item of pendingMerge) {
      const suffix =
        item.prState === "UNKNOWN"
          ? "，状态未知"
          : item.prState === "MISMATCH"
            ? "，分支不匹配"
            : item.prState === "MERGED_WAITING_SUBMODULES"
              ? "，主仓已合入但子模块未全合入"
              : "";
      lines.push(`  - Change \`${item.id}\`（PR：${item.pr || "未登记"}${suffix}）`);
      for (const sub of item.submodulePrs ?? []) {
        const subSuffix = sub.prState === "MISMATCH" ? "，分支不匹配" : `，${sub.prState}`;
        lines.push(`    - 子模块 \`${sub.path}\`：${sub.pr}${subSuffix}`);
      }
    }
  }

  if (autoMerged.length > 0) {
    lines.push(`- 已自动同步合入状态：${autoMerged.map((id) => `\`${id}\``).join("、")}`);
  }
  if (pluginStatusLine) {
    lines.push(`- 插件：${pluginStatusLine}`);
  }
  const updateLine = formatUpdateLine(update);
  if (updateLine) {
    lines.push(updateLine);
  }

  if (showRecent) {
    const archiveChangesDir = `${DOCS_REL_DIR}/archive/changes`;
    if (recentMerged && recentMerged.length > 0) {
      lines.push(`- 近期已合入（最近 ${RECENT_LIMIT} 条）：`);
      for (const item of recentMerged) {
        const tag = item.topic ? `Topic：\`${item.topic}\`` : "独立";
        lines.push(`  - \`${item.dir}\`：${item.title}（${tag}）`);
      }
      lines.push(`  （归档目录：\`${archiveChangesDir}\`，更多历史详情请自查该目录）`);
    } else {
      lines.push(`- 近期已合入：无（归档目录：\`${archiveChangesDir}\`，更多历史详情请自查该目录）`);
    }
  }

  let focusJson: Record<string, unknown> | null = null;
  if (focusRecord) {
    const focusView = buildFocusView(focusRecord, store, workflow);
    lines.push(...focusView.lines);
    if (input.focusShare) {
      lines.push(`- 分享链接：${input.focusShare.webUrl}`);
      focusView.json.share = {
        webUrl: input.focusShare.webUrl,
        agentUrl: input.focusShare.agentUrl,
      };
    }
    focusJson = focusView.json;
  }

  for (const act of actions) {
    lines.push(`- 待办：${act}`);
  }

  const jsonPayload: Record<string, unknown> = {
    branch: repoInfo.branch,
    repo: toRepoJson(repoInfo),
    workflow: {
      path: WORKFLOW_REL_PATH,
      valid: true,
      specsPath: workflow.specsPath,
      mediaStorage: workflow.mediaStorage ? { provider: workflow.mediaStorage.provider } : null,
      submodules: workflow.submodules ? { enabled: workflow.submodules.enabled } : null,
      errors: [],
    },
    doc: {
      path: DOCS_REL_DIR,
      state: docSync.state,
      dirtyFiles: docSync.dirtyFiles,
      ahead: docSync.ahead,
      behind: docSync.behind,
      remoteUpdatedTrailFiles: docSync.remoteUpdatedTrailFiles,
    },
    active: {
      topics: store.activeTopics.map((t) => t.id),
      changes: store.activeChanges.map((c) => ({
        id: c.id,
        stage: c.state.stage,
        substage: c.state.substage ?? null,
        topic: c.state.topic ?? null,
        parent: c.state.parent ?? null,
      })),
      spikes: store.activeSpikes.map((s) => ({
        id: s.id,
        topic: s.state.topic ?? null,
        change: s.state.change ?? null,
      })),
    },
    pendingMerge: pendingMerge.map(({ id, pr, prState, submodulePrs }) => ({
      id,
      pr,
      prState,
      ...(submodulePrs ? { submodulePrs } : {}),
    })),
    autoMerged,
    cleanupWorktrees,
    plugin,
    update,
    ...(showRecent
      ? {
          recentMerged: recentMerged ?? [],
          archiveDir: `${DOCS_REL_DIR}/archive/changes`,
        }
      : {}),
    focus: focusJson,
    actions: primaryDocSyncBlocker ? [primaryDocSyncBlocker, ...actions] : actions,
  };

  return { text: lines.join("\n"), json: jsonPayload };
}
