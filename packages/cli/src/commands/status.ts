import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import {
  DOCS_REL_DIR,
  WORKFLOW_REL_PATH,
  checkForUpdates,
  commitAndPushSingleArchiveMerge,
  detectModifiedManagedSubmodules,
  docPathToScope,
  extractSubmodulePrUrlMap,
  fetchBranch,
  findAnyChange,
  findAnyEntity,
  getAheadBehind,
  getDirtyEntries,
  getGitlinkShaAtRef,
  getLocalRefSha,
  getRemoteBranchSha,
  getRepoRoot,
  inspectCodeRepo,
  isArchivedRecordRelevantToFocus,
  isCommitReachableInSubmodule,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  listWorktrees,
  loadStore,
  readWorkflowConfig,
  reconcilePluginStatus,
  resolveChangeTargetBranch,
  resolvePrimaryWorktreeRoot,
  revCount,
  runGit,
  syncDocRepo,
  syncMulticaChangeMergedReadOnly,
  tryBuildRepoShareLinks,
  type ChangeState,
  type CodeRepoInspection,
  type CodeRepoState,
  type DocScope,
  type LoadedStore,
  type PluginStatusSummary,
  type StoredRecord,
  type SyncDocResult,
  type UpdateCheckSummary,
  type WorkflowConfig,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, parseFlags } from "../args.js";
import { inferBranchEntity, inferBranchScope, type CliRuntime, type CommandOutput } from "../context.js";
import { resolveBundledPluginDir, resolveRepoSkillAsset } from "./plugin.js";
import {
  RECENT_LIMIT,
  renderMissingDocOutput,
  renderMissingWorkflowOutput,
  renderStatusOutput,
  type CleanupWorktreeItem,
  type FocusRecord,
  type PendingMergeItem,
  type RecentMergedItem,
} from "./status-render.js";

const SETUP_GUIDE_PATH = ".agents/skills/spec-trail/references/setup.md";

function buildDocPublishSuggestion(docDir: string, currentBranch: string | null, dirtyFiles: number): string {
  if (dirtyFiles === 0) return "cli doc publish";
  const branchScope = inferBranchScope(currentBranch);
  if (branchScope) return 'cli doc publish -m "..."';
  const dirty = getDirtyEntries(docDir);
  const scopes = [
    ...new Set(dirty.map((d) => docPathToScope(d.path)?.raw).filter((v): v is string => Boolean(v))),
  ];
  return scopes.length > 0
    ? `cli doc publish --scope ${scopes.join(",")} -m "..."`
    : 'cli doc publish --scope <范围> -m "..."';
}

function collectTargetScopes(docDir: string, branch: string | null, explicitId?: string): DocScope[] {
  const targetScopes: DocScope[] = [];
  const branchScope = inferBranchScope(branch);
  if (branchScope) targetScopes.push(branchScope);
  if (explicitId) {
    const preStore = loadStore(docDir);
    const found = findAnyEntity(preStore, explicitId);
    if (found) {
      targetScopes.push({
        kind: found.kind,
        target: found.dirName,
        id: found.id,
        explicitArchive: found.archived,
        raw: `${found.kind}/${found.dirName}`,
      });
    }
  }
  return targetScopes;
}

