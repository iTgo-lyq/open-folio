import { SpecTrailError } from "../errors.ts";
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
  MulticaCliError,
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

export interface MulticaUrgencyContext {
  repoRoot: string;
  docDir: string;
  workflow: WorkflowConfig;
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

function toMulticaSpecTrailError(err: unknown, actionDesc: string): SpecTrailError {
  if (err instanceof SpecTrailError) return err;
  if (err instanceof MulticaCliError && err.notInstalled) {
    return new SpecTrailError({
      code: "CONFIG_ERROR",
      retryable: false,
      message: `${actionDesc}失败：${err.message}`,
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new SpecTrailError({
    code: "PLATFORM_ERROR",
    retryable: true,
    message: `${actionDesc}失败：${msg}`,
  });
}

/**
 * Checks the live Multica Issue priority before an explicit `cli change update --urgency`.
 * Fails closed for known bindings (`state.multica.id`) when Multica is unreachable so local edits
 * are never silently overwritten on the next publish.
 */
export function inspectMulticaChangeUrgencyBeforeUpdate(
  ctx: MulticaUrgencyContext,
  store: LoadedStore,
  rec: StoredRecord<ChangeState>,
): MulticaUrgencyInspection {
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) {
    return { mode: "skip", warnings: [] };
  }
  if ("error" in cfgRes) {
    if (rec.state.multica?.id) {
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        retryable: false,
        message: `Multica 配置异常，无法核对 change/${rec.id} 优先级：${cfgRes.error}`,
      });
    }
    return {
      mode: "skip",
      warnings: [`Multica 配置异常，已跳过优先级核对：${cfgRes.error}`],
    };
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
      throw toMulticaSpecTrailError(err, `核对 Multica 优先级（change/${rec.id}）`);
    }
    if (!remote) {
      return {
        mode: "unbound",
        warnings: [
          `Multica 同步提示：未找到 change/${rec.id} 已绑定的 Issue（${rec.state.multica.identifier}），本次仅更新本地。`,
        ],
      };
    }
  } else {
    const claimed = collectClaimedIssueIds(store, rec.relJsonPath);
    let matches: MulticaIssueDto[];
    try {
      matches = listMulticaIssuesByProperty(config, entityCfg.projectId, `change/${rec.id}`, {
        includeClosed: false,
        cwd: ctx.repoRoot,
      }).filter((m) => !claimed.has(m.id));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        mode: "unbound",
        warnings: [`Multica 优先级核对提示（change/${rec.id}）：按属性查询失败（${msg}），本次仅更新本地。`],
      };
    }
    if (matches.length === 0) {
      return { mode: "unbound", warnings: [] };
    }
    if (matches.length > 1) {
      return {
        mode: "unbound",
        warnings: [
          `Multica 优先级核对提示（change/${rec.id}）：按属性匹配到 ${matches.length} 个未认领 Issue，已跳过远端核对，本次仅更新本地。`,
        ],
      };
    }
    const candidate = matches[0]!;
    try {
      remote = getMulticaIssue(config, candidate.id, ctx.repoRoot) ?? candidate;
    } catch {
      remote = candidate;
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
 */
export function applyMulticaChangePriority(
  config: MulticaConfig,
  issueId: string,
  priority: MulticaPriority,
  currentRemotePriority: MulticaPriority | undefined,
  repoRoot: string,
): boolean {
  if (currentRemotePriority === priority) return false;
  try {
    updateMulticaIssueFields(config, issueId, { priority, cwd: repoRoot });
    return true;
  } catch (err: unknown) {
    throw toMulticaSpecTrailError(err, `更新 Multica 优先级（${issueId} -> ${priority}）`);
  }
}
