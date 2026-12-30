import { join } from "node:path";
import {
  DEFAULT_MAX_TRAIL_SIZE_MB,
  DOCS_REL_DIR,
  PROTOTYPES_FILENAME,
  SpecTrailError,
  assertActiveIdAvailable,
  assertBranchAbsent,
  assertDocCheckoutHealthy,
  assertNoRelatedDirtyScopes,
  assertStoreHealthy,
  checkTrailSizeLimit,
  createMediaStorageAdapter,
  createRemoteBranchAtomic,
  deleteRemoteBranchCas,
  detectWaitGraphCycle,
  findActiveChange,
  findArchivedChanges,
  findPrototypeReferencesByRelDir,
  formatByteSize,
  getDirtyEntries,
  getLocalRefSha,
  isValidId,
  loadStore,
  moveAndPublishTrail,
  pruneEmptyKeys,
  resolveChangeTargetBranch,
  resolvePrimaryWorktreeRoot,
  tryResolveRepoLink,
  validateChange,
  type ChangeState,
  type DocScope,
  type ExtraFileRewrite,
  type LoadedStore,
  type StoredRecord,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import {
  appendMulticaWarnings,
  buildMulticaTargetsBeforeCommit,
  reloadJsonIfExists,
} from "../../multica-hook.js";
import {
  buildParentChildrenRewrite,
  deleteEmptyLocalBranchCas,
  inspectUntouchedChangeBranch,
} from "./branch-guard.js";

function assertNoInboundReferences(docDir: string, store: LoadedStore, rec: StoredRecord<ChangeState>): void {
  const oldId = rec.id;
  if (rec.state.children && rec.state.children.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${oldId}\` 存在子 Change（${rec.state.children.map((c) => `\`${c}\``).join("、")}），禁止重命名。`,
    });
  }

  const allChanges = [...store.activeChanges, ...store.archivedChanges];
  const referencingChanges: string[] = [];
  for (const other of allChanges) {
    if (other.id === oldId && !other.archived) continue;
    const refs: string[] = [];
    if (other.state.parent === oldId) refs.push("parent");
    if ((other.state.dependsOn ?? []).includes(oldId)) refs.push("dependsOn");
    const isOwnActiveParent = !other.archived && rec.state.parent === other.id;
    if (!isOwnActiveParent && (other.state.children ?? []).includes(oldId)) refs.push("children");
    if (refs.length > 0) {
      const label = other.archived ? other.dirName : other.id;
      referencingChanges.push(`\`${label}\`(${refs.join("/")})`);
    }
  }
  if (referencingChanges.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${oldId}\` 已被其他 Change 引用，禁止重命名：${referencingChanges.join("、")}。`,
    });
  }

  if (rec.state.spikes && rec.state.spikes.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${oldId}\` 已关联 Spike（${rec.state.spikes.map((s) => `\`${s}\``).join("、")}），禁止重命名。`,
    });
  }
  const referencingSpikes = [...store.activeSpikes, ...store.archivedSpikes].filter((s) => s.state.change === oldId);
  if (referencingSpikes.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${oldId}\` 已被 Spike 引用，禁止重命名：${referencingSpikes.map((s) => `\`${s.archived ? s.dirName : s.id}\``).join("、")}。`,
    });
  }

  const protoRefs = findPrototypeReferencesByRelDir(docDir, "change", rec.relDir);
  if (protoRefs.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `Change \`${oldId}\` 已被 \`${DOCS_REL_DIR}/${PROTOTYPES_FILENAME}\` 中的原型引用（${protoRefs.map((p) => `\`${p.id}\``).join("、")}），禁止重命名。`,
    });
  }
}

export async function changeRename(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    to: { type: "string" },
    title: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const oldId = requireStringFlag(parsed, "id", "原 Change id");
  const newId = requireStringFlag(parsed, "to", "新 Change id");
  const titleRaw = getStringFlag(parsed, "title");

  if (!isValidId(oldId)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `原 Change id "${oldId}" 必须为小写 kebab-case。` });
  }
  if (!isValidId(newId)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `新 Change id "${newId}" 必须为小写 kebab-case。` });
  }
  if (oldId === newId) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `新旧 Change id 相同（"${oldId}"），无需重命名。` });
  }
  if (titleRaw !== undefined && !titleRaw.trim()) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: "--title 不能为空。" });
  }

  const targetScopes: DocScope[] = [makeActiveScope("change", oldId), makeActiveScope("change", newId)];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveChange(store, oldId);
    if (!rec) {
      const archived = findArchivedChanges(store, oldId);
      if (archived.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Change \`${oldId}\` 已归档（\`${archived[0]!.dirName}\`），仅活跃 Change 允许重命名。`,
        });
      }
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${oldId}\`。` });
    }

    assertActiveIdAvailable(store, newId);
    const oldBranch = rec.state.branch;
    const newBranch = `change/${newId}`;
    assertBranchAbsent(ctx.repoRoot, newBranch, "重命名");

    // Verify parent (if any) is active so we never mutate read-only archived parent JSON.
    let parentRec: StoredRecord<ChangeState> | undefined;
    if (rec.state.parent) {
      parentRec = findActiveChange(store, rec.state.parent);
      if (!parentRec) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Change \`${oldId}\` 的父 Change \`${rec.state.parent}\` 非活跃状态，禁止重命名。`,
        });
      }
    }

    assertNoInboundReferences(ctx.docDir, store, rec);

    const nextState: ChangeState = pruneEmptyKeys({
      ...rec.state,
      id: newId,
      branch: newBranch,
      ...(titleRaw !== undefined ? { title: titleRaw.trim() } : {}),
    });
    const stateIssues = validateChange(nextState);
    if (stateIssues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `重命名后的 change.json 校验失败：${stateIssues.join("；")}` });
    }

    const dirtySet = new Set(getDirtyEntries(ctx.docDir).map((e) => e.path));
    const extraFileRewrites: ExtraFileRewrite[] = [];
    const extraScopes: DocScope[] = [makeActiveScope("change", newId)];
    let nextParentState: ChangeState | null = null;

    if (parentRec) {
      const parentDirty = dirtySet.has(parentRec.relJsonPath);
      const built = buildParentChildrenRewrite(ctx.docDir, parentRec, oldId, newId, parentDirty);
      if (built) {
        if (parentDirty && !built.rewrite.allowDirty) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `检测到父 Change \`${DOCS_REL_DIR}/${parentRec.relJsonPath}\` 存在其他未提交本地改动，请先发布或清理后再执行重命名。`,
          });
        }
        const parentIssues = validateChange(built.nextParentState);
        if (parentIssues.length > 0) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `父 Change \`${parentRec.id}\` 更新校验失败：${parentIssues.join("；")}`,
          });
        }
        extraFileRewrites.push(built.rewrite);
        nextParentState = built.nextParentState;
      }
    }

    const simulatedStates: ChangeState[] = [
      ...store.activeChanges.map((c) => {
        if (c.id === oldId) return nextState;
        if (parentRec && nextParentState && c.id === parentRec.id) return nextParentState;
        return c.state;
      }),
      ...store.archivedChanges.map((c) => c.state),
    ];
    const cycle = detectWaitGraphCycle(simulatedStates);
    if (cycle) {
      throw new SpecTrailError({
        code: "CYCLE_DETECTED",
        message: `检测到工作流等待环路，已拒绝重命名：${cycle.join(" -> ")}`,
      });
    }

    const targetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);
    const branchCheck = inspectUntouchedChangeBranch(ctx.repoRoot, rec, targetBranch);
    if (!branchCheck.untouched) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${oldId}\` 业务仓库分支已有变更，禁止重命名：${branchCheck.reasons.join("；")}。`,
      });
    }

    // Doc-repo pre-checks BEFORE creating the new remote branch.
    assertDocCheckoutHealthy(ctx.docDir, ctx.workflow.documentRepo.branch, ctx.workflow.documentRepo.repository);
    const maxTrailSizeMb = ctx.workflow.maxTrailSizeMb ?? DEFAULT_MAX_TRAIL_SIZE_MB;
    const sizeCheck = checkTrailSizeLimit(ctx.docDir, rec.relDir, maxTrailSizeMb);
    if (!sizeCheck.ok) {
      const topLines = sizeCheck.topFiles.map(
        (f) => `  - ${DOCS_REL_DIR}/${rec.relDir}/${f.relPath}（${formatByteSize(f.bytes)}）`,
      );
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: [
          `Trail 目录 \`${DOCS_REL_DIR}/${rec.relDir}\` 总体积为 ${formatByteSize(sizeCheck.totalBytes)}，超过上限 ${maxTrailSizeMb} MB，已中止重命名。`,
          ...(topLines.length > 0 ? ["占用最大的文件：", ...topLines] : []),
        ].join("\n"),
      });
    }

    const toRelDir = `changes/${newId}`;
    const commitMessage = `${oldId}: rename Change to ${newId}`;
    const checkScopes = [makeActiveScope("change", oldId)];
    const checkPrefixes = [rec.relDir, toRelDir, ...extraFileRewrites.map((r) => r.relPath)];
    assertNoRelatedDirtyScopes(ctx.docDir, checkScopes, commitMessage, checkPrefixes);

    const mediaGate = ctx.workflow.mediaStorage
      ? (() => {
          const primaryRoot = resolvePrimaryWorktreeRoot(ctx.repoRoot);
          const adapter = createMediaStorageAdapter(ctx.workflow.mediaStorage, primaryRoot);
          return {
            provider: adapter.provider,
            credentials: adapter.checkCredentials(),
          };
        })()
      : undefined;

    // Step 1: Atomically create new remote branch at latest target baseline.
    createRemoteBranchAtomic(ctx.repoRoot, branchCheck.targetSha, newBranch);

    // Step 2: Move & publish Trail. Distinguish pre-commit failure (rollback new branch) vs post-commit push failure (keep new branch).
    const docHeadBefore = getLocalRefSha(ctx.docDir, "HEAD");
    let pubWarnings: string[] = [];
    try {
      const pubRes = await moveAndPublishTrail({
        docDir: ctx.docDir,
        docBranch: ctx.workflow.documentRepo.branch,
        docRepository: ctx.workflow.documentRepo.repository,
        scope: makeActiveScope("change", oldId),
        extraScopes,
        fromRelDir: rec.relDir,
        toRelDir,
        jsonFileName: "change.json",
        originalState: { ...rec.state },
        nextState,
        commitMessage,
        maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
        extraFileRewrites,
        mediaGate,
        beforeCommit: buildMulticaTargetsBeforeCommit(
          { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow, action: "change rename" },
          [{ kind: "change", target: newId, syncBindingProperty: true }],
        ),
        notifyOpenfolio: {
          repoRoot: ctx.repoRoot,
          workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
          integrationBranch: ctx.workflow.integrationBranch,
        },
      });
      pubWarnings = pubRes.warnings;
    } catch (docErr: unknown) {
      const committedLocally = getLocalRefSha(ctx.docDir, "HEAD") !== docHeadBefore;
      if (!committedLocally) {
        const rb = deleteRemoteBranchCas(ctx.repoRoot, newBranch, branchCheck.targetSha);
        if (rb.status !== 0) {
          throw new SpecTrailError({
            code: "ROLLBACK_FAILED",
            completedSteps: [`created remote branch origin/${newBranch}`],
            message: `迁移并发布文档仓失败，且自动回滚删除新远端分支 \`origin/${newBranch}\`（基线 ${branchCheck.targetSha.slice(0, 7)}）亦失败，请人工确认后清理：${(docErr as Error).message}`,
          });
        }
        throw docErr;
      }

      const errCode = docErr instanceof SpecTrailError ? docErr.code : "GIT_ERROR";
      throw new SpecTrailError({
        code: errCode,
        exitCode: 2,
        retryable: true,
        completedSteps: [
          `created remote branch origin/${newBranch}`,
          `committed local doc rename ${oldId} -> ${newId}`,
        ],
        nextCommand: "cli doc publish",
        message: `已建远端新分支 \`origin/${newBranch}\` 并在本地提交文档仓重命名，但推送文档仓失败（已保留新分支防脑裂）：${(docErr as Error).message}。请先完成文档仓推送，再手工清理旧远端分支 \`origin/${oldBranch}\`。`,
      });
    }

    // Step 3: Clean up old empty remote & local branches via CAS.
    if (branchCheck.localBranchSha) {
      deleteEmptyLocalBranchCas(ctx.repoRoot, oldBranch, branchCheck.localBranchSha);
    }
    if (branchCheck.remoteBranchSha) {
      const delRes = deleteRemoteBranchCas(ctx.repoRoot, oldBranch, branchCheck.remoteBranchSha);
      if (delRes.status !== 0) {
        throw new SpecTrailError({
          code: "GIT_ERROR",
          exitCode: 2,
          retryable: true,
          completedSteps: [
            `created remote branch origin/${newBranch}`,
            `published doc rename ${oldId} -> ${newId}`,
          ],
          message: `已完成 Change \`${oldId}\` -> \`${newId}\` 重命名并发布文档仓，但删除旧远端分支 \`origin/${oldBranch}\` 失败（可能发生并发推送或网络错误）：${delRes.stderr.trim() || delRes.stdout.trim()}。请人工核实后清理旧分支。`,
        });
      }
    }

    const finalNextState = reloadJsonIfExists(join(ctx.docDir, toRelDir, "change.json"), nextState);
    const trailDir = `${DOCS_REL_DIR}/${toRelDir}`;
    const link = await tryResolveRepoLink(ctx.repoRoot, ctx.workflow, {
      kind: "change",
      trail: newId,
    });
    const lines = [
      `已重命名 Change \`${oldId}\` -> \`${newId}\``,
      `- 标题：${finalNextState.title}`,
      `- 分支：\`${oldBranch}\` -> \`${newBranch}\`（已切换远端分支并清理旧空分支，目标分支：\`${targetBranch}\`）`,
      `- Trail 目录：\`${trailDir}\`（已自动发布文档仓）`,
    ];
    if (parentRec && nextParentState) {
      lines.push(`- 已同步更新父 Change \`${parentRec.id}\` 的 children`);
    }
    if (link) lines.push(`- 工作台链接：${link.webUrl}`);
    appendMulticaWarnings(lines, pubWarnings);

    return {
      text: lines.join("\n"),
      json: {
        change: finalNextState,
        oldId,
        newId,
        oldBranch,
        newBranch,
        targetBranch,
        trailDir,
        parentUpdated: parentRec && nextParentState ? parentRec.id : null,
        ...(link ? { link: { mode: link.mode, shortened: link.shortened, webUrl: link.webUrl } } : {}),
        ...(pubWarnings.length > 0 ? { warnings: pubWarnings } : {}),
      },
    };
  });
}