async function reconcileArchivedPrs(
  repoRoot: string,
  docDir: string,
  workflow: WorkflowConfig,
  store: LoadedStore,
  docSync: SyncDocResult,
  runtime: CliRuntime,
  actions: string[],
): Promise<{ store: LoadedStore; pendingMerge: PendingMergeItem[]; autoMerged: string[] }> {
  const pendingMerge: PendingMergeItem[] = [];
  const autoMerged: string[] = [];
  let docMutated = false;
  // P1-12: Never attempt auto-merge writes when doc repo is offline or diverged.
  const canAutoWriteMerge = docSync.state !== "unknown" && docSync.state !== "diverged";

  for (const rec of store.archivedChanges.filter((c) => c.state.status === "archived")) {
    const prUrl = rec.state.pr;
    if (!prUrl) {
      pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: "", prState: "UNKNOWN" });
      continue;
    }
    const subEntries = Object.entries(rec.state.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b));
    const subStatuses: Array<{
      path: string;
      pr: string;
      prState: string;
      mergeCommit?: string;
      headBranch?: string;
    }> = [];
    let allSubsMerged = true;
    let hasSubMismatch = false;
    let needsGitlinkSync = false;

    try {
      const prRes = await runtime.platform.getPrState(prUrl, { cwd: repoRoot });
      let fetchedChangeBranch = false;

      // Query all registered submodule PRs so status stays accurate for both intermediate and terminal states.
      for (const [subPath, subState] of subEntries) {
        try {
          const subDir = join(repoRoot, subPath);
          const repoCwd = isSubmoduleInitialized(subDir) ? subDir : undefined;
          const subRes = await runtime.platform.getPrState(subState.pr, { cwd: repoRoot, repoCwd });
          const mismatch = Boolean(subRes.headBranch && subRes.headBranch !== rec.state.branch);
          if (mismatch) {
            hasSubMismatch = true;
            allSubsMerged = false;
            subStatuses.push({
              path: subPath,
              pr: subState.pr,
              prState: "MISMATCH",
              mergeCommit: subRes.mergeCommit,
              headBranch: subRes.headBranch,
            });
            actions.push(
              `归档 Change \`${rec.id}\` 子模块 \`${subPath}\` 的 PR（${subState.pr}）源分支为 \`${subRes.headBranch}\`，与 \`${rec.state.branch}\` 不一致，请核对 PR 链接。`,
            );
          } else {
            if (subRes.state !== "MERGED") allSubsMerged = false;
            subStatuses.push({
              path: subPath,
              pr: subState.pr,
              prState: subRes.state,
              mergeCommit: subRes.mergeCommit,
              headBranch: subRes.headBranch,
            });
            if (subRes.state === "CLOSED") {
              actions.push(
                `归档 Change \`${rec.id}\` 子模块 \`${subPath}\` 的 PR（${subState.pr}）已关闭未合入，请重新登记 PR 或处理。`,
              );
            } else if (subRes.state === "MERGED" && prRes.state === "OPEN" && subRes.mergeCommit) {
              if (!fetchedChangeBranch) {
                fetchBranch(repoRoot, rec.state.branch);
                fetchedChangeBranch = true;
              }
              const refToCheck = getLocalRefSha(repoRoot, `refs/remotes/origin/${rec.state.branch}`, true)
                ? `refs/remotes/origin/${rec.state.branch}`
                : getLocalRefSha(repoRoot, `refs/heads/${rec.state.branch}`, true)
                  ? `refs/heads/${rec.state.branch}`
                  : null;
              if (refToCheck) {
                const gl = getGitlinkShaAtRef(repoRoot, refToCheck, subPath, true);
                if (gl && gl !== subRes.mergeCommit) {
                  const subDirLocal = join(repoRoot, subPath);
                  const alreadyContains =
                    isSubmoduleInitialized(subDirLocal) &&
                    isCommitReachableInSubmodule(subDirLocal, subRes.mergeCommit, gl);
                  if (!alreadyContains) {
                    needsGitlinkSync = true;
                  }
                }
              }
            }
          }
        } catch (subErr: unknown) {
          allSubsMerged = false;
          subStatuses.push({ path: subPath, pr: subState.pr, prState: "UNKNOWN" });
          actions.push(
            `无法查询归档 Change \`${rec.id}\` 子模块 \`${subPath}\` 的 PR 状态（${(subErr as Error).message}）。`,
          );
        }
      }

      const subField = subStatuses.length > 0 ? { submodulePrs: subStatuses } : {};

      if (prRes.state === "OPEN") {
        if (needsGitlinkSync) {
          actions.push(
            `归档 Change \`${rec.id}\` 的子模块 PR 已合入但主仓 gitlink 尚未对齐，请在 \`${rec.state.branch}\` 工作区运行 \`cli change sync-submodules --id ${rec.id} --push\` 后再合入主仓 PR。`,
          );
        }
        pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: prUrl, prState: "OPEN", ...subField });
      } else if (prRes.state === "MERGED") {
        // P1-15: Verify PR headBranch matches change.branch when platform provides it.
        if (prRes.headBranch && prRes.headBranch !== rec.state.branch) {
          pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: prUrl, prState: "MISMATCH", ...subField });
          actions.push(
            `归档 Change \`${rec.id}\` 登记的 PR（${prUrl}）源分支为 \`${prRes.headBranch}\`，与 \`${rec.state.branch}\` 不一致，已跳过自动标记 \`merged\`，请核对 PR 链接。`,
          );
          continue;
        }
        if (!allSubsMerged || hasSubMismatch) {
          const unmergedSubs = subStatuses
            .filter((s) => s.prState !== "MERGED")
            .map((s) => `\`${s.path}\`(${s.prState})`);
          pendingMerge.push({
            id: rec.id,
            dirName: rec.dirName,
            pr: prUrl,
            prState: "MERGED_WAITING_SUBMODULES",
            ...subField,
          });
          actions.push(
            `异常：归档 Change \`${rec.id}\` 的主仓 PR 已合入，但子模块 PR 尚未全部合入（${unmergedSubs.join("、")}），已阻止自动标记 \`merged\`，请立即核查。`,
          );
          continue;
        }
        if (!canAutoWriteMerge) {
          pendingMerge.push({
            id: rec.id,
            dirName: rec.dirName,
            pr: prUrl,
            prState: "MERGED_PENDING_SYNC",
            ...subField,
          });
          continue;
        }
        const pushOutcome = await commitAndPushSingleArchiveMerge(
          docDir,
          workflow.documentRepo.branch,
          rec.relJsonPath,
          rec.id,
          prUrl,
          `${rec.id}: mark merged after PR merge`,
          extractSubmodulePrUrlMap(rec.state.submodulePrs),
        );
        if (pushOutcome.outcome === "merged") {
          autoMerged.push(rec.id);
          docMutated = true;
          const multicaMerged = syncMulticaChangeMergedReadOnly(
            { repoRoot, docDir, workflow },
            rec.state,
            rec.relJsonPath,
          );
          actions.push(...multicaMerged.warnings);
        } else if (pushOutcome.outcome === "local_only") {
          docMutated = true;
          if (pushOutcome.warning) actions.push(pushOutcome.warning);
          pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: prUrl, prState: "MERGED_LOCAL", ...subField });
        } else if (pushOutcome.outcome !== "skipped_changed") {
          if (pushOutcome.warning) actions.push(pushOutcome.warning);
          pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: prUrl, prState: "MERGED_UNSYNCED", ...subField });
        }
      } else if (prRes.state === "CLOSED") {
        actions.push(
          `归档 Change \`${rec.id}\` 的 PR（${prUrl}）已关闭未合入，请重新登记 PR（\`cli change register-pr\`）、解归档（\`cli change stage\`）或取消（\`cli change cancel\`）。`,
        );
      }
    } catch (err: unknown) {
      pendingMerge.push({ id: rec.id, dirName: rec.dirName, pr: prUrl, prState: "UNKNOWN" });
      actions.push(`无法查询归档 Change \`${rec.id}\` 的 PR 状态（${(err as Error).message}）。`);
    }
  }

  let nextStore = store;
  // P1-12: Refresh local docSync counters and store after any auto-merge commit so reported state stays accurate.
  if (docMutated) {
    nextStore = loadStore(docDir);
    const refreshedDirty = getDirtyEntries(docDir).length;
    const remoteRef = `refs/remotes/origin/${workflow.documentRepo.branch}`;
    const { ahead, behind } = getAheadBehind(docDir, "HEAD", remoteRef);
    docSync.dirtyFiles = refreshedDirty;
    docSync.ahead = ahead;
    docSync.behind = behind;
    docSync.state =
      behind > 0
        ? "diverged"
        : refreshedDirty > 0 && ahead > 0
          ? "dirty+unpushed"
          : refreshedDirty > 0
            ? "dirty"
            : ahead > 0
              ? "unpushed"
              : "synced";
  }

  return { store: nextStore, pendingMerge, autoMerged };
}

