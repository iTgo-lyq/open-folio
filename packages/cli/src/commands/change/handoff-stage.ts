import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  DEFAULT_MAX_TRAIL_SIZE_MB,
  DOCS_REL_DIR,
  PROTOTYPES_FILENAME,
  SpecTrailError,
  assertActiveIdAvailable,
  assertDirectChildrenClosed,
  assertNoRelatedDirtyScopes,
  assertStoreHealthy,
  checkTrailSizeLimit,
  doesPrUrlMatchRepo,
  ensureSubmoduleRemoteTargetBranch,
  fetchBranch,
  findActiveChange,
  findArchivedChanges,
  findBlockingDirtyEntry,
  findWorktreeForBranch,
  formatByteSize,
  getCurrentBranch,
  getDirtyEntries,
  getGitlinkShaAtRef,
  getLocalRefSha,
  getManagedSubmodules,
  hasNonJsonTrailTrace,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  isValidHttpUrl,
  loadStore,
  localBranchExists,
  moveAndPublishTrail,
  normalizeSubmodulePath,
  planPrototypeIdRewrite,
  pruneEmptyKeys,
  publishDocScopes,
  readOriginUrl,
  resolveChangeTargetBranch,
  resolvePrimarySubmoduleGitDir,
  resolvePrimaryWorktreeRoot,
  resolveSubmoduleTargetBranch,
  runGit,
  sortRecordByKey,
  validatePrototypesFiles,
  writeJsonClean,
  type ChangeStage,
  type ChangeState,
  type ChangeSubstage,
  type DocScope,
  type ExtraFileRewrite,
  type LoadedStore,
  type StoredRecord,
  type SubmodulePrState,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import {
  assertDocScopesCleanAndPushed,
  cloneOrSyncDocRepo,
  getWorktreePath,
  installSubmoduleGitHooks,
  makeActiveScope,
  withSyncedWorkspace,
  type CliRuntime,
  type CommandOutput,
  type SyncedWorkspaceContext,
} from "../../context.js";
import {
  appendMulticaWarnings,
  buildMulticaStageFastBeforeCommit,
  buildMulticaTargetsBeforeCommit,
  reloadJsonIfExists,
} from "../../multica-hook.js";
import {
  assertCodeWorkspaceReady,
  assertModifiedSubmodulesReady,
  isGitlinkAlignedWithMergedCommit,
} from "./workspace-guard.js";
import { resolveChangeId } from "./shared.js";

function fastForwardEmptyBranchToTarget(
  worktreeAbsPath: string,
  branchName: string,
  targetBranch: string,
  remoteTargetSha: string | null,
): boolean {
  if (!remoteTargetSha || getDirtyEntries(worktreeAbsPath).length > 0) return false;
  const headSha = getLocalRefSha(worktreeAbsPath, "HEAD");
  if (!headSha || headSha === remoteTargetSha) return false;

  const isAncestor =
    runGit(worktreeAbsPath, ["merge-base", "--is-ancestor", headSha, remoteTargetSha], { allowNonZero: true })
      .status === 0;
  if (!isAncestor) return false;

  const ffRes = runGit(worktreeAbsPath, ["merge", "--ff-only", remoteTargetSha], { allowNonZero: true });
  if (ffRes.status !== 0) return false;

  const pushRes = runGit(worktreeAbsPath, ["push", "--no-verify", "origin", `HEAD:refs/heads/${branchName}`], {
    allowNonZero: true,
  });
  if (pushRes.status !== 0) {
    throw new SpecTrailError({
      code: "GIT_ERROR",
      message: `空分支快进对齐 \`${targetBranch}\` 后推送远端 \`origin/${branchName}\` 失败：${pushRes.stderr.trim()}`,
    });
  }
  return true;
}

