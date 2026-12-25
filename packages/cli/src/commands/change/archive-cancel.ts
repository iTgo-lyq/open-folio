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
  detectModifiedManagedSubmodules,
  doesPrUrlMatchRepo,
  fetchBranch,
  findActiveChange,
  findPrototypeReferencesByRelDir,
  getDirtyEntries,
  getLocalRefSha,
  getManagedSubmodules,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  loadStore,
  moveAndPublishTrail,
  moveDir,
  planPrototypeIdRewrite,
  pruneEmptyKeys,
  readOriginUrl,
  removeDir,
  resolveChangeTargetBranch,
  resolveDependencyStatus,
  resolveSubmoduleTargetBranch,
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
import {
  assertCodeWorkspaceReady,
  assertSubmoduleOnBranchAndSynced,
  isGitlinkAlignedWithMergedCommit,
} from "./workspace-guard.js";
import { resolveChangeId } from "./shared.js";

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
    assertCodeWorkspaceReady(ctx, rec.state.branch, "归档");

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

    // Gate 7: Submodule collaboration pre-flight checks BEFORE moving Trail or mutating any PR.
    const toReadySubPrs: Array<{ path: string; url: string; repoCwd: string }> = [];
    const alreadyMergedSubPrs: Array<{ path: string; url: string; mergeCommit?: string }> = [];
    if (isSubmoduleWorkflowEnabled(ctx.workflow)) {
      const mainTargetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);
      const fTarget = fetchBranch(ctx.repoRoot, mainTargetBranch);
      if (fTarget.status !== 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `无法拉取目标分支 \`origin/${mainTargetBranch}\` 以核对改动子模块：${fTarget.stderr.trim() || "远端分支不存在"}`,
        });
      }
      const modifiedSubs = detectModifiedManagedSubmodules(
        ctx.repoRoot,
        `origin/${mainTargetBranch}`,
        "HEAD",
        ctx.workflow,
        { offline: true, strict: true },
      );
      const managedByPath = new Map(getManagedSubmodules(ctx.repoRoot, ctx.workflow).map((s) => [s.path, s]));
      const mainOriginUrl = readOriginUrl(ctx.repoRoot, true);
      const registeredMap = rec.state.submodulePrs ?? {};

      // Every modified managed submodule must have a registered PR.
      const missingSubPrs = modifiedSubs.filter((m) => !registeredMap[m.entry.path]?.pr);
      if (missingSubPrs.length > 0) {
        const list = missingSubPrs.map((m) => `\`${m.entry.path}\``).join("、");
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `本 Change 改动了受管子模块但尚未登记 PR：${list}。`,
          nextCommand: `cli change register-pr --id ${id} --submodule ${missingSubPrs[0]!.entry.path} --url <url>`,
        });
      }

      // Union of modified managed submodules and all registered submodulePrs entries.
      const pathsToCheck = [
        ...new Set([...modifiedSubs.map((m) => m.entry.path), ...Object.keys(registeredMap)]),
      ].sort((a, b) => a.localeCompare(b));

      const mainPrState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
      if (mainPrState.state === "CLOSED") {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Change \`${id}\` 的主仓 PR（${prUrl}）已关闭，禁止归档。`,
        });
      }
      if (mainPrState.state === "MERGED") {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Change \`${id}\` 的主仓 PR（${prUrl}）已合入，禁止再执行归档。`,
        });
      }

      for (const subPath of pathsToCheck) {
        const subPrUrl = registeredMap[subPath]!.pr;
        const subEntry = managedByPath.get(subPath);
        if (!subEntry) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `已登记的子模块 \`${subPath}\` 不在当前受管子模块列表中，请检查 \`.gitmodules\` 与 \`submodules.ignore\`。`,
          });
        }
        if (!doesPrUrlMatchRepo(subPrUrl, subEntry.url, mainOriginUrl)) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `子模块 \`${subPath}\` 登记的 PR（${subPrUrl}）与仓库地址（${subEntry.url}）不匹配。`,
          });
        }
        const subDir = join(ctx.repoRoot, subPath);
        const repoCwd = isSubmoduleInitialized(subDir) ? subDir : undefined;
        const subTargetBranch = resolveSubmoduleTargetBranch(subEntry, mainTargetBranch, ctx.workflow);
        const subPrState = await runtime.platform.getPrState(subPrUrl, { cwd: ctx.repoRoot, repoCwd });

        if (subPrState.state === "CLOSED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `子模块 \`${subPath}\` 的 PR（${subPrUrl}）已关闭未合入，请重新提 PR 并登记后归档。`,
          });
        }
        if (subPrState.headBranch && subPrState.headBranch !== rec.state.branch) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `子模块 \`${subPath}\` PR 源分支为 \`${subPrState.headBranch}\`，与 \`${rec.state.branch}\` 不一致。`,
          });
        }
        if (subPrState.baseBranch && subPrState.baseBranch !== subTargetBranch) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `子模块 \`${subPath}\` PR 目标分支为 \`${subPrState.baseBranch}\`，应为 \`${subTargetBranch}\`。`,
          });
        }

        if (subPrState.state === "OPEN") {
          assertSubmoduleOnBranchAndSynced(ctx.repoRoot, subPath, rec.state.branch, "归档");
          toReadySubPrs.push({ path: subPath, url: subPrUrl, repoCwd: repoCwd ?? ctx.repoRoot });
        } else if (subPrState.state === "MERGED") {
          const align = isGitlinkAlignedWithMergedCommit(
            ctx.repoRoot,
            subPath,
            subPrState.mergeCommit,
            subTargetBranch,
          );
          if (!align.aligned) {
            throw new SpecTrailError({
              code: "GATE_FAILED",
              message: `子模块 \`${subPath}\` 的 PR（${subPrUrl}）已提前合入，但${align.reason}。请先手动将主仓该子模块 gitlink 更新到 \`${subPrState.mergeCommit ?? "<mergeCommit>"}\` 并提交推送后再重试归档。`,
            });
          }
          alreadyMergedSubPrs.push({ path: subPath, url: subPrUrl, mergeCommit: subPrState.mergeCommit });
        }
      }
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
        { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow, action: "change archive" },
        [{ kind: "change", target: archiveDirName }],
      ),
      notifyOpenfolio: {
        repoRoot: ctx.repoRoot,
        workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
        integrationBranch: ctx.workflow.integrationBranch,
      },
    });

    const finalArchivedState = reloadJsonIfExists(join(ctx.docDir, archiveRelDir, "change.json"), archivedState);
    const archiveTrail = `${DOCS_REL_DIR}/${archiveRelDir}`;
    const completedSteps = [`archived Change to ${archiveTrail}`, "published doc repo"];
    const markedReadyUrls: string[] = [];
    try {
      for (const sub of toReadySubPrs) {
        await runtime.platform.setPrDraft(sub.url, false, { cwd: ctx.repoRoot, repoCwd: sub.repoCwd });
        completedSteps.push(`marked submodule ${sub.path} PR ready: ${sub.url}`);
        markedReadyUrls.push(sub.url);
      }
      await runtime.platform.setPrDraft(prUrl, false, { cwd: ctx.repoRoot });
      completedSteps.push(`marked main PR ready: ${prUrl}`);
      markedReadyUrls.push(prUrl);
    } catch (err: unknown) {
      // P1-11: Exit code 2 uses SpecTrailError so `--json` strictly emits structured `{ ok: false, error }`!
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        exitCode: 2,
        retryable: true,
        completedSteps,
        message: `已归档并发布 Change \`${id}\`（${archiveTrail}），但自动将 PR 转为非草稿失败：${(err as Error).message}。请手动在 PR 平台将未切换的 PR 切换为 Ready for review。`,
      });
    }

    const lines = [
      `已归档 Change \`${id}\`（状态：\`archived\`，待合入）`,
      `- 归档 Trail：\`${archiveTrail}\``,
      `- PR：${prUrl}（已转为非草稿，等待评审合入）`,
    ];
    for (const sub of toReadySubPrs) {
      lines.push(`- 子模块 \`${sub.path}\` PR：${sub.url}（已转为非草稿）`);
    }
    for (const sub of alreadyMergedSubPrs) {
      lines.push(
        `- 子模块 \`${sub.path}\` PR：${sub.url}（已提前合入且主仓 gitlink 已对齐${sub.mergeCommit ? ` \`${sub.mergeCommit.slice(0, 8)}\`` : ""}，跳过 Ready 切换）`,
      );
    }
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
        markedReadyUrls,
        ...(alreadyMergedSubPrs.length > 0 ? { alreadyMergedSubmodulePrs: alreadyMergedSubPrs } : {}),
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

      // P0-16: Verify main `pr`, `previousPrs`, AND all `submodulePrs` (incl. history) are CLOSED.
      const prItems: Array<{ url: string; subPath?: string }> = [];
      const seenUrls = new Set<string>();
      const pushPr = (url: string | undefined, subPath?: string) => {
        if (!url || seenUrls.has(url)) return;
        seenUrls.add(url);
        prItems.push({ url, subPath });
      };
      pushPr(rec.state.pr);
      for (const u of rec.state.previousPrs ?? []) pushPr(u);
      for (const [subPath, subState] of Object.entries(rec.state.submodulePrs ?? {})) {
        pushPr(subState.pr, subPath);
        for (const u of subState.previousPrs ?? []) pushPr(u, subPath);
      }
      for (const item of prItems) {
        const subDir = item.subPath ? join(ctx.repoRoot, item.subPath) : undefined;
        const repoCwd = subDir && isSubmoduleInitialized(subDir) ? subDir : undefined;
        const prState = await runtime.platform.getPrState(item.url, { cwd: ctx.repoRoot, repoCwd });
        if (prState.state !== "CLOSED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Change \`${id}\` 关联的${item.subPath ? `子模块 \`${item.subPath}\` ` : ""}PR 状态为 ${prState.state}（${item.url}），--mode delete 要求全部已登记 PR（含子仓 PR 与历史 previousPrs）均已关闭且未向业务仓合入代码。`,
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
            // Purely local unpublished draft: delete bound Multica Issue (if any) BEFORE deleting local Trail/branch.
            deleteMulticaEntityIssue(
              { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow, action: "change cancel --mode delete" },
              {
                kind: "change",
                id,
                multica: rec.state.multica,
                archived: rec.archived,
                allowPropertyFallback: false,
              },
            );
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
                beforeCommit: () => {
                  deleteMulticaEntityIssue(
                    {
                      repoRoot: ctx.repoRoot,
                      docDir: ctx.docDir,
                      workflow: ctx.workflow,
                      action: "change cancel --mode delete",
                    },
                    {
                      kind: "change",
                      id,
                      multica: rec.state.multica,
                      archived: rec.archived,
                      allowPropertyFallback: true,
                    },
                  );
                },
                notifyOpenfolio: {
                  repoRoot: ctx.repoRoot,
                  workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
                  integrationBranch: ctx.workflow.integrationBranch,
                },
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

          const outLines = [
            `已删除取消 Change \`${id}\``,
            `- 文档仓：已删除 \`${DOCS_REL_DIR}/${rec.relDir}\`${published ? ` 并推送至 \`${pubBranch}@${pubCommitSha}\`` : "（纯本地未发布草稿，无需推送）"}`,
            `- 分支：已自动清理未变更空分支 \`${rec.state.branch}\`${branchCheck.remoteBranchSha ? `（含远端 \`origin/${rec.state.branch}\`）` : ""}`,
          ];

          return {
            text: outLines.join("\n"),
            json: {
              id,
              mode: "delete",
              branch: rec.state.branch,
              branchDeleted: true,
              published,
            },
          };
        }
      }

      // Path B: Branch has commits/worktree/PR or record is archived -> delete Multica Issue FIRST, then local Trail.
      deleteMulticaEntityIssue(
        { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow, action: "change cancel --mode delete" },
        {
          kind: "change",
          id,
          multica: rec.state.multica,
          archived: rec.archived,
          allowPropertyFallback: true,
        },
      );
      detachFromParent();
      removeDir(rec.absDir);
      const outLines = [
        `已删除取消 Change \`${id}\``,
        `- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`,
      ];
      return {
        text: outLines.join("\n"),
        json: {
          id,
          mode: "delete",
          branch: rec.state.branch,
          branchDeleted: false,
          published: false,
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
