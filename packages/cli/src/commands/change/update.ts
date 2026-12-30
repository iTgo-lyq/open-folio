import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  applyMulticaChangePriority,
  assertStoreHealthy,
  detectWaitGraphCycle,
  fetchBranch,
  findActiveChange,
  findActiveTopic,
  findAnyChange,
  findAnyTopic,
  findArchivedChanges,
  getActiveDescendantChanges,
  getDirtyEntries,
  getLocalRefSha,
  getRemoteBranchSha,
  inspectMulticaChangeUrgencyBeforeUpdate,
  loadStore,
  localBranchExists,
  pruneEmptyKeys,
  publishDocScopes,
  resetRemoteBranchCas,
  resolveChangeTargetBranch,
  revCount,
  runGit,
  syncMulticaEntities,
  updateChangeArrayField,
  urgencyToMulticaPriority,
  validateChange,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type LoadedStore,
  type MulticaSyncTarget,
  type SpikeState,
  type StoredRecord,
  type Urgency,
  type WorkflowConfig,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import { appendMulticaWarnings, reloadJsonIfExists } from "../../multica-hook.js";
import { VALID_URGENCY, parseCommaIds, parseTypesJson, resolveChangeId } from "./shared.js";

interface ChangeUpdateInputs {
  title: string | undefined;
  topicRaw: string | undefined;
  parentRaw: string | undefined;
  dependsOnRaw: string | undefined;
  typesRaw: string | undefined;
  urgencyRaw: string | undefined;
  force: boolean;
}

function updateArchivedChange(
  store: LoadedStore,
  workflow: WorkflowConfig,
  idOrDir: string,
  inputs: ChangeUpdateInputs,
): CommandOutput {
  const archivedMatches = findArchivedChanges(store, idOrDir);
  if (archivedMatches.length === 0) {
    throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到 Change \`${idOrDir}\`（活跃与归档中均不存在）。` });
  }
  if (archivedMatches.length > 1) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `归档目录中存在多条匹配 \`${idOrDir}\` 的历史记录，请传完整归档目录名消歧：${archivedMatches.map((m) => `\`${m.dirName}\``).join("、")}。`,
    });
  }
  const rec = archivedMatches[0]!;
  if (
    inputs.title !== undefined ||
    inputs.parentRaw !== undefined ||
    inputs.dependsOnRaw !== undefined ||
    inputs.typesRaw !== undefined ||
    inputs.urgencyRaw !== undefined ||
    inputs.topicRaw === undefined
  ) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `已归档 Change \`${rec.dirName}\` 仅允许通过 \`--topic\` 补关联或解除 Topic，其余历史字段只读。`,
    });
  }

  const nextTopic = inputs.topicRaw.trim() || undefined;
  if (nextTopic && !findAnyTopic(store, nextTopic)) {
    throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到 Topic \`${nextTopic}\`。` });
  }

  const nextState: ChangeState = pruneEmptyKeys({
    ...rec.state,
    topic: nextTopic,
  });

  if (rec.state.status === "archived") {
    const oldTarget = resolveChangeTargetBranch(rec.state, store, workflow);
    const newTarget = resolveChangeTargetBranch(nextState, store, workflow);
    if (oldTarget !== newTarget) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `归档待合入 Change \`${rec.dirName}\` 关联该 Topic 会将目标分支从 \`${oldTarget}\` 改为 \`${newTarget}\`（会破坏当前待合入 PR 门禁），请等其合入为 \`merged\` 后再关联，或改用无独立分支的 Topic。`,
      });
    }
  }

  writeJsonClean(rec.absJsonPath, nextState);
  const trailDir = `${DOCS_REL_DIR}/${rec.relDir}`;
  return {
    text: [
      `已更新归档 Change \`${rec.dirName}\``,
      `- 归属：${nextTopic ? `Topic \`${nextTopic}\`` : "独立（已解除 Topic）"}`,
      `- 归档 Trail：\`${trailDir}\``,
    ].join("\n"),
    json: { change: nextState, archived: true, trailDir },
  };
}

