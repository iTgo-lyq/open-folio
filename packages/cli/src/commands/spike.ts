import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DOCS_REL_DIR,
  PROTOTYPES_FILENAME,
  SpecTrailError,
  assertActiveIdAvailable,
  assertBranchAbsent,
  assertStoreHealthy,
  autoCommitAndPush,
  buildArchiveDirName,
  createRemoteBranchAtomic,
  deleteRemoteBranchCas,
  fetchBranch,
  findActiveChange,
  findActiveSpike,
  findActiveTopic,
  getLocalRefSha,
  getRemoteBranchSha,
  isValidBranchName,
  isValidId,
  loadStore,
  moveDir,
  planPrototypeIdRewrite,
  pruneEmptyKeys,
  removeDir,
  resolveChangeTargetBranch,
  runGit,
  tryResolveRepoLink,
  updateChangeArrayField,
  validateSpike,
  writeJsonClean,
  type DocScope,
  type SpikeState,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../args.js";
import {
  assertDocScopesCleanAndPushed,
  cloneOrSyncDocRepo,
  getWorktreePath,
  inferBranchEntity,
  makeActiveScope,
  withSyncedWorkspace,
  type CliRuntime,
  type CommandOutput,
} from "../context.js";
import {
  appendMulticaWarnings,
  buildMulticaTargetsBeforeCommit,
  reloadJsonIfExists,
} from "../multica-hook.js";

function resolveSpikeId(parsedId: string | undefined, branch: string | null): string {
  if (parsedId) return parsedId.trim();
  const ent = inferBranchEntity(branch);
  if (ent?.kind === "spike") return ent.id;
  throw new SpecTrailError({
    code: "INVALID_ARGS",
    message: "在非 spike/<id> 工作区运行时，必须显式传入 `--id <id>`。",
  });
}

export async function runSpike(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  switch (subcommand) {
    case "start":
      return spikeStart(argv, runtime);
    case "update":
      return spikeUpdate(argv, runtime);
    case "archive":
      return spikeArchive(argv, runtime);
    default:
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: subcommand
          ? `未知 spike 子命令：${subcommand}`
          : "缺少 spike 子命令（支持：start | update | archive）。",
      });
  }
}

