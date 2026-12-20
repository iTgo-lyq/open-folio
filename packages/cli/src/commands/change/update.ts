import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertStoreHealthy,
  detectWaitGraphCycle,
  fetchBranch,
  findActiveChange,
  findActiveTopic,
  findAnyChange,
  findAnyTopic,
  findArchivedChanges,
  getActiveDescendantChanges,
  getLocalRefSha,
  getRemoteBranchSha,
  loadStore,
  localBranchExists,
  pruneEmptyKeys,
  resetRemoteBranchCas,
  resolveChangeTargetBranch,
  revCount,
  updateChangeArrayField,
  validateChange,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type LoadedStore,
  type SpikeState,
  type StoredRecord,
  type Urgency,
  type WorkflowConfig,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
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

/** P0-2: Checks all fetches strictly and uses the exact same fetched SHA for revCount and CAS lease. */
function alignOrGuardTargetBranchChange(
  repoRoot: string,
  rec: StoredRecord<ChangeState>,
  oldTarget: string,
  newTarget: string,
  force: boolean,
): void {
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
    resetRemoteBranchCas(repoRoot, rec.state.branch, checkedRemoteBranchSha, newTargetSha);
  }
}

function syncParentAndDescendantLinks(
  store: LoadedStore,
  rec: StoredRecord<ChangeState>,
  oldState: ChangeState,
  cleanedNext: ChangeState,
): { syncedDescendants: string[]; syncedSpikes: string[] } {
  if (oldState.parent !== cleanedNext.parent) {
    if (oldState.parent) {
      const oldParent = findActiveChange(store, oldState.parent);
      if (oldParent) updateChangeArrayField(oldParent, "children", "remove", rec.id);
    }
    if (cleanedNext.parent) {
      const newParent = findActiveChange(store, cleanedNext.parent);
      if (newParent) updateChangeArrayField(newParent, "children", "add", rec.id);
    }
  }

  const syncedDescendants: string[] = [];
  const syncedSpikes: string[] = [];
  if (oldState.topic !== cleanedNext.topic) {
    const descendants = getActiveDescendantChanges(store, rec.id);
    const affectedChangeIds = new Set<string>([rec.id, ...descendants.map((d) => d.id)]);

    for (const desc of descendants) {
      if (desc.state.topic !== cleanedNext.topic) {
        const upd: ChangeState = pruneEmptyKeys({ ...desc.state, topic: cleanedNext.topic });
        writeJsonClean(desc.absJsonPath, upd);
        syncedDescendants.push(desc.id);
      }
    }
    for (const sp of store.activeSpikes) {
      if (sp.state.change && affectedChangeIds.has(sp.state.change) && sp.state.topic !== cleanedNext.topic) {
        const upd: SpikeState = pruneEmptyKeys({ ...sp.state, topic: cleanedNext.topic });
        writeJsonClean(sp.absJsonPath, upd);
        syncedSpikes.push(sp.id);
      }
    }
  }

  return { syncedDescendants, syncedSpikes };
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
    const cleanedNext = buildUpdatedActiveState(activeRec, store, inputs);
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

    const oldTarget = resolveChangeTargetBranch(oldState, store, ctx.workflow);
    const newTarget = resolveChangeTargetBranch(cleanedNext, store, ctx.workflow);
    if (oldTarget !== newTarget) {
      alignOrGuardTargetBranchChange(ctx.repoRoot, activeRec, oldTarget, newTarget, inputs.force);
    }

    writeJsonClean(activeRec.absJsonPath, cleanedNext);
    const { syncedDescendants, syncedSpikes } = syncParentAndDescendantLinks(store, activeRec, oldState, cleanedNext);

    const trailDir = `${DOCS_REL_DIR}/${activeRec.relDir}`;
    const lines = [`已更新 Change \`${activeRec.id}\``];
    if (inputs.title !== undefined) lines.push(`- 标题：${cleanedNext.title}`);
    if (inputs.parentRaw !== undefined) lines.push(`- 父 Change：${cleanedNext.parent ? `\`${cleanedNext.parent}\`` : "无"}`);
    if (inputs.topicRaw !== undefined || oldState.topic !== cleanedNext.topic) {
      lines.push(`- 所属 Topic：${cleanedNext.topic ? `\`${cleanedNext.topic}\`` : "无"}`);
    }
    if (inputs.dependsOnRaw !== undefined) lines.push(`- 依赖：${cleanedNext.dependsOn?.join(", ") || "无"}`);
    if (inputs.typesRaw !== undefined) lines.push(`- 类型：${cleanedNext.types?.join(", ") || "无"}`);
    if (inputs.urgencyRaw !== undefined) lines.push(`- 优先级：${cleanedNext.urgency ?? "无"}`);
    if (syncedDescendants.length > 0) lines.push(`- 已递归同步子 Change Topic：${syncedDescendants.join(", ")}`);
    if (syncedSpikes.length > 0) lines.push(`- 已同步关联 Spike Topic：${syncedSpikes.join(", ")}`);
    lines.push(`- Trail 目录：\`${trailDir}\``);

    return {
      text: lines.join("\n"),
      json: { change: cleanedNext, targetBranch: newTarget, syncedDescendants, syncedSpikes, trailDir },
    };
  });
}