function buildUpdatedActiveState(
  rec: StoredRecord<ChangeState>,
  store: LoadedStore,
  inputs: ChangeUpdateInputs,
): ChangeState {
  const next: ChangeState = { ...rec.state };

  if (inputs.title !== undefined) {
    if (!inputs.title.trim()) throw new SpecTrailError({ code: "INVALID_ARGS", message: "--title 不能为空。" });
    next.title = inputs.title.trim();
  }

  if (inputs.parentRaw !== undefined) {
    const newParentId = inputs.parentRaw.trim() || undefined;
    if (!newParentId) {
      delete next.parent;
    } else {
      if (newParentId === rec.id) {
        throw new SpecTrailError({ code: "CYCLE_DETECTED", message: `Change \`${rec.id}\` 的 parent 不能指向自身。` });
      }
      const newParent = findActiveChange(store, newParentId);
      if (!newParent) {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃父 Change \`${newParentId}\`。` });
      }
      next.parent = newParent.id;
    }
  }

  const effectiveParent = next.parent ? findActiveChange(store, next.parent) : undefined;
  if (effectiveParent) {
    const derivedTopic = effectiveParent.state.topic;
    if (inputs.topicRaw !== undefined) {
      const requested = inputs.topicRaw.trim() || undefined;
      if (requested !== derivedTopic) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `存在父 Change \`${effectiveParent.id}\` 时，topic 由父项推导（${derivedTopic ?? "无"}），禁止单独覆盖为 "${requested ?? "空"}"。`,
        });
      }
    }
    next.topic = derivedTopic;
  } else if (inputs.topicRaw !== undefined) {
    const requested = inputs.topicRaw.trim() || undefined;
    if (!requested) {
      delete next.topic;
    } else {
      if (!findActiveTopic(store, requested)) {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${requested}\`。` });
      }
      next.topic = requested;
    }
  }

  if (inputs.dependsOnRaw !== undefined) {
    const deps = parseCommaIds(inputs.dependsOnRaw, "--depends-on");
    for (const d of deps) {
      if (d === rec.id) {
        throw new SpecTrailError({ code: "CYCLE_DETECTED", message: `Change \`${rec.id}\` 不能依赖自身。` });
      }
      if (!findAnyChange(store, d)) {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `前置依赖 Change \`${d}\` 不存在。` });
      }
    }
    next.dependsOn = deps.length > 0 ? deps : undefined;
  }

  if (inputs.typesRaw !== undefined) {
    const parsedTypes = parseTypesJson(inputs.typesRaw);
    next.types = parsedTypes.length > 0 ? parsedTypes : undefined;
  }

  if (inputs.urgencyRaw !== undefined) {
    const trimmed = inputs.urgencyRaw.trim();
    if (!trimmed) {
      delete next.urgency;
    } else {
      if (!VALID_URGENCY.has(trimmed as Urgency)) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `--urgency 必须为 urgent | high | normal | low，收到 "${trimmed}"。`,
        });
      }
      next.urgency = trimmed as Urgency;
    }
  }

  return pruneEmptyKeys(next);
}

interface TargetBranchResetPlan {
  fromSha: string;
  toSha: string;
}