async function inspectActiveTopics(
  repoRoot: string,
  store: LoadedStore,
  workflow: WorkflowConfig,
  runtime: CliRuntime,
  actions: string[],
): Promise<void> {
  // Active dedicated-branch Topic health checks (P1-12).
  for (const topic of store.activeTopics) {
    if (!topic.state.branch) continue;
    try {
      const topicRemoteSha = getRemoteBranchSha(repoRoot, topic.state.branch);
      if (!topicRemoteSha) {
        actions.push(
          `活跃 Topic \`${topic.id}\` 的远端分支 \`${topic.state.branch}\` 缺失，请先从最新 \`${workflow.integrationBranch}\` 恢复后再继续开发。`,
        );
        continue;
      }
      if (topic.state.prs && topic.state.prs.length > 0) {
        let hasMergedBatchPr = false;
        for (const prUrl of topic.state.prs) {
          try {
            const st = await runtime.platform.getPrState(prUrl, { cwd: repoRoot });
            if (st.state === "MERGED") {
              hasMergedBatchPr = true;
              break;
            }
          } catch {
            // degrade silently
          }
        }
        if (hasMergedBatchPr) {
          runGit(repoRoot, ["fetch", "origin", topic.state.branch, workflow.integrationBranch], {
            allowNonZero: true,
            timeoutMs: 15_000,
          });
          const { behind } = getAheadBehind(
            repoRoot,
            `origin/${topic.state.branch}`,
            `origin/${workflow.integrationBranch}`,
          );
          if (behind > 0) {
            actions.push(
              `Topic \`${topic.id}\` 已有已合入批次 PR 且 \`${topic.state.branch}\` 落后 \`${workflow.integrationBranch}\` ${behind} 个提交，开启下一批开发前建议先回同步 \`${workflow.integrationBranch}\`。`,
            );
          }
        }
      }
    } catch {
      // offline degradation
    }
  }
}

