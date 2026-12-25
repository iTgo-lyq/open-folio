import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tryBuildRepoShareLinks } from "../share.ts";
import {
  findAnyChange,
  findAnyTopic,
  loadStore,
  writeJsonClean,
  type LoadedStore,
} from "../store.ts";
import type {
  ChangeState,
  EntityKind,
  MulticaConfig,
  MulticaIssueRef,
  SpikeState,
  StoredRecord,
  TopicState,
  WorkflowConfig,
} from "../types.ts";
import {
  MulticaCliError,
  addMulticaIssueLabel,
  createMulticaIssue,
  deleteMulticaIssue,
  editMulticaIssueDescription,
  getMulticaIssue,
  linkMulticaIssuePullRequest,
  listMulticaIssuePullRequests,
  listMulticaIssuesByProperty,
  removeMulticaIssueLabel,
  setMulticaIssueMetadata,
  setMulticaIssueProperty,
  setMulticaIssueStatus,
  updateMulticaIssueDescription,
  updateMulticaIssueFields,
  type MulticaIssueDto,
} from "./client.ts";
import {
  buildMulticaIssueUrl,
  getMulticaEntityConfig,
  readMulticaConfig,
  resolveChangeStatusKey,
  resolveMulticaSummaryDocs,
  resolveSpikeStatusKey,
  resolveTopicStatusKey,
  urgencyToMulticaPriority,
} from "./config.ts";
import {
  collectClaimedIssueIds,
  reconcileChangeUrgencyFromRemote,
} from "./urgency.ts";
import { recordAndThrowMulticaFailure } from "./lock.ts";
import {
  ACCEPTANCE_HTML_FILENAME,
  METADATA_KEY_ACCEPTANCE_CARD,
  METADATA_KEY_ACCEPTANCE_SHA,
  buildManagedDescriptionBlock,
  computeFileSha256Short,
  extractUploadedAcceptanceCard,
  findLocalRelativeAssetRefs,
  spliceManagedBlock,
} from "./description.ts";

export interface MulticaSyncTarget {
  kind: EntityKind;
  /** Canonical entity id (or archive dirName). */
  target: string;
  /** Explicitly update the Custom Property value (used on `change rename`). */
  syncBindingProperty?: boolean;
}

export interface MulticaSyncContext {
  repoRoot: string;
  docDir: string;
  workflow: WorkflowConfig;
  /** Human-readable CLI action recorded in the lock file on failure (e.g. "doc publish"). */
  action?: string;
}

export interface MulticaSyncResult {
  skipped: boolean;
  modifiedPaths: string[];
  synced: Array<{ kind: EntityKind; id: string; issue: MulticaIssueRef; created: boolean }>;
  warnings: string[];
}

type AnyRecord = StoredRecord<TopicState> | StoredRecord<ChangeState> | StoredRecord<SpikeState>;

function findNewestArchiveMatch<T>(records: readonly StoredRecord<T>[], target: string): StoredRecord<T> | null {
  const exact = records.find((r) => r.dirName === target);
  if (exact) return exact;
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i]!.id === target) return records[i]!;
  }
  return null;
}

function resolveTargetRecord(store: LoadedStore, kind: EntityKind, target: string): AnyRecord | null {
  if (kind === "topic") {
    return (
      store.activeTopics.find((r) => r.id === target || r.dirName === target) ??
      findNewestArchiveMatch(store.archivedTopics, target)
    );
  }
  if (kind === "change") {
    return (
      store.activeChanges.find((r) => r.id === target || r.dirName === target) ??
      findNewestArchiveMatch(store.archivedChanges, target)
    );
  }
  return (
    store.activeSpikes.find((r) => r.id === target || r.dirName === target) ??
    findNewestArchiveMatch(store.archivedSpikes, target)
  );
}

function resolveStatusKey(config: MulticaConfig, rec: AnyRecord): string {
  if (rec.kind === "topic") return resolveTopicStatusKey(config, rec.state as TopicState);
  if (rec.kind === "change") return resolveChangeStatusKey(config, rec.state as ChangeState);
  return resolveSpikeStatusKey(config, rec.state as SpikeState);
}