/** P0-2: Checks all fetches strictly and returns an optional CAS reset plan without mutating remote refs yet. */
function planTargetBranchChange(
  repoRoot: string,
  rec: StoredRecord<ChangeState>,
  oldTarget: string,
  newTarget: string,
  force: boolean,
): TargetBranchResetPlan | null {
  const fNew = fetchBranch(repoRoot, newTarget);
  if (fNew.status !== 0) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `无法拉取新目标分支 \`origin/${newTarget}\`：${fNew.stderr.trim() || "远端分支不存在"}`,
    });
  }
  const newTargetSha = getLocalRefSha(repoRoot, `origin/${newTarget}`);
  if (!newTargetSha) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `新目标分支 \`origin/${newTarget}\` 在远端不存在，无法改挂。`,
    });
  }

  const hasSubPr = Object.keys(rec.state.submodulePrs ?? {}).length > 0;
  const hasPr = Boolean(rec.state.pr) || hasSubPr;
  let hasUniqueCommits = false;
  let checkedRemoteBranchSha: string | null = null;

  if (!force) {
    const fOld = fetchBranch(repoRoot, oldTarget);
    if (fOld.status !== 0) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法拉取旧目标分支 \`origin/${oldTarget}\` 以核对独有提交：${fOld.stderr.trim()}`,
      });
    }
    const oldTargetSha = getLocalRefSha(repoRoot, `origin/${oldTarget}`);
    if (!oldTargetSha) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法解析旧目标分支 \`origin/${oldTarget}\` 提交，无法安全改挂。`,
      });
    }

    const fBranch = fetchBranch(repoRoot, rec.state.branch);
    if (fBranch.status === 0) {
      checkedRemoteBranchSha = getLocalRefSha(repoRoot, `origin/${rec.state.branch}`);
    } else if (getRemoteBranchSha(repoRoot, rec.state.branch)) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法拉取分支 \`origin/${rec.state.branch}\`：${fBranch.stderr.trim()}`,
      });
    }

    const remoteUnique = checkedRemoteBranchSha
      ? revCount(repoRoot, `${oldTargetSha}..${checkedRemoteBranchSha}`, true)
      : 0;
    const localUnique = localBranchExists(repoRoot, rec.state.branch)
      ? revCount(repoRoot, `${oldTargetSha}..${rec.state.branch}`, true)
      : 0;
    hasUniqueCommits = remoteUnique > 0 || localUnique > 0;
  }

  if ((hasPr || hasUniqueCommits) && !force) {
    const reasons: string[] = [];
    if (hasPr) reasons.push(`已登记 PR（${rec.state.pr ?? "子仓 PR"}）`);
    if (hasUniqueCommits) reasons.push(`分支 \`${rec.state.branch}\` 存在相对旧目标 \`${oldTarget}\` 的独有提交`);
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `改挂会将目标分支从 \`${oldTarget}\` 变更为 \`${newTarget}\`，但当前${reasons.join("且")}。请先手动 rebase 代码并更新 PR 目标分支后，再带 \`--force\` 执行改挂。`,
    });
  }

  if (!force && !hasPr && !hasUniqueCommits && checkedRemoteBranchSha && checkedRemoteBranchSha !== newTargetSha) {
    return { fromSha: checkedRemoteBranchSha, toSha: newTargetSha };
  }
  return null;
}

interface ParentSyncResult {
  syncedDescendants: string[];
  syncedSpikes: string[];
  modifiedPaths: string[];
  modifiedScopes: DocScope[];
  modifiedTargets: MulticaSyncTarget[];
}

function recordFileBackup(backups: Map<string, { absPath: string; content: string | null }>, relPath: string, absPath: string): void {
  if (backups.has(relPath)) return;
  backups.set(relPath, {
    absPath,
    content: existsSync(absPath) ? readFileSync(absPath, "utf8") : null,
  });
}

function restoreFileBackups(docDir: string, backups: Map<string, { absPath: string; content: string | null }>): void {
  const relPaths = [...backups.keys()];
  for (const { absPath, content } of backups.values()) {
    try {
      if (content === null) {
        if (existsSync(absPath)) unlinkSync(absPath);
      } else {
        writeFileSync(absPath, content, "utf8");
      }
    } catch {
      // preserve original error
    }
  }
  if (relPaths.length > 0) {
    try {
      runGit(docDir, ["reset", "--", ...relPaths], { allowNonZero: true });
    } catch {
      // preserve original error
    }
  }
}

