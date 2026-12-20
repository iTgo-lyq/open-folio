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
  fetchBranch,
  findActiveChange,
  findArchivedChanges,
  findWorktreeForBranch,
  formatByteSize,
  getDirtyEntries,
  getLocalRefSha,
  hasNonJsonTrailTrace,
  isValidHttpUrl,
  loadStore,
  localBranchExists,
  moveAndPublishTrail,
  planPrototypeIdRewrite,
  pruneEmptyKeys,
  publishDocScopes,
  resolveChangeTargetBranch,
  runGit,
  validatePrototypesFiles,
  writeJsonClean,
  type ChangeStage,
  type ChangeState,
  type ChangeSubstage,
  type DocScope,
  type ExtraFileRewrite,
  type LoadedStore,
  type StoredRecord,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import {
  assertDocScopesCleanAndPushed,
  cloneOrSyncDocRepo,
  getWorktreePath,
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
import { assertCodeWorkspaceReady } from "./workspace-guard.js";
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

export async function changeHandoff(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, { id: { type: "string" } });
  assertNoExtraPositionals(parsed, 0);

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);

    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveChange(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${id}\`。` });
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

    const fastForwardedToTarget = fastForwardEmptyBranchToTarget(
      actualAbsPath,
      branchName,
      targetBranch,
      remoteTargetSha,
    );

    const wtDocRel = actualRelPath === "." ? DOCS_REL_DIR : `${actualRelPath}/${DOCS_REL_DIR}`;
    const lines = [
      `已移交 Change \`${id}\``,
      `- 分支：\`${branchName}\`（目标分支：\`${targetBranch}\`${fastForwardedToTarget ? "，已快进对齐最新目标基线" : ""}）`,
      `- 工作区：\`${actualRelPath}\`（${created ? "新建" : "复用"}）`,
      `- 文档仓：\`${wtDocRel}\``,
    ];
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

  const prState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
  if (prState.state === "MERGED") {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${id}\` 的 PR（${prUrl}）已合入，禁止解归档；如需延续改动请另建新 Change。`,
      nextCommand: "cli status",
    });
  }

  // Strict order (P0-5): 1) Mark PR back to Draft -> 2) Move back to changes/<id>/ & publish doc repo.
  if (prState.state === "OPEN") {
    await runtime.platform.setPrDraft(prUrl, true, { cwd: ctx.repoRoot });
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
  });
  assertNoExtraPositionals(parsed, 0);

  const url = requireStringFlag(parsed, "url", "PR 链接");
  if (!isValidHttpUrl(url)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `无效的 PR URL：${url}` });
  }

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