function sortTargetsTopologically(
  store: LoadedStore,
  targets: Array<{ rec: AnyRecord; syncBindingProperty: boolean }>,
): Array<{ rec: AnyRecord; syncBindingProperty: boolean }> {
  const topics = targets.filter((t) => t.rec.kind === "topic");
  const changes = targets.filter((t) => t.rec.kind === "change");
  const spikes = targets.filter((t) => t.rec.kind === "spike");

  // Order Changes so parents and dependsOn prerequisites appear before children/dependents.
  // Key visited/visiting by `relDir` so active and archived Changes sharing the same `id` never collide.
  const changeById = new Map<string, { rec: AnyRecord; syncBindingProperty: boolean }>();
  for (const c of changes) {
    if (!c.rec.archived || !changeById.has(c.rec.id)) {
      changeById.set(c.rec.id, c);
    }
  }

  const orderedChanges: Array<{ rec: AnyRecord; syncBindingProperty: boolean }> = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visitChange = (item: { rec: AnyRecord; syncBindingProperty: boolean }) => {
    const visitKey = item.rec.relDir;
    if (visited.has(visitKey) || visiting.has(visitKey)) return;
    visiting.add(visitKey);
    const st = item.rec.state as ChangeState;
    if (st.parent) {
      const p = changeById.get(st.parent);
      if (p && p.rec.relDir !== visitKey) visitChange(p);
    }
    for (const dep of st.dependsOn ?? []) {
      const d = changeById.get(dep);
      if (d && d.rec.relDir !== visitKey) visitChange(d);
    }
    visiting.delete(visitKey);
    visited.add(visitKey);
    orderedChanges.push(item);
  };

  for (const c of changes) visitChange(c);
  return [...topics, ...orderedChanges, ...spikes];
}

function lookupExternalIssueReadOnly(
  config: MulticaConfig,
  store: LoadedStore,
  rec: AnyRecord,
  repoRoot: string,
): string | null {
  if (rec.state.multica?.id) return rec.state.multica.id;
  const entityCfg = getMulticaEntityConfig(config, rec.kind);
  if (!entityCfg) return null;
  const claimed = collectClaimedIssueIds(store, rec.relJsonPath);
  const matches = listMulticaIssuesByProperty(
    config,
    entityCfg.projectId,
    `${rec.kind}/${rec.id}`,
    { includeClosed: rec.archived, cwd: repoRoot },
  );
  const hit = matches.find((m) => !claimed.has(m.id));
  return hit?.id ?? null;
}

interface ParentResolution {
  /** True when the entity declares a parent relation (`parent`/`topic`/`change`) in SpecTrail. */
  hasSpecTrailParent: boolean;
  /** True when that parent's entity kind is enabled in `multica.json`. */
  parentKindConfigured: boolean;
  /** Resolved Multica parent issue UUID, or null when parent not yet synced or entity has no parent. */
  parentIssueId: string | null;
  /** Warning when a configured parent could not be resolved yet. */
  warning?: string;
}

function resolveDesiredParent(
  config: MulticaConfig,
  store: LoadedStore,
  rec: AnyRecord,
  repoRoot: string,
): ParentResolution {
  let parentRec: AnyRecord | undefined;
  if (rec.kind === "change") {
    const st = rec.state as ChangeState;
    if (st.parent) {
      parentRec = findAnyChange(store, st.parent);
    } else if (st.topic) {
      parentRec = findAnyTopic(store, st.topic);
    }
  } else if (rec.kind === "spike") {
    const st = rec.state as SpikeState;
    if (st.change) {
      parentRec = findAnyChange(store, st.change);
    } else if (st.topic) {
      parentRec = findAnyTopic(store, st.topic);
    }
  }

  if (!parentRec) {
    return { hasSpecTrailParent: false, parentKindConfigured: false, parentIssueId: null };
  }
  if (!getMulticaEntityConfig(config, parentRec.kind)) {
    // Parent entity kind is disabled in multica.json -> skip silently without clearing remote manual parent.
    return { hasSpecTrailParent: true, parentKindConfigured: false, parentIssueId: null };
  }

  const parentIssueId = lookupExternalIssueReadOnly(config, store, parentRec, repoRoot);
  if (!parentIssueId) {
    return {
      hasSpecTrailParent: true,
      parentKindConfigured: true,
      parentIssueId: null,
      warning: `Multica 同步提示：${rec.kind}/${rec.id} 的父项 \`${parentRec.kind}/${parentRec.id}\` 尚未同步到 Multica，本次跳过父子挂靠（父项发布后下次同步将自动补齐）。`,
    };
  }
  return { hasSpecTrailParent: true, parentKindConfigured: true, parentIssueId };
}

function resolveDesiredBlockers(
  config: MulticaConfig,
  store: LoadedStore,
  rec: AnyRecord,
  repoRoot: string,
): { blockerIds: string[]; warnings: string[] } {
  if (rec.kind !== "change") return { blockerIds: [], warnings: [] };
  const st = rec.state as ChangeState;
  const deps = st.dependsOn ?? [];
  if (deps.length === 0 || !getMulticaEntityConfig(config, "change")) {
    return { blockerIds: [], warnings: [] };
  }
  const blockerIds: string[] = [];
  const warnings: string[] = [];
  for (const depId of deps) {
    const depRec = findAnyChange(store, depId);
    if (!depRec) continue;
    const issueId = lookupExternalIssueReadOnly(config, store, depRec, repoRoot);
    if (issueId) {
      if (!blockerIds.includes(issueId)) blockerIds.push(issueId);
    } else {
      warnings.push(
        `Multica 同步提示：change/${rec.id} 的前置依赖 \`change/${depId}\` 尚未同步到 Multica，本次跳过 blocked-by 关联。`,
      );
    }
  }
  return { blockerIds, warnings };
}

