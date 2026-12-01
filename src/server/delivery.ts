import "server-only";
import type {
  ChangeGroup,
  Delivery,
  IntegrationIndex,
  PullRequest,
  ReleaseSource,
  ReleaseVersion,
} from "../lib/model.ts";
import { primaryRecord } from "../lib/model.ts";
import { AppError } from "./errors.ts";
import {
  INTEGRATION_VERSION,
  deliveryPullRequests,
  integrationEvidence,
  sourcePullRequests,
  type IntegrationResult,
} from "../../.agents/skills/spec-trail/scripts/core/integration-records.mjs";
import {
  PullRequestCache,
  type DeliveryReader,
  type CatalogItem,
} from "./pull-requests.ts";
import { parentBranch } from "../../.agents/skills/spec-trail/scripts/core/routing.mjs";
import type { ReleaseArchive } from "../lib/model.ts";
export type { DeliveryReader } from "./pull-requests.ts";

type Input = {
  changes: ChangeGroup[];
  integrationTip: string | null;
  branchTips?: Record<string, string>;
  prepareIntegrations?: (commits: string[]) => Promise<void>;
  readIntegration: (commit: string, id: string) => Promise<IntegrationResult>;
  integrationBranch: string | null;
  releaseSource: ReleaseSource;
  releaseArchives?: Record<string, ReleaseArchive>;
  releaseVersions?: Record<string, ReleaseVersion>;
  externalRelease?: (
    merge: string,
    releaseMerges: string[],
  ) => Promise<string | undefined>;
  previous?: Record<string, Delivery>;
  reader?: DeliveryReader;
  cache?: PullRequestCache;
  ancestor: (before: string, after: string) => Promise<boolean>;
  signal: AbortSignal;
};
const message = (error: unknown) => {
  if (
    error instanceof AppError &&
    ["TOKEN_INVALID", "READ_DENIED", "OPERATION_CANCELLED"].includes(error.code)
  )
    throw error;
  return error instanceof AppError
    ? error.message
    : "PR 信息暂不可读取，请稍后重试。";
};

/** Migrated document archives keep their historical override; in-repository ones must be on integration. */
export function hasReleaseOverride(
  change: ChangeGroup,
  integrationBranch: string | null,
  external = false,
) {
  const candidate = primaryRecord(change);
  return !!(
    candidate?.validCompleted &&
    candidate.archived &&
    (external || candidate.branch === integrationBranch) &&
    candidate.state?.deliveryOverride === "releaseMerged"
  );
}