function resolveFocusRecord(store: LoadedStore, explicitId: string | undefined, branch: string | null): FocusRecord | undefined {
  if (explicitId) return findAnyEntity(store, explicitId);
  const branchEnt = inferBranchEntity(branch);
  if (!branchEnt) return undefined;
  if (branchEnt.kind === "change") return findAnyChange(store, branchEnt.id);
  if (branchEnt.kind === "topic") return store.activeTopics.find((t) => t.id === branchEnt.id);
  return store.activeSpikes.find((s) => s.id === branchEnt.id);
}

function collectRecentMerged(store: LoadedStore, focusRecord: FocusRecord | undefined): RecentMergedItem[] {
  // P1-13: Record-level parent-chain filtering (excludes focused record itself & avoids bare-ID cross-parent leakage).
  const focusChange = focusRecord?.kind === "change" ? (focusRecord as StoredRecord<ChangeState>) : null;
  return store.archivedChanges
    .filter((c) => c.state.status === "merged")
    .filter((c) => {
      if (focusChange && c.dirName === focusChange.dirName) return false;
      if (!c.state.parent) return true;
      if (!focusChange) return false;
      return isArchivedRecordRelevantToFocus(c, focusChange, store);
    })
    .sort((a, b) => b.dirName.localeCompare(a.dirName))
    .slice(0, RECENT_LIMIT)
    .map((c) => ({
      dir: c.dirName,
      id: c.id,
      title: c.state.title,
      topic: c.state.topic ?? null,
    }));
}

function collectCleanupWorktrees(
  repoRoot: string,
  store: LoadedStore,
  pendingMerge: PendingMergeItem[],
): CleanupWorktreeItem[] {
  const erroredEntities = new Set<string>();
  for (const errItem of store.errors) {
    const sc = docPathToScope(errItem.path);
    if (sc && (sc.kind === "change" || sc.kind === "spike")) {
      erroredEntities.add(`${sc.kind}/${sc.id}`);
    }
  }
  const pendingMergeIds = new Set(pendingMerge.map((item) => item.id));
  const items: CleanupWorktreeItem[] = [];

  // Skip entries[0] (the primary worktree cannot be removed via `git worktree remove`).
  for (const wt of listWorktrees(repoRoot).slice(1)) {
    if (!wt.branch) continue;
    const ent = inferBranchEntity(wt.branch);
    if (!ent || (ent.kind !== "change" && ent.kind !== "spike")) continue;
    if (erroredEntities.has(`${ent.kind}/${ent.id}`)) continue;

    const plural = ent.kind === "change" ? "changes" : "spikes";
    if (existsSync(join(store.docDir, plural, ent.id))) continue;

    const relPath = relative(repoRoot, wt.path).split("\\").join("/") || ".";
    const current = relPath === ".";

    if (ent.kind === "change") {
      if (pendingMergeIds.has(ent.id)) continue;
      if (store.activeChanges.some((c) => c.id === ent.id)) continue;
      if (store.archivedChanges.some((c) => c.id === ent.id && c.state.status === "archived")) continue;

      const latest = store.archivedChanges
        .filter(
          (c) =>
            c.id === ent.id &&
            c.state.branch === wt.branch &&
            (c.state.status === "merged" || c.state.status === "cancelled"),
        )
        .sort((a, b) => b.dirName.localeCompare(a.dirName))[0];
      if (!latest) continue;

      const subBranches =
        latest.state.submodulePrs && Object.keys(latest.state.submodulePrs).length > 0
          ? Object.keys(latest.state.submodulePrs).sort((a, b) => a.localeCompare(b))
          : undefined;
      items.push({
        kind: "change",
        id: ent.id,
        status: latest.state.status as "merged" | "cancelled",
        branch: wt.branch,
        worktree: relPath,
        current,
        ...(subBranches ? { submoduleBranches: subBranches } : {}),
      });
    } else {
      if (store.activeSpikes.some((s) => s.id === ent.id)) continue;
      const latest = store.archivedSpikes
        .filter(
          (s) =>
            s.id === ent.id &&
            s.state.branch === wt.branch &&
            (s.state.status === "settled" || s.state.status === "dropped"),
        )
        .sort((a, b) => b.dirName.localeCompare(a.dirName))[0];
      if (!latest) continue;

      items.push({
        kind: "spike",
        id: ent.id,
        status: latest.state.status as "settled" | "dropped",
        branch: wt.branch,
        worktree: relPath,
        current,
      });
    }
  }

  return items.sort((a, b) => (a.current === b.current ? a.branch.localeCompare(b.branch) : a.current ? -1 : 1));
}

