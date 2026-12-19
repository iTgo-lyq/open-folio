import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  PROTOTYPES_FILENAME,
  SpecTrailError,
  assertDirectChildrenClosed,
  assertStoreHealthy,
  buildArchiveDirName,
  deleteAndPublishTrail,
  deleteMulticaEntityIssue,
  deleteRemoteBranchCas,
  fetchBranch,
  findActiveChange,
  findPrototypeReferencesByRelDir,
  getAheadBehind,
  getDirtyEntries,
  getLocalRefSha,
  loadStore,
  moveAndPublishTrail,
  moveDir,
  planPrototypeIdRewrite,
  pruneEmptyKeys,
  removeDir,
  resolveChangeTargetBranch,
  resolveDependencyStatus,
  runGit,
  updateChangeArrayField,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type ExtraFileRewrite,
  type StoredRecord,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import {
  buildParentChildrenRewrite,
  deleteEmptyLocalBranchCas,
  inspectUntouchedChangeBranch,
} from "./branch-guard.js";
import {
  appendMulticaWarnings,
  buildMulticaTargetsBeforeCommit,
  reloadJsonIfExists,
} from "../../multica-hook.js";
import { resolveChangeId } from "./shared.js";

function assertArchiveCodeWorkspaceClean(repoRoot: string, currentBranch: string | null, expectedBranch: string): void {
  if (currentBranch !== expectedBranch) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `请在 \`${expectedBranch}\` 对应工作区执行归档（当前分支为 \`${currentBranch ?? "(detached)"}\`）。`,
    });
  }
  const codeDirty = getDirtyEntries(repoRoot);
  if (codeDirty.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码工作区存在 ${codeDirty.length} 个未提交改动，请先提交并推送后再归档。`,
    });
  }
  const fCodeRes = fetchBranch(repoRoot, expectedBranch);
  const hasRemoteBranch = fCodeRes.status === 0 && getLocalRefSha(repoRoot, `origin/${expectedBranch}`) !== null;
  if (!hasRemoteBranch) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码分支 \`${expectedBranch}\` 尚未推送至远端，请先 \`git push -u origin ${expectedBranch}\` 后再归档。`,
    });
  }
  const { ahead, behind } = getAheadBehind(repoRoot, "HEAD", `origin/${expectedBranch}`, true);
  if (ahead > 0 || behind > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码分支 \`${expectedBranch}\` 未与远端同步（领先 ${ahead} / 落后 ${behind}），请先同步并推送代码后再归档。`,
    });
  }
}

