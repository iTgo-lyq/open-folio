import { readFileSync } from "node:fs";
import {
  SpecTrailError,
  collectChangeAllPrUrls,
  fetchBranch,
  findWorktreeForBranch,
  getLocalRefSha,
  getRemoteBranchSha,
  localBranchExists,
  pruneEmptyKeys,
  revCount,
  runGit,
  type ChangeState,
  type ExtraFileRewrite,
  type StoredRecord,
} from "@open-folio/core";

export type UntouchedBranchCheck =
  | {
      untouched: true;
      targetBranch: string;
      targetSha: string;
      remoteBranchSha: string | null;
      localBranchSha: string | null;
    }
  | {
      untouched: false;
      targetBranch: string;
      reasons: string[];
    };

/**
 * Verifies whether a Change's business-repo branch has zero changes relative to its target branch:
 * - No registered `pr` or `previousPrs`
 * - No bound worktree (including primary worktree)
 * - Zero unique commits on both remote `origin/<branch>` and local `<branch>` vs `origin/<targetBranch>`
 */
export function inspectUntouchedChangeBranch(
  repoRoot: string,
  rec: StoredRecord<ChangeState>,
  targetBranch: string,
  options: { throwOnFetchError?: boolean } = {},
): UntouchedBranchCheck {
  const { throwOnFetchError = true } = options;
  const reasons: string[] = [];
  if (collectChangeAllPrUrls(rec.state).length > 0) {
    reasons.push("已登记 PR（含子仓 PR 与历史 previousPrs）");
  }
  const boundWt = findWorktreeForBranch(repoRoot, rec.state.branch);
  if (boundWt) {
    reasons.push(`分支 \`${rec.state.branch}\` 已绑定工作区`);
  }
  if (reasons.length > 0) {
    return { untouched: false, targetBranch, reasons };
  }

  const fTarget = fetchBranch(repoRoot, targetBranch);
  if (fTarget.status !== 0) {
    const msg = `无法拉取目标分支 \`origin/${targetBranch}\` 以核对分支提交状态：${fTarget.stderr.trim() || "远端分支不存在"}`;
    if (!throwOnFetchError) return { untouched: false, targetBranch, reasons: [msg] };
    throw new SpecTrailError({ code: "GIT_ERROR", message: msg });
  }
  const targetSha = getLocalRefSha(repoRoot, `origin/${targetBranch}`);
  if (!targetSha) {
    const msg = `无法解析目标分支 \`origin/${targetBranch}\` 提交，无法确认分支是否无变更。`;
    if (!throwOnFetchError) return { untouched: false, targetBranch, reasons: [msg] };
    throw new SpecTrailError({ code: "GIT_ERROR", message: msg });
  }

  let remoteBranchSha: string | null = null;
  const fBranch = fetchBranch(repoRoot, rec.state.branch);
  if (fBranch.status === 0) {
    remoteBranchSha = getLocalRefSha(repoRoot, `origin/${rec.state.branch}`);
  } else if (getRemoteBranchSha(repoRoot, rec.state.branch)) {
    const msg = `无法拉取分支 \`origin/${rec.state.branch}\`：${fBranch.stderr.trim()}`;
    if (!throwOnFetchError) return { untouched: false, targetBranch, reasons: [msg] };
    throw new SpecTrailError({ code: "GIT_ERROR", message: msg });
  }

  const localBranchSha = localBranchExists(repoRoot, rec.state.branch)
    ? getLocalRefSha(repoRoot, rec.state.branch)
    : null;

  const remoteUnique = remoteBranchSha ? revCount(repoRoot, `${targetSha}..${remoteBranchSha}`, true) : 0;
  const localUnique = localBranchSha ? revCount(repoRoot, `${targetSha}..${localBranchSha}`, true) : 0;
  if (remoteUnique > 0 || localUnique > 0) {
    reasons.push(`分支 \`${rec.state.branch}\` 存在相对目标分支 \`${targetBranch}\` 的独有提交`);
  }

  if (reasons.length > 0) {
    return { untouched: false, targetBranch, reasons };
  }

  return {
    untouched: true,
    targetBranch,
    targetSha,
    remoteBranchSha,
    localBranchSha,
  };
}

/** CAS-deletes an empty local branch without relying on `git branch -d` HEAD merge checks. */
export function deleteEmptyLocalBranchCas(repoRoot: string, branch: string, expectedSha: string): boolean {
  const res = runGit(repoRoot, ["update-ref", "-d", `refs/heads/${branch}`, expectedSha], { allowNonZero: true });
  return res.status === 0;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Returns true if `parentRec.relJsonPath` exists in `HEAD` and its only local uncommitted change
 * is adding `childId` into `children` (the exact state immediately after `cli change create --parent`).
 */
export function isParentDirtyOnlyForChildAdd(
  docDir: string,
  parentRec: StoredRecord<ChangeState>,
  childId: string,
): boolean {
  const headRes = runGit(docDir, ["show", `HEAD:${parentRec.relJsonPath}`], { allowNonZero: true });
  if (headRes.status !== 0 || !headRes.stdout.trim()) return false;
  let headState: ChangeState;
  try {
    headState = JSON.parse(headRes.stdout) as ChangeState;
  } catch {
    return false;
  }
  const headChildren = headState.children ?? [];
  const currChildren = parentRec.state.children ?? [];
  if (headChildren.includes(childId) || !currChildren.includes(childId)) return false;

  const withoutChild = currChildren.filter((c) => c !== childId);
  const normalizedCurr = pruneEmptyKeys({
    ...parentRec.state,
    children: withoutChild.length > 0 ? withoutChild : undefined,
  });
  return stableJson(headState) === stableJson(normalizedCurr);
}

/** Builds an `ExtraFileRewrite` for updating a parent's `children` array (replace or remove). */
export function buildParentChildrenRewrite(
  docDir: string,
  parentRec: StoredRecord<ChangeState>,
  oldChildId: string,
  newChildId: string | null,
  parentDirty: boolean,
): { rewrite: ExtraFileRewrite; nextParentState: ChangeState } | null {
  const current = parentRec.state.children ?? [];
  if (!current.includes(oldChildId)) return null;

  const nextChildren =
    newChildId === null
      ? current.filter((c) => c !== oldChildId)
      : [...new Set(current.map((c) => (c === oldChildId ? newChildId : c)))];
  const nextParentState: ChangeState = pruneEmptyKeys({
    ...parentRec.state,
    children: nextChildren.length > 0 ? nextChildren : undefined,
  });

  const originalContent = readFileSync(parentRec.absJsonPath, "utf8");
  const nextContent = `${JSON.stringify(nextParentState, null, 2)}\n`;
  const allowDirty = parentDirty && isParentDirtyOnlyForChildAdd(docDir, parentRec, oldChildId);

  return {
    rewrite: {
      relPath: parentRec.relJsonPath,
      originalContent,
      nextContent,
      allowDirty,
    },
    nextParentState,
  };
}