function appendCleanupWorktreeTodos(actions: string[], cleanupWorktrees: CleanupWorktreeItem[]): void {
  for (const item of cleanupWorktrees) {
    const kindLabel = item.kind === "change" ? "Change" : "Spike";
    const statusLabel = item.status === "merged" ? "已合入" : item.status === "cancelled" ? "已取消" : "已归档";
    const subHint =
      item.submoduleBranches && item.submoduleBranches.length > 0
        ? `；并检查清理子模块分支（${item.submoduleBranches.map((p) => `\`${p}\``).join("、")} 的 \`${item.branch}\`）`
        : "";
    if (item.current) {
      actions.push(
        `${kindLabel} \`${item.id}\` ${statusLabel}，当前工作区与分支 \`${item.branch}\` 待清理（请经用户确认后，先解绑/切回主工作区再清理${subHint}）。`,
      );
    } else {
      actions.push(
        `${kindLabel} \`${item.id}\` ${statusLabel}，待清理本地 worktree \`${item.worktree}\` 与分支 \`${item.branch}\`（请经用户确认后清理${subHint}）。`,
      );
    }
  }
}

function appendCodeRepoTodos(
  actions: string[],
  repoInfo: { branch: string | null; state: CodeRepoState; dirtyFiles: number; ahead: number; behind: number },
  hasDocPending = false,
): void {
  const b = repoInfo.branch ?? "当前";
  const prefix = hasDocPending ? "再" : "";
  switch (repoInfo.state) {
    case "dirty":
    case "dirty+unpushed":
      actions.push(`${prefix}提交并推送 \`${b}\` 分支代码改动到远端（\`git push\`）。`);
      break;
    case "unpushed":
      actions.push(`${prefix}推送 \`${b}\` 分支上 ${repoInfo.ahead} 个未推代码提交到远端（\`git push\`）。`);
      break;
    case "no-upstream":
      actions.push(`${prefix}提交并推送 \`${b}\` 分支到远端（\`git push -u origin ${b}\`）。`);
      break;
    case "behind":
      actions.push(`代码仓 \`${b}\` 分支落后远端 ${repoInfo.behind} 个提交，请核对后同步（不做自动 rebase）。`);
      break;
    case "diverged":
      actions.push(
        `代码仓 \`${b}\` 分支与远端分叉（领先 ${repoInfo.ahead} / 落后 ${repoInfo.behind}），请手动同步后再推送。`,
      );
      break;
    case "upstream-gone":
      actions.push(
        `代码仓 \`${b}\` 远端跟踪分支已删除，请先核对 PR 合入与归档状态，切勿盲目重推。`,
      );
      break;
    case "unknown":
      actions.push(`代码仓 \`${b}\` 远端状态检查失败（离线或网络异常），请检查网络连接。`);
      break;
    case "synced":
      break;
  }
}

