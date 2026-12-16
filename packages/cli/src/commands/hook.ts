import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  WORKFLOW_REL_PATH,
  ZERO_SHA,
  getCommitsInRange,
  getCurrentBranch,
  getRepoRoot,
  requireWorkflowConfig,
  runGit,
  syncDocRepo,
  validateWorkflow,
  type DocScope,
} from "@open-folio/core";
import { assertNoExtraPositionals, parseFlags } from "../args.js";
import { assertDocRepoCleanAndPushed, inferBranchScope, type CliRuntime, type CommandOutput } from "../context.js";

const SKIP_MARKER = "[skip-spectrail]";

interface PushRefUpdate {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
  remoteBranch: string | null;
  isDelete: boolean;
}

function parsePrePushStdin(raw: string): PushRefUpdate[] {
  const updates: PushRefUpdate[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 4) continue;
    const [localRef, localSha, remoteRef, remoteSha] = parts as [string, string, string, string];
    const isDelete = localSha === ZERO_SHA || localRef === "(delete)";
    const remoteBranch = remoteRef.startsWith("refs/heads/") ? remoteRef.slice("refs/heads/".length) : null;
    updates.push({ localRef, localSha, remoteRef, remoteSha, remoteBranch, isDelete });
  }
  return updates;
}

export async function runHook(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  if (subcommand === "pre-push") return runPrePush(argv, runtime);
  if (subcommand === "pre-commit") return runPreCommit(argv, runtime);
  throw new SpecTrailError({
    code: "INVALID_ARGS",
    message: subcommand ? `未知 hook 子命令：${subcommand}` : "缺少 hook 子命令（支持：pre-push | pre-commit）。",
  });
}

async function runPrePush(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {});
  assertNoExtraPositionals(parsed, 0);

  const repoRoot = getRepoRoot(runtime.cwd);
  const workflow = requireWorkflowConfig(repoRoot);
  const currentBranch = getCurrentBranch(repoRoot);

  const rawStdin =
    runtime.stdin !== undefined
      ? runtime.stdin
      : process.stdin.isTTY
        ? ""
        : readFileSync(0, "utf8");

  const updates = parsePrePushStdin(rawStdin);

  const formalPushes: PushRefUpdate[] = [];
  const directProtectedPushes: PushRefUpdate[] = [];

  for (const upd of updates) {
    if (upd.isDelete || !upd.remoteBranch) continue;
    if (upd.remoteBranch.startsWith("spike/")) continue;
    if (upd.remoteBranch === workflow.integrationBranch || upd.remoteBranch === workflow.releaseBranch) {
      directProtectedPushes.push(upd);
      continue;
    }
    if (upd.remoteBranch.startsWith("change/") || upd.remoteBranch.startsWith("topic/")) {
      formalPushes.push(upd);
    }
  }

  // Rule 3 (P1-13 + P0-10): Direct push to integrationBranch / releaseBranch requires [skip-spectrail] on EVERY new commit.
  // Use strict commit enumeration so missing remoteSha / shallow clone failures block instead of passing silently.
  for (const upd of directProtectedPushes) {
    const range = upd.remoteSha === ZERO_SHA ? upd.localSha : `${upd.remoteSha}..${upd.localSha}`;
    let commits;
    try {
      commits = getCommitsInRange(repoRoot, range, { strict: true });
    } catch {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `无法枚举向受保护分支 \`${upd.remoteBranch}\` 推送的新增提交范围（${range}），请先 \`git fetch origin ${upd.remoteBranch}\` 获取远端基线后再重试。`,
      });
    }
    const missing = commits.filter((c) => !c.message.includes(SKIP_MARKER));
    if (missing.length > 0) {
      const shas = missing.map((c) => c.sha.slice(0, 7)).join(", ");
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `禁止直接向受保护分支 \`${upd.remoteBranch}\` 推送未经确认的提交（缺失 \`${SKIP_MARKER}\`：${shas}）。常规改动请走 Change/Topic 与 PR；经用户确认的免建轻量修正须在每个新增提交信息中添加 \`${SKIP_MARKER}\`。`,
      });
    }
  }

  // Rule 1: Delete-only or spike-only pushes (and approved direct pushes without formal branches) skip doc sync.
  if (formalPushes.length === 0) {
    return {
      text: "推送检查通过（无需校验文档仓）",
      json: {
        passed: true,
        checkedFormalBranches: [],
        checkedProtectedBranches: directProtectedPushes.map((u) => u.remoteBranch),
      },
    };
  }

  // Rule 2 (P1-5 + P0-5): Formal change/* / topic/* pushes must match current workspace branch.
  const targetScopes: DocScope[] = [];
  for (const upd of formalPushes) {
    if (upd.remoteBranch !== currentBranch) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `禁止跨工作区推送正式分支 \`${upd.remoteBranch}\`（当前工作区位于 \`${currentBranch ?? "(detached)"}\`），请切换到对应工作区后再推送。`,
      });
    }
    const sc = inferBranchScope(upd.remoteBranch);
    if (sc) targetScopes.push(sc);
  }

  const docDir = join(repoRoot, DOCS_REL_DIR);
  await syncDocRepo({
    docDir,
    docBranch: workflow.documentRepo.branch,
    docRepository: workflow.documentRepo.repository,
    targetScopes,
    readOnly: false,
  });

  assertDocRepoCleanAndPushed(
    docDir,
    workflow.documentRepo.branch,
    currentBranch,
    "推送代码",
    workflow.documentRepo.repository,
  );

  return {
    text: `文档仓检查通过（\`${DOCS_REL_DIR}\`）`,
    json: { passed: true, docDir: DOCS_REL_DIR, checkedFormalBranches: formalPushes.map((u) => u.remoteBranch) },
  };
}