/** Project only known Changes; platform data never discovers or mutates a Change. */
export async function collectDelivery(input: Input) {
  const { reader, signal, releaseSource } = input;
  const cache = input.cache ?? new PullRequestCache();
  const primary = (group: ChangeGroup) =>
    group.candidates.find((c) => c.key === group.primary);
  const byId = new Map(
    input.changes.map((group) => [group.id, primary(group)]),
  );
  const targets = new Map<string, { branch?: string; error?: string }>();
  for (const group of input.changes) {
    const state = primary(group)?.state;
    if (!state?.parent) continue;
    const parent = byId.get(state.parent)?.state;
    try {
      // Old children already delivered directly retain their historical PR base.
      const branch =
        parent?.branch === input.integrationBranch &&
        parent?.children?.includes(state.id)
          ? input.integrationBranch!
          : parentBranch(
              state,
              parent,
              input.integrationBranch,
              releaseSource.branch,
            );
      targets.set(group.id, { branch });
    } catch {
      targets.set(group.id, { error: "父 Change 关系或开发分支尚不可核实。" });
    }
  }
  const changeBases = [
    ...new Set(
      [
        input.integrationBranch,
        ...[...targets.values()].map((t) => t.branch),
      ].filter((base): base is string => !!base),
    ),
  ];
  if (reader)
    cache.retain(reader, [
      ...changeBases,
      ...(releaseSource.branch ? [releaseSource.branch] : []),
    ]);
  const changeIndex = new Map<string, CatalogItem[]>();
  const releaseCommits = new Map<string, PullRequest[]>();
  const add = <T>(index: Map<string, T[]>, key: string, pr: T) => {
    const items = index.get(key) ?? [];
    items.push(pr);
    index.set(key, items);
  };
  const baseErrors = new Map<string, string>();
  let changeError: string | undefined;
  let releaseError: string | undefined;
  // Every base shares one catalog read, so a failed read fails each base once.
  for (const [kind, base] of [
    ...changeBases.map((base) => ["change", base] as const),
    ["release", releaseSource.branch],
  ] as const) {
    let errorMessage: string | undefined;
    if (reader && base) {
      try {
        for (const pr of await cache.query(reader, base, signal)) {
          const releaseVersion = pr.mergeCommit
            ? input.releaseVersions?.[pr.mergeCommit]?.version
            : undefined;
          if (kind === "change") add(changeIndex, pr.head.branch, pr);
          if (kind === "release" && pr.state === "merged" && pr.mergeCommit)
            add(releaseCommits, pr.mergeCommit, {
              ...pr,
              ...(releaseVersion ? { version: releaseVersion } : {}),
            });
        }
      } catch (error) {
        signal.throwIfAborted();
        errorMessage = message(error);
      }
    } else errorMessage = "PR 信息未接通，交付结果待核实。";
    if (kind === "change") {
      if (errorMessage && base) baseErrors.set(base, errorMessage);
      if (base === input.integrationBranch) changeError = errorMessage;
    } else releaseError = errorMessage;
  }

  const branchTip = (branch: string | null) =>
    branch === input.integrationBranch
      ? input.integrationTip
      : branch
        ? (input.branchTips?.[branch] ?? null)
        : null;
  if (input.prepareIntegrations) {
    const ownedBranches = new Set(
      [...byId.values()].flatMap((candidate) =>
        candidate?.state?.branch ? [candidate.state.branch] : [],
      ),
    );
    const commits = new Set<string>();
    for (const branch of ownedBranches) {
      for (const pr of changeIndex.get(branch) ?? []) {
        signal.throwIfAborted();
        const commit = pr.mergeCommit;
        if (pr.state !== "merged" || !commit || commits.has(commit)) continue;
        // Archived children may still be reachable after their parent branch is deleted.
        const tip = branchTip(pr.base.branch) ?? input.integrationTip;
        if (tip && (await input.ancestor(commit, tip).catch(() => false)))
          commits.add(commit);
      }
    }
    signal.throwIfAborted();
    await input.prepareIntegrations([...commits]);
  }
  if (!input.integrationBranch) changeError = "集成分支尚未配置。";
  const integrations: IntegrationIndex = {
    version: INTEGRATION_VERSION,
    tip: input.integrationTip,
    complete: !changeError && !!input.integrationTip,
    records: {},
    issues: [],
    ...(changeError || !input.integrationTip
      ? { message: changeError ?? "集成版本尚不可读取。" }
      : {}),
  };
  const deliveryByChange: Record<string, Delivery> = {};
  const externalReleaseArchives = new Map<string, ReleaseArchive>();
  let complete = !changeError && !releaseError;
  const remaining = [...input.changes];
  const worker = async () => {
    for (let group = remaining.shift(); group; group = remaining.shift()) {
      signal.throwIfAborted();
      const prior = input.previous?.[group.id];
      const candidate = group.candidates.find((c) => c.key === group.primary);
      const codeCommit = candidate?.validCompleted
        ? candidate.state?.closure.archive?.codeCommit
        : undefined;
      const branch = candidate?.state?.branch;
      const target = targets.get(group.id);
      const localError =
        changeError ??
        target?.error ??
        (target?.branch ? baseErrors.get(target.branch) : undefined);
      const diagnostics: string[] = [];
      let changePrsStale = false;
      const releasePrsStale = !!releaseError;
      let changePrs: PullRequest[] = [];
      if (localError) {
        diagnostics.push(localError);
        changePrsStale = true;
        changePrs = prior?.changePrs ?? [];
      } else if (branch) {
        const identity = {
          repositoryId: reader!.repositoryId,
          integrationBranch: input.integrationBranch!,
          id: group.id,
          branch,
          parentBranch: target?.branch,
        };
        changePrs = input.externalRelease
          ? sourcePullRequests(changeIndex.get(branch) ?? [], {
              ...identity,
              integrationBranch: target?.branch ?? identity.integrationBranch,
            })
          : deliveryPullRequests(changeIndex.get(branch) ?? [], identity);
      } else {
        diagnostics.push("Change 来源或 PR 读取能力尚未就绪。");
        changePrsStale = true;
      }
      const changeConflict =
        changePrs.filter((p) => p.state === "open").length > 1;
      if (changeConflict)
        diagnostics.push(
          "存在多个待合入 PR，无法确定当前交付，请核对登记分支和交付目标。",
        );
      if (input.externalRelease) {
        if (
          codeCommit &&
          changePrs.some(
            (pr) => pr.state === "open" && pr.head.commit !== codeCommit,
          )
        )
          diagnostics.push("当前 PR 候选与文档归档固定的代码提交不符。");
        changePrs = changePrs.filter((pr) =>
          codeCommit ? pr.head.commit === codeCommit : pr.state !== "merged",
        );
      }
      const merged = changePrs.filter((p) => p.state === "merged");
      const targetBranch =
        merged.length === 1
          ? merged[0].base.branch
          : (target?.branch ?? input.integrationBranch);
      const targetTip =
        branchTip(targetBranch) ??
        (candidate?.archived &&
        (input.externalRelease || candidate.branch === input.integrationBranch)
          ? input.integrationTip
          : null);
      let evidence = changePrsStale
        ? {
            status: "unavailable" as const,
            message: localError ?? "Change 来源或 PR 读取能力尚未就绪。",
          }
        : await integrationEvidence(input.ancestor, targetTip, changePrs);
      if (
        input.externalRelease &&
        !changePrsStale &&
        codeCommit &&
        evidence.status === "unavailable" &&
        input.integrationTip &&
        input.integrationTip !== targetTip
      ) {
        const projectEvidence = await integrationEvidence(
          input.ancestor,
          input.integrationTip,
          changePrs,
        );
        if (projectEvidence.status === "found") evidence = projectEvidence;
      }
      let integration =
        evidence.status === "found"
          ? await input.readIntegration(evidence.commit, group.id)
          : evidence;
      if (integration.status === "found" && targetBranch)
        integration = { ...integration, targetBranch };
      Object.defineProperty(integrations.records, group.id, {
        value: integration,
        enumerable: true,
      });
      if (evidence.status === "unavailable") complete = false;
      const integratedCommit =
        evidence.status === "found" &&
        (!input.externalRelease || integration.status === "found")
          ? evidence.commit
          : null;
      if (
        input.externalRelease &&
        evidence.status === "found" &&
        integration.status !== "found"
      )
        diagnostics.push(integration.message);
      if (integratedCommit && integration.status !== "found")
        diagnostics.push(
          "PR 合入已核实，合入差异暂不可用。" + integration.message,
        );
      let inProject = targetBranch === input.integrationBranch;
      let projectError: string | undefined;
      if (integratedCommit && !inProject) {
        try {
          if (!input.integrationTip) throw Error("No project tip");
          inProject = await input.ancestor(
            integratedCommit,
            input.integrationTip,
          );
        } catch {
          projectError = "子项已合入父分支，项目集成历史暂不可核实。";
          complete = false;
        }
      }
      let archive = input.releaseArchives?.[group.id];
      if (
        input.externalRelease &&
        codeCommit &&
        releaseSource.commit &&
        merged.length === 1 &&
        merged[0].mergeCommit
      ) {
        const merge = merged[0].mergeCommit;
        try {
          if (await input.ancestor(merge, releaseSource.commit)) {
            const proof =
              integration.status === "found" && integration.commit === merge
                ? integration
                : await input.readIntegration(merge, group.id);
            if (proof.status === "found") {
              const published: ReleaseArchive = { status: "found" };
              archive = published;
              externalReleaseArchives.set(group.id, published);
              try {
                const introduction = await input.externalRelease(merge, [
                  ...releaseCommits.keys(),
                ]);
                if (introduction) published.introduction = introduction;
              } catch {
                signal.throwIfAborted();
                diagnostics.push("发布批次暂不可核实。");
                complete = false;
              }
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          diagnostics.push("独立归档的代码发布历史暂不可核实。");
          complete = false;
        }
      }
      let releasePrs: PullRequest[];
      const matched =
        !releaseError && archive?.introduction
          ? (releaseCommits.get(archive.introduction) ?? [])
          : [];
      if (releaseError) {
        diagnostics.push(releaseError);
        releasePrs = prior?.releasePrs ?? [];
      } else releasePrs = matched;
      let stage: Delivery["stage"];
      let datedRelease: PullRequest | undefined;
      // candidate.branch is the read source; state.branch retains historical ownership.
      // Document archives change without a PR, so their override needs code already released.
      const overridden =
        hasReleaseOverride(
          group,
          input.integrationBranch,
          !!input.externalRelease,
        ) &&
        (!input.externalRelease ||
          (!!codeCommit &&
            !!releaseSource.commit &&
            (await input
              .ancestor(codeCommit, releaseSource.commit)
              .catch(() => false))));
      if (integratedCommit && !inProject) {
        stage = projectError ? "unknown" : "pendingIntegration";
        diagnostics.push(
          projectError ?? `已合入父分支 ${targetBranch}，等待父项整体集成。`,
        );
      } else if (integratedCommit) {
        stage = "pendingRelease";
        if (releaseSource.message) diagnostics.push(releaseSource.message);
        if (!releaseSource.commit) stage = "unknown";
      } else if (evidence.status !== "missing") {
        stage = "unknown";
        if (evidence.status !== "found") diagnostics.push(evidence.message);
      } else if (candidate?.validCompleted) {
        stage = "pendingIntegration";
        if (changePrs.some((p) => p.state === "merged")) {
          stage = "unknown";
          diagnostics.push("PR 已合入，但尚未找到有效集成记录。");
        } else if (
          !changePrsStale &&
          !changePrs.some((p) => p.state === "open")
        )
          diagnostics.push("尚无待合入的关联 Change PR。");
      }
      if (stage === "pendingIntegration" && (changePrsStale || changeConflict))
        stage = "unknown";
      // An unreadable release snapshot only blocks work that is waiting for release.
      const releaseUnknown =
        archive?.status === "invalid" ||
        (archive?.status === "unavailable" && stage === "pendingRelease");
      if (archive?.message && (archive.status === "found" || releaseUnknown))
        diagnostics.push(archive.message);
      if (releaseUnknown) stage = "unknown";
      if (overridden) stage = "releaseMerged";
      if (archive?.status === "found") {
        stage = "releaseMerged";
        // A failed PR read keeps the batch from the last successful read.
        const dated = releaseError
          ? releasePrs.filter(
              (p) =>
                p.number === prior?.releaseMergedPrNumber &&
                p.base.branch === releaseSource.branch &&
                p.mergeCommit === archive.introduction,
            )
          : matched;
        if (
          dated.length === 1 &&
          dated[0].mergedAt &&
          Number.isFinite(Date.parse(dated[0].mergedAt))
        )
          datedRelease = dated[0];
        else
          diagnostics.push(
            dated.length > 1
              ? "归档引入提交对应多个发布 PR，合入时间未知。"
              : "发布归档已核实，未找到可核实的发布 PR 合入时间。",
          );
      }
      const stale = changePrsStale || releasePrsStale;
      if (stale) complete = false;
      deliveryByChange[group.id] = {
        ...(stage ? { stage } : {}),
        changePrs: changePrs.sort((a, b) => b.number - a.number),
        releasePrs: releasePrs.sort((a, b) => b.number - a.number),
        ...(datedRelease ? { releaseMergedPrNumber: datedRelease.number } : {}),
        diagnostics: [...new Set(diagnostics)],
        stale,
        changePrsStale,
        releasePrsStale,
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(4, remaining.length) }, worker),
  );
  // Stable ordering avoids new snapshots caused only by request completion order.
  integrations.records = Object.fromEntries(
    Object.entries(integrations.records).sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    integrations,
    externalReleaseArchives: Object.fromEntries(
      [...externalReleaseArchives].sort(([a], [b]) => a.localeCompare(b)),
    ),
    deliveryByChange: Object.fromEntries(
      Object.entries(deliveryByChange).sort(([a], [b]) => a.localeCompare(b)),
    ),
    complete,
  };
}