function handoffManagedSubmodules(
  ctx: SyncedWorkspaceContext,
  worktreeAbsPath: string,
  changeBranch: string,
  fastForwardedFromSha: string | null,
): { initialized: string[]; branchesCreated: string[]; hooksInstalled: string[]; notes: string[] } {
  const initialized: string[] = [];
  const branchesCreated: string[] = [];
  const hooksInstalled: string[] = [];
  const notes: string[] = [];
  if (!isSubmoduleWorkflowEnabled(ctx.workflow)) {
    return { initialized, branchesCreated, hooksInstalled, notes };
  }

  const primaryRoot = resolvePrimaryWorktreeRoot(ctx.repoRoot);
  const managed = getManagedSubmodules(worktreeAbsPath, ctx.workflow);

  for (const sub of managed) {
    const subDir = join(worktreeAbsPath, sub.path);
    const wasInitialized = isSubmoduleInitialized(subDir);
    if (!wasInitialized) {
      const refDir = resolvePrimarySubmoduleGitDir(primaryRoot, sub);
      if (refDir) {
        runGit(worktreeAbsPath, ["submodule", "update", "--init", "--reference", refDir, "--", sub.path]);
      } else {
        runGit(worktreeAbsPath, ["submodule", "update", "--init", "--", sub.path]);
        notes.push(`子模块 \`${sub.path}\` 在主工作区尚未初始化，本次执行了首次克隆。`);
      }
      initialized.push(sub.path);
    }

    if (!isSubmoduleInitialized(subDir)) continue;

    // Align untouched clean submodule when the superproject empty branch fast-forwarded.
    if (fastForwardedFromSha && !findBlockingDirtyEntry(subDir)) {
      const oldGitlink = getGitlinkShaAtRef(worktreeAbsPath, fastForwardedFromSha, sub.path, true);
      const newGitlink = getGitlinkShaAtRef(worktreeAbsPath, "HEAD", sub.path, true);
      const subHead = getLocalRefSha(subDir, "HEAD", true);
      if (oldGitlink && newGitlink && oldGitlink !== newGitlink && subHead === oldGitlink) {
        const updateRes = runGit(worktreeAbsPath, ["submodule", "update", "--", sub.path], { allowNonZero: true });
        if (updateRes.status !== 0) {
          notes.push(`子模块 \`${sub.path}\` 快进对齐新 gitlink（${newGitlink.slice(0, 8)}）失败，请手动核对。`);
        }
      }
    }

    // Create/switch local `change/<id>` branch (never pre-push to remote) when detached or untouched.
    const currentSubBranch = getCurrentBranch(subDir);
    if (!findBlockingDirtyEntry(subDir)) {
      const expectedGitlink = getGitlinkShaAtRef(worktreeAbsPath, "HEAD", sub.path, true);
      const subHead = getLocalRefSha(subDir, "HEAD", true);
      if (currentSubBranch === null && expectedGitlink && subHead === expectedGitlink) {
        if (localBranchExists(subDir, changeBranch)) {
          const localSha = getLocalRefSha(subDir, changeBranch, true);
          if (localSha === expectedGitlink) {
            const coRes = runGit(subDir, ["checkout", changeBranch], { allowNonZero: true });
            if (coRes.status === 0) branchesCreated.push(sub.path);
            else notes.push(`子模块 \`${sub.path}\` 切换本地分支 \`${changeBranch}\` 失败：${coRes.stderr.trim() || "未知错误"}`);
          } else {
            notes.push(`子模块 \`${sub.path}\` 原本地分支 \`${changeBranch}\` 指向旧基线（${localSha?.slice(0, 8) ?? "未知"}），未自动切换以免覆写，请核对。`);
          }
        } else {
          const cbRes = runGit(subDir, ["checkout", "-b", changeBranch], { allowNonZero: true });
          if (cbRes.status === 0) branchesCreated.push(sub.path);
          else notes.push(`子模块 \`${sub.path}\` 创建本地分支 \`${changeBranch}\` 失败：${cbRes.stderr.trim() || "未知错误"}`);
        }
      } else if (
        currentSubBranch === changeBranch &&
        expectedGitlink &&
        subHead &&
        subHead !== expectedGitlink &&
        fastForwardedFromSha
      ) {
        const oldGitlink = getGitlinkShaAtRef(worktreeAbsPath, fastForwardedFromSha, sub.path, true);
        if (oldGitlink && subHead === oldGitlink) {
          const rsRes = runGit(subDir, ["reset", "--hard", expectedGitlink], { allowNonZero: true });
          if (rsRes.status !== 0) {
            notes.push(`子模块 \`${sub.path}\` 对齐新 gitlink（${expectedGitlink.slice(0, 8)}）失败：${rsRes.stderr.trim() || "未知错误"}`);
          }
        }
      }
    }

    const hookRes = installSubmoduleGitHooks(subDir);
    if (hookRes.installed) hooksInstalled.push(sub.path);
  }

  return { initialized, branchesCreated, hooksInstalled, notes };
}

