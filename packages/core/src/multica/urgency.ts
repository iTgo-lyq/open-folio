import { writeJsonClean, type LoadedStore } from "../store.ts";
import type {
  ChangeState,
  MulticaConfig,
  MulticaIssueRef,
  SpikeState,
  StoredRecord,
  TopicState,
  Urgency,
  WorkflowConfig,
} from "../types.ts";
import {
  getMulticaIssue,
  listMulticaIssuesByProperty,
  updateMulticaIssueFields,
  type MulticaIssueDto,
  type MulticaPriority,
} from "./client.ts";
import {
  buildMulticaIssueUrl,
  getMulticaEntityConfig,
  multicaPriorityToUrgency,
  readMulticaConfig,
} from "./config.ts";
import { recordAndThrowMulticaFailure } from "./lock.ts";

export interface MulticaUrgencyContext {
  repoRoot: string;
  docDir: string;
  workflow: WorkflowConfig;
  action?: string;
}

type AnyStoredRecord = StoredRecord<TopicState> | StoredRecord<ChangeState> | StoredRecord<SpikeState>;

export function collectClaimedIssueIds(store: LoadedStore, excludeRelJsonPath?: string): Set<string> {
  const ids = new Set<string>();
  const all: AnyStoredRecord[] = [
    ...store.activeTopics,
    ...store.archivedTopics,
    ...store.activeChanges,
    ...store.archivedChanges,
    ...store.activeSpikes,
    ...store.archivedSpikes,
  ];
  for (const r of all) {
    if (excludeRelJsonPath && r.relJsonPath === excludeRelJsonPath) continue;
    if (r.state.multica?.id) ids.add(r.state.multica.id);
  }
  return ids;
}

/**
 * Silently writes back Multica native `priority` into `change.json` when it diverges from local `urgency`.
 * Skips terminal archive states (`merged`/`cancelled`) and responses missing `priority`.
 */
export function reconcileChangeUrgencyFromRemote(
  rec: StoredRecord<ChangeState>,
  remote: MulticaIssueDto,
  modifiedPaths: Set<string>,
): boolean {
  if (rec.state.status === "merged" || rec.state.status === "cancelled") return false;
  if (remote.priority === undefined) return false;
  const remoteUrgency = multicaPriorityToUrgency(remote.priority);
  if (remoteUrgency === rec.state.urgency) return false;
  if (remoteUrgency === undefined) {
    delete rec.state.urgency;
  } else {
    rec.state.urgency = remoteUrgency;
  }
  writeJsonClean(rec.absJsonPath, rec.state);
  modifiedPaths.add(rec.relJsonPath);
  return true;
}

export type MulticaUrgencyInspection =
  | { mode: "skip"; warnings: string[] }
  | { mode: "unbound"; warnings: string[] }
  | {
      mode: "bound";
      config: MulticaConfig;
      remote: MulticaIssueDto;
      boundRef: MulticaIssueRef;
      remoteUrgency: Urgency | undefined;
      conflict: boolean;
      warnings: string[];
    };

/**
 * Checks the live Multica Issue priority before an explicit `cli change update --urgency`.
 * Fails closed and writes the primary circuit-breaker lock file on any Multica config or CLI/API error
 * (including unbound property lookup failures and ambiguous multi-match results).
 * Preserves 404 tolerance when a previously bound Issue was manually deleted on Multica.
 */
export function inspectMulticaChangeUrgencyBeforeUpdate(
  ctx: MulticaUrgencyContext,
  store: LoadedStore,
  rec: StoredRecord<ChangeState>,
): MulticaUrgencyInspection {
  const action = ctx.action ?? "change update --urgency";
  const target = `change/${rec.id}`;
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) {
    return { mode: "skip", warnings: [] };
  }
  if ("error" in cfgRes) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err: new Error(cfgRes.error),
      fallbackCode: "CONFIG_ERROR",
      messagePrefix: `核对 ${target} 优先级失败（Multica 配置异常）`,
    });
  }
  const config = cfgRes.config;
  const entityCfg = getMulticaEntityConfig(config, "change");
  if (!entityCfg) {
    return { mode: "skip", warnings: [] };
  }

  let remote: MulticaIssueDto | null = null;
  if (rec.state.multica?.id) {
    try {
      remote = getMulticaIssue(config, rec.state.multica.id, ctx.repoRoot);
    } catch (err: unknown) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err,
        messagePrefix: `核对 Multica 优先级（${target}）失败`,
      });
    }
    if (!remote) {
      return {
        mode: "unbound",
        warnings: [
          `Multica 同步提示：未找到 ${target} 已绑定的 Issue（${rec.state.multica.identifier}），本次仅更新本地。`,
        ],
      };
    }
  } else {
    const claimed = collectClaimedIssueIds(store, rec.relJsonPath);
    let matches: MulticaIssueDto[];
    try {
      matches = listMulticaIssuesByProperty(config, entityCfg.projectId, target, {
        includeClosed: false,
        cwd: ctx.repoRoot,
      }).filter((m) => !claimed.has(m.id));
    } catch (err: unknown) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err,
        messagePrefix: `按属性核对 Multica 优先级（${target}）失败`,
      });
    }
    if (matches.length === 0) {
      return { mode: "unbound", warnings: [] };
    }
    if (matches.length > 1) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err: new Error(`按属性匹配到 ${matches.length} 个未认领 Issue，无法安全消歧`),
        fallbackCode: "GATE_FAILED",
        messagePrefix: `核对 Multica 优先级（${target}）失败`,
      });
    }
    const candidate = matches[0]!;
    try {
      remote = getMulticaIssue(config, candidate.id, ctx.repoRoot) ?? candidate;
    } catch (err: unknown) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err,
        messagePrefix: `核对 Multica 优先级（${target}）失败`,
      });
    }
  }

  const boundRef: MulticaIssueRef = {
    id: remote.id,
    identifier: remote.identifier,
    url: buildMulticaIssueUrl(config, remote.id),
  };
  const remoteUrgency = remote.priority !== undefined ? multicaPriorityToUrgency(remote.priority) : undefined;
  const conflict = remote.priority !== undefined && remoteUrgency !== rec.state.urgency;
  return {
    mode: "bound",
    config,
    remote,
    boundRef,
    remoteUrgency,
    conflict,
    warnings: [],
  };
}

/**
 * Updates only the Multica Issue native `priority` with `--no-start`.
 * Returns `false` (no-op) when the remote already matches `priority`.
 * Writes the primary circuit-breaker lock file and throws `MulticaSyncError` on failure.
 */
export function applyMulticaChangePriority(
  config: MulticaConfig,
  issueId: string,
  priority: MulticaPriority,
  currentRemotePriority: MulticaPriority | undefined,
  repoRoot: string,
  meta?: { target?: string; action?: string },
): boolean {
  if (currentRemotePriority === priority) return false;
  const target = meta?.target;
  const action = meta?.action ?? "change update --urgency";
  try {
    updateMulticaIssueFields(config, issueId, { priority, cwd: repoRoot });
    return true;
  } catch (err: unknown) {
    recordAndThrowMulticaFailure({
      repoRoot,
      action,
      target,
      err,
      messagePrefix: `更新 Multica 优先级（${target ?? issueId} -> ${priority}）失败`,
    });
  }
}