async function spikeStart(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    topic: { type: "string" },
    change: { type: "string" },
    base: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const id = requireStringFlag(parsed, "id", "Spike id");
  const title = requireStringFlag(parsed, "title", "探索标题");
  let topicId = getStringFlag(parsed, "topic")?.trim() || undefined;
  const changeId = getStringFlag(parsed, "change")?.trim() || undefined;
  const explicitBase = getStringFlag(parsed, "base")?.trim() || undefined;

  if (!isValidId(id)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `Spike id "${id}" 必须为小写 kebab-case。` });
  }
  if (explicitBase && !isValidBranchName(explicitBase)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `无效的基线分支名：${explicitBase}` });
  }

  const targetScopes: DocScope[] = [makeActiveScope("spike", id)];
  if (changeId) targetScopes.push(makeActiveScope("change", changeId));
  if (topicId) targetScopes.push(makeActiveScope("topic", topicId));

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    assertActiveIdAvailable(store, id);

    const linkedChange = changeId ? findActiveChange(store, changeId) : undefined;
    if (changeId && !linkedChange) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${changeId}\`。` });
    }
    if (linkedChange) {
      if (topicId && topicId !== linkedChange.state.topic) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `指定的 --topic "${topicId}" 与关联 Change \`${linkedChange.id}\` 的 Topic（${linkedChange.state.topic ?? "无"}）不一致。`,
        });
      }
      topicId = linkedChange.state.topic;
    }
    const linkedTopic = topicId ? findActiveTopic(store, topicId) : undefined;
    if (topicId && !linkedTopic) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${topicId}\`。` });
    }

    assertDocScopesCleanAndPushed({
      docDir: ctx.docDir,
      docBranch: ctx.workflow.documentRepo.branch,
      currentBranch: ctx.branch,
      actionLabel: "启动探索 Spike",
      targetScopes: [makeActiveScope("spike", id), ...(linkedChange ? [makeActiveScope("change", linkedChange.id)] : [])],
      extraRequiredScopes: linkedTopic ? [makeActiveScope("topic", linkedTopic.id)] : [],
      store,
      blockAnyUnpushedCommits: true,
      docRepository: ctx.workflow.documentRepo.repository,
    });

    const spikeBranch = `spike/${id}`;
    assertBranchAbsent(ctx.repoRoot, spikeBranch, "启动");

    let baseBranch = explicitBase;
    if (!baseBranch && linkedChange) {
      baseBranch = getRemoteBranchSha(ctx.repoRoot, linkedChange.state.branch)
        ? linkedChange.state.branch
        : resolveChangeTargetBranch(linkedChange.state, store, ctx.workflow);
    }
    if (!baseBranch && linkedTopic?.state.branch) {
      baseBranch = linkedTopic.state.branch;
    }
    if (!baseBranch) {
      baseBranch = ctx.workflow.integrationBranch;
    }

    const fetchBaseRes = fetchBranch(ctx.repoRoot, baseBranch);
    const baseSha =
      (fetchBaseRes.status === 0 ? getLocalRefSha(ctx.repoRoot, `origin/${baseBranch}`) : null) ??
      getLocalRefSha(ctx.repoRoot, baseBranch);
    if (!baseSha) {
      throw new SpecTrailError({
        code: "NOT_FOUND",
        message: `未找到基线分支 \`${baseBranch}\`（本地与远端均不存在）。`,
      });
    }

    const wt = getWorktreePath(ctx.repoRoot, "spike", id);
    if (existsSync(wt.absPath)) {
      throw new SpecTrailError({
        code: "ALREADY_EXISTS",
        message: `探索工作区目录已存在：\`${wt.relPath}\`，请先确认清理后再启动。`,
      });
    }

    const spikeState: SpikeState = pruneEmptyKeys({
      schemaVersion: 2 as const,
      id,
      title,
      topic: topicId,
      change: changeId,
      branch: spikeBranch,
      status: "active" as const,
    });
    const issues = validateSpike(spikeState);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `spike.json 校验失败：${issues.join("；")}` });
    }

    // P1-1 safe ordering:
    // 1) Create remote branch & local worktree FIRST (doc repo untouched if Git/worktree fails!)
    let createdRemoteBranch = false;
    let createdWorktree = false;
    const rollbackBranchAndWorktree = () => {
      if (createdWorktree) {
        runGit(ctx.repoRoot, ["worktree", "remove", "--force", wt.absPath], { allowNonZero: true });
        runGit(ctx.repoRoot, ["branch", "-D", spikeBranch], { allowNonZero: true });
      }
      if (createdRemoteBranch) {
        return deleteRemoteBranchCas(ctx.repoRoot, spikeBranch, baseSha);
      }
      return { status: 0, stdout: "", stderr: "" };
    };

    try {
      createRemoteBranchAtomic(ctx.repoRoot, baseSha, spikeBranch);
      createdRemoteBranch = true;
      mkdirSync(dirname(wt.absPath), { recursive: true });
      runGit(ctx.repoRoot, ["worktree", "add", "-b", spikeBranch, wt.absPath, baseSha]);
      createdWorktree = true;
      runGit(wt.absPath, ["branch", `--set-upstream-to=origin/${spikeBranch}`, spikeBranch], { allowNonZero: true });
    } catch (err: unknown) {
      const rb = rollbackBranchAndWorktree();
      if (rb.status !== 0) {
        throw new SpecTrailError({
          code: "ROLLBACK_FAILED",
          message: `创建探索工作区失败，且自动回滚删除远端分支 \`origin/${spikeBranch}\` 失败：${(err as Error).message}`,
          completedSteps: [`created origin/${spikeBranch}`],
        });
      }
      throw err;
    }

    // 2) Write spike.json (& sync change.json.spikes) and auto-commit/push to doc repo.
    const spikeRelDir = `spikes/${id}`;
    const spikeAbsJson = join(ctx.docDir, spikeRelDir, "spike.json");
    const originalChange = linkedChange ? { ...linkedChange.state } : null;
    const publishScopes: DocScope[] = [makeActiveScope("spike", id)];
    const explicitPrefixes = [spikeRelDir];

    let pubWarnings: string[] = [];
    try {
      writeJsonClean(spikeAbsJson, spikeState);
      if (linkedChange) {
        updateChangeArrayField(linkedChange, "spikes", "add", id);
        publishScopes.push(makeActiveScope("change", linkedChange.id));
        explicitPrefixes.push(linkedChange.relDir);
      }
      const pubRes = await autoCommitAndPush(
        ctx.docDir,
        ctx.workflow.documentRepo.branch,
        publishScopes,
        `spike(${id}): start exploration`,
        explicitPrefixes,
        ctx.workflow.documentRepo.repository,
        ctx.workflow.maxTrailSizeMb,
        buildMulticaTargetsBeforeCommit(
          { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow, action: "spike start" },
          [{ kind: "spike", target: id }],
        ),
        {
          repoRoot: ctx.repoRoot,
          workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
          integrationBranch: ctx.workflow.integrationBranch,
        },
      );
      pubWarnings = pubRes.warnings;
    } catch (err: unknown) {
      // Revert local uncommitted doc changes if publish failed before push, and roll back worktree/branch.
      removeDir(join(ctx.docDir, spikeRelDir));
      if (linkedChange && originalChange) {
        try {
          writeJsonClean(linkedChange.absJsonPath, originalChange);
        } catch {
          // ignore
        }
      }
      const rb = rollbackBranchAndWorktree();
      if (rb.status !== 0) {
        throw new SpecTrailError({
          code: "ROLLBACK_FAILED",
          message: `发布 Spike 记录失败，且自动回滚远端分支 \`origin/${spikeBranch}\` 失败：${(err as Error).message}`,
          completedSteps: [`created origin/${spikeBranch}`],
        });
      }
      throw err;
    }

    // 3) Initialize `.spectrail/docs` in the new worktree (guaranteed to contain the published spike.json).
    cloneOrSyncDocRepo(wt.absPath, ctx.workflow);

    const trailDir = `${DOCS_REL_DIR}/${spikeRelDir}`;
    const ownerParts: string[] = [];
    if (topicId) ownerParts.push(`Topic \`${topicId}\``);
    if (changeId) ownerParts.push(`关联 Change \`${changeId}\``);

    const link = await tryResolveRepoLink(ctx.repoRoot, ctx.workflow, {
      kind: "spike",
      trail: id,
    });

    const finalSpikeState = reloadJsonIfExists(spikeAbsJson, spikeState);
    const lines = [`已启动探索 Spike \`${id}\``];
    if (ownerParts.length > 0) lines.push(`- 归属：${ownerParts.join(" / ")}`);
    lines.push(`- 分支：\`${spikeBranch}\`（基于 \`${baseBranch}\`，严禁直接合入）`);
    lines.push(`- 工作区：\`${wt.relPath}\``);
    lines.push(`- Trail 目录：\`${trailDir}\`（已自动发布至文档仓）`);
    if (link) lines.push(`- 工作台链接：${link.webUrl}`);
    appendMulticaWarnings(lines, pubWarnings);

    return {
      text: lines.join("\n"),
      json: {
        spike: finalSpikeState,
        baseBranch,
        worktree: wt.relPath,
        trailDir,
        ...(link ? { link: { mode: link.mode, shortened: link.shortened, webUrl: link.webUrl } } : {}),
        ...(pubWarnings.length > 0 ? { warnings: pubWarnings } : {}),
      },
    };
  });
}