export async function changeHandoff(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    "ensure-submodule-base": { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const explicitId = getStringFlag(parsed, "id");
  const ensureSubmoduleBaseRaw = getStringFlag(parsed, "ensure-submodule-base");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);

    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveChange(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${id}\`。` });
    }

    if (ensureSubmoduleBaseRaw !== undefined) {
      if (!isSubmoduleWorkflowEnabled(ctx.workflow)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: "当前仓库未启用子模块协同（`.spectrail/workflow.json` 中 `submodules.enabled` 不为 `true`）。",
        });
      }
      const subPath = normalizeSubmodulePath(ensureSubmoduleBaseRaw);
      const managed = getManagedSubmodules(ctx.repoRoot, ctx.workflow);
      if (!managed.some((s) => s.path === subPath)) {
        throw new SpecTrailError({
          code: "NOT_FOUND",
          message: `未找到受管子模块 \`${subPath}\`（检查 \`.gitmodules\` 与 \`submodules.ignore\`）。`,
        });
      }
      const targetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);
      const subDir = join(ctx.repoRoot, subPath);
      const res = ensureSubmoduleRemoteTargetBranch(ctx.repoRoot, subDir, subPath, targetBranch);
      return {
        text: res.created
          ? `已在子模块 \`${subPath}\` 远端创建基线分支 \`origin/${targetBranch}\`（${res.baseSha.slice(0, 8)}）`
          : `子模块 \`${subPath}\` 远端已存在基线分支 \`origin/${targetBranch}\`（${res.baseSha.slice(0, 8)}）`,
        json: { id, submodule: subPath, targetBranch, created: res.created, baseSha: res.baseSha },
      };
    }

    assertDocScopesCleanAndPushed({
      docDir: ctx.docDir,
      docBranch: ctx.workflow.documentRepo.branch,
      currentBranch: ctx.branch,
      actionLabel: "移交工作区（handoff）",
      targetScopes: [makeActiveScope("change", id)],
      store,
      blockAnyUnpushedCommits: false,
      docRepository: ctx.workflow.documentRepo.repository,
    });

    const branchName = rec.state.branch;
    const targetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);

    const fetchBranchRes = fetchBranch(ctx.repoRoot, branchName);
    const fetchTargetRes = fetchBranch(ctx.repoRoot, targetBranch);

    const remoteBranchSha = fetchBranchRes.status === 0 ? getLocalRefSha(ctx.repoRoot, `origin/${branchName}`) : null;
    const remoteTargetSha = fetchTargetRes.status === 0 ? getLocalRefSha(ctx.repoRoot, `origin/${targetBranch}`) : null;

    if (fetchBranchRes.status !== 0 && !localBranchExists(ctx.repoRoot, branchName)) {
      throw new SpecTrailError({
        code: "NOT_FOUND",
        message: `远端与本地均未找到分支 \`${branchName}\`，请检查该 Change 分支状态。`,
      });
    }

    const existingWt = findWorktreeForBranch(ctx.repoRoot, branchName);
    const wt = getWorktreePath(ctx.repoRoot, "change", id);
    let created = false;
    let actualAbsPath = wt.absPath;
    let actualRelPath = wt.relPath;

    if (existingWt) {
      actualAbsPath = existingWt;
      actualRelPath = relative(ctx.repoRoot, existingWt).split("\\").join("/") || ".";
    } else {
      if (existsSync(wt.absPath)) {
        throw new SpecTrailError({
          code: "ALREADY_EXISTS",
          message: `工作区目录 \`${wt.relPath}\` 已存在但未绑定分支 \`${branchName}\`，请先核实处理。`,
        });
      }
      mkdirSync(dirname(wt.absPath), { recursive: true });
      if (localBranchExists(ctx.repoRoot, branchName)) {
        runGit(ctx.repoRoot, ["worktree", "add", wt.absPath, branchName]);
      } else if (remoteBranchSha) {
        runGit(ctx.repoRoot, ["worktree", "add", "-b", branchName, wt.absPath, `origin/${branchName}`]);
      } else {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `无法检出分支 \`${branchName}\`。` });
      }
      if (remoteBranchSha) {
        runGit(actualAbsPath, ["branch", `--set-upstream-to=origin/${branchName}`, branchName], { allowNonZero: true });
      }
      created = true;
    }

    // P1-4: Initialize `.spectrail/docs` in target worktree FIRST, then align empty branch and verify push!
    cloneOrSyncDocRepo(actualAbsPath, ctx.workflow);

    const headBeforeFf = getLocalRefSha(actualAbsPath, "HEAD");
    const fastForwardedToTarget = fastForwardEmptyBranchToTarget(
      actualAbsPath,
      branchName,
      targetBranch,
      remoteTargetSha,
    );

    const subRes = handoffManagedSubmodules(
      ctx,
      actualAbsPath,
      branchName,
      fastForwardedToTarget ? headBeforeFf : null,
    );

    const wtDocRel = actualRelPath === "." ? DOCS_REL_DIR : `${actualRelPath}/${DOCS_REL_DIR}`;
    const lines = [
      `已移交 Change \`${id}\``,
      `- 分支：\`${branchName}\`（目标分支：\`${targetBranch}\`${fastForwardedToTarget ? "，已快进对齐最新目标基线" : ""}）`,
      `- 工作区：\`${actualRelPath}\`（${created ? "新建" : "复用"}）`,
      `- 文档仓：\`${wtDocRel}\``,
    ];
    if (subRes.initialized.length > 0) {
      lines.push(`- 已初始化受管子模块：${subRes.initialized.map((p) => `\`${p}\``).join("、")}`);
    }
    if (subRes.branchesCreated.length > 0) {
      lines.push(`- 已建子模块本地分支 \`${branchName}\`：${subRes.branchesCreated.map((p) => `\`${p}\``).join("、")}`);
    }
    if (subRes.hooksInstalled.length > 0) {
      lines.push(`- 已安装子模块 \`pre-push\` 护栏：${subRes.hooksInstalled.map((p) => `\`${p}\``).join("、")}`);
    }
    for (const note of subRes.notes) lines.push(`- 提示：${note}`);
    return {
      text: lines.join("\n"),
      json: {
        id,
        branch: branchName,
        targetBranch,
        worktree: actualRelPath,
        docDir: wtDocRel,
        created,
        fastForwardedToTarget,
        ...(isSubmoduleWorkflowEnabled(ctx.workflow) ? { submodules: subRes } : {}),
      },
    };
  });
}

async function unarchiveChange(
  ctx: SyncedWorkspaceContext,
  store: LoadedStore,
  runtime: CliRuntime,
  id: string,
  toStage: ChangeStage,
  nextSubstage: ChangeSubstage | undefined,
): Promise<CommandOutput> {
  const archivedPending = store.archivedChanges.filter((c) => c.id === id && c.state.status === "archived");
  if (archivedPending.length === 0) {
    const mergedOrCancelled = findArchivedChanges(store, id);
    if (mergedOrCancelled.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 当前状态为 \`${mergedOrCancelled[0]!.state.status}\`，仅 \`status: "archived"\`（待合入）的归档 Change 允许解归档回流。`,
      });
    }
    throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到 Change \`${id}\`。` });
  }
  if (archivedPending.length > 1) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `存在多条状态为 \`archived\` 的同名 Change（${archivedPending.map((c) => c.dirName).join("、")}），无法自动解归档。`,
    });
  }
  if (toStage === "accept") {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "解归档回流仅允许回到 `execute` 或 `discuss`。",
    });
  }

  assertActiveIdAvailable(store, id);
  const rec = archivedPending[0]!;
  const prUrl = rec.state.pr;
  if (!prUrl) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `归档 Change \`${id}\` 缺少已登记 PR，无法核验合入状态。`,
    });
  }

  const unarchiveScope = makeActiveScope("change", id);
  const toRelDir = `changes/${id}`;
  const commitMessage = `${id}: unarchive back to ${toStage}`;

  // Pre-validate prototypes.json legality, dirty state, target files, and Trail size BEFORE mutating PR!
  const protoPlan = planPrototypeIdRewrite(ctx.docDir, "change", rec.dirName, id);
  const extraFileRewrites: ExtraFileRewrite[] =
    protoPlan.changed && protoPlan.originalContent !== undefined && protoPlan.nextContent !== undefined
      ? [{ relPath: PROTOTYPES_FILENAME, originalContent: protoPlan.originalContent, nextContent: protoPlan.nextContent }]
      : [];
  if (protoPlan.changed) {
    if (getDirtyEntries(ctx.docDir).some((e) => e.path === PROTOTYPES_FILENAME)) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `检测到 \`${DOCS_REL_DIR}/${PROTOTYPES_FILENAME}\` 存在未提交本地改动，请先发布或清理后再执行解归档。`,
        nextCommand: 'cli doc publish --scope prototypes -m "docs: update prototypes"',
      });
    }
    if (protoPlan.nextConfig) {
      const virtualMoves = new Map([[rec.relDir, toRelDir]]);
      const fileIssues = validatePrototypesFiles(ctx.docDir, protoPlan.nextConfig, { virtualMoves });
      if (fileIssues.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `解归档前校验 \`${PROTOTYPES_FILENAME}\` 失败，已中止（未修改 PR 状态）：\n${fileIssues.map((e) => `  - ${e}`).join("\n")}`,
        });
      }
    }
  }

  const maxTrailSizeMb = ctx.workflow.maxTrailSizeMb ?? DEFAULT_MAX_TRAIL_SIZE_MB;
  const sizeCheck = checkTrailSizeLimit(ctx.docDir, rec.relDir, maxTrailSizeMb);
  if (!sizeCheck.ok) {
    const topLines = sizeCheck.topFiles.map(
      (f) => `  - ${DOCS_REL_DIR}/${rec.relDir}/${f.relPath}（${formatByteSize(f.bytes)}）`,
    );
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: [
        `Trail 目录 \`${DOCS_REL_DIR}/${rec.relDir}\` 总体积为 ${formatByteSize(sizeCheck.totalBytes)}，超过上限 ${maxTrailSizeMb} MB，已中止解归档。`,
        ...(topLines.length > 0 ? ["占用最大的文件：", ...topLines] : []),
      ].join("\n"),
    });
  }

  const checkScopes: DocScope[] = [
    unarchiveScope,
    ...(protoPlan.changed
      ? [{ kind: "prototypes" as const, target: "prototypes", id: "prototypes", explicitArchive: false, raw: "prototypes" }]
      : []),
  ];
  const checkPrefixes = [rec.relDir, toRelDir, ...(protoPlan.changed ? [PROTOTYPES_FILENAME] : [])];
  // P0-14: Check related dirty scopes BEFORE touching PR or moving directories!
  assertNoRelatedDirtyScopes(ctx.docDir, checkScopes, commitMessage, checkPrefixes);

  // Pre-verify main PR + all registered submodule PRs BEFORE touching any PR or moving directories!
  const prState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
  if (prState.state === "MERGED") {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${id}\` 的 PR（${prUrl}）已合入，禁止解归档；如需延续改动请另建新 Change。`,
      nextCommand: "cli status",
    });
  }

  const subEntries = Object.entries(rec.state.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const openSubPrsToDraft: Array<{ path: string; url: string; repoCwd: string }> = [];
  const mergedSubPrs: Array<{ path: string; url: string; mergeCommit?: string }> = [];
  for (const [subPath, subState] of subEntries) {
    const subDir = join(ctx.repoRoot, subPath);
    const repoCwd = isSubmoduleInitialized(subDir) ? subDir : undefined;
    const subPrState = await runtime.platform.getPrState(subState.pr, { cwd: ctx.repoRoot, repoCwd });
    if (subPrState.state === "MERGED") {
      mergedSubPrs.push({ path: subPath, url: subState.pr, mergeCommit: subPrState.mergeCommit });
    } else if (subPrState.state === "OPEN") {
      openSubPrsToDraft.push({ path: subPath, url: subState.pr, repoCwd: repoCwd ?? ctx.repoRoot });
    }
  }
  if (mergedSubPrs.length > 0) {
    const details = mergedSubPrs
      .map((s) => `  - \`${s.path}\`：${s.url}${s.mergeCommit ? `（mergeCommit: ${s.mergeCommit.slice(0, 8)}）` : ""}`)
      .join("\n");
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: [
        `Change \`${id}\` 已有子模块 PR 合入目标分支，禁止无感解归档：`,
        details,
        "恢复方式（二选一）：",
        "  1. 若已合入内容可接受：运行 `cli change sync-submodules --push` 刷新主仓 gitlink 并合入当前 Change，随后另开新 Change 延续改动；",
        "  2. 若需撤回：在对应子仓 revert 已合入提交并重新提子仓 PR。",
      ].join("\n"),
    });
  }

  // Strict order (P0-5): 1) Mark main + all OPEN submodule PRs back to Draft -> 2) Move back to changes/<id>/ & publish doc repo.
  const revertedDrafts: string[] = [];
  try {
    if (prState.state === "OPEN") {
      await runtime.platform.setPrDraft(prUrl, true, { cwd: ctx.repoRoot });
      revertedDrafts.push(`main PR ${prUrl}`);
    }
    for (const sub of openSubPrsToDraft) {
      await runtime.platform.setPrDraft(sub.url, true, { cwd: ctx.repoRoot, repoCwd: sub.repoCwd });
      revertedDrafts.push(`submodule ${sub.path} PR ${sub.url}`);
    }
  } catch (err: unknown) {
    throw new SpecTrailError({
      code: "PLATFORM_ERROR",
      exitCode: revertedDrafts.length > 0 ? 2 : 1,
      retryable: true,
      ...(revertedDrafts.length > 0 ? { completedSteps: revertedDrafts.map((d) => `reverted to Draft: ${d}`) } : {}),
      message: `解归档将 PR 退回草稿失败（尚未移动 Trail 目录）：${(err as Error).message}。`,
    });
  }

  const restored: ChangeState = pruneEmptyKeys({
    ...rec.state,
    stage: toStage,
    substage: nextSubstage,
    status: "active",
  });

  const pubRes = await moveAndPublishTrail({
    docDir: ctx.docDir,
    docBranch: ctx.workflow.documentRepo.branch,
    docRepository: ctx.workflow.documentRepo.repository,
    scope: unarchiveScope,
    fromRelDir: rec.relDir,
    toRelDir,
    jsonFileName: "change.json",
    originalState: { ...rec.state },
    nextState: restored,
    commitMessage,
    maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
    extraFileRewrites,
    beforeCommit: buildMulticaTargetsBeforeCommit(
      { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
      [{ kind: "change", target: id }],
    ),
  });

  const finalRestored = reloadJsonIfExists(join(ctx.docDir, toRelDir, "change.json"), restored);
  const trailDir = `${DOCS_REL_DIR}/${toRelDir}`;
  const substageSuffix = finalRestored.substage === "agent" ? "（Agent 主理中）" : "";
  const lines = [
    `已解归档并回流 Change \`${id}\`：\`archive\` -> \`${toStage}\`${substageSuffix}`,
    `- PR：${prState.state === "OPEN" ? `已转回草稿（${prUrl}）` : `${prUrl}（当前 ${prState.state}）`}`,
    ...openSubPrsToDraft.map((s) => `- 子模块 \`${s.path}\` PR：已转回草稿（${s.url}）`),
    `- Trail 目录：\`${trailDir}\``,
  ];
  if (protoPlan.changed) {
    lines.push(`- 已同步还原 \`${PROTOTYPES_FILENAME}\` 中 ${protoPlan.count} 处引用为 \`${id}\``);
  }
  appendMulticaWarnings(lines, pubRes.warnings);
  return {
    text: lines.join("\n"),
    json: {
      change: finalRestored,
      from: "archive",
      to: toStage,
      substage: finalRestored.substage ?? null,
      fromSubstage: null,
      unarchived: true,
      pr: prUrl,
      trailDir,
      prototypesRewritten: protoPlan.count,
      ...(pubRes.warnings.length > 0 ? { warnings: pubRes.warnings } : {}),
    },
  };
}

