import { join } from "node:path";
import {
  SpecTrailError,
  assertStoreHealthy,
  doesPrUrlMatchRepo,
  findActiveChange,
  getManagedSubmodules,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  isValidHttpUrl,
  loadStore,
  normalizeSubmodulePath,
  pruneEmptyKeys,
  readOriginUrl,
  resolveChangeTargetBranch,
  resolveSubmoduleTargetBranch,
  sortRecordByKey,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type StoredRecord,
  type SubmodulePrState,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import { checkRegisteredPrBranches } from "../../pr-warnings.js";
import { resolveChangeId } from "./shared.js";

export async function changeRegisterPr(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    url: { type: "string" },
    submodule: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const url = requireStringFlag(parsed, "url", "PR 链接");
  if (!isValidHttpUrl(url)) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `无效的 PR URL：${url}` });
  }

  const submoduleRaw = getStringFlag(parsed, "submodule");
  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec: StoredRecord<ChangeState> | undefined =
      findActiveChange(store, id) ?? store.archivedChanges.find((c) => c.id === id && c.state.status === "archived");

    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃或待合入 Change \`${id}\`。` });
    }

    const mainOriginUrl = readOriginUrl(ctx.repoRoot, true);
    const mainTargetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);

    if (submoduleRaw !== undefined) {
      if (!isSubmoduleWorkflowEnabled(ctx.workflow)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: "当前仓库未启用子模块协同（`.spectrail/workflow.json` 中 `submodules.enabled` 不为 `true`）。",
        });
      }
      if (!rec.state.pr) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: "登记子模块 PR 前须先登记主仓 PR（保证主仓 PR 最先开启、最后合入）。",
          nextCommand: `cli change register-pr --id ${id} --url <主仓-PR-URL>`,
        });
      }
      const subPath = normalizeSubmodulePath(submoduleRaw);
      const managed = getManagedSubmodules(ctx.repoRoot, ctx.workflow);
      const subEntry = managed.find((s) => s.path === subPath);
      if (!subEntry) {
        throw new SpecTrailError({
          code: "NOT_FOUND",
          message: `未找到受管子模块 \`${subPath}\`（请检查 \`.gitmodules\` 与 \`submodules.ignore\`）。`,
        });
      }
      if (!doesPrUrlMatchRepo(url, subEntry.url, mainOriginUrl)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `PR URL（${url}）与子模块 \`${subPath}\` 的仓库地址（${subEntry.url}）不匹配。`,
        });
      }

      const currentMap: Record<string, SubmodulePrState> = { ...(rec.state.submodulePrs ?? {}) };
      const existing = currentMap[subPath];
      const unchanged = existing?.pr === url;
      const replaced = unchanged ? null : (existing?.pr ?? null);
      let nextState = rec.state;
      if (!unchanged) {
        const previousPrs = [...(existing?.previousPrs ?? [])];
        if (replaced && !previousPrs.includes(replaced)) previousPrs.push(replaced);
        currentMap[subPath] = pruneEmptyKeys({
          pr: url,
          previousPrs: previousPrs.length > 0 ? previousPrs : undefined,
        });
        nextState = pruneEmptyKeys({
          ...rec.state,
          submodulePrs: sortRecordByKey(currentMap),
        });
        writeJsonClean(rec.absJsonPath, nextState);
      }

      const subDir = join(ctx.repoRoot, subPath);
      const repoCwd = isSubmoduleInitialized(subDir) ? subDir : undefined;
      const subTargetBranch = resolveSubmoduleTargetBranch(subEntry, mainTargetBranch, ctx.workflow);
      const warnings = await checkRegisteredPrBranches({
        platform: runtime.platform,
        prUrl: url,
        cwd: ctx.repoRoot,
        repoCwd,
        expectedHeadBranch: rec.state.branch,
        expectedBaseBranch: subTargetBranch,
        subjectLabel: `子模块 \`${subPath}\` PR`,
      });
      const lines = [
        unchanged ? `已登记子模块 \`${subPath}\` 的 PR（无变更）` : `已登记 Change \`${id}\` 子模块 \`${subPath}\` 的 PR`,
        `- PR：${url}`,
      ];
      if (replaced) lines.push(`- 已留存旧 PR（previousPrs）：${replaced}`);
      for (const w of warnings) lines.push(`- 警告：${w}`);
      return {
        text: lines.join("\n"),
        json: {
          change: nextState,
          submodule: subPath,
          pr: url,
          replaced,
          ...(warnings.length > 0 ? { warnings } : {}),
        },
      };
    }

    // Prevent registering a managed submodule's PR as the main repository PR.
    if (isSubmoduleWorkflowEnabled(ctx.workflow)) {
      const matchesMain = mainOriginUrl ? doesPrUrlMatchRepo(url, mainOriginUrl) : false;
      if (!matchesMain) {
        const matchedSub = getManagedSubmodules(ctx.repoRoot, ctx.workflow).find((s) =>
          doesPrUrlMatchRepo(url, s.url, mainOriginUrl),
        );
        if (matchedSub) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `该 PR URL 属于受管子模块 \`${matchedSub.path}\`，请使用 \`--submodule ${matchedSub.path}\` 登记，避免误登记为主仓 PR。`,
            nextCommand: `cli change register-pr --id ${id} --submodule ${matchedSub.path} --url ${url}`,
          });
        }
      }
    }

    const unchanged = rec.state.pr === url;
    const replaced = unchanged ? null : (rec.state.pr ?? null);
    let nextState = rec.state;
    if (!unchanged) {
      const previousPrs = [...(rec.state.previousPrs ?? [])];
      if (replaced && !previousPrs.includes(replaced)) {
        previousPrs.push(replaced);
      }
      nextState = pruneEmptyKeys({
        ...rec.state,
        pr: url,
        previousPrs: previousPrs.length > 0 ? previousPrs : undefined,
      });
      writeJsonClean(rec.absJsonPath, nextState);
    }

    const warnings = await checkRegisteredPrBranches({
      platform: runtime.platform,
      prUrl: url,
      cwd: ctx.repoRoot,
      expectedHeadBranch: rec.state.branch,
      expectedBaseBranch: mainTargetBranch,
      subjectLabel: "主仓 PR",
    });
    const lines = [
      unchanged ? `已登记 Change \`${id}\` 的 PR（无变更）` : `已登记 Change \`${id}\` 的 PR`,
      `- PR：${url}`,
    ];
    if (replaced) lines.push(`- 已留存旧 PR（previousPrs）：${replaced}`);
    for (const w of warnings) lines.push(`- 警告：${w}`);

    return {
      text: lines.join("\n"),
      json: {
        change: nextState,
        pr: url,
        replaced,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
    };
  });
}