function appendSyncAndWorkflowTodos(
  repoRoot: string,
  docDir: string,
  repoInfo: CodeRepoInspection,
  docSync: SyncDocResult,
  focusRecord: FocusRecord | undefined,
  store: LoadedStore,
  workflow: WorkflowConfig,
  actions: string[],
): void {
  if (docSync.offlineError) {
    actions.push(`远端文档仓同步失败（${docSync.offlineError}），当前展示本地缓存状态。`);
  }
  const primaryDocSyncBlocked = docSync.state === "diverged" && repoRoot === resolvePrimaryWorktreeRoot(repoRoot);
  if (primaryDocSyncBlocked) {
    actions.unshift(
      `主工作区文档仓 \`${DOCS_REL_DIR}\` 无法快进同步。必须暂停当前任务，先询问用户是否要处理文档仓同步，并等待答复。`,
    );
  } else if (docSync.state === "diverged") {
    if (docSync.dirtyFiles === 0 && docSync.ahead > 0) {
      actions.push(
        `文档仓本地领先 ${docSync.ahead} / 远端领先 ${docSync.behind}，可运行 \`cli doc publish\` 自动变基推送或手动在 \`${DOCS_REL_DIR}\` 处理。`,
      );
    } else {
      actions.push(`文档仓 \`${DOCS_REL_DIR}\` 无法快进同步，请先在 \`${DOCS_REL_DIR}\` 处理同步与冲突。`);
    }
  }
  if (docSync.remoteUpdatedTrailFiles.length > 0) {
    actions.push(`远端修改了当前目标 Trail 文件，请先查阅核对：${docSync.remoteUpdatedTrailFiles.join("、")}。`);
  }

  // List doc publishing before code pushes when doc sync allows it.
  if (!primaryDocSyncBlocked && (docSync.dirtyFiles > 0 || (docSync.ahead > 0 && docSync.state !== "diverged"))) {
    const pubCmd = buildDocPublishSuggestion(docDir, repoInfo.branch, docSync.dirtyFiles);
    if (docSync.dirtyFiles > 0) {
      actions.push(`先发布文档仓改动到远端（\`${pubCmd}\`）。`);
    } else {
      actions.push(`先推送文档仓 ${docSync.ahead} 个未推提交到远端（\`${pubCmd}\`）。`);
    }
  }

  appendCodeRepoTodos(actions, repoInfo, docSync.dirtyFiles > 0 || docSync.ahead > 0);

  // P2-2: Refresh target branch before counting comparable commits for Draft PR reminder.
  if (focusRecord?.kind === "change") {
    const ch = focusRecord.state as ChangeState;
    if (ch.status === "active" && ch.stage === "execute" && repoInfo.branch === ch.branch) {
      const targetBranch = resolveChangeTargetBranch(ch, store, workflow);
      fetchBranch(repoRoot, targetBranch);
      const targetRef =
        runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `origin/${targetBranch}^{commit}`], {
          allowNonZero: true,
        }).status === 0
          ? `origin/${targetBranch}`
          : targetBranch;
      if (!ch.pr) {
        const comparableCommits = revCount(repoRoot, `${targetRef}..HEAD`);
        if (comparableCommits > 0) {
          actions.push("创建 Draft PR 后登记链接（`cli change register-pr --url <url>`）。");
        }
      }
      if (isSubmoduleWorkflowEnabled(workflow)) {
        const modifiedSubs = detectModifiedManagedSubmodules(repoRoot, targetRef, "HEAD", workflow, { offline: true });
        for (const mod of modifiedSubs) {
          if (!ch.submodulePrs?.[mod.entry.path]?.pr) {
            const baseHint =
              targetBranch !== workflow.integrationBranch
                ? `（若子仓远端尚无 \`${targetBranch}\` 分支，先运行 \`cli change handoff --ensure-submodule-base ${mod.entry.path}\`）`
                : "";
            actions.push(
              `改动了受管子模块 \`${mod.entry.path}\`，请开 Draft PR 并登记（\`cli change register-pr --submodule ${mod.entry.path} --url <url>\`）${baseHint}。`,
            );
          }
        }
      }
    }
  }
}

async function runLocalPluginCheck(
  repoRoot: string,
  actions: string[],
  skipPluginCheck: boolean,
): Promise<{ summary: PluginStatusSummary | null; statusLine?: string }> {
  if (skipPluginCheck) {
    return { summary: null };
  }
  const bundleDir = resolveBundledPluginDir(repoRoot);
  const res = await reconcilePluginStatus({ bundleDir });
  actions.push(...res.actions);
  return { summary: res.summary, statusLine: res.statusLine };
}