export async function changeStage(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    to: { type: "string" },
    substage: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const toRaw = getStringFlag(parsed, "to")?.trim();
  const substageRaw = getStringFlag(parsed, "substage")?.trim();

  if (!toRaw && !substageRaw) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "请至少传入 `--to <discuss|execute|accept>` 或 `--substage <agent|none>`。",
    });
  }

  let toStage: ChangeStage | undefined;
  if (toRaw !== undefined) {
    if (toRaw !== "discuss" && toRaw !== "execute" && toRaw !== "accept") {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `--to 必须为 discuss | execute | accept，收到 "${toRaw}"。`,
      });
    }
    toStage = toRaw;
  }

  let substageOption: ChangeSubstage | "none" | undefined;
  if (substageRaw !== undefined) {
    if (substageRaw !== "agent" && substageRaw !== "none") {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `--substage 必须为 agent | none，收到 "${substageRaw}"。`,
      });
    }
    substageOption = substageRaw;
  }

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const activeRec = findActiveChange(store, id);

    if (!activeRec) {
      if (!toStage) {
        const archivedMatches = findArchivedChanges(store, id);
        if (archivedMatches.length === 0) {
          throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到 Change \`${id}\`。` });
        }
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `归档 Change \`${id}\` 不能单独设置 \`--substage\`，请通过 \`--to execute|discuss\` 解归档回流。`,
        });
      }
      const restoredSubstage: ChangeSubstage | undefined = substageOption === "agent" ? "agent" : undefined;
      return unarchiveChange(ctx, store, runtime, id, toStage, restoredSubstage);
    }

    const fromStage = activeRec.state.stage;
    const fromSubstage = activeRec.state.substage;
    const nextStage: ChangeStage = toStage ?? fromStage;
    const stageChanged = nextStage !== fromStage;

    let nextSubstage: ChangeSubstage | undefined;
    if (substageOption === "agent") {
      nextSubstage = "agent";
    } else if (substageOption === "none") {
      nextSubstage = undefined;
    } else if (stageChanged) {
      // Auto-clear substage when transitioning stages without explicit --substage.
      nextSubstage = undefined;
    } else {
      nextSubstage = fromSubstage;
    }

    if (nextStage === fromStage && nextSubstage === fromSubstage) {
      const subLabel = nextSubstage === "agent" ? "（Agent 主理中）" : "";
      return {
        text: `Change \`${id}\` 已处于 \`${nextStage}\` 阶段${subLabel}（无需变更）`,
        json: {
          change: activeRec.state,
          from: fromStage,
          to: nextStage,
          substage: nextSubstage ?? null,
          fromSubstage: fromSubstage ?? null,
          changed: false,
        },
      };
    }

    if (fromStage === "discuss" && nextStage === "accept") {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: "不能从 `discuss` 跳过 `execute` 直接进入 `accept`。",
      });
    }

    if (fromStage === "discuss" && nextStage === "execute") {
      // P1-5: Require an actual bound worktree (not merely a bare local branch) and non-empty non-JSON Trail trace.
      const boundWt = findWorktreeForBranch(ctx.repoRoot, activeRec.state.branch);
      if (!boundWt) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `进入 \`execute\` 前请先运行 \`cli change handoff --id ${id}\` 建立独立工作区。`,
          nextCommand: `cli change handoff --id ${id}`,
        });
      }
      if (!hasNonJsonTrailTrace(activeRec.absDir)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `进入 \`execute\` 前，Trail 目录 \`${DOCS_REL_DIR}/${activeRec.relDir}\` 中至少需要一份非空的过程资料或外部文档链接留痕（除 change.json 外）。`,
        });
      }
    }

    if (stageChanged && nextStage === "accept") {
      assertDirectChildrenClosed(store, activeRec.state, "进入 `accept` ");
      assertCodeWorkspaceReady(ctx, activeRec.state.branch, "进入 `accept`");
      const skipPaths = new Set<string>();
      if (isSubmoduleWorkflowEnabled(ctx.workflow) && activeRec.state.submodulePrs) {
        const mainTargetBranch = resolveChangeTargetBranch(activeRec.state, store, ctx.workflow);
        const managedByPath = new Map(getManagedSubmodules(ctx.repoRoot, ctx.workflow).map((s) => [s.path, s]));
        for (const [subPath, subState] of Object.entries(activeRec.state.submodulePrs)) {
          const subEntry = managedByPath.get(subPath);
          if (!subEntry) continue;
          const subDir = join(ctx.repoRoot, subPath);
          const repoCwd = isSubmoduleInitialized(subDir) ? subDir : undefined;
          const subPrState = await runtime.platform.getPrState(subState.pr, { cwd: ctx.repoRoot, repoCwd });
          if (subPrState.state === "MERGED") {
            const subTarget = resolveSubmoduleTargetBranch(subEntry, mainTargetBranch, ctx.workflow);
            const align = isGitlinkAlignedWithMergedCommit(ctx.repoRoot, subPath, subPrState.mergeCommit, subTarget);
            if (!align.aligned) {
              throw new SpecTrailError({
                code: "GATE_FAILED",
                message: `子模块 \`${subPath}\` 的 PR（${subState.pr}）已提前合入，但${align.reason}。请先手动将主仓该子模块 gitlink 更新到 \`${subPrState.mergeCommit ?? "<mergeCommit>"}\` 并提交推送后再进入 \`accept\`。`,
              });
            }
            skipPaths.add(subPath);
          }
        }
      }
      assertModifiedSubmodulesReady(ctx, activeRec.state, store, "进入 `accept`", { skipPaths });
    }

    const next: ChangeState = pruneEmptyKeys({
      ...activeRec.state,
      stage: nextStage,
      substage: nextSubstage,
    });

    const shouldAutoPublish = substageOption !== undefined || fromSubstage !== nextSubstage;
    let published = false;
    let pubBranch = ctx.workflow.documentRepo.branch;
    let pubCommitSha = "";
    let syncWarnings: string[] = [];

    if (shouldAutoPublish) {
      const originalState: ChangeState = { ...activeRec.state };
      const docHeadBefore = getLocalRefSha(ctx.docDir, "HEAD");
      const commitMessage = stageChanged
        ? `${id}: move stage ${fromStage} -> ${nextStage}${nextSubstage === "agent" ? " (agent)" : ""}`
        : `${id}: ${nextSubstage === "agent" ? "set" : "clear"} substage`;

      writeJsonClean(activeRec.absJsonPath, next);
      try {
        const pubRes = await publishDocScopes({
          docDir: ctx.docDir,
          docBranch: ctx.workflow.documentRepo.branch,
          docRepository: ctx.workflow.documentRepo.repository,
          scopes: [makeActiveScope("change", id)],
          message: commitMessage,
          explicitPathPrefixes: [activeRec.relJsonPath],
          maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
          beforeCommit: buildMulticaStageFastBeforeCommit(
            { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
            id,
          ),
        });
        published = pubRes.pushed;
        pubBranch = pubRes.branch;
        pubCommitSha = pubRes.commitSha;
        syncWarnings = pubRes.warnings;
      } catch (docErr: unknown) {
        const committedLocally = getLocalRefSha(ctx.docDir, "HEAD") !== docHeadBefore;
        if (!committedLocally) {
          try {
            writeJsonClean(activeRec.absJsonPath, originalState);
            runGit(ctx.docDir, ["reset", "--", activeRec.relJsonPath], { allowNonZero: true });
          } catch {
            // preserve original error
          }
          throw docErr;
        }
        const errCode = docErr instanceof SpecTrailError ? docErr.code : "GIT_ERROR";
        throw new SpecTrailError({
          code: errCode,
          exitCode: 2,
          retryable: true,
          completedSteps: [`committed local state update for ${DOCS_REL_DIR}/${activeRec.relJsonPath}`],
          nextCommand: "cli doc publish",
          message: `已在本地提交 Change \`${id}\` 状态更新，但推送文档仓失败：${(docErr as Error).message}。请稍后执行 \`cli doc publish\` 补推。`,
        });
      }
    } else {
      writeJsonClean(activeRec.absJsonPath, next);
    }

    const pushNote = published ? `（已同步推送至 \`${pubBranch}@${pubCommitSha}\`）` : "";
    let text: string;
    if (stageChanged) {
      const isBackward =
        (fromStage === "accept" && (nextStage === "execute" || nextStage === "discuss")) ||
        (fromStage === "execute" && nextStage === "discuss");
      const verb = isBackward ? "已回流" : "已推进";
      const subSuffix =
        nextSubstage === "agent"
          ? "（Agent 主理中）"
          : fromSubstage === "agent"
            ? "（已自动清除 Agent 主理中）"
            : "";
      text = `${verb} Change \`${id}\`：\`${fromStage}\` -> \`${nextStage}\`${subSuffix}${pushNote}`;
    } else if (nextSubstage === "agent") {
      text = `已更新 Change \`${id}\`（阶段：\`${nextStage}\`）：标记为 \`Agent 主理中\`${pushNote}`;
    } else {
      text = `已更新 Change \`${id}\`（阶段：\`${nextStage}\`）：已清除 \`Agent 主理中\`${pushNote}`;
    }

    const finalNext = shouldAutoPublish ? reloadJsonIfExists(activeRec.absJsonPath, next) : next;
    const textLines = [text];
    appendMulticaWarnings(textLines, syncWarnings);

    return {
      text: textLines.join("\n"),
      json: {
        change: finalNext,
        from: fromStage,
        to: nextStage,
        substage: nextSubstage ?? null,
        fromSubstage: fromSubstage ?? null,
        changed: true,
        published,
        ...(syncWarnings.length > 0 ? { warnings: syncWarnings } : {}),
      },
    };
  });
}

