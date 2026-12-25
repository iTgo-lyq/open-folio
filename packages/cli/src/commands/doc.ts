import {
  SpecTrailError,
  createMediaStorageAdapter,
  getDirtyEntries,
  parseScopeList,
  publishDocScopes,
  resolvePrimaryWorktreeRoot,
  type DocScope,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../args.js";
import { inferBranchScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../context.js";
import { appendMulticaWarnings, buildMulticaPublishBeforeCommit } from "../multica-hook.js";

export async function runDoc(subcommand: string | undefined, argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  if (subcommand !== "publish") {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: subcommand ? `未知 doc 子命令：${subcommand}` : "缺少 doc 子命令（支持：publish）。",
    });
  }

  const parsed = parseFlags(argv, {
    message: { type: "string", alias: "m" },
    scope: { type: "string" },
    "allow-media": { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 0);

  const scopeRaw = getStringFlag(parsed, "scope");
  const message = getStringFlag(parsed, "message");
  const allowMedia = getBoolFlag(parsed, "allow-media");
  const explicitScopes: DocScope[] = scopeRaw ? parseScopeList(scopeRaw) : [];

  return withSyncedWorkspace(
    runtime.cwd,
    { targetScopes: explicitScopes, allowDivergedForRebase: true },
    async (ctx) => {
      let scopes: DocScope[] = explicitScopes;
      if (scopes.length === 0) {
        const inferred = inferBranchScope(ctx.branch);
        if (inferred) {
          scopes = [inferred];
        } else if (getDirtyEntries(ctx.docDir).length > 0) {
          throw new SpecTrailError({
            code: "INVALID_ARGS",
            message: "在主工作区存在未提交文档改动时，必须显式传入 `--scope <topic|change|spike>/<id>`、`--scope prototypes` 或 `--scope multica`。",
          });
        }
      }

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

      const result = await publishDocScopes({
        docDir: ctx.docDir,
        docBranch: ctx.workflow.documentRepo.branch,
        docRepository: ctx.workflow.documentRepo.repository,
        scopes,
        message,
        maxTrailSizeMb: ctx.workflow.maxTrailSizeMb,
        mediaGate,
        allowMedia,
        beforeCommit: buildMulticaPublishBeforeCommit({
          repoRoot: ctx.repoRoot,
          docDir: ctx.docDir,
          workflow: ctx.workflow,
          action: "doc publish",
        }),
        notifyOpenfolio: {
          repoRoot: ctx.repoRoot,
          workflowOpenfolioUrl: ctx.workflow.openfolioUrl,
          integrationBranch: ctx.workflow.integrationBranch,
        },
      });

      if (!result.committed && !result.pushed) {
        return {
          text: `文档仓无待发布改动（已是最新：\`${result.branch}@${result.commitSha}\`）`,
          json: result,
        };
      }

      if (!result.committed) {
        const lines = [`已推送文档仓 \`.spectrail/docs\`（\`${result.branch}@${result.commitSha}\`）`];
        appendMulticaWarnings(lines, result.warnings);
        return {
          text: lines.join("\n"),
          json: result,
        };
      }

      const scopeLabel = result.scopes.join(", ");
      const lines = [
        `已发布文档仓范围 \`${scopeLabel}\``,
        `- 提交：\`${result.commitSha}\`（${result.fileCount} 个文件）`,
        `- 远端：已推送至 \`${result.branch}@${result.commitSha}\`${result.rebasedRetries > 0 ? `（自动变基重试 ${result.rebasedRetries} 次）` : ""}`,
      ];
      appendMulticaWarnings(lines, result.warnings);
      return { text: lines.join("\n"), json: result };
    },
  );
}