export async function runStatus(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    recent: { type: "boolean" },
    "skip-plugin-check": { type: "boolean" },
    "skip-update-check": { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 1);

  const explicitId = parsed.positionals[0];
  const showRecent = getBoolFlag(parsed, "recent");
  const skipPluginCheck = getBoolFlag(parsed, "skip-plugin-check");
  const skipUpdateCheck = getBoolFlag(parsed, "skip-update-check") || skipPluginCheck;

  const repoRoot = getRepoRoot(runtime.cwd);
  // Start throttled update check concurrently with doc sync and PR state checks.
  const updateCheckPromise: Promise<UpdateCheckSummary | null> = skipUpdateCheck
    ? Promise.resolve(null)
    : checkForUpdates({ versionFilePath: resolveRepoSkillAsset(repoRoot, "version.json") });
  const repoInfo = inspectCodeRepo(repoRoot, true);
  const wfResult = readWorkflowConfig(repoRoot);
  const actions: string[] = [];

  if (!wfResult.exists || !wfResult.config) {
    actions.push(
      wfResult.exists
        ? `修复 \`${WORKFLOW_REL_PATH}\` 校验错误：${wfResult.errors.join("；")}。`
        : `创建 \`${WORKFLOW_REL_PATH}\`（参考 \`${SETUP_GUIDE_PATH}\`）。`,
    );
    const pluginRes = await runLocalPluginCheck(repoRoot, actions, skipPluginCheck);
    const update = await updateCheckPromise;
    return renderMissingWorkflowOutput(
      repoInfo,
      wfResult.exists,
      wfResult.errors,
      actions,
      pluginRes.summary,
      pluginRes.statusLine,
      update,
    );
  }

  const workflow = wfResult.config;
  const docDir = join(repoRoot, DOCS_REL_DIR);
  if (!existsSync(join(docDir, ".git"))) {
    actions.push("运行 `cli init` 初始化 `.spectrail/docs`。");
    appendCodeRepoTodos(actions, repoInfo);
    const pluginRes = await runLocalPluginCheck(repoRoot, actions, skipPluginCheck);
    const update = await updateCheckPromise;
    return renderMissingDocOutput(repoInfo, workflow, actions, pluginRes.summary, pluginRes.statusLine, update);
  }

  const targetScopes = collectTargetScopes(docDir, repoInfo.branch, explicitId);
  const docSync = await syncDocRepo({
    docDir,
    docBranch: workflow.documentRepo.branch,
    docRepository: workflow.documentRepo.repository,
    targetScopes,
    readOnly: true,
  });

  const initialStore = loadStore(docDir);
  // P0-12: Surface corrupted / status-mismatched JSON files clearly in `actions`.
  for (const errItem of initialStore.errors) {
    actions.push(`文档仓状态文件异常 \`${DOCS_REL_DIR}/${errItem.path}\`：${errItem.errors.join("；")}，请先修复。`);
  }

  const { store, pendingMerge, autoMerged } = await reconcileArchivedPrs(
    repoRoot,
    docDir,
    workflow,
    initialStore,
    docSync,
    runtime,
    actions,
  );
  await inspectActiveTopics(repoRoot, store, workflow, runtime, actions);

  const focusRecord = resolveFocusRecord(store, explicitId, repoInfo.branch);
  const focusShare = focusRecord
    ? tryBuildRepoShareLinks(repoRoot, workflow, {
        kind: focusRecord.kind,
        trail: focusRecord.archived ? focusRecord.dirName : focusRecord.id,
      })
    : null;
  appendSyncAndWorkflowTodos(repoRoot, docDir, repoInfo, docSync, focusRecord, store, workflow, actions);
  const cleanupWorktrees = collectCleanupWorktrees(repoRoot, store, pendingMerge);
  appendCleanupWorktreeTodos(actions, cleanupWorktrees);
  const pluginRes = await runLocalPluginCheck(repoRoot, actions, skipPluginCheck);
  const update = await updateCheckPromise;
  const recentMerged = showRecent ? collectRecentMerged(store, focusRecord) : undefined;

  return renderStatusOutput({
    repoInfo,
    workflow,
    docSync,
    store,
    pendingMerge,
    autoMerged,
    cleanupWorktrees,
    plugin: pluginRes.summary,
    pluginStatusLine: pluginRes.statusLine,
    update,
    showRecent,
    recentMerged,
    focusRecord,
    focusShare,
    actions,
  });
}