function getEntityPrUrls(rec: AnyRecord): string[] {
  if (rec.kind === "change") {
    const st = rec.state as ChangeState;
    const urls: string[] = [];
    if (st.pr) urls.push(st.pr);
    for (const [, sub] of Object.entries(st.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      if (sub.pr) urls.push(sub.pr);
    }
    return [...new Set(urls)];
  }
  if (rec.kind === "topic") {
    const st = rec.state as TopicState;
    const urls: string[] = [...(st.prs ?? [])];
    for (const [, list] of Object.entries(st.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      urls.push(...list);
    }
    return [...new Set(urls)];
  }
  return [];
}

function inspectAcceptanceHtml(rec: AnyRecord): {
  absPath: string;
  sha: string;
  relativeAssetRefs: string[];
} | null {
  if (rec.kind !== "change") return null;
  const absPath = join(rec.absDir, ACCEPTANCE_HTML_FILENAME);
  if (!existsSync(absPath)) return null;
  try {
    if (!lstatSync(absPath).isFile()) return null;
    const sha = computeFileSha256Short(absPath);
    const html = readFileSync(absPath, "utf8");
    const relativeAssetRefs = findLocalRelativeAssetRefs(html);
    return { absPath, sha, relativeAssetRefs };
  } catch {
    return null;
  }
}

function persistIssueRef(
  rec: AnyRecord,
  config: MulticaConfig,
  issue: MulticaIssueDto,
  modifiedPaths: Set<string>,
): MulticaIssueRef {
  const ref: MulticaIssueRef = {
    id: issue.id,
    identifier: issue.identifier,
    url: buildMulticaIssueUrl(config, issue.id),
  };
  const prev = rec.state.multica;
  if (!prev || prev.id !== ref.id || prev.identifier !== ref.identifier || prev.url !== ref.url) {
    rec.state.multica = ref;
    writeJsonClean(rec.absJsonPath, rec.state);
    modifiedPaths.add(rec.relJsonPath);
  }
  return ref;
}

function syncPrLinks(
  config: MulticaConfig,
  issueId: string,
  prUrls: string[],
  repoRoot: string,
  label: string,
  warnings: string[],
  options: { requirePrimaryPr?: boolean; primaryPrUrl?: string | null } = {},
): void {
  if (prUrls.length === 0) return;
  if (options.requirePrimaryPr && !options.primaryPrUrl) {
    warnings.push(`Multica 同步提示：${label} 主仓 PR 尚未登记，暂不同步子仓 PR 关联。`);
    return;
  }
  const existing = new Set(listMulticaIssuePullRequests(config, issueId, repoRoot));
  if (options.requirePrimaryPr && options.primaryPrUrl && !existing.has(options.primaryPrUrl)) {
    linkMulticaIssuePullRequest(config, issueId, options.primaryPrUrl, repoRoot);
    existing.add(options.primaryPrUrl);
  }
  for (const prUrl of prUrls) {
    if (existing.has(prUrl)) continue;
    linkMulticaIssuePullRequest(config, issueId, prUrl, repoRoot);
    existing.add(prUrl);
  }
}

function persistAcceptanceMetadata(
  config: MulticaConfig,
  issueId: string,
  sha: string,
  card: string | null,
  repoRoot: string,
): void {
  setMulticaIssueMetadata(config, issueId, METADATA_KEY_ACCEPTANCE_SHA, sha, repoRoot);
  if (card) {
    setMulticaIssueMetadata(config, issueId, METADATA_KEY_ACCEPTANCE_CARD, card, repoRoot);
  }
}

/**
 * Reconciles the two managed Change labels (`agentLabelId` for `substage === "agent"`,
 * `blockedLabelId` for `active/execute` without `agent`). Unrelated labels added by humans are untouched.
 */
function syncChangeLabels(
  config: MulticaConfig,
  issueId: string,
  currentLabelIds: ReadonlySet<string>,
  state: ChangeState,
  repoRoot: string,
): void {
  const changeCfg = config.projects.change;
  if (!changeCfg) return;
  const agentLabelId = changeCfg.agentLabelId;
  const blockedLabelId = changeCfg.blockedLabelId;
  if (!agentLabelId && !blockedLabelId) return;

  const wantAgent = state.status === "active" && state.substage === "agent";
  const wantBlocked = state.status === "active" && state.stage === "execute" && state.substage !== "agent";

  const pairs: Array<{ labelId: string | undefined; desired: boolean }> = [
    { labelId: agentLabelId, desired: wantAgent },
    { labelId: blockedLabelId, desired: wantBlocked },
  ];

  for (const { labelId, desired } of pairs) {
    if (!labelId) continue;
    const present = currentLabelIds.has(labelId);
    if (desired && !present) {
      addMulticaIssueLabel(config, issueId, labelId, repoRoot);
    } else if (!desired && present) {
      removeMulticaIssueLabel(config, issueId, labelId, repoRoot);
    }
  }
}

function syncSingleEntity(
  ctx: MulticaSyncContext,
  config: MulticaConfig,
  store: LoadedStore,
  rec: AnyRecord,
  syncBindingProperty: boolean,
  modifiedPaths: Set<string>,
  warnings: string[],
): { issue: MulticaIssueRef; created: boolean } | null {
  const entityCfg = getMulticaEntityConfig(config, rec.kind);
  if (!entityCfg) return null;

  const label = `${rec.kind}/${rec.id}`;
  const bindingValue = `${rec.kind}/${rec.id}`;
  const targetStatus = resolveStatusKey(config, rec);
  const summaryDocs = resolveMulticaSummaryDocs(config, rec.kind);
  const trailRef = rec.archived ? rec.dirName : rec.id;

  const share = tryBuildRepoShareLinks(ctx.repoRoot, ctx.workflow, {
    kind: rec.kind,
    trail: trailRef,
  });

  const acceptance = inspectAcceptanceHtml(rec);
  const acceptanceShare = acceptance
    ? tryBuildRepoShareLinks(ctx.repoRoot, ctx.workflow, {
        kind: rec.kind,
        trail: trailRef,
        document: ACCEPTANCE_HTML_FILENAME,
      })
    : null;

  const parentRes = resolveDesiredParent(config, store, rec, ctx.repoRoot);
  if (parentRes.warning) warnings.push(parentRes.warning);

  const blockerRes = resolveDesiredBlockers(config, store, rec, ctx.repoRoot);
  warnings.push(...blockerRes.warnings);

  // Step 1: Resolve existing Multica Issue (persisted ref first, then Custom Property lookup).
  let remote: MulticaIssueDto | null = null;
  if (rec.state.multica?.id) {
    remote = getMulticaIssue(config, rec.state.multica.id, ctx.repoRoot);
  }
  if (!remote) {
    const claimed = collectClaimedIssueIds(store, rec.relJsonPath);
    const includeClosed = rec.archived;
    const candidates = listMulticaIssuesByProperty(config, entityCfg.projectId, bindingValue, {
      includeClosed,
      cwd: ctx.repoRoot,
    });
    const matched = candidates.find((c) => !claimed.has(c.id));
    if (matched) {
      remote = getMulticaIssue(config, matched.id, ctx.repoRoot) ?? matched;
    }
  }

  // Step 2: Create new Issue if absent.
  if (!remote) {
    if (acceptance && acceptance.relativeAssetRefs.length > 0) {
      warnings.push(
        `Multica 同步提示：${label} 的 \`${ACCEPTANCE_HTML_FILENAME}\` 包含本地相对路径资源（${acceptance.relativeAssetRefs.slice(0, 3).join("、")}），Multica 附件预览可能无法加载配图，请通过 OpenFolio 链接查看完整报告。`,
      );
    }
    const managedBlock = buildManagedDescriptionBlock({
      kind: rec.kind,
      state: rec.state,
      trailAbsDir: rec.absDir,
      summaryDocs,
      openfolioUrl: share?.webUrl ?? null,
      acceptanceHtmlOpenfolioUrl: acceptanceShare?.webUrl ?? null,
      acceptanceAttachmentLine: acceptance ? `!file[${ACCEPTANCE_HTML_FILENAME}](${acceptance.absPath})` : null,
    });

    const createdIssue = createMulticaIssue(config, {
      projectId: entityCfg.projectId,
      title: rec.state.title,
      status: targetStatus,
      priority: rec.kind === "change" ? urgencyToMulticaPriority((rec.state as ChangeState).urgency) : undefined,
      bindingValue,
      description: managedBlock,
      parentIssueId: parentRes.parentIssueId ?? undefined,
      blockedBy: blockerRes.blockerIds,
      prAutoComplete: rec.kind === "topic" ? "off" : undefined,
      attachmentPath: acceptance?.absPath,
      cwd: ctx.repoRoot,
    });

    const ref = persistIssueRef(rec, config, createdIssue, modifiedPaths);
    if (acceptance) {
      const card = extractUploadedAcceptanceCard(createdIssue.description, {
        excludeUrls: [acceptanceShare?.webUrl, acceptance.absPath],
      });
      persistAcceptanceMetadata(
        config,
        createdIssue.id,
        acceptance.sha,
        card,
        ctx.repoRoot,
      );
    }
    if (rec.kind === "change") {
      syncChangeLabels(
        config,
        createdIssue.id,
        new Set((createdIssue.labels ?? []).map((l) => l.id)),
        rec.state as ChangeState,
        ctx.repoRoot,
      );
    }
    const hasSubmodulePrs =
      rec.kind === "change" && Object.keys((rec.state as ChangeState).submodulePrs ?? {}).length > 0;
    syncPrLinks(config, createdIssue.id, getEntityPrUrls(rec), ctx.repoRoot, label, warnings, {
      requirePrimaryPr: hasSubmodulePrs,
      primaryPrUrl: hasSubmodulePrs ? ((rec.state as ChangeState).pr ?? null) : null,
    });
    return { issue: ref, created: true };
  }

  // Step 3: Existing Issue — ensure ref is persisted, reconcile priority from remote, then apply minimal incremental updates.
  const ref = persistIssueRef(rec, config, remote, modifiedPaths);
  if (rec.kind === "change") {
    reconcileChangeUrgencyFromRemote(rec as StoredRecord<ChangeState>, remote, modifiedPaths);
  }

  if (syncBindingProperty) {
    setMulticaIssueProperty(config, remote.id, config.bindingProperty, bindingValue, ctx.repoRoot);
  }

  // 3a: Metadata fields (title / status / cross-project parent / blocked-by).
  const fieldPatch: {
    title?: string;
    status?: string;
    projectId?: string;
    parentIssueId?: string;
    addBlockedBy?: string[];
    removeBlockedBy?: string[];
  } = {};

  if (remote.title !== rec.state.title) {
    fieldPatch.title = rec.state.title;
  }
  if (remote.status !== targetStatus) {
    fieldPatch.status = targetStatus;
  }

  // Only mutate parent when: (a) we resolved a concrete parentIssueId different from remote,
  // or (b) entity has NO parent in SpecTrail while remote currently has one (clear via "").
  // When parent exists in SpecTrail but its kind is disabled in multica.json, leave remote parent untouched.
  if (parentRes.parentIssueId && remote.parent_issue_id !== parentRes.parentIssueId) {
    fieldPatch.projectId = entityCfg.projectId;
    fieldPatch.parentIssueId = parentRes.parentIssueId;
  } else if (!parentRes.hasSpecTrailParent && remote.parent_issue_id) {
    fieldPatch.projectId = entityCfg.projectId;
    fieldPatch.parentIssueId = "";
  }

  if (rec.kind === "change") {
    const knownSpecTrailIds = collectClaimedIssueIds(store);
    const remoteBlockerIds = new Set((remote.blocked_by ?? []).map((b) => b.id));
    const desiredBlockerSet = new Set(blockerRes.blockerIds);
    const toAdd = blockerRes.blockerIds.filter((id) => !remoteBlockerIds.has(id));
    // Only remove blockers known to belong to SpecTrail entities, preserving manual Multica blockers.
    const toRemove = [...remoteBlockerIds].filter(
      (id) => knownSpecTrailIds.has(id) && !desiredBlockerSet.has(id),
    );
    if (toAdd.length > 0) fieldPatch.addBlockedBy = toAdd;
    if (toRemove.length > 0) fieldPatch.removeBlockedBy = toRemove;
  }

  const hasNonStatusFieldChange =
    fieldPatch.title !== undefined ||
    fieldPatch.parentIssueId !== undefined ||
    (fieldPatch.addBlockedBy && fieldPatch.addBlockedBy.length > 0) ||
    (fieldPatch.removeBlockedBy && fieldPatch.removeBlockedBy.length > 0);

  if (hasNonStatusFieldChange) {
    const prevRemote = remote;
    const updated = updateMulticaIssueFields(config, remote.id, { ...fieldPatch, cwd: ctx.repoRoot });
    remote = {
      ...prevRemote,
      ...updated,
      description: updated.description ?? prevRemote.description,
      description_revision: updated.description_revision ?? prevRemote.description_revision,
      labels: updated.labels && updated.labels.length > 0 ? updated.labels : prevRemote.labels,
      metadata: Object.keys(updated.metadata ?? {}).length > 0 ? updated.metadata : prevRemote.metadata,
    };
  } else if (fieldPatch.status !== undefined) {
    const prevRemote = remote;
    const updated = setMulticaIssueStatus(config, remote.id, fieldPatch.status, ctx.repoRoot);
    remote = {
      ...prevRemote,
      ...updated,
      description: updated.description ?? prevRemote.description,
      description_revision: updated.description_revision ?? prevRemote.description_revision,
      labels: updated.labels && updated.labels.length > 0 ? updated.labels : prevRemote.labels,
      metadata: Object.keys(updated.metadata ?? {}).length > 0 ? updated.metadata : prevRemote.metadata,
    };
  }

  if (rec.kind === "change") {
    syncChangeLabels(
      config,
      remote.id,
      new Set((remote.labels ?? []).map((l) => l.id)),
      rec.state as ChangeState,
      ctx.repoRoot,
    );
  }

  // 3b: TipTap-safe managed description & native metadata-backed acceptance.html attachment sync.
  const remoteMeta = remote.metadata ?? {};
  const remoteAccSha = typeof remoteMeta[METADATA_KEY_ACCEPTANCE_SHA] === "string"
    ? (remoteMeta[METADATA_KEY_ACCEPTANCE_SHA] as string)
    : null;
  const remoteAccCard = typeof remoteMeta[METADATA_KEY_ACCEPTANCE_CARD] === "string"
    ? (remoteMeta[METADATA_KEY_ACCEPTANCE_CARD] as string)
    : null;

  let needsAttachmentUpload = false;
  let acceptanceAttachmentLine: string | null = null;
  if (acceptance) {
    if (remoteAccSha === acceptance.sha && remoteAccCard) {
      acceptanceAttachmentLine = remoteAccCard;
      needsAttachmentUpload = false;
    } else {
      acceptanceAttachmentLine = `!file[${ACCEPTANCE_HTML_FILENAME}](${acceptance.absPath})`;
      needsAttachmentUpload = true;
      if (acceptance.relativeAssetRefs.length > 0) {
        warnings.push(
          `Multica 同步提示：${label} 的 \`${ACCEPTANCE_HTML_FILENAME}\` 包含本地相对路径资源（${acceptance.relativeAssetRefs.slice(0, 3).join("、")}），Multica 附件预览可能无法加载配图，请通过 OpenFolio 链接查看完整报告。`,
        );
      }
    }
  }

  const newManagedBlock = buildManagedDescriptionBlock({
    kind: rec.kind,
    state: rec.state,
    trailAbsDir: rec.absDir,
    summaryDocs,
    openfolioUrl: share?.webUrl ?? null,
    acceptanceHtmlOpenfolioUrl: acceptanceShare?.webUrl ?? null,
    acceptanceAttachmentLine,
  });

  const spliced = spliceManagedBlock(remote.description, newManagedBlock);

  if (needsAttachmentUpload && acceptance) {
    const updated = updateMulticaIssueDescription(config, remote.id, spliced.fullDescription, {
      attachmentPath: acceptance.absPath,
      cwd: ctx.repoRoot,
    });
    const card = extractUploadedAcceptanceCard(updated.description, {
      excludeUrls: [acceptanceShare?.webUrl, acceptance.absPath],
    });
    persistAcceptanceMetadata(
      config,
      remote.id,
      acceptance.sha,
      card,
      ctx.repoRoot,
    );
  } else if (spliced.changed) {
    if (spliced.existingBlock) {
      editMulticaIssueDescription(config, remote.id, spliced.existingBlock, newManagedBlock, ctx.repoRoot);
    } else {
      updateMulticaIssueDescription(config, remote.id, spliced.fullDescription, {
        baseRevision: remote.description_revision,
        cwd: ctx.repoRoot,
      });
    }
  }

  // 3c: Idempotent PR linking.
  const hasSubmodulePrs =
    rec.kind === "change" && Object.keys((rec.state as ChangeState).submodulePrs ?? {}).length > 0;
  syncPrLinks(config, remote.id, getEntityPrUrls(rec), ctx.repoRoot, label, warnings, {
    requirePrimaryPr: hasSubmodulePrs,
    primaryPrUrl: hasSubmodulePrs ? ((rec.state as ChangeState).pr ?? null) : null,
  });

  return { issue: ref, created: false };
}

/**
 * Fail-closed Multica synchronization orchestrator.
 * Skips silently only when `multica.json` does not exist (or target entity kind is disabled).
 * Any config error or Multica CLI/API failure writes the primary circuit-breaker lock file and throws `MulticaSyncError`.
 */
export function syncMulticaEntities(
  ctx: MulticaSyncContext,
  targets: readonly MulticaSyncTarget[],
): MulticaSyncResult {
  const action = ctx.action ?? "multica sync";
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) {
    return { skipped: true, modifiedPaths: [], synced: [], warnings: [] };
  }
  if ("error" in cfgRes) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      err: new Error(cfgRes.error),
      fallbackCode: "CONFIG_ERROR",
      messagePrefix: "Multica 配置异常",
    });
  }
  const config = cfgRes.config;
  const store = loadStore(ctx.docDir);

  const uniqueMap = new Map<string, { rec: AnyRecord; syncBindingProperty: boolean }>();
  for (const t of targets) {
    const rec = resolveTargetRecord(store, t.kind, t.target);
    if (!rec) continue;
    const key = `${rec.kind}:${rec.relDir}`;
    const existing = uniqueMap.get(key);
    if (existing) {
      existing.syncBindingProperty = existing.syncBindingProperty || Boolean(t.syncBindingProperty);
    } else {
      uniqueMap.set(key, { rec, syncBindingProperty: Boolean(t.syncBindingProperty) });
    }
  }

  if (uniqueMap.size === 0) {
    return { skipped: true, modifiedPaths: [], synced: [], warnings: [] };
  }

  const ordered = sortTargetsTopologically(store, [...uniqueMap.values()]);
  const modifiedPaths = new Set<string>();
  const synced: MulticaSyncResult["synced"] = [];
  const warnings: string[] = [];

  for (const item of ordered) {
    const target = `${item.rec.kind}/${item.rec.id}`;
    try {
      const outcome = syncSingleEntity(
        ctx,
        config,
        store,
        item.rec,
        item.syncBindingProperty,
        modifiedPaths,
        warnings,
      );
      if (outcome) {
        synced.push({
          kind: item.rec.kind,
          id: item.rec.id,
          issue: outcome.issue,
          created: outcome.created,
        });
      }
    } catch (err: unknown) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err,
        messagePrefix: `同步 ${target} 失败`,
      });
    }
  }

  return {
    skipped: false,
    modifiedPaths: [...modifiedPaths],
    synced,
    warnings,
  };
}