async function spikeUpdate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    topic: { type: "string" },
    change: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const title = getStringFlag(parsed, "title");
  const topicRaw = getStringFlag(parsed, "topic");
  const changeRaw = getStringFlag(parsed, "change");

  if (title === undefined && topicRaw === undefined && changeRaw === undefined) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "请至少传入一个要更新的字段（--title / --topic / --change）。",
    });
  }

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("spike", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveSpikeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveSpike(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Spike \`${id}\`。` });
    }

    const next: SpikeState = { ...rec.state };
    if (title !== undefined) {
      if (!title.trim()) throw new SpecTrailError({ code: "INVALID_ARGS", message: "--title 不能为空。" });
      next.title = title.trim();
    }

    const oldChangeId = rec.state.change;
    let newChangeId = oldChangeId;

    // P1-14: Unified Change/Topic binding consistency.
    if (changeRaw !== undefined) {
      if (changeRaw === "") {
        delete next.change;
        newChangeId = undefined;
      } else {
        const targetChange = findActiveChange(store, changeRaw);
        if (!targetChange) {
          throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${changeRaw}\`。` });
        }
        next.change = targetChange.id;
        newChangeId = targetChange.id;
        // Always derive topic from the target Change (clearing stale topic when switching to a standalone Change).
        if (targetChange.state.topic) {
          next.topic = targetChange.state.topic;
        } else {
          delete next.topic;
        }
      }
    }

    const effectiveChange = newChangeId ? findActiveChange(store, newChangeId) : undefined;
    if (topicRaw !== undefined) {
      const requested = topicRaw.trim() || undefined;
      if (effectiveChange) {
        if (requested !== effectiveChange.state.topic) {
          throw new SpecTrailError({
            code: "INVALID_ARGS",
            message: `已关联 Change \`${effectiveChange.id}\` 时，topic 由该 Change 推导（${effectiveChange.state.topic ?? "无"}），禁止覆盖为 "${requested ?? "空"}"。`,
          });
        }
      } else if (!requested) {
        delete next.topic;
      } else {
        if (!findActiveTopic(store, requested)) {
          throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${requested}\`。` });
        }
        next.topic = requested;
      }
    }

    const cleanedNext = pruneEmptyKeys(next);
    const issues = validateSpike(cleanedNext);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `spike.json 校验失败：${issues.join("；")}` });
    }

    if (oldChangeId !== newChangeId) {
      if (oldChangeId) {
        const oldChange = findActiveChange(store, oldChangeId);
        if (oldChange) updateChangeArrayField(oldChange, "spikes", "remove", id);
      }
      if (newChangeId) {
        const newChange = findActiveChange(store, newChangeId);
        if (newChange) updateChangeArrayField(newChange, "spikes", "add", id);
      }
    }

    writeJsonClean(rec.absJsonPath, cleanedNext);

    const trailDir = `${DOCS_REL_DIR}/${rec.relDir}`;
    const lines = [`已更新 Spike \`${id}\``];
    if (title !== undefined) lines.push(`- 标题：${cleanedNext.title}`);
    if (changeRaw !== undefined) lines.push(`- 关联 Change：${cleanedNext.change ? `\`${cleanedNext.change}\`` : "无"}`);
    if (topicRaw !== undefined || rec.state.topic !== cleanedNext.topic) {
      lines.push(`- 所属 Topic：${cleanedNext.topic ? `\`${cleanedNext.topic}\`` : "无"}`);
    }
    lines.push(`- Trail 目录：\`${trailDir}\``);
    return { text: lines.join("\n"), json: { spike: cleanedNext, trailDir } };
  });
}

