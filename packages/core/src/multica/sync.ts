import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tryResolveRepoLink, type LinkBatchHint } from "../share.ts";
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
  ACCEPTANCE_DOC_SPECS,
  buildManagedDescriptionBlock,
  computeBufferSha256Short,
  extractUploadedAcceptanceCard,
  extractUrlFromAcceptanceCard,
  findLocalRelativeAssetRefs,
  findMarkdownLocalRelativeMediaRefs,
  spliceManagedBlock,
  type AcceptanceDocSpec,
  type AcceptanceReportRenderItem,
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

const MAX_LIVE_DESCRIPTION_EDIT_RETRIES = 2;

function countSubstringOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let fromIndex = 0;
  while (true) {
    const idx = haystack.indexOf(needle, fromIndex);
    if (idx === -1) return count;
    count += 1;
    fromIndex = idx + needle.length;
  }
}

/**
 * Applies an incremental `edit-description` replacement against Multica's live TipTap/Yjs document.
 * When `issue_description_edit_failed` returns the latest live `content`, re-splices the managed
 * block and retries boundedly (or falls back once to `--description-base-revision` live merge when
 * the block was removed or duplicated in live content and a valid `actual_revision` was provided).
 */
function syncManagedDescriptionIncremental(
  config: MulticaConfig,
  issueId: string,
  initialOldBlock: string,
  newManagedBlock: string,
  cwd: string,
): void {
  const attemptedOldTexts = new Set<string>();
  let currentOldBlock = initialOldBlock;
  let retries = 0;

  while (true) {
    attemptedOldTexts.add(currentOldBlock);
    try {
      editMulticaIssueDescription(config, issueId, currentOldBlock, newManagedBlock, cwd);
      return;
    } catch (err: unknown) {
      if (!(err instanceof MulticaCliError) || !err.descriptionEditFailure) {
        throw err;
      }
      if (retries >= MAX_LIVE_DESCRIPTION_EDIT_RETRIES) {
        throw err;
      }
      retries += 1;

      const failure = err.descriptionEditFailure;
      const liveSpliced = spliceManagedBlock(failure.content, newManagedBlock);
      if (!liveSpliced.changed) {
        return;
      }

      const liveBlock = liveSpliced.existingBlock;
      const isUniqueLiveMatch =
        liveBlock !== null &&
        countSubstringOccurrences(failure.content, liveBlock) === 1;

      if (!liveBlock || !isUniqueLiveMatch) {
        // Only fall back to live-collab merge when the server provided the live document's own
        // `actual_revision`; never reuse DB `remote.description_revision` with `failure.content`.
        if (
          typeof failure.actualRevision !== "number" ||
          !Number.isSafeInteger(failure.actualRevision) ||
          failure.actualRevision < 0
        ) {
          throw err;
        }
        updateMulticaIssueDescription(config, issueId, liveSpliced.fullDescription, {
          baseRevision: failure.actualRevision,
          cwd,
        });
        return;
      }

      if (attemptedOldTexts.has(liveBlock)) {
        throw err;
      }
      currentOldBlock = liveBlock;
    }
  }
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

interface InspectedAcceptanceDoc {
  spec: AcceptanceDocSpec;
  absPath: string;
  sha: string;
  relativeAssetRefs: string[];
}

function inspectAcceptanceDocs(rec: AnyRecord): InspectedAcceptanceDoc[] {
  if (rec.kind !== "change") return [];
  const docs: InspectedAcceptanceDoc[] = [];
  for (const spec of ACCEPTANCE_DOC_SPECS) {
    const absPath = join(rec.absDir, spec.filename);
    if (!existsSync(absPath)) continue;
    try {
      if (!lstatSync(absPath).isFile()) continue;
      const bytes = readFileSync(absPath);
      const content = bytes.toString("utf8");
      if (!content.trim()) continue;
      const sha = computeBufferSha256Short(bytes);
      const relativeAssetRefs =
        spec.format === "html"
          ? findLocalRelativeAssetRefs(content)
          : findMarkdownLocalRelativeMediaRefs(content);
      docs.push({ spec, absPath, sha, relativeAssetRefs });
    } catch {
      continue;
    }
  }
  return docs;
}

function warnAcceptanceRelativeAssets(
  label: string,
  doc: InspectedAcceptanceDoc,
  warnings: string[],
): void {
  if (doc.relativeAssetRefs.length === 0) return;
  warnings.push(
    `Multica 同步提示：${label} 的 \`${doc.spec.filename}\` 包含本地相对路径资源（${doc.relativeAssetRefs.slice(0, 3).join("、")}），Multica 附件预览可能无法加载配图，请通过 OpenFolio 链接查看完整报告。`,
  );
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

function persistUploadedAcceptanceMetadata(
  config: MulticaConfig,
  issueId: string,
  description: string | null | undefined,
  uploadedDocs: ReadonlyArray<{
    doc: InspectedAcceptanceDoc;
    shareUrl: string | null;
    previousCardUrl?: string | null;
  }>,
  label: string,
  warnings: string[],
  repoRoot: string,
): void {
  for (const item of uploadedDocs) {
    const card = extractUploadedAcceptanceCard(description, {
      filename: item.doc.spec.filename,
      excludeUrls: [item.shareUrl, item.doc.absPath, item.previousCardUrl],
    });
    if (!card) {
      warnings.push(
        `Multica 同步提示：${label} 的 \`${item.doc.spec.filename}\` 已上传，但未能从返回描述中提取改写后的附件卡片，本次跳过缓存写入（下次发布将重试）。`,
      );
      continue;
    }
    // Always write card BEFORE sha so sha acts as the commit marker:
    // if metadata write fails mid-pair, oldSha !== newSha ensures retry repairs both keys.
    setMulticaIssueMetadata(config, issueId, item.doc.spec.cardMetadataKey, card, repoRoot);
    setMulticaIssueMetadata(config, issueId, item.doc.spec.shaMetadataKey, item.doc.sha, repoRoot);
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

async function syncSingleEntity(
  ctx: MulticaSyncContext,
  config: MulticaConfig,
  store: LoadedStore,
  rec: AnyRecord,
  syncBindingProperty: boolean,
  modifiedPaths: Set<string>,
  warnings: string[],
  linkBatchHint: LinkBatchHint,
): Promise<{ issue: MulticaIssueRef; created: boolean } | null> {
  const entityCfg = getMulticaEntityConfig(config, rec.kind);
  if (!entityCfg) return null;

  const label = `${rec.kind}/${rec.id}`;
  const bindingValue = `${rec.kind}/${rec.id}`;
  const targetStatus = resolveStatusKey(config, rec);
  const summaryDocs = resolveMulticaSummaryDocs(config, rec.kind);
  const trailRef = rec.archived ? rec.dirName : rec.id;

  const acceptanceDocs = inspectAcceptanceDocs(rec);
  const [share, ...acceptanceLinks] = await Promise.all([
    tryResolveRepoLink(
      ctx.repoRoot,
      ctx.workflow,
      {
        kind: rec.kind,
        trail: trailRef,
      },
      linkBatchHint,
    ),
    ...acceptanceDocs.map((doc) =>
      tryResolveRepoLink(
        ctx.repoRoot,
        ctx.workflow,
        {
          kind: rec.kind,
          trail: trailRef,
          document: doc.spec.filename,
        },
        linkBatchHint,
      ),
    ),
  ]);

  const acceptanceEntries = acceptanceDocs.map((doc, idx) => ({
    doc,
    shareUrl: acceptanceLinks[idx]?.webUrl ?? null,
  }));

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
    for (const entry of acceptanceEntries) {
      warnAcceptanceRelativeAssets(label, entry.doc, warnings);
    }
    const managedBlock = buildManagedDescriptionBlock({
      kind: rec.kind,
      state: rec.state,
      trailAbsDir: rec.absDir,
      summaryDocs,
      openfolioUrl: share?.webUrl ?? null,
      acceptanceReports: acceptanceEntries.map((entry) => ({
        filename: entry.doc.spec.filename,
        openfolioUrl: entry.shareUrl,
        attachmentLine: `!file[${entry.doc.spec.filename}](${entry.doc.absPath})`,
      })),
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
      attachmentPaths: acceptanceEntries.map((entry) => entry.doc.absPath),
      cwd: ctx.repoRoot,
    });

    const ref = persistIssueRef(rec, config, createdIssue, modifiedPaths);
    if (acceptanceEntries.length > 0) {
      persistUploadedAcceptanceMetadata(
        config,
        createdIssue.id,
        createdIssue.description,
        acceptanceEntries,
        label,
        warnings,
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

  // 3b: TipTap-safe managed description & native metadata-backed acceptance.html / acceptance.md attachment sync.
  const remoteMeta = remote.metadata ?? {};
  const docsToUpload: Array<{
    doc: InspectedAcceptanceDoc;
    shareUrl: string | null;
    previousCardUrl: string | null;
  }> = [];
  const acceptanceReports: AcceptanceReportRenderItem[] = [];

  for (const entry of acceptanceEntries) {
    const remoteAccSha = typeof remoteMeta[entry.doc.spec.shaMetadataKey] === "string"
      ? (remoteMeta[entry.doc.spec.shaMetadataKey] as string)
      : null;
    const remoteAccCard = typeof remoteMeta[entry.doc.spec.cardMetadataKey] === "string"
      ? (remoteMeta[entry.doc.spec.cardMetadataKey] as string)
      : null;

    let attachmentLine: string;
    if (remoteAccSha === entry.doc.sha && remoteAccCard) {
      attachmentLine = remoteAccCard;
    } else {
      attachmentLine = `!file[${entry.doc.spec.filename}](${entry.doc.absPath})`;
      docsToUpload.push({
        doc: entry.doc,
        shareUrl: entry.shareUrl,
        previousCardUrl: extractUrlFromAcceptanceCard(remoteAccCard),
      });
      warnAcceptanceRelativeAssets(label, entry.doc, warnings);
    }
    acceptanceReports.push({
      filename: entry.doc.spec.filename,
      openfolioUrl: entry.shareUrl,
      attachmentLine,
    });
  }

  const newManagedBlock = buildManagedDescriptionBlock({
    kind: rec.kind,
    state: rec.state,
    trailAbsDir: rec.absDir,
    summaryDocs,
    openfolioUrl: share?.webUrl ?? null,
    acceptanceReports,
  });

  const spliced = spliceManagedBlock(remote.description, newManagedBlock);

  if (docsToUpload.length > 0) {
    const updated = updateMulticaIssueDescription(config, remote.id, spliced.fullDescription, {
      attachmentPaths: docsToUpload.map((item) => item.doc.absPath),
      cwd: ctx.repoRoot,
    });
    persistUploadedAcceptanceMetadata(
      config,
      remote.id,
      updated.description,
      docsToUpload,
      label,
      warnings,
      ctx.repoRoot,
    );
  } else if (spliced.changed) {
    if (spliced.existingBlock) {
      syncManagedDescriptionIncremental(
        config,
        remote.id,
        spliced.existingBlock,
        newManagedBlock,
        ctx.repoRoot,
      );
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
export async function syncMulticaEntities(
  ctx: MulticaSyncContext,
  targets: readonly MulticaSyncTarget[],
): Promise<MulticaSyncResult> {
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
  const linkBatchHint: LinkBatchHint = {};

  for (const item of ordered) {
    const target = `${item.rec.kind}/${item.rec.id}`;
    try {
      const outcome = await syncSingleEntity(
        ctx,
        config,
        store,
        item.rec,
        item.syncBindingProperty,
        modifiedPaths,
        warnings,
        linkBatchHint,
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
export async function syncMulticaChangeStatusFastPath(
  ctx: MulticaSyncContext,
  changeId: string,
): Promise<MulticaSyncResult> {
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