/**
 * Fast path for JSON-only `change stage --substage` transitions: updates only status & labels when bound,
 * falling back to full sync when unbound or 404. Fails closed and writes lock file on any error.
 */
export function syncMulticaChangeStatusFastPath(
  ctx: MulticaSyncContext,
  changeId: string,
): MulticaSyncResult {
  const action = ctx.action ?? "change stage";
  const target = `change/${changeId}`;
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) {
    return { skipped: true, modifiedPaths: [], synced: [], warnings: [] };
  }
  if ("error" in cfgRes) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err: new Error(cfgRes.error),
      fallbackCode: "CONFIG_ERROR",
      messagePrefix: "Multica 配置异常",
    });
  }
  const config = cfgRes.config;
  if (!getMulticaEntityConfig(config, "change")) {
    return { skipped: true, modifiedPaths: [], synced: [], warnings: [] };
  }

  const store = loadStore(ctx.docDir);
  const rec = store.activeChanges.find((c) => c.id === changeId);
  if (!rec) {
    return { skipped: true, modifiedPaths: [], synced: [], warnings: [] };
  }

  if (rec.state.multica?.id) {
    const targetStatus = resolveChangeStatusKey(config, rec.state);
    try {
      const remote = getMulticaIssue(config, rec.state.multica.id, ctx.repoRoot);
      if (remote) {
        const modifiedPaths = new Set<string>();
        reconcileChangeUrgencyFromRemote(rec, remote, modifiedPaths);
        if (remote.status !== targetStatus) {
          setMulticaIssueStatus(config, rec.state.multica.id, targetStatus, ctx.repoRoot);
        }
        syncChangeLabels(
          config,
          remote.id,
          new Set((remote.labels ?? []).map((l) => l.id)),
          rec.state,
          ctx.repoRoot,
        );
        return {
          skipped: false,
          modifiedPaths: [...modifiedPaths],
          synced: [{ kind: "change", id: rec.id, issue: rec.state.multica, created: false }],
          warnings: [],
        };
      }
      // 404 -> fall through to full sync so the missing issue is recreated & written back.
    } catch (err: unknown) {
      recordAndThrowMulticaFailure({
        repoRoot: ctx.repoRoot,
        action,
        target,
        err,
        messagePrefix: `同步 ${target} 状态失败`,
      });
    }
  }

  return syncMulticaEntities({ ...ctx, action }, [{ kind: "change", target: changeId }]);
}