export async function changeArchive(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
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

    // Gate 1: status === active && stage === accept (P0-2).
    if (rec.state.status !== "active" || rec.state.stage !== "accept") {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 当前为 \`${rec.state.status}/${rec.state.stage}\`，必须处于 \`active/accept\` 阶段方可归档。`,
        nextCommand: rec.state.stage === "execute" ? `cli change stage --id ${id} --to accept` : undefined,
      });
    }

    // Gate 2: Re-verify all direct children are closed (P0-15).
    assertDirectChildrenClosed(store, rec.state, "归档");

    // Gate 3: Current code workspace branch must match change.branch, clean & pushed (P0-2).
    assertArchiveCodeWorkspaceClean(ctx.repoRoot, ctx.branch, rec.state.branch);

    // Gate 4: All dependsOn Changes must resolve to latest `merged` with no pending `archived` (P0-13).
    const unmergedDeps: string[] = [];
    for (const depId of rec.state.dependsOn ?? []) {
      const depStatus = resolveDependencyStatus(store, depId);
      if (!depStatus.satisfied) {
        unmergedDeps.push(`\`${depId}\`(${depStatus.label})`);
      }
    }
    if (unmergedDeps.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `前置依赖尚未全部合入交付（merged），禁止归档：${unmergedDeps.join("、")}。`,
      });
    }

    // Gate 5: No active linked Spikes.
    const activeSpikes = store.activeSpikes.filter((s) => s.state.change === id);
    if (activeSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 仍有活跃关联 Spike，请先归档全部 Spike：${activeSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }

    // Gate 6: PR URL must be registered.
    const prUrl = rec.state.pr;
    if (!prUrl) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 尚未登记 PR，请先创建 PR 并运行 \`cli change register-pr --url <url>\`。`,
        nextCommand: `cli change register-pr --id ${id} --url <url>`,
      });
    }

    const archiveDirName = buildArchiveDirName(ctx.docDir, "changes", id);
    const archiveRelDir = `archive/changes/${archiveDirName}`;
    const archivedState: ChangeState = pruneEmptyKeys({
      ...rec.state,
      stage: "archive",
      substage: undefined,
      status: "archived",
    });

    const protoPlan = planPrototypeIdRewrite(ctx.docDir, "change", id, archiveDirName);
    const extraFileRewrites: ExtraFileRewrite[] =
      protoPlan.changed && protoPlan.originalContent !== undefined && protoPlan.nextContent !== undefined
        ? [{ relPath: PROTOTYPES_FILENAME, originalContent: protoPlan.originalContent, nextContent: protoPlan.nextContent }]
        : [];

    const pubRes = await moveAndPublishTrail({
      docDir: ctx.docDir,
      docBranch: ctx.workflow.documentRepo.branch,
      docRepository: ctx.workflow.documentRepo.repository,
      scope: makeActiveScope("change", id),
      fromRelDir: rec.relDir,
      toRelDir: archiveRelDir,
      jsonFileName: "change.json",
      originalState: { ...rec.state },
      nextState: archivedState,
      commitMessage: `${id}: archive Change (pending merge)`,
      maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
      extraFileRewrites,
      beforeCommit: buildMulticaTargetsBeforeCommit(
        { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
        [{ kind: "change", target: archiveDirName }],
      ),
    });

    const finalArchivedState = reloadJsonIfExists(join(ctx.docDir, archiveRelDir, "change.json"), archivedState);
    const archiveTrail = `${DOCS_REL_DIR}/${archiveRelDir}`;
    try {
      await runtime.platform.setPrDraft(prUrl, false, { cwd: ctx.repoRoot });
    } catch (err: unknown) {
      // P1-11: Exit code 2 uses SpecTrailError so `--json` strictly emits structured `{ ok: false, error }`!
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        exitCode: 2,
        retryable: true,
        completedSteps: [`archived Change to ${archiveTrail}`, "published doc repo"],
        message: `已归档并发布 Change \`${id}\`（${archiveTrail}），但自动将 PR 转为非草稿失败：${(err as Error).message}。请手动在 PR 平台将 ${prUrl} 切换为 Ready for review。`,
      });
    }

    const lines = [
      `已归档 Change \`${id}\`（状态：\`archived\`，待合入）`,
      `- 归档 Trail：\`${archiveTrail}\``,
      `- PR：${prUrl}（已转为非草稿，等待评审合入）`,
    ];
    if (protoPlan.changed) {
      lines.push(`- 已同步更新 \`${PROTOTYPES_FILENAME}\` 中 ${protoPlan.count} 处引用为 \`${archiveDirName}\``);
    }
    appendMulticaWarnings(lines, pubRes.warnings);

    return {
      text: lines.join("\n"),
      json: {
        change: finalArchivedState,
        archiveTrail,
        pr: prUrl,
        prReadyMarked: true,
        prototypesRewritten: protoPlan.count,
        ...(pubRes.warnings.length > 0 ? { warnings: pubRes.warnings } : {}),
      },
    };
  });
}

