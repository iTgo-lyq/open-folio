import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertActiveIdAvailable,
  assertBranchAbsent,
  assertStoreHealthy,
  buildArchiveDirName,
  createRemoteBranchAtomic,
  deleteMulticaEntityIssue,
  deleteRemoteBranchCas,
  fetchBranch,
  findActiveTopic,
  getLocalRefSha,
  isValidHttpUrl,
  isValidId,
  loadStore,
  moveDir,
  pruneEmptyKeys,
  removeDir,
  runGit,
  tryBuildRepoShareLinks,
  validateTopic,
  writeJsonClean,
  type DocScope,
  type TopicState,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags, requireStringFlag } from "../args.js";
import {
  inferBranchEntity,
  makeActiveScope,
  withSyncedWorkspace,
  type CliRuntime,
  type CommandOutput,
} from "../context.js";
import { appendMulticaWarnings } from "../multica-hook.js";

function resolveTopicId(parsedId: string | undefined, branch: string | null): string {
  if (parsedId) return parsedId.trim();
  const ent = inferBranchEntity(branch);
  if (ent?.kind === "topic") return ent.id;
  throw new SpecTrailError({
    code: "INVALID_ARGS",
    message: "在非 topic/<id> 分支下运行时，必须显式传入 `--id <id>`。",
  });
}

export async function runTopic(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  switch (subcommand) {
    case "create":
      return topicCreate(argv, runtime);
    case "update":
      return topicUpdate(argv, runtime);
    case "register-pr":
      return topicRegisterPr(argv, runtime);
    case "archive":
      return topicArchive(argv, runtime);
    case "cancel":
      return topicCancel(argv, runtime);
    default:
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: subcommand
          ? `未知 topic 子命令：${subcommand}`
          : "缺少 topic 子命令（支持：create | update | register-pr | archive | cancel）。",
      });
  }
}

async function topicCreate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    milestone: { type: "string" },
    branch: { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 0);

  const id = requireStringFlag(parsed, "id", "Topic id");
  const title = requireStringFlag(parsed, "title", "Topic 标题");
  const milestone = requireStringFlag(parsed, "milestone", "归档里程碑");
  const withBranch = getBoolFlag(parsed, "branch");

  if (!isValidId(id)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `Topic id "${id}" 必须为小写 kebab-case（仅含小写字母、数字与连字符）。`,
    });
  }

  return withSyncedWorkspace(runtime.cwd, { targetScopes: [makeActiveScope("topic", id)] }, async (ctx) => {
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    assertActiveIdAvailable(store, id);

    const branchName = withBranch ? `topic/${id}` : undefined;
    const state: TopicState = pruneEmptyKeys({
      schemaVersion: 2 as const,
      id,
      title,
      branch: branchName,
      milestone,
      status: "active" as const,
      prs: withBranch ? [] : undefined,
    });

    const issues = validateTopic(state);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `topic.json 校验失败：${issues.join("；")}` });
    }

    let createdRemoteSha: string | null = null;
    if (branchName) {
      assertBranchAbsent(ctx.repoRoot, branchName, "创建");

      const fRes = fetchBranch(ctx.repoRoot, ctx.workflow.integrationBranch);
      if (fRes.status !== 0) {
        throw new SpecTrailError({
          code: "GIT_ERROR",
          message: `无法拉取远端集成分支 \`${ctx.workflow.integrationBranch}\`：${fRes.stderr.trim()}`,
        });
      }
      const baseSha = getLocalRefSha(ctx.repoRoot, `origin/${ctx.workflow.integrationBranch}`);
      if (!baseSha) {
        throw new SpecTrailError({
          code: "NOT_FOUND",
          message: `未找到远端集成分支 \`origin/${ctx.workflow.integrationBranch}\`。`,
        });
      }
      createRemoteBranchAtomic(ctx.repoRoot, baseSha, branchName);
      createdRemoteSha = baseSha;
    }

    const relDir = `topics/${id}`;
    const absJsonPath = join(ctx.docDir, relDir, "topic.json");
    try {
      writeJsonClean(absJsonPath, state);
    } catch (writeErr: unknown) {
      removeDir(join(ctx.docDir, relDir));
      if (branchName && createdRemoteSha) {
        const rb = deleteRemoteBranchCas(ctx.repoRoot, branchName, createdRemoteSha);
        if (rb.status !== 0) {
          throw new SpecTrailError({
            code: "ROLLBACK_FAILED",
            message: `本地写入 topic.json 失败，且自动回滚删除远端分支 \`origin/${branchName}\`（基线 ${createdRemoteSha.slice(0, 7)}）亦失败，请人工确认后清理：${(writeErr as Error).message}`,
            completedSteps: [`created remote branch origin/${branchName}`],
          });
        }
      }
      throw writeErr;
    }

    const trailDir = `${DOCS_REL_DIR}/${relDir}`;
    const branchLine = branchName
      ? `- 分支：\`${branchName}\`（已建远端 \`origin/${branchName}\`）`
      : `- 分支：无（沿用集成分支 \`${ctx.workflow.integrationBranch}\`）`;
    const share = tryBuildRepoShareLinks(ctx.repoRoot, ctx.workflow, {
      kind: "topic",
      trail: id,
    });

    return {
      text: [
        `已创建 Topic \`${id}\``,
        branchLine,
        `- 里程碑：${milestone}`,
        `- Trail 目录：\`${trailDir}\``,
        ...(share ? [`- 分享链接：${share.webUrl}`] : []),
      ].join("\n"),
      json: {
        topic: state,
        trailDir,
        ...(share ? { share: { webUrl: share.webUrl, agentUrl: share.agentUrl } } : {}),
      },
    };
  });
}