/**
 * Fail-closed status sync used by `cli status` BEFORE committing an archived Change as `merged`.
 * Never mutates `change.json`; throws `MulticaSyncError` and writes the circuit-breaker lock on any failure.
 */
export function syncMulticaChangeMergedReadOnly(
  ctx: MulticaSyncContext,
  state: ChangeState,
  relJsonPath?: string,
): void {
  const action = ctx.action ?? "status (auto-merge)";
  const target = `change/${state.id}`;
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) return;
  if ("error" in cfgRes) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err: new Error(cfgRes.error),
      fallbackCode: "CONFIG_ERROR",
      messagePrefix: "Multica 配置异常",
    });
  }
  const config = cfgRes.config;
  const entityCfg = getMulticaEntityConfig(config, "change");
  if (!entityCfg) return;

  const targetState: ChangeState = { ...state, status: "merged", substage: undefined };
  const targetStatus = resolveChangeStatusKey(config, targetState);
  try {
    let issueId = state.multica?.id ?? null;
    let currentStatus: string | null = null;
    let currentLabelIds = new Set<string>();
    if (issueId) {
      const remote = getMulticaIssue(config, issueId, ctx.repoRoot);
      if (!remote) return;
      currentStatus = remote.status;
      currentLabelIds = new Set((remote.labels ?? []).map((l) => l.id));
    } else {
      const store = loadStore(ctx.docDir);
      const claimed = collectClaimedIssueIds(store, relJsonPath);
      const matches = listMulticaIssuesByProperty(config, entityCfg.projectId, target, {
        includeClosed: true,
        cwd: ctx.repoRoot,
      }).filter((m) => !claimed.has(m.id));
      if (matches.length === 0) return;
      if (matches.length > 1) {
        recordAndThrowMulticaFailure({
          repoRoot: ctx.repoRoot,
          action,
          target,
          err: new Error(`按属性匹配到 ${matches.length} 个未认领 Issue，无法安全消歧翻为 \`${targetStatus}\``),
          fallbackCode: "GATE_FAILED",
          messagePrefix: `同步 ${target} merged 状态失败`,
        });
      }
      issueId = matches[0]!.id;
      currentStatus = matches[0]!.status;
      currentLabelIds = new Set((matches[0]!.labels ?? []).map((l) => l.id));
    }
    if (currentStatus !== targetStatus) {
      setMulticaIssueStatus(config, issueId, targetStatus, ctx.repoRoot);
    }
    syncChangeLabels(
      config,
      issueId,
      currentLabelIds,
      targetState,
      ctx.repoRoot,
    );
  } catch (err: unknown) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err,
      messagePrefix: `同步 ${target} merged 状态失败`,
    });
  }
}

