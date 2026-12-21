import type { PlatformRegistry } from "@open-folio/core";

export interface PrBranchWarningInput {
  platform: PlatformRegistry;
  prUrl: string;
  cwd: string;
  repoCwd?: string;
  expectedHeadBranch: string;
  expectedBaseBranch: string;
  subjectLabel: string;
}

/**
 * Best-effort check of a registered PR's head/base branches against SpecTrail's derived branches.
 * Never throws or blocks registration; returns human-readable warnings when mismatched or unreachable.
 */
export async function checkRegisteredPrBranches(input: PrBranchWarningInput): Promise<string[]> {
  const { platform, prUrl, cwd, repoCwd, expectedHeadBranch, expectedBaseBranch, subjectLabel } = input;
  try {
    const state = await platform.getPrState(prUrl, { cwd, repoCwd });
    const warnings: string[] = [];
    if (state.headBranch && state.headBranch !== expectedHeadBranch) {
      warnings.push(
        `${subjectLabel} 源分支为 \`${state.headBranch}\`，与预期源分支 \`${expectedHeadBranch}\` 不一致，请确认是否误登记或提错分支。`,
      );
    }
    if (state.baseBranch && state.baseBranch !== expectedBaseBranch) {
      warnings.push(
        `${subjectLabel} 目标分支为 \`${state.baseBranch}\`，与推导目标分支 \`${expectedBaseBranch}\` 不一致（若非有意调整，建议先修改 PR 目标分支）。`,
      );
    }
    return warnings;
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const msg = rawMsg.replace(/\s*\r?\n\s*/g, " ").trim() || "未知错误";
    return [`无法核对 ${subjectLabel} 的分支信息（${msg}），已照常登记。`];
  }
}
