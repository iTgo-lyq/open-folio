import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertStoreHealthy,
  detectModifiedManagedSubmodules,
  doesPrUrlMatchRepo,
  getCommitsInRange,
  getDiffNameOnly,
  getLocalRefSha,
  getRepoRoot,
  isSubmoduleWorkflowEnabled,
  isValidBranchName,
  isValidHttpUrl,
  loadStore,
  readOriginUrl,
  requireWorkflowConfig,
  resolveChangeTargetBranch,
} from "@open-folio/core";
import { assertNoExtraPositionals, parseFlags, requireStringFlag } from "../args.js";
import type { CliRuntime, CommandOutput } from "../context.js";

const SKIP_MARKER = "[skip-spectrail]";

export async function runCi(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  if (subcommand !== "check-pr") {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: subcommand ? `未知 ci 子命令：${subcommand}` : "缺少 ci 子命令（支持：check-pr）。",
    });
  }

  const parsed = parseFlags(argv, {
    "pr-url": { type: "string" },
    "head-branch": { type: "string" },
    "base-branch": { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const prUrl = requireStringFlag(parsed, "pr-url", "PR 链接");
  const headBranch = requireStringFlag(parsed, "head-branch", "PR 源分支");
  const baseBranch = requireStringFlag(parsed, "base-branch", "PR 目标分支");

  if (!isValidHttpUrl(prUrl)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `无效的 --pr-url：${prUrl}` });
  }
  if (!isValidBranchName(headBranch) || !isValidBranchName(baseBranch)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: "无效的源分支或目标分支名称。" });
  }

  // Pure offline: read workflow.json and `.spectrail/docs` directly from cwd without any network calls.
  const repoRoot = getRepoRoot(runtime.cwd);
  const workflow = requireWorkflowConfig(repoRoot);
  const docDir = join(repoRoot, DOCS_REL_DIR);
  if (!existsSync(docDir)) {
    throw new SpecTrailError({
      code: "DOC_MISSING",
      message: `未找到文档仓目录 \`${DOCS_REL_DIR}\`，请确认 CI 已将独立文档仓检出至该路径。`,
    });
  }

  // Rule 1: Block any spike/* branch from merging via PR.
  if (headBranch.startsWith("spike/")) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `探索分支 "${headBranch}" 严禁直接合入，请归档 Spike 后另开正式 Change`,
    });
  }

  // Rule 2: Release PR (integrationBranch -> releaseBranch).
  if (headBranch === workflow.integrationBranch && baseBranch === workflow.releaseBranch) {
    return {
      text: `归档校验通过：发版 PR（${prUrl}）`,
      json: { passed: true, kind: "release", prUrl, headBranch, baseBranch },
    };
  }

  // P0-12: Reject corrupted or directory/status-mismatched state JSON files instead of silently skipping them.
  const store = loadStore(docDir);
  assertStoreHealthy(store);

  // Rule 3: Active dedicated-branch Topic batch PR (topic.branch -> integrationBranch & PR URL registered).
  if (baseBranch === workflow.integrationBranch) {
    const matchedTopic = store.activeTopics.find(
      (t) => t.state.branch === headBranch && (t.state.prs ?? []).includes(prUrl),
    );
    if (matchedTopic) {
      return {
        text: `归档校验通过：Topic \`${matchedTopic.id}\` 批次 PR（${prUrl}）`,
        json: { passed: true, kind: "topic", topicId: matchedTopic.id, prUrl, headBranch, baseBranch },
      };
    }
  }

  // Rule 4 (P1-13 + P0-11 + P0-8): Exempt path requires BOTH baseRef and headRef explicitly resolved offline (never fallback to arbitrary HEAD).
  if (!headBranch.startsWith("change/") && !headBranch.startsWith("topic/")) {
    const baseRef = resolveOfflineRef(repoRoot, baseBranch);
    const headRef = resolveOfflineRef(repoRoot, headBranch);
    if (baseRef && headRef) {
      // `--no-renames` inside getDiffNameOnly ensures moving code into `<specsPath>/` emits both source & dest paths!
      const diffFiles = getDiffNameOnly(repoRoot, `${baseRef}...${headRef}`, { offline: true });
      const specsPrefix = `${workflow.specsPath.replace(/\/+$/, "")}/`;
      if (diffFiles.length > 0 && diffFiles.every((f) => f.startsWith(specsPrefix))) {
        return {
          text: `归档校验通过：免建修正 PR（仅修改 \`${workflow.specsPath}/\`，${prUrl}）`,
          json: { passed: true, kind: "exempt-specs", prUrl, headBranch, baseBranch },
        };
      }
      const commits = getCommitsInRange(repoRoot, `${baseRef}..${headRef}`, { offline: true });
      if (commits.length > 0 && commits.every((c) => c.message.includes(SKIP_MARKER))) {
        return {
          text: `归档校验通过：免建修正 PR（全部新增提交含 \`${SKIP_MARKER}\`，${prUrl}）`,
          json: { passed: true, kind: "exempt-marker", prUrl, headBranch, baseBranch },
        };
      }
    }
  }

  // Rule 5: Change PR must match a unique status === "archived" Change in archive/changes/.
  const archivedMatches = store.archivedChanges.filter(
    (c) => c.state.status === "archived" && c.state.branch === headBranch,
  );
  if (archivedMatches.length === 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `未在 \`${DOCS_REL_DIR}/archive/changes/\` 中找到源分支为 \`${headBranch}\` 且状态为 \`archived\` 的归档 Change（请先执行 \`cli change archive\`）。`,
    });
  }
  if (archivedMatches.length > 1) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `存在多条状态为 \`archived\` 且源分支为 \`${headBranch}\` 的冲突归档记录：${archivedMatches.map((c) => c.dirName).join("、")}。`,
    });
  }

  const record = archivedMatches[0]!;
  const change = record.state;

  if (change.pr !== prUrl) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `归档 Change \`${change.id}\` 登记的 PR（${change.pr ?? "未登记"}）与当前 PR（${prUrl}）不一致。`,
    });
  }

  const expectedBase = resolveChangeTargetBranch(change, store, workflow);
  if (baseBranch !== expectedBase) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `归档 Change \`${change.id}\` 的递归目标分支应为 \`${expectedBase}\`，与当前 PR 目标分支 \`${baseBranch}\` 不一致。`,
    });
  }

  const activeSpikes = store.activeSpikes.filter((s) => s.state.change === change.id);
  if (activeSpikes.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `归档 Change \`${change.id}\` 仍关联活跃 Spike：${activeSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
    });
  }

  // Offline submodule PR completeness & repo URL verification (reads `.gitmodules` from headRef; shallow clones fail closed).
  const checkedSubmodules: string[] = [];
  if (isSubmoduleWorkflowEnabled(workflow)) {
    const baseRef = resolveOfflineRef(repoRoot, baseBranch);
    const headRef = resolveOfflineRef(repoRoot, headBranch);
    if (!baseRef || !headRef) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `启用子模块协同后，离线门禁需要同时解析 \`${baseBranch}\` 与 \`${headBranch}\` 的本地/远端跟踪引用（当前 base=${baseRef ?? "缺失"}、head=${headRef ?? "缺失"}）。`,
      });
    }
    const modifiedSubs = detectModifiedManagedSubmodules(repoRoot, baseRef, headRef, workflow, {
      offline: true,
      strict: true,
    });
    const mainOriginUrl = readOriginUrl(repoRoot, true);
    const registeredMap = change.submodulePrs ?? {};
    for (const mod of modifiedSubs) {
      const reg = registeredMap[mod.entry.path];
      if (!reg?.pr) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `归档 Change \`${change.id}\` 改动了受管子模块 \`${mod.entry.path}\`，但 \`change.json.submodulePrs\` 未登记对应 PR。`,
        });
      }
      if (!doesPrUrlMatchRepo(reg.pr, mod.entry.url, mainOriginUrl)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `归档 Change \`${change.id}\` 子模块 \`${mod.entry.path}\` 登记的 PR（${reg.pr}）与 \`.gitmodules\` 仓库地址（${mod.entry.url}）不匹配。`,
        });
      }
      checkedSubmodules.push(mod.entry.path);
    }
  }

  return {
    text: `归档校验通过：Change \`${change.id}\`（\`${headBranch}\` -> \`${baseBranch}\`，PR ${prUrl}${checkedSubmodules.length > 0 ? `，已校验子模块：${checkedSubmodules.join("、")}` : ""}）`,
    json: {
      passed: true,
      kind: "change",
      changeId: change.id,
      prUrl,
      headBranch,
      baseBranch,
      ...(checkedSubmodules.length > 0 ? { checkedSubmodules } : {}),
    },
  };
}

function resolveOfflineRef(repoRoot: string, branch: string): string | null {
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    if (getLocalRefSha(repoRoot, ref, true)) return ref;
  }
  return null;
}