export async function changeRegisterPr(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    url: { type: "string" },
    submodule: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const url = requireStringFlag(parsed, "url", "PR 链接");
  if (!isValidHttpUrl(url)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `无效的 PR URL：${url}` });
  }

  const submoduleRaw = getStringFlag(parsed, "submodule");
  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec: StoredRecord<ChangeState> | undefined =
      findActiveChange(store, id) ?? store.archivedChanges.find((c) => c.id === id && c.state.status === "archived");

    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃或待合入 Change \`${id}\`。` });
    }

    const mainOriginUrl = readOriginUrl(ctx.repoRoot, true);

    if (submoduleRaw !== undefined) {
      if (!isSubmoduleWorkflowEnabled(ctx.workflow)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: "当前仓库未启用子模块协同（`.spectrail/workflow.json` 中 `submodules.enabled` 不为 `true`）。",
        });
      }
      if (!rec.state.pr) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: "登记子模块 PR 前须先登记主仓 PR（保证主仓 PR 最先开启、最后合入）。",
          nextCommand: `cli change register-pr --id ${id} --url <主仓-PR-URL>`,
        });
      }
      const subPath = normalizeSubmodulePath(submoduleRaw);
      const managed = getManagedSubmodules(ctx.repoRoot, ctx.workflow);
      const subEntry = managed.find((s) => s.path === subPath);
      if (!subEntry) {
        throw new SpecTrailError({
          code: "NOT_FOUND",
          message: `未找到受管子模块 \`${subPath}\`（请检查 \`.gitmodules\` 与 \`submodules.ignore\`）。`,
        });
      }
      if (!doesPrUrlMatchRepo(url, subEntry.url, mainOriginUrl)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `PR URL（${url}）与子模块 \`${subPath}\` 的仓库地址（${subEntry.url}）不匹配。`,
        });
      }

      const currentMap: Record<string, SubmodulePrState> = { ...(rec.state.submodulePrs ?? {}) };
      const existing = currentMap[subPath];
      if (existing?.pr === url) {
        return {
          text: [`已登记子模块 \`${subPath}\` 的 PR（无变更）`, `- PR：${url}`].join("\n"),
          json: { change: rec.state, submodule: subPath, pr: url, replaced: null },
        };
      }
      const replaced = existing?.pr ?? null;
      const previousPrs = [...(existing?.previousPrs ?? [])];
      if (replaced && !previousPrs.includes(replaced)) previousPrs.push(replaced);
      currentMap[subPath] = pruneEmptyKeys({
        pr: url,
        previousPrs: previousPrs.length > 0 ? previousPrs : undefined,
      });
      const next: ChangeState = pruneEmptyKeys({
        ...rec.state,
        submodulePrs: sortRecordByKey(currentMap),
      });
      writeJsonClean(rec.absJsonPath, next);

      const lines = [`已登记 Change \`${id}\` 子模块 \`${subPath}\` 的 PR`, `- PR：${url}`];
      if (replaced) lines.push(`- 已留存旧 PR（previousPrs）：${replaced}`);
      return {
        text: lines.join("\n"),
        json: { change: next, submodule: subPath, pr: url, replaced },
      };
    }

    // Prevent registering a managed submodule's PR as the main repository PR.
    if (isSubmoduleWorkflowEnabled(ctx.workflow)) {
      const matchesMain = mainOriginUrl ? doesPrUrlMatchRepo(url, mainOriginUrl) : false;
      if (!matchesMain) {
        const matchedSub = getManagedSubmodules(ctx.repoRoot, ctx.workflow).find((s) =>
          doesPrUrlMatchRepo(url, s.url, mainOriginUrl),
        );
        if (matchedSub) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `该 PR URL 属于受管子模块 \`${matchedSub.path}\`，请使用 \`--submodule ${matchedSub.path}\` 登记，避免误登记为主仓 PR。`,
            nextCommand: `cli change register-pr --id ${id} --submodule ${matchedSub.path} --url ${url}`,
          });
        }
      }
    }

    if (rec.state.pr === url) {
      return {
        text: [`已登记 Change \`${id}\` 的 PR（无变更）`, `- PR：${url}`].join("\n"),
        json: { change: rec.state, pr: url, replaced: null },
      };
    }

    const replaced = rec.state.pr ?? null;
    const previousPrs = [...(rec.state.previousPrs ?? [])];
    if (replaced && !previousPrs.includes(replaced)) {
      previousPrs.push(replaced);
    }

    const next: ChangeState = pruneEmptyKeys({
      ...rec.state,
      pr: url,
      previousPrs: previousPrs.length > 0 ? previousPrs : undefined,
    });
    writeJsonClean(rec.absJsonPath, next);

    const lines = [`已登记 Change \`${id}\` 的 PR`, `- PR：${url}`];
    if (replaced) lines.push(`- 已留存旧 PR（previousPrs）：${replaced}`);

    return {
      text: lines.join("\n"),
      json: { change: next, pr: url, replaced },
    };
  });
}
