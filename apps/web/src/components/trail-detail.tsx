"use client";
import { useMemo } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  Circle,
  Compass,
  ExternalLink,
  FileCode2,
  FileText,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  Images,
  Info,
  Link2,
  TriangleAlert,
} from "lucide-react";
import { Badge, Button, type BadgeTone } from "@open-folio/ui";
import {
  CHANGE_STAGES,
  KIND_LABELS,
  STAGE_LABELS,
  URGENCY_LABELS,
  prStateLabel,
  trailStatusLabel,
  type ChangeRecord,
  type PullRequestInfo,
  type SpikeRecord,
  type TopicRecord,
  type TrailRecord,
} from "@/lib/model";
import { findTrail, resolveLatestById } from "@/lib/trails-view";
import { useDocument, useWorkspace } from "./context";
import { DocumentImage, Empty } from "./document";
import { Reader } from "./reader";
import { ReadingDocument } from "./reading-document";
import { ToolbarSlot } from "./toolbar-slot";
import { TrailCollaborators } from "./trail-collaborators";
import styles from "./trails.module.css";

function statusTone(trail: TrailRecord): BadgeTone {
  if (trail.kind === "change") {
    const s = trail.state?.status;
    if (s === "merged") return "success";
    if (s === "archived") return "warning";
    if (s === "cancelled") return "danger";
    if (s === "active") return "accent";
    return "danger";
  }
  if (trail.kind === "topic") {
    const s = trail.state?.status;
    if (s === "archived") return "success";
    if (s === "cancelled") return "danger";
    if (s === "active") return "accent";
    return "danger";
  }
  const s = trail.state?.status;
  if (s === "settled") return "success";
  if (s === "dropped") return "neutral";
  if (s === "active") return "warning";
  return "danger";
}

function prTone(state: PullRequestInfo["state"]): BadgeTone {
  if (state === "merged") return "success";
  if (state === "open") return "accent";
  if (state === "closed") return "danger";
  return "neutral";
}