function syncParentAndDescendantLinks(
  store: LoadedStore,
  rec: StoredRecord<ChangeState>,
  oldState: ChangeState,
  cleanedNext: ChangeState,
  backups?: Map<string, { absPath: string; content: string | null }>,
): ParentSyncResult {
  const modifiedPaths: string[] = [];
  const modifiedScopes: DocScope[] = [];
  const modifiedTargets: MulticaSyncTarget[] = [];

  if (oldState.parent !== cleanedNext.parent) {
    if (oldState.parent) {
      const oldParent = findActiveChange(store, oldState.parent);
      if (oldParent) {
        if (backups) recordFileBackup(backups, oldParent.relJsonPath, oldParent.absJsonPath);
        if (updateChangeArrayField(oldParent, "children", "remove", rec.id)) {
          modifiedPaths.push(oldParent.relJsonPath);
          modifiedScopes.push(makeActiveScope("change", oldParent.id));
          modifiedTargets.push({ kind: "change", target: oldParent.id });
        }
      }
    }
    if (cleanedNext.parent) {
      const newParent = findActiveChange(store, cleanedNext.parent);
      if (newParent) {
        if (backups) recordFileBackup(backups, newParent.relJsonPath, newParent.absJsonPath);
        if (updateChangeArrayField(newParent, "children", "add", rec.id)) {
          modifiedPaths.push(newParent.relJsonPath);
          modifiedScopes.push(makeActiveScope("change", newParent.id));
          modifiedTargets.push({ kind: "change", target: newParent.id });
        }
      }
    }
  }

  const syncedDescendants: string[] = [];
  const syncedSpikes: string[] = [];
  if (oldState.topic !== cleanedNext.topic) {
    const descendants = getActiveDescendantChanges(store, rec.id);
    const affectedChangeIds = new Set<string>([rec.id, ...descendants.map((d) => d.id)]);

    for (const desc of descendants) {
      if (desc.state.topic !== cleanedNext.topic) {
        if (backups) recordFileBackup(backups, desc.relJsonPath, desc.absJsonPath);
        const upd: ChangeState = pruneEmptyKeys({ ...desc.state, topic: cleanedNext.topic });
        writeJsonClean(desc.absJsonPath, upd);
        syncedDescendants.push(desc.id);
        modifiedPaths.push(desc.relJsonPath);
        modifiedScopes.push(makeActiveScope("change", desc.id));
        modifiedTargets.push({ kind: "change", target: desc.id });
      }
    }
    for (const sp of store.activeSpikes) {
      if (sp.state.change && affectedChangeIds.has(sp.state.change) && sp.state.topic !== cleanedNext.topic) {
        if (backups) recordFileBackup(backups, sp.relJsonPath, sp.absJsonPath);
        const upd: SpikeState = pruneEmptyKeys({ ...sp.state, topic: cleanedNext.topic });
        writeJsonClean(sp.absJsonPath, upd);
        syncedSpikes.push(sp.id);
        modifiedPaths.push(sp.relJsonPath);
        modifiedScopes.push(makeActiveScope("spike", sp.id));
        modifiedTargets.push({ kind: "spike", target: sp.id });
      }
    }
  }

  return { syncedDescendants, syncedSpikes, modifiedPaths, modifiedScopes, modifiedTargets };
}

function formatUrgencyFlagArg(urgency: Urgency | undefined): string {
  return urgency ? urgency : '""';
}