/**
 * Fail-closed issue deletion invoked BEFORE deleting Trail/doc/branch in `change/topic cancel --mode delete`.
 * Treats 404 as idempotent success; throws `MulticaSyncError` and writes lock file on any other failure.
 */
export function deleteMulticaEntityIssue(
  ctx: MulticaSyncContext,
  entity: {
    kind: "topic" | "change";
    id: string;
    multica?: MulticaIssueRef;
    archived?: boolean;
    /** Set false for purely local unpublished drafts so property fallback never deletes a historical same-ID Issue. */
    allowPropertyFallback?: boolean;
  },
): { deleted: boolean } {
  const action = ctx.action ?? `${entity.kind} cancel --mode delete`;
  const target = `${entity.kind}/${entity.id}`;
  const cfgRes = readMulticaConfig(ctx.docDir);
  if (!cfgRes.exists) return { deleted: false };
  if ("error" in cfgRes) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err: new Error(cfgRes.error),
      fallbackCode: "CONFIG_ERROR",
      messagePrefix: "Multica 配置异常",
    });
  }
  const config = cfgRes.config;
  const entityCfg = getMulticaEntityConfig(config, entity.kind);
  if (!entityCfg) return { deleted: false };

  try {
    let issueId = entity.multica?.id ?? null;
    if (!issueId) {
      if (entity.allowPropertyFallback === false) {
        return { deleted: false };
      }
      const store = loadStore(ctx.docDir);
      const claimed = collectClaimedIssueIds(store);
      const unclaimed = listMulticaIssuesByProperty(
        config,
        entityCfg.projectId,
        target,
        { includeClosed: Boolean(entity.archived), cwd: ctx.repoRoot },
      ).filter((m) => !claimed.has(m.id));
      if (unclaimed.length === 0) {
        return { deleted: false };
      }
      if (unclaimed.length > 1) {
        recordAndThrowMulticaFailure({
          repoRoot: ctx.repoRoot,
          action,
          target,
          err: new Error(`按属性匹配到 ${unclaimed.length} 个未认领 Issue，无法安全消歧以防误删历史记录`),
          fallbackCode: "GATE_FAILED",
          messagePrefix: `删除 ${target} 对应 Multica Issue 失败`,
        });
      }
      issueId = unclaimed[0]!.id;
    }
    try {
      deleteMulticaIssue(config, issueId, ctx.repoRoot);
      return { deleted: true };
    } catch (err: unknown) {
      if (err instanceof MulticaCliError && err.notFound) {
        return { deleted: false };
      }
      throw err;
    }
  } catch (err: unknown) {
    recordAndThrowMulticaFailure({
      repoRoot: ctx.repoRoot,
      action,
      target,
      err,
      messagePrefix: `删除 ${target} 对应 Multica Issue 失败`,
    });
  }
}