async function runPreCommit(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {});
  assertNoExtraPositionals(parsed, 0);

  // Preserve GIT_INDEX_FILE so partial commits inspect the exact staged index!
  const repoRoot = getRepoRoot(runtime.cwd, false);
  const diffRes = runGit(repoRoot, ["diff", "--cached", "--name-only", "-z"], { stripEnv: false });
  const stagedFiles = diffRes.stdout.split("\0").filter(Boolean);

  const deletedRes = runGit(repoRoot, ["diff", "--cached", "--diff-filter=D", "--name-only", "-z"], { stripEnv: false });
  const deletedFiles = new Set(deletedRes.stdout.split("\0").filter(Boolean));

  const errors: string[] = [];
  for (const file of stagedFiles) {
    if (file === DOCS_REL_DIR || file.startsWith(`${DOCS_REL_DIR}/`)) {
      errors.push(`禁止将独立文档仓路径暂存进代码仓：${file}`);
    }
  }

  // P1-10: Block accidental deletion of `.spectrail/workflow.json`.
  if (deletedFiles.has(WORKFLOW_REL_PATH)) {
    errors.push(`禁止删除工作流配置文件：${WORKFLOW_REL_PATH}`);
  } else if (stagedFiles.includes(WORKFLOW_REL_PATH)) {
    const showRes = runGit(repoRoot, ["show", `:${WORKFLOW_REL_PATH}`], { stripEnv: false, allowNonZero: true });
    if (showRes.status !== 0) {
      errors.push(`${WORKFLOW_REL_PATH}: 无法从暂存区读取配置文件`);
    } else {
      try {
        const parsedWf = JSON.parse(showRes.stdout);
        const issues = validateWorkflow(parsedWf);
        for (const issue of issues) errors.push(`${WORKFLOW_REL_PATH}: ${issue}`);
      } catch (err: unknown) {
        errors.push(`${WORKFLOW_REL_PATH}: JSON 解析失败（${(err as Error).message}）`);
      }
    }
  }

  if (errors.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `暂存区检查未通过：\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    });
  }

  return {
    text: `暂存区检查通过（${stagedFiles.length} 个文件）`,
    json: { passed: true, checkedFiles: stagedFiles.length },
  };
}
