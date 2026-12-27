import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  getRepoRoot,
  requireWorkflowConfig,
  syncDocRepo,
  verifyMulticaEnvironment,
} from "@open-folio/core";
import { assertNoExtraPositionals, parseFlags } from "../args.js";
import type { CliRuntime, CommandOutput } from "../context.js";

export async function runMultica(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  if (subcommand !== "verify") {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: subcommand ? `未知 multica 子命令：${subcommand}` : "缺少 multica 子命令（支持：verify）。",
    });
  }

  // Strictly reject any unknown flags (no --force / --skip bypasses).
  const parsed = parseFlags(argv, {});
  assertNoExtraPositionals(parsed, 0);

  const repoRoot = getRepoRoot(runtime.cwd);
  const workflow = requireWorkflowConfig(repoRoot);
  const docDir = join(repoRoot, DOCS_REL_DIR);
  if (!existsSync(join(docDir, ".git"))) {
    throw new SpecTrailError({
      code: "DOC_MISSING",
      message: "文档仓 `.spectrail/docs` 尚未初始化，无法验证 Multica 环境。",
      nextCommand: "cli init",
    });
  }

  // Best-effort read-only sync so remote multica.json fixes are picked up without blocking local uncommitted fixes.
  await syncDocRepo({
    docDir,
    docBranch: workflow.documentRepo.branch,
    docRepository: workflow.documentRepo.repository,
    readOnly: true,
  });

  const result = verifyMulticaEnvironment(repoRoot, docDir, runtime.cwd);
  const projectList = result.checkedProjects.map((p) => `${p.kind}(${p.projectId})`).join("、");
  const lines = [
    result.unlocked
      ? "Multica 环境实时校验通过，已自动解除仓库锁定"
      : "Multica 环境实时校验通过（当前无待解除锁文件）",
    `- 服务地址：${result.serverUrl}`,
    `- 工作空间：\`${result.workspaceId}\``,
    `- 已校验项目：${projectList}`,
  ];
  if (result.removedLocks.length > 0) {
    lines.push(`- 已清理锁文件：${result.removedLocks.map((p) => `\`${p}\``).join("、")}`);
  }

  return {
    text: lines.join("\n"),
    json: result,
  };
}