async function topicUpdate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    title: { type: "string" },
    milestone: { type: "string" },
    "remove-pr": { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const title = getStringFlag(parsed, "title");
  const milestone = getStringFlag(parsed, "milestone");
  const removePr = getStringFlag(parsed, "remove-pr");

  if (title === undefined && milestone === undefined && removePr === undefined) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "请至少传入一个要更新的字段（--title / --milestone / --remove-pr）。",
    });
  }

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("topic", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveTopicId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveTopic(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${id}\`。` });
    }

    const next: TopicState = { ...rec.state };
    if (title !== undefined) {
      if (!title.trim()) throw new SpecTrailError({ code: "INVALID_ARGS", message: "--title 不能为空。" });
      next.title = title.trim();
    }
    if (milestone !== undefined) {
      if (!milestone.trim()) throw new SpecTrailError({ code: "INVALID_ARGS", message: "--milestone 不能为空。" });
      next.milestone = milestone.trim();
    }
    if (removePr !== undefined) {
      const existing = next.prs ?? [];
      if (!existing.includes(removePr)) {
        throw new SpecTrailError({ code: "NOT_FOUND", message: `Topic \`${id}\` 中未登记 PR：${removePr}` });
      }
      next.prs = existing.filter((u) => u !== removePr);
    }

    const issues = validateTopic(next);
    if (issues.length > 0) {
      throw new SpecTrailError({ code: "GATE_FAILED", message: `topic.json 校验失败：${issues.join("；")}` });
    }
    writeJsonClean(rec.absJsonPath, next);

    const trailDir = `${DOCS_REL_DIR}/${rec.relDir}`;
    const lines = [`已更新 Topic \`${id}\``];
    if (title !== undefined) lines.push(`- 标题：${next.title}`);
    if (milestone !== undefined) lines.push(`- 里程碑：${next.milestone}`);
    if (removePr !== undefined) lines.push(`- 已移除 PR：${removePr}`);
    lines.push(`- Trail 目录：\`${trailDir}\``);
    return { text: lines.join("\n"), json: { topic: next, trailDir } };
  });
}

async function topicRegisterPr(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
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
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("topic", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveTopicId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveTopic(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${id}\`。` });
    }
    if (!rec.state.branch) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Topic \`${id}\` 未启用独立集成分支（沿用 \`${ctx.workflow.integrationBranch}\`），子 Change 直接合入集成分支，无需登记 Topic 批次 PR。`,
      });
    }

    const prs = [...(rec.state.prs ?? [])];
    if (!prs.includes(url)) prs.push(url);
    const next: TopicState = { ...rec.state, prs };
    writeJsonClean(rec.absJsonPath, next);

    return {
      text: [
        `已登记 Topic \`${id}\` 的批次 PR`,
        `- PR：${url}`,
        `- 累计批次 PR：${prs.length}`,
      ].join("\n"),
      json: { topic: next, pr: url, totalBatchPrs: prs.length },
    };
  });
}