export async function changeUpdate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    topic: { type: "string" },
    parent: { type: "string" },
    "depends-on": { type: "string" },
    types: { type: "string" },
    urgency: { type: "string" },
    force: { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 0);

  const inputs: ChangeUpdateInputs = {
    title: getStringFlag(parsed, "title"),
    topicRaw: getStringFlag(parsed, "topic"),
    parentRaw: getStringFlag(parsed, "parent"),
    dependsOnRaw: getStringFlag(parsed, "depends-on"),
    typesRaw: getStringFlag(parsed, "types"),
    urgencyRaw: getStringFlag(parsed, "urgency"),
    force: getBoolFlag(parsed, "force"),
  };

  if (
    inputs.title === undefined &&
    inputs.topicRaw === undefined &&
    inputs.parentRaw === undefined &&
    inputs.dependsOnRaw === undefined &&
    inputs.typesRaw === undefined &&
    inputs.urgencyRaw === undefined
  ) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "请至少传入一个要更新的字段（--title / --topic / --parent / --depends-on / --types / --urgency）。",
    });
  }

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const idOrDir = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const activeRec = findActiveChange(store, idOrDir);

    if (!activeRec) {
      return updateArchivedChange(store, ctx.workflow, idOrDir, inputs);
    }

    const oldState = activeRec.state;
    let cleanedNext = buildUpdatedActiveState(activeRec, store, inputs);
    const issues = validateChange(cleanedNext);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `change.json 校验失败：${issues.join("；")}` });
    }

    const cycle = detectWaitGraphCycle([
      ...store.activeChanges.map((c) => (c.id === activeRec.id ? cleanedNext : c.state)),
      ...store.archivedChanges.map((c) => c.state),
    ]);
    if (cycle) {
      throw new SpecTrailError({
        code: "CYCLE_DETECTED",
        message: `检测到工作流等待环路，已拒绝更新：${cycle.join(" -> ")}`,
      });
    }

    const multicaCtx = {
      repoRoot: ctx.repoRoot,
      docDir: ctx.docDir,
      workflow: ctx.workflow,
      action: "change update --urgency",
    };
    const inspection =
      inputs.urgencyRaw !== undefined
        ? inspectMulticaChangeUrgencyBeforeUpdate(multicaCtx, store, activeRec)
        : { mode: "skip" as const, warnings: [] as string[] };
    const syncWarnings: string[] = [...inspection.warnings];

    if (inspection.mode === "bound") {
      if (inspection.conflict && !inputs.force) {
        const requestedArg = formatUrgencyFlagArg(cleanedNext.urgency);
        const acceptArg = formatUrgencyFlagArg(inspection.remoteUrgency);
        const forceCmd = `cli change update --id ${activeRec.id} --urgency ${requestedArg} --force`;
        const acceptCmd = `cli change update --id ${activeRec.id} --urgency ${acceptArg} --force`;
        throw new SpecTrailError({
          code: "GATE_FAILED",
          nextCommand: forceCmd,
          message: [
            `检测到 Change \`${activeRec.id}\` 的优先级与 Multica（${inspection.remote.identifier}）不一致，已中止更新：`,
            `- 文档库当前值：${oldState.urgency ?? "未设置"}`,
            `- Multica 当前值：${inspection.remoteUrgency ?? "未设置"}（priority=${inspection.remote.priority}）`,
            `- 强制以本次 CLI 参数覆盖 Multica：\`${forceCmd}\``,
            `- 接受 Multica 当前值：\`${acceptCmd}\`（或等待下次常规 \`cli doc publish\` 自动静默回写）`,
          ].join("\n"),
        });
      }
      if (!cleanedNext.multica) {
        cleanedNext = { ...cleanedNext, multica: inspection.boundRef };
      }
    }

    const oldTarget = resolveChangeTargetBranch(oldState, store, ctx.workflow);
    const newTarget = resolveChangeTargetBranch(cleanedNext, store, ctx.workflow);
    const resetPlan =
      oldTarget !== newTarget
        ? planTargetBranchChange(ctx.repoRoot, activeRec, oldTarget, newTarget, inputs.force)
        : null;

    let syncedDescendants: string[] = [];
    let syncedSpikes: string[] = [];
    let published = false;
    let pubBranch = ctx.workflow.documentRepo.branch;
    let pubCommitSha = "";
    let multicaPriority: string | undefined;

    if (inspection.mode !== "bound") {
      if (resetPlan) {
        resetRemoteBranchCas(ctx.repoRoot, activeRec.state.branch, resetPlan.fromSha, resetPlan.toSha);
      }
      writeJsonClean(activeRec.absJsonPath, cleanedNext);
      const linkRes = syncParentAndDescendantLinks(store, activeRec, oldState, cleanedNext);
      syncedDescendants = linkRes.syncedDescendants;
      syncedSpikes = linkRes.syncedSpikes;
    } else {
      const targetPriority = urgencyToMulticaPriority(cleanedNext.urgency);
      const hadPreExistingDirtyJson = getDirtyEntries(ctx.docDir).some((e) => e.path === activeRec.relJsonPath);
      const hasOtherMulticaFields =
        inputs.title !== undefined ||
        inputs.parentRaw !== undefined ||
        inputs.topicRaw !== undefined ||
        inputs.dependsOnRaw !== undefined;

      const backups = new Map<string, { absPath: string; content: string | null }>();
      recordFileBackup(backups, activeRec.relJsonPath, activeRec.absJsonPath);
      const docHeadBefore = getLocalRefSha(ctx.docDir, "HEAD");
      let branchResetDone = false;
      let hasTouchedDiff = false;

      try {
        writeJsonClean(activeRec.absJsonPath, cleanedNext);
        const linkRes = syncParentAndDescendantLinks(store, activeRec, oldState, cleanedNext, backups);
        syncedDescendants = linkRes.syncedDescendants;
        syncedSpikes = linkRes.syncedSpikes;

        const touchedRelPaths = [...new Set([activeRec.relJsonPath, ...linkRes.modifiedPaths])];
        const scopeByRaw = new Map<string, DocScope>();
        const selfScope = makeActiveScope("change", activeRec.id);
        scopeByRaw.set(selfScope.raw, selfScope);
        for (const s of linkRes.modifiedScopes) scopeByRaw.set(s.raw, s);
        const touchedScopes = [...scopeByRaw.values()];

        const syncTargetsMap = new Map<string, MulticaSyncTarget>();
        syncTargetsMap.set(`change:${activeRec.id}`, { kind: "change", target: activeRec.id });
        for (const t of linkRes.modifiedTargets) {
          syncTargetsMap.set(`${t.kind}:${t.target}`, t);
        }
        const affectedSyncTargets = [...syncTargetsMap.values()];

        const touchedSet = new Set(touchedRelPaths);
        hasTouchedDiff = getDirtyEntries(ctx.docDir).some((e) => touchedSet.has(e.path));

        if (hasTouchedDiff) {
          const commitMessage = `${activeRec.id}: update urgency${cleanedNext.urgency ? ` -> ${cleanedNext.urgency}` : " (clear)"}`;
          const pubRes = await publishDocScopes({
            docDir: ctx.docDir,
            docBranch: ctx.workflow.documentRepo.branch,
            docRepository: ctx.workflow.documentRepo.repository,
            scopes: touchedScopes,
            message: commitMessage,
            explicitPathPrefixes: touchedRelPaths,
            maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
            notifyOpenfolio: {
              repoRoot: ctx.repoRoot,
              workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
              integrationBranch: ctx.workflow.integrationBranch,
            },
            beforeCommit: async () => {
              applyMulticaChangePriority(
                inspection.config,
                inspection.remote.id,
                targetPriority,
                inspection.remote.priority,
                ctx.repoRoot,
                { target: `change/${activeRec.id}`, action: "change update --urgency" },
              );
              let hookResult: { modifiedPaths: string[]; warnings: string[] } | undefined;
              if (hasOtherMulticaFields || hadPreExistingDirtyJson) {
                const syncRes = await syncMulticaEntities(multicaCtx, affectedSyncTargets);
                hookResult = {
                  modifiedPaths: syncRes.modifiedPaths,
                  warnings: syncRes.warnings,
                };
              }
              if (resetPlan) {
                resetRemoteBranchCas(ctx.repoRoot, activeRec.state.branch, resetPlan.fromSha, resetPlan.toSha);
                branchResetDone = true;
              }
              return hookResult;
            },
          });
          published = pubRes.pushed;
          pubBranch = pubRes.branch;
          pubCommitSha = pubRes.commitSha;
          syncWarnings.push(...pubRes.warnings);
        } else {
          applyMulticaChangePriority(
            inspection.config,
            inspection.remote.id,
            targetPriority,
            inspection.remote.priority,
            ctx.repoRoot,
            { target: `change/${activeRec.id}`, action: "change update --urgency" },
          );
          if (resetPlan) {
            resetRemoteBranchCas(ctx.repoRoot, activeRec.state.branch, resetPlan.fromSha, resetPlan.toSha);
            branchResetDone = true;
          }
        }
        multicaPriority = targetPriority;
      } catch (err: unknown) {
        const committedLocally = hasTouchedDiff && getLocalRefSha(ctx.docDir, "HEAD") !== docHeadBefore;
        if (!committedLocally) {
          restoreFileBackups(ctx.docDir, backups);
          if (branchResetDone && resetPlan) {
            try {
              resetRemoteBranchCas(ctx.repoRoot, activeRec.state.branch, resetPlan.toSha, resetPlan.fromSha);
            } catch {
              // preserve original error
            }
          }
          throw err;
        }
        const errCode = err instanceof SpecTrailError ? err.code : "GIT_ERROR";
        throw new SpecTrailError({
          code: errCode,
          exitCode: 2,
          retryable: true,
          completedSteps: [`committed local update for ${DOCS_REL_DIR}/${activeRec.relJsonPath}`],
          nextCommand: "cli doc publish",
          message: `已在本地提交 Change \`${activeRec.id}\` 更新，但推送文档仓失败：${(err as Error).message}。请稍后执行 \`cli doc publish\` 补推。`,
        });
      }
    }

    const finalNext = reloadJsonIfExists(activeRec.absJsonPath, cleanedNext);
    const trailDir = `${DOCS_REL_DIR}/${activeRec.relDir}`;
    const pushNote = published ? `（已同步推送至 \`${pubBranch}@${pubCommitSha}\`）` : "";
    const lines = [`已更新 Change \`${activeRec.id}\`${pushNote}`];
    if (inputs.title !== undefined) lines.push(`- 标题：${finalNext.title}`);
    if (inputs.parentRaw !== undefined) lines.push(`- 父 Change：${finalNext.parent ? `\`${finalNext.parent}\`` : "无"}`);
    if (inputs.topicRaw !== undefined || oldState.topic !== finalNext.topic) {
      lines.push(`- 所属 Topic：${finalNext.topic ? `\`${finalNext.topic}\`` : "无"}`);
    }
    if (inputs.dependsOnRaw !== undefined) lines.push(`- 依赖：${finalNext.dependsOn?.join(", ") || "无"}`);
    if (inputs.typesRaw !== undefined) lines.push(`- 类型：${finalNext.types?.join(", ") || "无"}`);
    if (inputs.urgencyRaw !== undefined) {
      const prioSuffix = multicaPriority !== undefined ? `（Multica priority: ${multicaPriority}）` : "";
      lines.push(`- 优先级：${finalNext.urgency ?? "无"}${prioSuffix}`);
    }
    if (syncedDescendants.length > 0) lines.push(`- 已递归同步子 Change Topic：${syncedDescendants.join(", ")}`);
    if (syncedSpikes.length > 0) lines.push(`- 已同步关联 Spike Topic：${syncedSpikes.join(", ")}`);
    lines.push(`- Trail 目录：\`${trailDir}\``);
    appendMulticaWarnings(lines, syncWarnings);

    return {
      text: lines.join("\n"),
      json: {
        change: finalNext,
        targetBranch: newTarget,
        syncedDescendants,
        syncedSpikes,
        trailDir,
        ...(inputs.urgencyRaw !== undefined ? { published } : {}),
        ...(multicaPriority !== undefined ? { multicaPriority } : {}),
        ...(syncWarnings.length > 0 ? { warnings: syncWarnings } : {}),
      },
    };
  });
}