function PullRequestCard({
  pr,
  label,
  onOpenEmbed,
}: {
  pr: PullRequestInfo;
  label?: string;
  onOpenEmbed?: () => void;
}) {
  return (
    <div className={styles.prCard}>
      <div className={styles.prCardHead}>
        <div className={styles.prCardTitle}>
          <GitPullRequest size={16} aria-hidden="true" />
          {label && <Badge>{label}</Badge>}
          <Badge tone={prTone(pr.state)}>{prStateLabel(pr.state)}</Badge>
          <strong>
            {pr.number ? `#${pr.number} ` : ""}
            {pr.title || pr.url}
          </strong>
        </div>
        <div className={styles.prActions}>
          {pr.embedUrl && onOpenEmbed && (
            <Button size="sm" variant="primary" onClick={onOpenEmbed}>
              内嵌查看 Diff
            </Button>
          )}
          <a
            className={styles.prExternalLink}
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            查看 PR
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
          <a
            className={styles.prExternalLink}
            href={pr.diffUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Files Diff
            <ExternalLink size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
      <div className={styles.prCardMeta}>
        {pr.baseBranch && pr.headBranch && (
          <span>
            <code>{pr.headBranch}</code> → <code>{pr.baseBranch}</code>
          </span>
        )}
        {pr.changedFiles !== undefined && (
          <span>{pr.changedFiles} 个文件</span>
        )}
        {pr.additions !== undefined && (
          <span className={styles.statAdd}>+{pr.additions}</span>
        )}
        {pr.deletions !== undefined && (
          <span className={styles.statDel}>-{pr.deletions}</span>
        )}
        {pr.mergedAt && (
          <span>
            合入于 {new Date(pr.mergedAt).toLocaleString("zh-CN", { hour12: false })}
          </span>
        )}
        {pr.error && <span>（{pr.error}）</span>}
      </div>
    </div>
  );
}

function safeEmbedUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const u = new URL(input);
    if (u.username || u.password) return undefined;
    if (u.protocol === "https:") return u.href;
    if (
      u.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    ) {
      return u.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function TrailDetail({ trailRef }: { trailRef: string }) {
  const { data, q, nav, openTrail, readUrl } = useWorkspace();
  const trail = useMemo(() => findTrail(data, trailRef), [data, trailRef]);

  const activeDocKey = q.tdoc ?? "__overview__";
  const selectedDocEntry = trail?.documents.find(
    (d) => d.relPath === activeDocKey,
  );
  const selectedDocId =
    activeDocKey === "__state__"
      ? trail?.stateDocumentId
      : selectedDocEntry?.documentId;

  const { value, error, loading } = useDocument(selectedDocId);

  const embeddablePrs = useMemo(() => {
    if (!trail) return [];
    const list: PullRequestInfo[] = [];
    if (trail.kind === "change" && safeEmbedUrl(trail.pr?.embedUrl)) {
      list.push(trail.pr!);
    }
    if (trail.kind === "topic") {
      for (const pr of trail.prs) {
        if (safeEmbedUrl(pr.embedUrl)) list.push(pr);
      }
    }
    return list;
  }, [trail]);

  const activeEmbedPr = useMemo(() => {
    if (!activeDocKey.startsWith("__pr_embed__:")) return undefined;
    const idx = Number(activeDocKey.slice("__pr_embed__:".length));
    return Number.isInteger(idx) && idx >= 0 ? embeddablePrs[idx] : undefined;
  }, [activeDocKey, embeddablePrs]);

  const openEmbedAt = (prUrl: string) => {
    const idx = embeddablePrs.findIndex((p) => p.url === prUrl);
    if (idx >= 0) nav({ tdoc: `__pr_embed__:${idx}`, anchor: null, raw: null });
  };

  const backToList = () =>
    nav({ trail: null, tdoc: null, anchor: null, raw: null, doc: null, da: null });

  if (!data) {
    return <Empty title="正在读取 Trail 详情…" />;
  }

  if (!trail) {
    return (
      <div className={styles.page}>
        <Empty title="未找到对应的 Trail">
          <p>该条目可能已被删除或目录名已变更：{trailRef}</p>
          <Button onClick={backToList}>返回 Trails 列表</Button>
        </Empty>
      </div>
    );
  }

  const KindIcon =
    trail.kind === "topic"
      ? Compass
      : trail.kind === "spike"
        ? FlaskConical
        : GitPullRequest;

  const docObj = selectedDocId
    ? data.documents.find((d) => d.id === selectedDocId)
    : undefined;
  const headings =
    activeDocKey !== "__overview__" &&
    activeDocKey !== "__assets__" &&
    !activeDocKey.startsWith("__pr_embed__:")
      ? (docObj?.headings.filter((h) => h.depth > 1) ?? [])
      : [];

  const pane = (
    <nav aria-label="Trail 材料目录">
      <ul className={styles.paneList}>
        <li>
          <button
            type="button"
            data-nav-item=""
            className={styles.paneItem}
            aria-current={activeDocKey === "__overview__" ? "page" : undefined}
            onClick={() => nav({ tdoc: null, anchor: null, raw: null })}
          >
            <Info size={15} aria-hidden="true" />
            <span>概览</span>
          </button>
        </li>
        {embeddablePrs.map((pr, idx) => (
          <li key={pr.url}>
            <button
              type="button"
              data-nav-item=""
              className={styles.paneItem}
              aria-current={
                activeDocKey === `__pr_embed__:${idx}` ? "page" : undefined
              }
              onClick={() =>
                nav({ tdoc: `__pr_embed__:${idx}`, anchor: null, raw: null })
              }
            >
              <GitPullRequest size={15} aria-hidden="true" />
              <span>
                {embeddablePrs.length > 1
                  ? `PR 变更 ${pr.number ? `#${pr.number}` : `#${idx + 1}`}`
                  : "PR 变更"}
              </span>
            </button>
          </li>
        ))}
        {trail.documents.length > 0 && (
          <li className={styles.paneSectionLabel}>文档</li>
        )}
        {trail.documents.map((doc) => (
          <li key={doc.relPath}>
            <button
              type="button"
              data-nav-item=""
              className={styles.paneItem}
              aria-current={activeDocKey === doc.relPath ? "page" : undefined}
              onClick={() => nav({ tdoc: doc.relPath, anchor: null, raw: null })}
            >
              <FileText size={15} aria-hidden="true" />
              <span title={doc.relPath}>{doc.relPath}</span>
            </button>
          </li>
        ))}
        {trail.assets.length > 0 && (
          <>
            <li className={styles.paneSectionLabel}>资源</li>
            <li>
              <button
                type="button"
                data-nav-item=""
                className={styles.paneItem}
                aria-current={activeDocKey === "__assets__" ? "page" : undefined}
                onClick={() =>
                  nav({ tdoc: "__assets__", anchor: null, raw: null })
                }
              >
                <Images size={15} aria-hidden="true" />
                <span>截图与资源 ({trail.assets.length})</span>
              </button>
            </li>
          </>
        )}
        {trail.stateDocumentId && (
          <>
            <li className={styles.paneSectionLabel}>元数据</li>
            <li>
              <button
                type="button"
                data-nav-item=""
                className={styles.paneItem}
                aria-current={activeDocKey === "__state__" ? "page" : undefined}
                onClick={() => nav({ tdoc: "__state__", anchor: null, raw: null })}
              >
                <FileCode2 size={15} aria-hidden="true" />
                <span>
                  {trail.kind === "topic"
                    ? "topic.json"
                    : trail.kind === "spike"
                      ? "spike.json"
                      : "change.json"}
                </span>
              </button>
            </li>
          </>
        )}
      </ul>
    </nav>
  );

  const currentLabel =
    activeDocKey === "__overview__"
      ? "概览"
      : activeDocKey === "__assets__"
        ? `截图与资源 (${trail.assets.length})`
        : activeEmbedPr
          ? `PR 变更 ${activeEmbedPr.number ? `#${activeEmbedPr.number}` : ""}`
          : activeDocKey === "__state__"
            ? `${trail.kind}.json`
            : activeDocKey;

  return (
    <>
      <ToolbarSlot side="left">
        <button
          type="button"
          className={styles.backBtn}
          onClick={backToList}
          aria-label="返回 Trails 列表"
        >
          <ChevronLeft size={16} aria-hidden="true" />
          <span>Trails</span>
        </button>
        <span className={styles.detailCrumb}>
          <KindIcon size={15} aria-hidden="true" />
          <span className={styles.detailCrumbTitle} title={trail.title}>
            {trail.title}
          </span>
        </span>
      </ToolbarSlot>
      <Reader
        paneLabel="Trail 目录"
        paneTitle={KIND_LABELS[trail.kind]}
        current={{ icon: <KindIcon size={14} />, title: currentLabel }}
        pane={pane}
        headings={headings}
        pageKey={`${data.projectId}.${trail.key}.${activeDocKey}`}
        anchor={q.anchor}
        onAnchor={(anchor) => nav({ anchor })}
        ready={
          activeDocKey === "__overview__" ||
          activeDocKey === "__assets__" ||
          !!activeEmbedPr ||
          !!value
        }
        wide={!!activeEmbedPr || activeDocKey === "__assets__"}
      >
        {activeDocKey === "__overview__" ? (
          <TrailOverview
            trail={trail}
            onOpenTrail={openTrail}
            onOpenEmbed={openEmbedAt}
            onOpenAssets={() => nav({ tdoc: "__assets__", anchor: null, raw: null })}
          />
        ) : activeDocKey === "__assets__" ? (
          <div className={styles.overview}>
            <div className={styles.overviewHead}>
              <h1>截图与资源 ({trail.assets.length})</h1>
              <div className={styles.overviewMeta}>
                <span>来自 <code>{trail.relDir}</code></span>
              </div>
            </div>
            <div className={styles.gallery}>
              {trail.assets.map((asset) => (
                <figure key={asset.documentId} className={styles.assetCard}>
                  <div className={styles.assetThumb}>
                    <DocumentImage
                      src={readUrl(`assets/${asset.documentId}?snapshot=${data.id}`)}
                      alt={asset.relPath}
                      loading="lazy"
                    />
                  </div>
                  <figcaption className={styles.assetCaption} title={asset.relPath}>
                    {asset.relPath}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        ) : activeEmbedPr && safeEmbedUrl(activeEmbedPr.embedUrl) ? (
          <div className={styles.prIframeWrap}>
            <div className={styles.prCardHead}>
              <strong>
                PR #{activeEmbedPr.number ?? ""} {activeEmbedPr.title ?? ""}
              </strong>
              <a
                className={styles.prExternalLink}
                href={activeEmbedPr.diffUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                在新标签页打开
                <ExternalLink size={13} />
              </a>
            </div>
            <iframe
              className={styles.prIframe}
              src={safeEmbedUrl(activeEmbedPr.embedUrl)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              title={`PR ${activeEmbedPr.number ?? ""} Diff`}
              referrerPolicy="no-referrer"
            />
          </div>
        ) : (
          <ReadingDocument value={value} error={error} loading={loading} />
        )}
      </Reader>
    </>
  );
}

function TrailOverview({
  trail,
  onOpenTrail,
  onOpenEmbed,
  onOpenAssets,
}: {
  trail: TrailRecord;
  onOpenTrail: (key: string) => void;
  onOpenEmbed: (prUrl: string) => void;
  onOpenAssets: () => void;
}) {
  const { data, readUrl } = useWorkspace();
  if (!data) return null;

  return (
    <div className={styles.overview}>
      <header className={styles.overviewHead}>
        <div className={styles.overviewBadges}>
          <Badge>{KIND_LABELS[trail.kind]}</Badge>
          <Badge tone={statusTone(trail)}>{trailStatusLabel(trail)}</Badge>
          {trail.kind === "change" &&
            trail.state?.urgency &&
            trail.state.urgency !== "normal" && (
              <Badge
                tone={
                  trail.state.urgency === "urgent"
                    ? "danger"
                    : trail.state.urgency === "high"
                      ? "warning"
                      : "neutral"
                }
              >
                {URGENCY_LABELS[trail.state.urgency]}
              </Badge>
            )}
          {trail.kind === "change" &&
            (trail.state?.types ?? []).map((t) => (
              <span key={t} className={styles.tag}>
                {t}
              </span>
            ))}
        </div>
        <h1>{trail.title}</h1>
        <div className={styles.overviewMeta}>
          <code>{trail.id}</code>
          {trail.kind === "change" && trail.state?.branch && (
            <span>
              <GitBranch size={13} aria-hidden="true" />{" "}
              <code>{trail.state.branch}</code>
            </span>
          )}
          {trail.kind === "topic" && trail.state?.branch && (
            <span>
              <GitBranch size={13} aria-hidden="true" />{" "}
              <code>{trail.state.branch}</code>
            </span>
          )}
          {trail.kind === "spike" && trail.state?.branch && (
            <span>
              <GitBranch size={13} aria-hidden="true" />{" "}
              <code>{trail.state.branch}</code>
            </span>
          )}
          {trail.archiveDate && <span>归档于 {trail.archiveDate}</span>}
          {trail.createdAt && (
            <span>
              创建于 {new Date(trail.createdAt).toLocaleDateString("zh-CN")}
            </span>
          )}
          <TrailCollaborators trail={trail} />
        </div>
      </header>

      {trail.diagnostics.length > 0 && (
        <div className={styles.diagBox} role="status">
          <strong>
            <TriangleAlert size={14} aria-hidden="true" /> 来源诊断（
            {trail.diagnostics.length}）
          </strong>
          {trail.diagnostics.map((d, idx) => (
            <span key={idx}>• {d.message}</span>
          ))}
        </div>
      )}

      {trail.kind === "change" && (
        <ChangeOverviewBody
          change={trail}
          onOpenTrail={onOpenTrail}
          onOpenEmbed={onOpenEmbed}
        />
      )}

      {trail.kind === "topic" && (
        <TopicOverviewBody
          topic={trail}
          onOpenTrail={onOpenTrail}
          onOpenEmbed={onOpenEmbed}
        />
      )}

      {trail.kind === "spike" && (
        <SpikeOverviewBody
          spike={trail}
          onOpenTrail={onOpenTrail}
          onOpenAssets={onOpenAssets}
          readUrl={readUrl}
          snapshotId={data.id}
        />
      )}
    </div>
  );
}

function ChangeOverviewBody({
  change,
  onOpenTrail,
  onOpenEmbed,
}: {
  change: ChangeRecord;
  onOpenTrail: (key: string) => void;
  onOpenEmbed: (prUrl: string) => void;
}) {
  const { data } = useWorkspace();
  const state = change.state;
  if (!data || !state) return null;

  const stageIdx =
    state.status === "archived" ? 3 : CHANGE_STAGES.indexOf(state.stage);

  const topicRecord = state.topic
    ? resolveLatestById(data.topics, state.topic)
    : undefined;
  const parentRecord = state.parent
    ? resolveLatestById(data.changes, state.parent)
    : undefined;
  const childRecords = (state.children ?? []).map((cid) =>
    resolveLatestById(data.changes, cid),
  );
  // Matches packages/core resolveDependencyStatus: active/pending takes precedence over historical merged.
  const depRecords = (state.dependsOn ?? []).map((did) => ({
    id: did,
    record: resolveLatestById(data.changes, did),
  }));
  const spikeRecords = (state.spikes ?? [])
    .map((sid) => resolveLatestById(data.spikes, sid))
    .filter((s): s is SpikeRecord => !!s);

  return (
    <>
      {(state.status === "active" || state.status === "archived") && (
        <div className={styles.stepper} aria-label="Change 阶段进度">
          {CHANGE_STAGES.map((stage, i) => (
            <div
              key={stage}
              className={styles.step}
              data-past={i < stageIdx || undefined}
              data-current={i === stageIdx || undefined}
            >
              {i < stageIdx ? (
                <CheckCircle2 size={15} aria-hidden="true" />
              ) : (
                <Circle size={15} aria-hidden="true" />
              )}
              <span>{STAGE_LABELS[stage]}</span>
            </div>
          ))}
        </div>
      )}

      {state.status === "cancelled" && state.cancelReason && (
        <div className={styles.infoCard}>
          <h2>取消原因</h2>
          <p>{state.cancelReason}</p>
        </div>
      )}

      {change.pr && (
        <PullRequestCard
          pr={change.pr}
          label="当前 PR"
          onOpenEmbed={
            safeEmbedUrl(change.pr.embedUrl)
              ? () => onOpenEmbed(change.pr!.url)
              : undefined
          }
        />
      )}

      {change.previousPrs.length > 0 && (
        <div className={styles.infoCard}>
          <h2>历史 PR ({change.previousPrs.length})</h2>
          <ul className={styles.relationList}>
            {change.previousPrs.map((pr) => (
              <li key={pr.url}>
                <a
                  className={styles.relationItem}
                  href={pr.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>
                    {pr.number ? `#${pr.number} ` : ""}
                    {pr.title || pr.url}
                  </span>
                  <Badge tone={prTone(pr.state)}>{prStateLabel(pr.state)}</Badge>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(topicRecord ||
        parentRecord ||
        childRecords.some(Boolean) ||
        depRecords.length > 0 ||
        spikeRecords.length > 0) && (
        <div className={styles.relationsGrid}>
          {(topicRecord || parentRecord) && (
            <div className={styles.infoCard}>
              <h2>
                <Link2 size={15} aria-hidden="true" /> 归属与层级
              </h2>
              <ul className={styles.relationList}>
                {topicRecord && (
                  <li>
                    <button
                      type="button"
                      className={styles.relationItem}
                      style={{ width: "100%" }}
                      onClick={() => onOpenTrail(topicRecord.key)}
                    >
                      <span>Topic：{topicRecord.title}</span>
                      <Badge tone={statusTone(topicRecord)}>
                        {trailStatusLabel(topicRecord)}
                      </Badge>
                    </button>
                  </li>
                )}
                {parentRecord && (
                  <li>
                    <button
                      type="button"
                      className={styles.relationItem}
                      style={{ width: "100%" }}
                      onClick={() => onOpenTrail(parentRecord.key)}
                    >
                      <span>父 Change：{parentRecord.title}</span>
                      <Badge tone={statusTone(parentRecord)}>
                        {trailStatusLabel(parentRecord)}
                      </Badge>
                    </button>
                  </li>
                )}
              </ul>
            </div>
          )}

          {childRecords.some(Boolean) && (
            <div className={styles.infoCard}>
              <h2>子 Change ({childRecords.filter(Boolean).length})</h2>
              <ul className={styles.relationList}>
                {childRecords.filter((c): c is ChangeRecord => !!c).map((child) => (
                  <li key={child.key}>
                    <button
                      type="button"
                      className={styles.relationItem}
                      style={{ width: "100%" }}
                      onClick={() => onOpenTrail(child.key)}
                    >
                      <span>{child.title}</span>
                      <Badge tone={statusTone(child)}>
                        {trailStatusLabel(child)}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {depRecords.length > 0 && (
            <div className={styles.infoCard}>
              <h2>前置依赖 ({depRecords.length})</h2>
              <ul className={styles.relationList}>
                {depRecords.map(({ id, record }) => (
                  <li key={id}>
                    {record ? (
                      <button
                        type="button"
                        className={styles.relationItem}
                        style={{ width: "100%" }}
                        onClick={() => onOpenTrail(record.key)}
                      >
                        <span>{record.title}</span>
                        <Badge tone={statusTone(record)}>
                          {trailStatusLabel(record)}
                        </Badge>
                      </button>
                    ) : (
                      <span className={styles.relationItem}>
                        <span>{id}</span>
                        <Badge tone="warning">未找到</Badge>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {spikeRecords.length > 0 && (
            <div className={styles.infoCard}>
              <h2>
                <FlaskConical size={15} aria-hidden="true" /> 关联 Spike (
                {spikeRecords.length})
              </h2>
              <ul className={styles.relationList}>
                {spikeRecords.map((spike) => (
                  <li key={spike.key}>
                    <button
                      type="button"
                      className={styles.relationItem}
                      style={{ width: "100%" }}
                      onClick={() => onOpenTrail(spike.key)}
                    >
                      <span>
                        {spike.title}
                        {spike.assets.length > 0 && (
                          <small> · {spike.assets.length} 张截图</small>
                        )}
                      </span>
                      <Badge tone={statusTone(spike)}>
                        {trailStatusLabel(spike)}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function TopicOverviewBody({
  topic,
  onOpenTrail,
  onOpenEmbed,
}: {
  topic: TopicRecord;
  onOpenTrail: (key: string) => void;
  onOpenEmbed: (prUrl: string) => void;
}) {
  const { data } = useWorkspace();
  const state = topic.state;
  if (!data || !state) return null;

  const topicChanges = data.changes.filter((c) => c.state?.topic === topic.id);
  const topicSpikes = data.spikes.filter((s) => s.state?.topic === topic.id);

  return (
    <>
      <div className={styles.infoCard}>
        <h2>归档里程碑</h2>
        <p>{state.milestone}</p>
      </div>

      {state.status === "cancelled" && state.cancelReason && (
        <div className={styles.infoCard}>
          <h2>取消原因</h2>
          <p>{state.cancelReason}</p>
        </div>
      )}

      {topic.prs.length > 0 && (
        <div className={styles.sectionList}>
          {topic.prs.map((pr, i) => (
            <PullRequestCard
              key={pr.url}
              pr={pr}
              label={`批次 PR #${i + 1}`}
              onOpenEmbed={
                safeEmbedUrl(pr.embedUrl) ? () => onOpenEmbed(pr.url) : undefined
              }
            />
          ))}
        </div>
      )}

      <div className={styles.relationsGrid}>
        <div className={styles.infoCard}>
          <h2>
            <GitPullRequest size={15} aria-hidden="true" /> 关联 Change (
            {topicChanges.length})
          </h2>
          {topicChanges.length ? (
            <ul className={styles.relationList}>
              {topicChanges.map((c) => (
                <li key={c.key}>
                  <button
                    type="button"
                    className={styles.relationItem}
                    style={{ width: "100%" }}
                    onClick={() => onOpenTrail(c.key)}
                  >
                    <span>{c.title}</span>
                    <Badge tone={statusTone(c)}>{trailStatusLabel(c)}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>暂无关联 Change。</p>
          )}
        </div>

        <div className={styles.infoCard}>
          <h2>
            <FlaskConical size={15} aria-hidden="true" /> 关联 Spike (
            {topicSpikes.length})
          </h2>
          {topicSpikes.length ? (
            <ul className={styles.relationList}>
              {topicSpikes.map((s) => (
                <li key={s.key}>
                  <button
                    type="button"
                    className={styles.relationItem}
                    style={{ width: "100%" }}
                    onClick={() => onOpenTrail(s.key)}
                  >
                    <span>
                      {s.title}
                      {s.assets.length > 0 && (
                        <small> · {s.assets.length} 张截图</small>
                      )}
                    </span>
                    <Badge tone={statusTone(s)}>{trailStatusLabel(s)}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>暂无关联 Spike。</p>
          )}
        </div>
      </div>
    </>
  );
}

function SpikeOverviewBody({
  spike,
  onOpenTrail,
  onOpenAssets,
  readUrl,
  snapshotId,
}: {
  spike: SpikeRecord;
  onOpenTrail: (key: string) => void;
  onOpenAssets: () => void;
  readUrl: (path: string) => string;
  snapshotId: string;
}) {
  const { data } = useWorkspace();
  const state = spike.state;
  if (!data || !state) return null;

  const topicRecord = state.topic
    ? resolveLatestById(data.topics, state.topic)
    : undefined;
  const changeRecord = state.change
    ? resolveLatestById(data.changes, state.change)
    : undefined;

  return (
    <>
      <div className={styles.infoCard}>
        <h2>{state.summary ? "探索结论" : "探索状态"}</h2>
        <p>
          {state.summary ??
            "当前为探索分支（严禁直接合入集成分支）；定型后结论可沉淀至正式 Change 重新设计实现。"}
        </p>
      </div>

      {(topicRecord || changeRecord) && (
        <div className={styles.infoCard}>
          <h2>
            <Link2 size={15} aria-hidden="true" /> 关联上下文
          </h2>
          <ul className={styles.relationList}>
            {topicRecord && (
              <li>
                <button
                  type="button"
                  className={styles.relationItem}
                  style={{ width: "100%" }}
                  onClick={() => onOpenTrail(topicRecord.key)}
                >
                  <span>Topic：{topicRecord.title}</span>
                  <Badge tone={statusTone(topicRecord)}>
                    {trailStatusLabel(topicRecord)}
                  </Badge>
                </button>
              </li>
            )}
            {changeRecord && (
              <li>
                <button
                  type="button"
                  className={styles.relationItem}
                  style={{ width: "100%" }}
                  onClick={() => onOpenTrail(changeRecord.key)}
                >
                  <span>Change：{changeRecord.title}</span>
                  <Badge tone={statusTone(changeRecord)}>
                    {trailStatusLabel(changeRecord)}
                  </Badge>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}

      {spike.assets.length > 0 && (
        <div className={styles.infoCard}>
          <div className={styles.prCardHead}>
            <h2>
              <Images size={15} aria-hidden="true" /> 原型与探索截图 (
              {spike.assets.length})
            </h2>
            {spike.assets.length > 4 && (
              <Button size="sm" variant="ghost" onClick={onOpenAssets}>
                查看全部
              </Button>
            )}
          </div>
          <div className={styles.gallery}>
            {spike.assets.slice(0, 6).map((asset) => (
              <figure key={asset.documentId} className={styles.assetCard}>
                <div className={styles.assetThumb}>
                  <DocumentImage
                    src={readUrl(`assets/${asset.documentId}?snapshot=${snapshotId}`)}
                    alt={asset.relPath}
                    loading="lazy"
                  />
                </div>
                <figcaption className={styles.assetCaption} title={asset.relPath}>
                  {asset.relPath}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