async function topicArchive(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("topic", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveTopicId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveTopic(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${id}\`。` });
    }

    const blockingChanges = [
      ...store.activeChanges.filter((c) => c.state.topic === id),
      ...store.archivedChanges.filter((c) => c.state.topic === id && c.state.status === "archived"),
    ];
    if (blockingChanges.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Topic \`${id}\` 下仍有活跃或待合入 Change，无法归档：${blockingChanges.map((c) => `\`${c.id}\`(${c.state.status})`).join("、")}。`,
      });
    }

    const blockingSpikes = store.activeSpikes.filter((s) => s.state.topic === id);
    if (blockingSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Topic \`${id}\` 下仍有活跃 Spike，无法归档：${blockingSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }

    if (rec.state.branch && rec.state.prs && rec.state.prs.length > 0) {
      for (const prUrl of rec.state.prs) {
        const st = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
        if (st.state !== "MERGED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Topic \`${id}\` 的批次 PR 尚未合入（当前 ${st.state}）：${prUrl}`,
          });
        }
        if (st.headBranch && st.headBranch !== rec.state.branch) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Topic \`${id}\` 登记的批次 PR（${prUrl}）源分支为 \`${st.headBranch}\`，与 \`${rec.state.branch}\` 不一致，请先核对或移除误登记 PR。`,
          });
        }
      }
    }

    const archiveDirName = buildArchiveDirName(ctx.docDir, "topics", id);
    const destAbs = join(ctx.docDir, "archive", "topics", archiveDirName);
    const next: TopicState = { ...rec.state, status: "archived" };
    writeJsonClean(rec.absJsonPath, next);
    moveDir(rec.absDir, destAbs);

    const changePrCount = [...store.activeChanges, ...store.archivedChanges].filter(
      (c) => c.state.topic === id && c.state.pr,
    ).length;
    const totalPrs = (next.prs?.length ?? 0) + changePrCount;
    const archiveTrail = `${DOCS_REL_DIR}/archive/topics/${archiveDirName}`;

    const lines = [
      `已归档 Topic \`${id}\``,
      `- 归档 Trail：\`${archiveTrail}\``,
      `- 累计 PR（含子 Change）：${totalPrs}`,
    ];
    if (next.branch) {
      lines.push(`- 待清理分支：\`${next.branch}\`（含远端 \`origin/${next.branch}\`，请经用户确认后清理）`);
    }

    return {
      text: lines.join("\n"),
      json: { topic: next, archiveTrail, totalPrs },
    };
  });
}

async function topicCancel(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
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
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("topic", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveTopicId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveTopic(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Topic \`${id}\`。` });
    }

    const blockingChanges = [
      ...store.activeChanges.filter((c) => c.state.topic === id),
      ...store.archivedChanges.filter((c) => c.state.topic === id && c.state.status === "archived"),
    ];
    if (blockingChanges.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Topic \`${id}\` 下仍有活跃或待合入 Change，请先处理或改挂：${blockingChanges.map((c) => `\`${c.id}\``).join("、")}。`,
      });
    }
    const blockingSpikes = store.activeSpikes.filter((s) => s.state.topic === id);
    if (blockingSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Topic \`${id}\` 下仍有活跃 Spike，请先归档或改挂：${blockingSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }

    if (mode === "delete") {
      const mergedChildren = store.archivedChanges.filter((c) => c.state.topic === id && c.state.status === "merged");
      if (mergedChildren.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `Topic \`${id}\` 下已有合入业务仓的 Change（${mergedChildren.map((c) => `\`${c.id}\``).join("、")}），不可使用 --mode delete，请改用 --mode keep --reason。`,
        });
      }
      for (const prUrl of rec.state.prs ?? []) {
        const st = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
        if (st.state !== "CLOSED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Topic \`${id}\` 的批次 PR 状态为 ${st.state}（${prUrl}），--mode delete 要求已登记 PR 均已关闭且未合入代码。`,
          });
        }
      }
      const trackedInHead =
        runGit(ctx.docDir, ["ls-tree", "-r", "--name-only", "HEAD", "--", rec.relDir], {
          allowNonZero: true,
        }).stdout.trim().length > 0;
      removeDir(rec.absDir);
      const delMultica = deleteMulticaEntityIssue(
        { repoRoot: ctx.repoRoot, docDir: ctx.docDir, workflow: ctx.workflow },
        {
          kind: "topic",
          id,
          multica: rec.state.multica,
          archived: false,
          allowPropertyFallback: trackedInHead,
        },
      );
      const lines = [`已删除取消 Topic \`${id}\``];
      if (rec.state.branch) {
        lines.push(`- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`);
      }
      appendMulticaWarnings(lines, delMultica.warnings);
      return {
        text: lines.join("\n"),
        json: {
          id,
          mode: "delete",
          branch: rec.state.branch ?? null,
          ...(delMultica.warnings.length > 0 ? { warnings: delMultica.warnings } : {}),
        },
      };
    }

    const archiveDirName = buildArchiveDirName(ctx.docDir, "topics", id);
    const destAbs = join(ctx.docDir, "archive", "topics", archiveDirName);
    const next: TopicState = { ...rec.state, status: "cancelled", cancelReason: reason };
    writeJsonClean(rec.absJsonPath, next);
    moveDir(rec.absDir, destAbs);

    const archiveTrail = `${DOCS_REL_DIR}/archive/topics/${archiveDirName}`;
    const lines = [
      `已取消 Topic \`${id}\`（保留归档）`,
      `- 归档 Trail：\`${archiveTrail}\``,
      `- 原因：${reason}`,
    ];
    if (next.branch) {
      lines.push(`- 待清理分支：\`${next.branch}\`（含远端 \`origin/${next.branch}\`，请在发布文档仓并经用户确认后清理）`);
    }
    return {
      text: lines.join("\n"),
      json: { topic: next, mode: "keep", archiveTrail },
    };
  });
}