export async function changeCancel(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    mode: { type: "string" },
    reason: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const mode = requireStringFlag(parsed, "mode", "delete|keep");
  if (mode !== "delete" && mode !== "keep") {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `--mode 必须为 delete 或 keep，收到 "${mode}"。` });
  }
  const reason = getStringFlag(parsed, "reason")?.trim();
  if (mode === "keep" && !reason) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: "--mode keep 必须提供 --reason <取消原因>。" });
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
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到可取消的活跃或待合入 Change \`${id}\`。` });
    }

    const blockingChildren = [
      ...store.activeChanges.filter((c) => c.state.parent === id),
      ...store.archivedChanges.filter((c) => c.state.parent === id && c.state.status === "archived"),
    ];
    if (blockingChildren.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 下仍有活跃或待合入子项，请先处理或改挂：${blockingChildren.map((c) => `\`${c.id}\``).join("、")}。`,
      });
    }
    const blockingSpikes = store.activeSpikes.filter((s) => s.state.change === id);
    if (blockingSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 下仍有活跃关联 Spike，请先归档或解绑：${blockingSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }
    const inboundDeps = store.activeChanges.filter((c) => c.id !== id && (c.state.dependsOn ?? []).includes(id));
    if (inboundDeps.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 正被其他活跃 Change 依赖（dependsOn），请先解除依赖：${inboundDeps.map((c) => `\`${c.id}\``).join("、")}。`,
      });
    }

    const detachFromParent = () => {
      if (!rec.state.parent) return;
      const parentRec = findActiveChange(store, rec.state.parent);
      if (parentRec) updateChangeArrayField(parentRec, "children", "remove", id);
    };

    if (mode === "delete") {
      // Offline prototype reference guard BEFORE calling remote PR platform.
      const protoRefs = findPrototypeReferencesByRelDir(ctx.docDir, "change", rec.relDir);
      if (protoRefs.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Change \`${id}\` 仍被 \`${DOCS_REL_DIR}/${PROTOTYPES_FILENAME}\` 中的原型引用（${protoRefs.map((p) => `\`${p.id}\``).join("、")}），请先摘除对应引用，或改用 \`--mode keep\` 保留归档。`,
        });
      }

      // P0-16: Verify BOTH `pr` AND all `previousPrs` are CLOSED (none OPEN or MERGED).
      const allPrs = [...new Set([rec.state.pr, ...(rec.state.previousPrs ?? [])].filter((u): u is string => Boolean(u)))];
      for (const prUrl of allPrs) {
        const prState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
        if (prState.state !== "CLOSED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Change \`${id}\` 关联的 PR 状态为 ${prState.state}（${prUrl}），--mode delete 要求全部已登记 PR（含历史 previousPrs）均已关闭且未向业务仓合入代码。`,
          });
        }
      }

      // Path A: Active Change whose business branch is completely untouched -> atomic Trail delete + publish + CAS delete empty branch.
      if (!rec.archived) {
        const targetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);
        const branchCheck = inspectUntouchedChangeBranch(ctx.repoRoot, rec, targetBranch, {
          throwOnFetchError: false,
        });
        if (branchCheck.untouched) {
          const trackedInHead =
            runGit(ctx.docDir, ["ls-tree", "-r", "--name-only", "HEAD", "--", rec.relDir], {
              allowNonZero: true,
            }).stdout.trim().length > 0;

          let published = false;
          let pubBranch = ctx.workflow.documentRepo.branch;
          let pubCommitSha = "";

          if (!trackedInHead) {
            // Purely local unpublished draft: no doc-repo commit/push needed; detach locally even if parent is unpublished or has sibling drafts.
            detachFromParent();
            removeDir(rec.absDir);
          } else {
            const scopes: DocScope[] = [makeActiveScope("change", id)];
            const extraFileRewrites: ExtraFileRewrite[] = [];
            const parentRec = rec.state.parent ? findActiveChange(store, rec.state.parent) : undefined;
            if (parentRec) {
              const parentDirty = getDirtyEntries(ctx.docDir).some((e) => e.path === parentRec.relJsonPath);
              const built = buildParentChildrenRewrite(ctx.docDir, parentRec, id, null, parentDirty);
              if (built) {
                if (parentDirty && !built.rewrite.allowDirty) {
                  throw new SpecTrailError({
                    code: "GATE_FAILED",
                    message: `检测到父 Change \`${DOCS_REL_DIR}/${parentRec.relJsonPath}\` 存在其他未提交本地改动，请先发布或清理后再执行删除。`,
                  });
                }
                extraFileRewrites.push(built.rewrite);
              }
            }

            const docHeadBefore = getLocalRefSha(ctx.docDir, "HEAD");
            let pubRes;
            try {
              pubRes = await deleteAndPublishTrail({
                docDir: ctx.docDir,
                docBranch: ctx.workflow.documentRepo.branch,
                docRepository: ctx.workflow.documentRepo.repository,
                scopes,
                targetRelDir: rec.relDir,
                commitMessage: `${id}: cancel and delete Change`,
                maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
                extraFileRewrites,
              });
            } catch (docErr: unknown) {
              const committedLocally = getLocalRefSha(ctx.docDir, "HEAD") !== docHeadBefore;
              if (committedLocally) {
                const errCode = docErr instanceof SpecTrailError ? docErr.code : "GIT_ERROR";
                throw new SpecTrailError({
                  code: errCode,
                  exitCode: 2,
                  retryable: true,
                  completedSteps: [`committed local doc deletion for ${DOCS_REL_DIR}/${rec.relDir}`],
                  nextCommand: "cli doc publish",
                  message: `已在本地提交 Change \`${id}\` 删除，但推送文档仓失败（尚未删除远端分支 \`origin/${rec.state.branch}\`）：${(docErr as Error).message}。请先完成文档仓推送，再手工清理空分支 \`origin/${rec.state.branch}\`。`,
                });
              }
              throw docErr;
            }
            published = pubRes.pushed;
            pubBranch = pubRes.branch;
            pubCommitSha = pubRes.commitSha;
          }

          if (branchCheck.localBranchSha) {
            deleteEmptyLocalBranchCas(ctx.repoRoot, rec.state.branch, branchCheck.localBranchSha);
          }
          if (branchCheck.remoteBranchSha) {
            const delRes = deleteRemoteBranchCas(ctx.repoRoot, rec.state.branch, branchCheck.remoteBranchSha);
            if (delRes.status !== 0) {
              throw new SpecTrailError({
                code: "GIT_ERROR",
                exitCode: 2,
                retryable: true,
                completedSteps: [
                  `deleted Trail ${DOCS_REL_DIR}/${rec.relDir}`,
                  ...(published ? ["published doc repo deletion"] : []),
                ],
                message: `已删除 Change \`${id}\` Trail${published ? "并发布文档仓" : ""}，但删除远端空分支 \`origin/${rec.state.branch}\` 失败（可能发生并发推送或网络错误）：${delRes.stderr.trim() || delRes.stdout.trim()}。请人工核实后清理。`,
              });
            }
          }

          const delMultica = deleteMulticaEntityIssue(
            { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
            {
              kind: "change",
              id,
              multica: rec.state.multica,
              archived: rec.archived,
              allowPropertyFallback: trackedInHead,
            },
          );
          const outLines = [
            `已删除取消 Change \`${id}\``,
            `- 文档仓：已删除 \`${DOCS_REL_DIR}/${rec.relDir}\`${published ? ` 并推送至 \`${pubBranch}@${pubCommitSha}\`` : "（纯本地未发布草稿，无需推送）"}`,
            `- 分支：已自动清理未变更空分支 \`${rec.state.branch}\`${branchCheck.remoteBranchSha ? `（含远端 \`origin/${rec.state.branch}\`）` : ""}`,
          ];
          appendMulticaWarnings(outLines, delMultica.warnings);

          return {
            text: outLines.join("\n"),
            json: {
              id,
              mode: "delete",
              branch: rec.state.branch,
              branchDeleted: true,
              published,
              ...(delMultica.warnings.length > 0 ? { warnings: delMultica.warnings } : {}),
            },
          };
        }
      }

      // Path B: Branch has commits/worktree/PR or record is archived -> delete local Trail only and remind manual branch cleanup.
      detachFromParent();
      removeDir(rec.absDir);
      const delMultica = deleteMulticaEntityIssue(
        { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
        {
          kind: "change",
          id,
          multica: rec.state.multica,
          archived: rec.archived,
          allowPropertyFallback: true,
        },
      );
      const outLines = [
        `已删除取消 Change \`${id}\``,
        `- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`,
      ];
      appendMulticaWarnings(outLines, delMultica.warnings);
      return {
        text: outLines.join("\n"),
        json: {
          id,
          mode: "delete",
          branch: rec.state.branch,
          branchDeleted: false,
          published: false,
          ...(delMultica.warnings.length > 0 ? { warnings: delMultica.warnings } : {}),
        },
      };
    }

    const next: ChangeState = pruneEmptyKeys({
      ...rec.state,
      substage: undefined,
      status: "cancelled",
      cancelReason: reason,
    });
    const archiveDirName = rec.archived ? rec.dirName : buildArchiveDirName(ctx.docDir, "changes", id);
    // Validate & plan prototypes.json rewrite BEFORE mutating directories (fail-honest on malformed prototypes.json).
    const protoPlan = rec.archived
      ? planPrototypeIdRewrite(ctx.docDir, "change", id, archiveDirName, { onlyMatchingRelDir: rec.relDir })
      : planPrototypeIdRewrite(ctx.docDir, "change", id, archiveDirName);

    if (rec.archived) {
      writeJsonClean(rec.absJsonPath, next);
    } else {
      const destAbs = join(ctx.docDir, "archive", "changes", archiveDirName);
      writeJsonClean(rec.absJsonPath, next);
      moveDir(rec.absDir, destAbs);
    }
    if (protoPlan.changed && protoPlan.nextContent !== undefined) {
      writeFileSync(join(ctx.docDir, PROTOTYPES_FILENAME), protoPlan.nextContent, "utf8");
    }
    detachFromParent();

    const archiveTrail = `${DOCS_REL_DIR}/archive/changes/${archiveDirName}`;
    const lines = [
      `已取消 Change \`${id}\`（保留归档）`,
      `- 归档 Trail：\`${archiveTrail}\``,
      `- 原因：${reason}`,
    ];
    if (protoPlan.changed) {
      const publishTarget = rec.archived ? archiveDirName : id;
      lines.push(
        `- 已同步更新 \`${PROTOTYPES_FILENAME}\` 中 ${protoPlan.count} 处引用为 \`${archiveDirName}\`（发布时请一并包含 \`--scope change/${publishTarget},prototypes\`）`,
      );
    }
    lines.push(
      `- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`,
    );
    return {
      text: lines.join("\n"),
      json: { change: next, mode: "keep", archiveTrail, prototypesRewritten: protoPlan.count },
    };
  });
}
