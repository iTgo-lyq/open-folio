import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertActiveIdAvailable,
  assertBranchAbsent,
  assertStoreHealthy,
  createRemoteBranchAtomic,
  deleteRemoteBranchCas,
  detectWaitGraphCycle,
  fetchBranch,
  findActiveChange,
  findActiveTopic,
  findAnyChange,
  getLocalRefSha,
  getRemoteBranchSha,
  isValidId,
  loadStore,
  pruneEmptyKeys,
  removeDir,
  resolveChangeTargetBranch,
  tryResolveRepoLink,
  updateChangeArrayField,
  validateChange,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type LoadedStore,
  type StoredRecord,
  type Urgency,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import { VALID_URGENCY, parseCommaIds, parseTypesJson } from "./shared.js";

function resolveParentAndTopic(
  store: LoadedStore,
  parentId: string | undefined,
  requestedTopicId: string | undefined,
): { parentRec: StoredRecord<ChangeState> | undefined; topicId: string | undefined } {
  const parentRec = parentId ? findActiveChange(store, parentId) : undefined;
  if (parentId && !parentRec) {
    throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃父 Change \`${parentId}\`。` });
  }
  if (parentRec) {
    if (requestedTopicId && requestedTopicId !== parentRec.state.topic) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `存在父 Change \`${parentRec.id}\` 时，topic 由父项推导（${parentRec.state.topic ?? "无"}），禁止指定冲突的 --topic "${requestedTopicId}"。`,
      });
    }
    return { parentRec, topicId: parentRec.state.topic };
  }
  if (requestedTopicId && !findActiveTopic(store, requestedTopicId)) {
    throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${requestedTopicId}\`。` });
  }
  return { parentRec: undefined, topicId: requestedTopicId };
}

