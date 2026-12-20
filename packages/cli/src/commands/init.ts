import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  WORKFLOW_REL_PATH,
  getManagedSubmodules,
  getRepoRoot,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  readWorkflowConfig,
} from "@open-folio/core";
import { assertNoExtraPositionals, parseFlags } from "../args.js";
import {
  cloneOrSyncDocRepo,
  installGitHooks,
  installSubmoduleGitHooks,
  type CliRuntime,
  type CommandOutput,
} from "../context.js";

const SETUP_GUIDE_PATH = ".agents/skills/spec-trail/references/setup.md";

const STATUS_LABEL: Record<string, string> = {
  cloned: "已克隆",
  updated: "已更新",
  "up-to-date": "已是最新",
  "dirty-kept": "本地有未提交改动（已保留现场）",
};

export async function runInit(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {});
  assertNoExtraPositionals(parsed, 0);
  const repoRoot = getRepoRoot(runtime.cwd);
  const { exists, config, errors } = readWorkflowConfig(repoRoot);

  if (!exists || !config) {
    const label = exists ? "校验失败" : "缺失";
    if (parsed.json) {
      throw new SpecTrailError({
        code: "WORKFLOW_INVALID",
        message: exists
          ? `.spectrail/workflow.json 校验失败：${errors.join("；")}（接入指南：${SETUP_GUIDE_PATH}）`
          : `缺少 .spectrail/workflow.json，请按接入指南（${SETUP_GUIDE_PATH}）创建后重新运行 cli init。`,
        nextCommand: "cli init",
      });
    }
    const lines = [
      "# SpecTrail 初始化",
      "",
      `- 配置文件：\`${WORKFLOW_REL_PATH}\`（${label}）`,
      ...(exists ? errors.map((e) => `  - ${e}`) : []),
      `- 接入指南：\`${SETUP_GUIDE_PATH}\``,
      `- 待办：请按接入指南${exists ? "修复" : "创建"} \`${WORKFLOW_REL_PATH}\` 后重新运行 \`cli init\`。`,
    ];
    return {
      text: lines.join("\n"),
      json: { ok: false },
      exitCode: 1,
    };
  }

  const syncRes = cloneOrSyncDocRepo(repoRoot, config);
  const hookRes = installGitHooks(repoRoot);
  const submodulesEnabled = isSubmoduleWorkflowEnabled(config);
  const submoduleHooksInstalled: string[] = [];
  if (submodulesEnabled) {
    for (const sub of getManagedSubmodules(repoRoot, config)) {
      const subDir = join(repoRoot, sub.path);
      if (!isSubmoduleInitialized(subDir)) continue;
      const subHookRes = installSubmoduleGitHooks(subDir);
      if (subHookRes.installed) submoduleHooksInstalled.push(sub.path);
    }
  }
  const statusText = STATUS_LABEL[syncRes.status] ?? syncRes.status;

  const lines = [
    "# SpecTrail 初始化",
    "",
    `- 配置文件：\`${WORKFLOW_REL_PATH}\`（有效）`,
    `- 文档仓：\`${DOCS_REL_DIR}\`（${statusText}，当前：\`${config.documentRepo.branch}@${syncRes.headSha}\`）`,
    ...(submoduleHooksInstalled.length > 0
      ? [`- 已安装子模块 \`pre-push\` 护栏：${submoduleHooksInstalled.map((p) => `\`${p}\``).join("、")}`]
      : []),
    "- 下一步：工作区已就绪，运行 `cli status` 开始。",
  ];

  return {
    text: lines.join("\n"),
    json: {
      workflow: { path: WORKFLOW_REL_PATH, valid: true },
      doc: {
        path: DOCS_REL_DIR,
        status: syncRes.status,
        branch: config.documentRepo.branch,
        commit: syncRes.headSha,
      },
      hooks: {
        installed: hookRes.installed,
        ...(submodulesEnabled ? { submodulesInstalled: submoduleHooksInstalled } : {}),
      },
    },
  };
}