async function spikeArchive(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    status: { type: "string" },
    summary: { type: "string" },
    change: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const status = requireStringFlag(parsed, "status", "settled|dropped");
  if (status !== "settled" && status !== "dropped") {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `--status 必须为 settled 或 dropped，收到 "${status}"。` });
  }
  const summary = requireStringFlag(parsed, "summary", "结论摘要");
  const changeId = getStringFlag(parsed, "change")?.trim() || undefined;

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("spike", explicitId)] : [];
  if (changeId) targetScopes.push(makeActiveScope("change", changeId));

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveSpikeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveSpike(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Spike \`${id}\`。` });
    }

    const linkedChange = changeId ? findActiveChange(store, changeId) : undefined;
    if (changeId && !linkedChange) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${changeId}\`。` });
    }

    // P1-14: Check archive dir collision and prototypes.json legality BEFORE modifying any files!
    const archiveDirName = buildArchiveDirName(ctx.docDir, "spikes", id);
    const destAbs = join(ctx.docDir, "archive", "spikes", archiveDirName);
    const protoPlan = planPrototypeIdRewrite(ctx.docDir, "spike", id, archiveDirName);

    const next: SpikeState = {
      ...rec.state,
      status,
      summary,
    };

    if (linkedChange) {
      const oldChangeId = rec.state.change;
      next.change = linkedChange.id;
      if (linkedChange.state.topic) {
        next.topic = linkedChange.state.topic;
      } else {
        delete next.topic;
      }

      // If re-binding from an old Change A to new Change B during archive, detach from A first!
      if (oldChangeId && oldChangeId !== linkedChange.id) {
        const oldChange = findActiveChange(store, oldChangeId);
        if (oldChange) updateChangeArrayField(oldChange, "spikes", "remove", id);
      }
      updateChangeArrayField(linkedChange, "spikes", "add", id);
    }

    const cleanedNext = pruneEmptyKeys(next);
    writeJsonClean(rec.absJsonPath, cleanedNext);
    moveDir(rec.absDir, destAbs);
    if (protoPlan.changed && protoPlan.nextContent !== undefined) {
      writeFileSync(join(ctx.docDir, PROTOTYPES_FILENAME), protoPlan.nextContent, "utf8");
    }

    const archiveTrail = `${DOCS_REL_DIR}/archive/spikes/${archiveDirName}`;
    const wt = getWorktreePath(ctx.repoRoot, "spike", id);
    const lines = [
      `已归档 Spike \`${id}\`（状态：\`${status}\`）`,
      `- 归档 Trail：\`${archiveTrail}\``,
    ];
    if (cleanedNext.change) lines.push(`- 关联 Change：\`${cleanedNext.change}\``);
    if (protoPlan.changed) {
      lines.push(
        `- 已同步更新 \`${PROTOTYPES_FILENAME}\` 中 ${protoPlan.count} 处引用为 \`${archiveDirName}\`（发布时请一并包含 \`--scope spike/${id},prototypes\`）`,
      );
    }
    lines.push(`- 待清理：\`${cleanedNext.branch}\`、\`${wt.relPath}\`（请经用户确认后清理）`);

    return {
      text: lines.join("\n"),
      json: {
        spike: cleanedNext,
        archiveTrail,
        cleanupBranch: cleanedNext.branch,
        cleanupWorktree: wt.relPath,
        prototypesRewritten: protoPlan.count,
      },
    };
  });
}