export async function changeCreate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    topic: { type: "string" },
    parent: { type: "string" },
    "depends-on": { type: "string" },
    types: { type: "string" },
    urgency: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const id = requireStringFlag(parsed, "id", "Change id");
  const title = requireStringFlag(parsed, "title", "Change 标题");
  const requestedTopicId = getStringFlag(parsed, "topic")?.trim() || undefined;
  const parentId = getStringFlag(parsed, "parent")?.trim() || undefined;
  const dependsOnRaw = getStringFlag(parsed, "depends-on");
  const typesRaw = getStringFlag(parsed, "types");
  const urgencyRaw = getStringFlag(parsed, "urgency")?.trim();

  if (!isValidId(id)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `Change id "${id}" 必须为小写 kebab-case。` });
  }
  if (urgencyRaw !== undefined && !VALID_URGENCY.has(urgencyRaw as Urgency)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--urgency 必须为 urgent | high | normal | low，收到 "${urgencyRaw}"。`,
    });
  }
  const dependsOn = dependsOnRaw !== undefined ? parseCommaIds(dependsOnRaw, "--depends-on") : undefined;
  const types = typesRaw !== undefined ? parseTypesJson(typesRaw) : undefined;

  const targetScopes: DocScope[] = [makeActiveScope("change", id)];
  if (parentId) targetScopes.push(makeActiveScope("change", parentId));
  if (requestedTopicId) targetScopes.push(makeActiveScope("topic", requestedTopicId));

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    assertActiveIdAvailable(store, id);

    const { parentRec, topicId } = resolveParentAndTopic(store, parentId, requestedTopicId);

    for (const depId of dependsOn ?? []) {
      if (depId === id) {
        throw new SpecTrailError({ code: "CYCLE_DETECTED", message: `Change \`${id}\` 不能依赖自身。` });
      }
      if (!findAnyChange(store, depId)) {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `前置依赖 Change \`${depId}\` 不存在（仅允许依赖 Change）。` });
      }
    }

    const branchName = `change/${id}`;
    assertBranchAbsent(ctx.repoRoot, branchName, "创建");

    const state: ChangeState = pruneEmptyKeys({
      schemaVersion: 2 as const,
      id,
      title,
      topic: topicId,
      parent: parentId,
      dependsOn: dependsOn && dependsOn.length > 0 ? dependsOn : undefined,
      branch: branchName,
      stage: "discuss" as const,
      status: "active" as const,
      types: types && types.length > 0 ? types : undefined,
      urgency: urgencyRaw as Urgency | undefined,
    });

    const issues = validateChange(state);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `change.json 校验失败：${issues.join("；")}` });
    }

    const cycle = detectWaitGraphCycle([
      ...store.activeChanges.map((c) => c.state),
      ...store.archivedChanges.map((c) => c.state),
      state,
    ]);
    if (cycle) {
      throw new SpecTrailError({
        code: "CYCLE_DETECTED",
        message: `检测到工作流等待环路，已拒绝创建：${cycle.join(" -> ")}`,
      });
    }

    const targetBranch = resolveChangeTargetBranch(state, store, ctx.workflow);
    const targetRemoteSha = getRemoteBranchSha(ctx.repoRoot, targetBranch);
    if (!targetRemoteSha) {
      throw new SpecTrailError({
        code: "NOT_FOUND",
        message: `目标基线分支 \`origin/${targetBranch}\` 在远端不存在，请先确认上游分支已建立或恢复后再创建。`,
      });
    }
    const fRes = fetchBranch(ctx.repoRoot, targetBranch);
    if (fRes.status !== 0) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法拉取目标基线分支 \`origin/${targetBranch}\`：${fRes.stderr.trim()}`,
      });
    }
    const baseSha = getLocalRefSha(ctx.repoRoot, `origin/${targetBranch}`) ?? targetRemoteSha;

    createRemoteBranchAtomic(ctx.repoRoot, baseSha, branchName);

    const relDir = `changes/${id}`;
    const absDir = join(ctx.docDir, relDir);
    const absJsonPath = join(absDir, "change.json");
    const originalParent = parentRec ? { ...parentRec.state } : null;
    try {
      writeJsonClean(absJsonPath, state);
      if (parentRec) {
        updateChangeArrayField(parentRec, "children", "add", id);
      }
    } catch (writeErr: unknown) {
      // P1-2: Clean up newly created child dir as well as reverting parent JSON & CAS-deleting remote branch.
      removeDir(absDir);
      if (parentRec && originalParent) {
        try {
          writeJsonClean(parentRec.absJsonPath, originalParent);
        } catch {
          // ignore
        }
      }
      const rb = deleteRemoteBranchCas(ctx.repoRoot, branchName, baseSha);
      if (rb.status !== 0) {
        throw new SpecTrailError({
          code: "ROLLBACK_FAILED",
          message: `本地写入 change.json 失败，且自动回滚删除远端分支 \`origin/${branchName}\`（基线 ${baseSha.slice(0, 7)}）亦失败，请人工确认后清理：${(writeErr as Error).message}`,
          completedSteps: [`created remote branch origin/${branchName}`],
        });
      }
      throw writeErr;
    }

    const trailDir = `${DOCS_REL_DIR}/${relDir}`;
    const ownerParts: string[] = [];
    if (topicId) ownerParts.push(`Topic \`${topicId}\``);
    if (parentId) ownerParts.push(`父 Change \`${parentId}\``);

    const link = await tryResolveRepoLink(ctx.repoRoot, ctx.workflow, {
      kind: "change",
      trail: id,
    });

    const lines = [`已创建 Change \`${id}\`（阶段：\`discuss\`）`];
    if (ownerParts.length > 0) lines.push(`- 归属：${ownerParts.join(" / ")}`);
    lines.push(`- 分支：\`${branchName}\`（已建远端 \`origin/${branchName}\`，目标分支：\`${targetBranch}\`）`);
    lines.push(`- Trail 目录：\`${trailDir}\``);
    if (link) lines.push(`- 工作台链接：${link.webUrl}`);

    return {
      text: lines.join("\n"),
      json: {
        change: state,
        targetBranch,
        trailDir,
        ...(link ? { link: { mode: link.mode, shortened: link.shortened, webUrl: link.webUrl } } : {}),
      },
    };
  });
}
