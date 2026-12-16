"use client";
import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Compass,
  CornerDownRight,
  Filter,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  Images,
  Kanban,
  LayoutList,
  TriangleAlert,
  User,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  Tabs,
  TabsList,
  TabsTrigger,
  type BadgeTone,
} from "@open-folio/ui";
import {
  CHANGE_STAGES,
  KIND_LABELS,
  STAGE_LABELS,
  URGENCY_LABELS,
  allTrails,
  isTrailInProgress,
  isTrailPendingMerge,
  prStateLabel,
  trailStatusLabel,
  type ChangeRecord,
  type EntityKind,
  type PullRequestInfo,
  type SpikeRecord,
  type TrailRecord,
  type Urgency,
} from "@/lib/model";
import {
  availableTypes,
  buildArchiveList,
  buildGroupedActiveTrails,
  buildKanbanBoard,
  readTrailsFilter,
  resolveLatestById,
  type ChangeTreeNode,
  type TopicGroup,
} from "@/lib/trails-view";
import { usePersonal } from "./personal-context";
import { useWorkspace } from "./context";
import { Empty } from "./document";
import { TrailCollaborators } from "./trail-collaborators";
import { useMediaQuery } from "./use-media";
import styles from "./trails.module.css";

function urgencyTone(u: Urgency): BadgeTone {
  if (u === "urgent") return "danger";
  if (u === "high") return "warning";
  return "neutral";
}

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

function PrPill({ pr }: { pr: PullRequestInfo }) {
  return (
    <a
      className={styles.prPill}
      data-state={pr.state}
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      title={pr.title || pr.url}
      onClick={(e) => e.stopPropagation()}
    >
      <GitPullRequest size={12} aria-hidden="true" />
      <span>{pr.number ? `#${pr.number}` : "PR"}</span>
      <span>{prStateLabel(pr.state)}</span>
      <ArrowUpRight size={11} aria-hidden="true" />
    </a>
  );
}

function StageDots({ change }: { change: ChangeRecord }) {
  const state = change.state;
  if (!state) return <Badge tone="danger">状态异常</Badge>;
  if (state.status === "archived") {
    return (
      <span className={styles.stageDots}>
        <span className={styles.dots} aria-hidden="true">
          {CHANGE_STAGES.map((st, idx) => (
            <i
              key={st}
              data-past={idx < 3 || undefined}
              data-current={idx === 3 || undefined}
            />
          ))}
        </span>
        <Badge tone="warning">待合入</Badge>
      </span>
    );
  }
  const currentIdx = CHANGE_STAGES.indexOf(state.stage);
  return (
    <span className={styles.stageDots}>
      <span className={styles.dots} aria-hidden="true">
        {CHANGE_STAGES.map((st, idx) => (
          <i
            key={st}
            data-past={idx < currentIdx || undefined}
            data-current={idx === currentIdx || undefined}
          />
        ))}
      </span>
      <span>{STAGE_LABELS[state.stage]}</span>
    </span>
  );
}

function trailHref(q: Record<string, string>, trailKey: string): string {
  const params = new URLSearchParams({ ...q, m: "trails", trail: trailKey });
  params.delete("tdoc");
  params.delete("doc");
  params.delete("da");
  params.delete("anchor");
  params.delete("raw");
  return `?${params}`;
}

function handleTrailClick(
  e: React.MouseEvent,
  trailKey: string,
  onOpenTrail: (key: string) => void,
) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
    return;
  }
  e.preventDefault();
  onOpenTrail(trailKey);
}

function ChangeRow({
  node,
  q,
  onOpenTrail,
}: {
  node: ChangeTreeNode;
  q: Record<string, string>;
  onOpenTrail: (key: string) => void;
}) {
  const { change, depth, children, attachedSpikes } = node;
  const state = change.state;
  const hasError = change.diagnostics.some((d) => d.severity === "error");

  return (
    <>
      <div
        className={styles.row}
        style={depth > 0 ? { paddingLeft: 16 + depth * 22 } : undefined}
      >
        <div className={styles.rowMain}>
          <div className={styles.rowTitleLine}>
            {depth > 0 && (
              <span className={styles.treeBranch} aria-hidden="true">
                <CornerDownRight size={13} />
              </span>
            )}
            <a
              className={styles.rowLink}
              href={trailHref(q, change.key)}
              onClick={(e) => handleTrailClick(e, change.key, onOpenTrail)}
            >
              {change.title}
            </a>
            <span className={styles.rowId}>{change.id}</span>
            {state?.urgency && state.urgency !== "normal" && (
              <Badge tone={urgencyTone(state.urgency)}>
                {URGENCY_LABELS[state.urgency]}
              </Badge>
            )}
            {(state?.types ?? []).map((t) => (
              <span key={t} className={styles.tag}>
                {t}
              </span>
            ))}
            {hasError && (
              <Badge tone="danger">
                <TriangleAlert size={11} /> 诊断
              </Badge>
            )}
          </div>
          {(attachedSpikes.length > 0 ||
            (state?.dependsOn && state.dependsOn.length > 0)) && (
            <div className={styles.rowSubLine}>
              {state?.dependsOn && state.dependsOn.length > 0 && (
                <span>依赖：{state.dependsOn.join("、")}</span>
              )}
              {attachedSpikes.map((spike) => (
                <a
                  key={spike.key}
                  className={styles.spikePill}
                  href={trailHref(q, spike.key)}
                  onClick={(e) => handleTrailClick(e, spike.key, onOpenTrail)}
                >
                  <FlaskConical size={11} aria-hidden="true" />
                  <span>{spike.title}</span>
                  {spike.assets.length > 0 && (
                    <span>
                      <Images size={11} aria-hidden="true" /> {spike.assets.length}
                    </span>
                  )}
                </a>
              ))}
            </div>
          )}
        </div>
        <div className={styles.rowRight}>
          {change.pr && <PrPill pr={change.pr} />}
          <StageDots change={change} />
          <TrailCollaborators trail={change} />
        </div>
      </div>
      {children.map((child) => (
        <ChangeRow
          key={child.change.key}
          node={child}
          q={q}
          onOpenTrail={onOpenTrail}
        />
      ))}
    </>
  );
}

function SpikeRow({
  spike,
  q,
  onOpenTrail,
}: {
  spike: SpikeRecord;
  q: Record<string, string>;
  onOpenTrail: (key: string) => void;
}) {
  return (
    <div className={styles.row}>
      <div className={styles.rowMain}>
        <div className={styles.rowTitleLine}>
          <FlaskConical size={14} aria-hidden="true" />
          <a
            className={styles.rowLink}
            href={trailHref(q, spike.key)}
            onClick={(e) => handleTrailClick(e, spike.key, onOpenTrail)}
          >
            {spike.title}
          </a>
          <span className={styles.rowId}>{spike.id}</span>
          <Badge tone={statusTone(spike)}>{trailStatusLabel(spike)}</Badge>
          {spike.assets.length > 0 && (
            <span className={styles.tag}>
              <Images size={11} aria-hidden="true" /> {spike.assets.length} 张截图
            </span>
          )}
        </div>
        {spike.state?.summary && (
          <div className={styles.rowSubLine}>{spike.state.summary}</div>
        )}
      </div>
      <div className={styles.rowRight}>
        {spike.state?.branch && (
          <span className={styles.rowId}>
            <GitBranch size={12} aria-hidden="true" /> {spike.state.branch}
          </span>
        )}
        <TrailCollaborators trail={spike} />
      </div>
    </div>
  );
}

function TopicGroupCard({
  group,
  q,
  onOpenTrail,
}: {
  group: TopicGroup;
  q: Record<string, string>;
  onOpenTrail: (key: string) => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const { topic, changeForest, directSpikes, archivedChanges, counts } = group;

  return (
    <section className={styles.topicCard} aria-label={`Topic ${topic.title}`}>
      <header className={styles.topicHeader}>
        <div className={styles.topicMain}>
          <div className={styles.topicTitleRow}>
            <a
              className={styles.topicLink}
              href={trailHref(q, topic.key)}
              onClick={(e) => handleTrailClick(e, topic.key, onOpenTrail)}
            >
              <Compass size={16} aria-hidden="true" />
              <span>{topic.title}</span>
            </a>
            <span className={styles.rowId}>{topic.id}</span>
            <Badge tone={statusTone(topic)}>{trailStatusLabel(topic)}</Badge>
          </div>
          {topic.state?.milestone && (
            <p className={styles.topicMilestone}>
              里程碑：{topic.state.milestone}
            </p>
          )}
          <div className={styles.topicMeta}>
            <span>
              {counts.activeChanges} 进行中
              {counts.pendingMergeChanges > 0
                ? ` · ${counts.pendingMergeChanges} 待合入`
                : ""}
              {counts.mergedChanges > 0 ? ` · ${counts.mergedChanges} 已合入` : ""}
              {counts.activeSpikes > 0
                ? ` · ${counts.activeSpikes} 个探索中 Spike`
                : ""}
            </span>
            {topic.state?.branch && <code>{topic.state.branch}</code>}
            {topic.prs.map((pr) => (
              <PrPill key={pr.url} pr={pr} />
            ))}
          </div>
        </div>
        <div className={styles.topicRight}>
          <TrailCollaborators trail={topic} />
        </div>
      </header>
      <div className={styles.topicBody}>
        {changeForest.map((node) => (
          <ChangeRow
            key={node.change.key}
            node={node}
            q={q}
            onOpenTrail={onOpenTrail}
          />
        ))}
        {directSpikes.map((spike) => (
          <SpikeRow
            key={spike.key}
            spike={spike}
            q={q}
            onOpenTrail={onOpenTrail}
          />
        ))}
        {changeForest.length === 0 && directSpikes.length === 0 && (
          <div className={styles.topicEmpty}>
            当前筛选下暂无进行中的 Change 或 Spike。
          </div>
        )}
      </div>
      {archivedChanges.length > 0 && (
        <>
          <button
            type="button"
            className={styles.topicArchiveToggle}
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>
              {showArchived ? "收起" : "查看"}该 Topic 下 {archivedChanges.length}{" "}
              个已结束 Change
            </span>
          </button>
          {showArchived && (
            <div>
              {archivedChanges.map((change) => (
                <div key={change.key} className={styles.row}>
                  <div className={styles.rowMain}>
                    <div className={styles.rowTitleLine}>
                      <a
                        className={styles.rowLink}
                        href={trailHref(q, change.key)}
                        onClick={(e) => handleTrailClick(e, change.key, onOpenTrail)}
                      >
                        {change.title}
                      </a>
                      <span className={styles.rowId}>{change.id}</span>
                      <Badge tone={statusTone(change)}>
                        {trailStatusLabel(change)}
                      </Badge>
                    </div>
                  </div>
                  <div className={styles.rowRight}>
                    {change.pr && <PrPill pr={change.pr} />}
                    {change.archiveDate && (
                      <span className={styles.rowId}>{change.archiveDate}</span>
                    )}
                    <TrailCollaborators trail={change} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function TrailsDirectory() {
  const { data, q, nav, openTrail, loading } = useWorkspace();
  const personal = usePersonal();
  const desktop = useMediaQuery("(min-width: 1024px)");

  const filter = useMemo(() => readTrailsFilter(q), [q]);
  const identity = personal.connection?.identity;

  const allItems = useMemo(() => (data ? allTrails(data) : []), [data]);
  const activeCount = useMemo(
    () => allItems.filter(isTrailInProgress).length,
    [allItems],
  );
  const archiveCount = allItems.length - activeCount;

  const typesList = useMemo(() => (data ? availableTypes(data) : []), [data]);
  const topicsList = useMemo(() => {
    if (!data) return [];
    const seenIds = [...new Set(data.topics.map((t) => t.id))];
    return seenIds
      .map((id) => resolveLatestById(data.topics, id))
      .filter((t): t is NonNullable<typeof t> => !!t);
  }, [data]);

  const grouped = useMemo(
    () => (data ? buildGroupedActiveTrails(data, filter, identity) : null),
    [data, filter, identity],
  );

  const board = useMemo(
    () => (data ? buildKanbanBoard(data, filter, identity) : null),
    [data, filter, identity],
  );

  const archiveList = useMemo(
    () => (data ? buildArchiveList(data, filter, identity) : []),
    [data, filter, identity],
  );

  const effectiveView =
    filter.tab === "active" && desktop ? filter.view : "grouped";

  const toggleType = (tag: string) => {
    const next = filter.types.includes(tag)
      ? filter.types.filter((t) => t !== tag)
      : [...filter.types, tag];
    nav({ types: next.length ? JSON.stringify(next) : null });
  };

  const clearFilters = () =>
    nav({
      mine: null,
      kind: null,
      topic: null,
      types: null,
      urgency: null,
      status: null,
    });

  const activeFilterCount =
    (filter.mine ? 1 : 0) +
    (filter.kind ? 1 : 0) +
    (filter.topic ? 1 : 0) +
    filter.types.length +
    (filter.urgency ? 1 : 0) +
    (filter.statusFilter ? 1 : 0);

  if (!data) {
    return (
      <div className={styles.page}>
        <Empty title={loading ? "正在读取 Trails…" : "选择仓库以查看 Trails"} />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.inner}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h1>Trails</h1>
            <small>
              {activeCount} 进行中 · {archiveCount} 历史归档
            </small>
          </div>
          {data.documentStorage.message && (
            <Badge tone="warning">
              <TriangleAlert size={12} /> {data.documentStorage.message}
            </Badge>
          )}
        </header>

        <div className={styles.controls}>
          <div className={styles.controlsLeft}>
            <Tabs
              value={filter.tab}
              onValueChange={(value) =>
                nav({
                  tab: value === "archive" ? "archive" : null,
                  status: null,
                })
              }
            >
              <TabsList>
                <TabsTrigger value="active">
                  进行中 ({activeCount})
                </TabsTrigger>
                <TabsTrigger value="archive">
                  历史归档 ({archiveCount})
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <div className={styles.controlsRight}>
            {filter.tab === "active" && desktop && (
              <SegmentedControl
                label="视图切换"
                value={filter.view}
                onValueChange={(value) =>
                  nav({ view: value === "board" ? "board" : null })
                }
                items={[
                  {
                    value: "grouped",
                    label: (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <LayoutList size={14} /> 关联视图
                      </span>
                    ),
                  },
                  {
                    value: "board",
                    label: (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Kanban size={14} /> 阶段看板
                      </span>
                    ),
                  },
                ]}
              />
            )}

            <Button
              size="sm"
              className={styles.mineButton}
              data-active={filter.mine ? "true" : undefined}
              onClick={() => nav({ mine: filter.mine ? null : "1" })}
            >
              <User size={14} />
              与我相关
            </Button>

            <Menu>
              <MenuTrigger asChild>
                <Button size="sm">
                  <Filter size={14} />
                  筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </Button>
              </MenuTrigger>
              <MenuContent align="end" aria-label="筛选与排序">
                <MenuLabel>对象类型</MenuLabel>
                <MenuRadioGroup
                  value={filter.kind ?? "all"}
                  onValueChange={(v) =>
                    nav({ kind: v === "all" ? null : (v as EntityKind) })
                  }
                >
                  <MenuRadioItem value="all">全部（Topic / Change / Spike）</MenuRadioItem>
                  <MenuRadioItem value="topic">仅 Topic</MenuRadioItem>
                  <MenuRadioItem value="change">仅 Change</MenuRadioItem>
                  <MenuRadioItem value="spike">仅 Spike</MenuRadioItem>
                </MenuRadioGroup>

                {filter.tab === "active" ? (
                  <>
                    <MenuSeparator />
                    <MenuLabel>交付状态</MenuLabel>
                    <MenuRadioGroup
                      value={filter.statusFilter ?? "all"}
                      onValueChange={(v) =>
                        nav({ status: v === "all" ? null : v })
                      }
                    >
                      <MenuRadioItem value="all">全部进行中</MenuRadioItem>
                      <MenuRadioItem value="pending-merge">仅待合入 PR</MenuRadioItem>
                    </MenuRadioGroup>
                  </>
                ) : (
                  <>
                    <MenuSeparator />
                    <MenuLabel>归档结果</MenuLabel>
                    <MenuRadioGroup
                      value={filter.statusFilter ?? "all"}
                      onValueChange={(v) =>
                        nav({ status: v === "all" ? null : v })
                      }
                    >
                      <MenuRadioItem value="all">全部结果</MenuRadioItem>
                      <MenuRadioItem value="completed">已合入 / 已归档 / 已定型</MenuRadioItem>
                      <MenuRadioItem value="cancelled">已取消 / 已废弃</MenuRadioItem>
                    </MenuRadioGroup>
                  </>
                )}

                {topicsList.length > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuLabel>所属 Topic</MenuLabel>
                    <MenuRadioGroup
                      value={filter.topic ?? "all"}
                      onValueChange={(v) =>
                        nav({ topic: v === "all" ? null : v })
                      }
                    >
                      <MenuRadioItem value="all">全部 Topic</MenuRadioItem>
                      {topicsList.map((t) => (
                        <MenuRadioItem key={t.key} value={t.id}>
                          {t.title}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </>
                )}

                {typesList.length > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuLabel>标签</MenuLabel>
                    {typesList.map((tag) => (
                      <MenuCheckboxItem
                        key={tag}
                        checked={filter.types.includes(tag)}
                        onCheckedChange={() => toggleType(tag)}
                      >
                        {tag}
                      </MenuCheckboxItem>
                    ))}
                  </>
                )}

                <MenuSeparator />
                <MenuLabel>紧急程度</MenuLabel>
                <MenuRadioGroup
                  value={filter.urgency ?? "all"}
                  onValueChange={(v) =>
                    nav({ urgency: v === "all" ? null : v })
                  }
                >
                  <MenuRadioItem value="all">全部</MenuRadioItem>
                  <MenuRadioItem value="urgent">紧急</MenuRadioItem>
                  <MenuRadioItem value="high">高</MenuRadioItem>
                  <MenuRadioItem value="normal">普通</MenuRadioItem>
                  <MenuRadioItem value="low">低</MenuRadioItem>
                </MenuRadioGroup>

                <MenuSeparator />
                <MenuLabel>排序</MenuLabel>
                <MenuRadioGroup
                  value={filter.sort}
                  onValueChange={(v) =>
                    nav({ sort: v === "urgency" ? "urgency" : null })
                  }
                >
                  <MenuRadioItem value="recent">最新优先</MenuRadioItem>
                  <MenuRadioItem value="urgency">紧急程度优先</MenuRadioItem>
                </MenuRadioGroup>
              </MenuContent>
            </Menu>
          </div>
        </div>

        {activeFilterCount > 0 && (
          <div className={styles.filterChips}>
            {filter.mine && (
              <span className={styles.chip}>
                与我相关
                <button
                  type="button"
                  aria-label="清除与我相关筛选"
                  onClick={() => nav({ mine: null })}
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {filter.kind && (
              <span className={styles.chip}>
                类型：{KIND_LABELS[filter.kind]}
                <button
                  type="button"
                  aria-label="清除类型筛选"
                  onClick={() => nav({ kind: null })}
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {filter.topic && (
              <span className={styles.chip}>
                Topic：{filter.topic}
                <button
                  type="button"
                  aria-label="清除 Topic 筛选"
                  onClick={() => nav({ topic: null })}
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {filter.statusFilter && (
              <span className={styles.chip}>
                状态：
                {filter.statusFilter === "pending-merge"
                  ? "待合入"
                  : filter.statusFilter === "completed"
                    ? "已完成"
                    : "已取消/废弃"}
                <button
                  type="button"
                  aria-label="清除状态筛选"
                  onClick={() => nav({ status: null })}
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {filter.urgency && (
              <span className={styles.chip}>
                紧急度：{URGENCY_LABELS[filter.urgency]}
                <button
                  type="button"
                  aria-label="清除紧急度筛选"
                  onClick={() => nav({ urgency: null })}
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {filter.types.map((t) => (
              <span key={t} className={styles.chip}>
                #{t}
                <button
                  type="button"
                  aria-label={`移除标签 ${t}`}
                  onClick={() => toggleType(t)}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            <Button size="sm" variant="ghost" onClick={clearFilters}>
              清除全部
            </Button>
          </div>
        )}

        {filter.tab === "active" && effectiveView === "board" && board ? (
          <>
            {(board.activeTopics.length > 0 ||
              board.unattachedSpikes.length > 0) && (
              <div className={styles.boardRibbon}>
                {board.activeTopics.length > 0 && (
                  <>
                    <span className={styles.ribbonLabel}>Topic 聚焦：</span>
                    {board.activeTopics.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        className={styles.ribbonChip}
                        data-active={filter.topic === t.id ? "true" : undefined}
                        onClick={() =>
                          nav({ topic: filter.topic === t.id ? null : t.id })
                        }
                      >
                        <Compass size={12} aria-hidden="true" />
                        <span>{t.title}</span>
                      </button>
                    ))}
                  </>
                )}
                {board.unattachedSpikes.length > 0 && (
                  <>
                    <span className={styles.ribbonLabel}>探索中 Spike：</span>
                    {board.unattachedSpikes.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        className={styles.spikePill}
                        onClick={() => openTrail(s.key)}
                      >
                        <FlaskConical size={12} aria-hidden="true" />
                        <span>{s.title}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            <div className={styles.board} aria-label="Change 四阶段看板">
              {board.columns.map((col) => (
                <section key={col.stage} className={styles.column}>
                  <div className={styles.columnHead}>
                    <strong>{STAGE_LABELS[col.stage]}</strong>
                    <span>{col.changes.length}</span>
                  </div>
                  {col.changes.length === 0 ? (
                    <div className={styles.columnEmpty}>暂无项</div>
                  ) : (
                    col.changes.map(({ change, topic, attachedSpikes }) => (
                      <article key={change.key} className={styles.card}>
                        {topic && (
                          <button
                            type="button"
                            className={styles.cardEyebrow}
                            onClick={() => openTrail(topic.key)}
                          >
                            <Compass size={11} aria-hidden="true" />
                            <span>{topic.title}</span>
                          </button>
                        )}
                        <a
                          className={styles.cardTitle}
                          href={trailHref(q, change.key)}
                          onClick={(e) => handleTrailClick(e, change.key, openTrail)}
                        >
                          {change.title}
                        </a>
                        <div className={styles.cardMeta}>
                          {isTrailPendingMerge(change) && (
                            <Badge tone="warning">待合入</Badge>
                          )}
                          {change.state?.urgency &&
                            change.state.urgency !== "normal" && (
                              <Badge tone={urgencyTone(change.state.urgency)}>
                                {URGENCY_LABELS[change.state.urgency]}
                              </Badge>
                            )}
                          {change.state?.parent && (
                            <span className={styles.tag}>
                              子项 · {change.state.parent}
                            </span>
                          )}
                          {(change.state?.types ?? []).map((t) => (
                            <span key={t} className={styles.tag}>
                              {t}
                            </span>
                          ))}
                          {attachedSpikes.map((s) => (
                            <button
                              key={s.key}
                              type="button"
                              className={styles.spikePill}
                              onClick={() => openTrail(s.key)}
                            >
                              <FlaskConical size={11} /> {s.title}
                            </button>
                          ))}
                        </div>
                        <div className={styles.cardFooter}>
                          {change.pr ? (
                            <PrPill pr={change.pr} />
                          ) : (
                            <span className={styles.rowId}>{change.id}</span>
                          )}
                          <TrailCollaborators trail={change} />
                        </div>
                      </article>
                    ))
                  )}
                </section>
              ))}
            </div>
          </>
        ) : filter.tab === "active" && grouped ? (
          grouped.topicGroups.length === 0 &&
          grouped.standaloneChanges.length === 0 &&
          grouped.standaloneSpikes.length === 0 ? (
            <Empty
              title={
                activeCount === 0
                  ? "当前没有进行中的工作项"
                  : "当前筛选条件下没有匹配结果"
              }
            >
              {activeFilterCount > 0 ? (
                <Button onClick={clearFilters}>清除筛选</Button>
              ) : (
                <p>通过 SpecTrail CLI 创建 Topic、Change 或 Spike 并发布文档仓后，会展示在这里。</p>
              )}
            </Empty>
          ) : (
            <div className={styles.sectionList}>
              {grouped.topicGroups.map((group) => (
                <TopicGroupCard
                  key={group.topic.key}
                  group={group}
                  q={q}
                  onOpenTrail={openTrail}
                />
              ))}

              {grouped.standaloneChanges.length > 0 && (
                <div>
                  {grouped.topicGroups.length > 0 && (
                    <div className={styles.sectionHeading}>
                      <span>独立 Change</span>
                      <span>{grouped.standaloneChanges.length}</span>
                    </div>
                  )}
                  <div className={styles.groupCard}>
                    {grouped.standaloneChanges.map((node) => (
                      <ChangeRow
                        key={node.change.key}
                        node={node}
                        q={q}
                        onOpenTrail={openTrail}
                      />
                    ))}
                  </div>
                </div>
              )}

              {grouped.standaloneSpikes.length > 0 && (
                <div>
                  <div className={styles.sectionHeading}>
                    <span>独立探索 Spike</span>
                    <span>{grouped.standaloneSpikes.length}</span>
                  </div>
                  <div className={styles.groupCard}>
                    {grouped.standaloneSpikes.map((spike) => (
                      <SpikeRow
                        key={spike.key}
                        spike={spike}
                        q={q}
                        onOpenTrail={openTrail}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )
        ) : archiveList.length === 0 ? (
          <Empty
            title={
              archiveCount === 0
                ? "还没有历史归档记录"
                : "当前筛选条件下没有匹配的历史归档"
            }
          >
            {activeFilterCount > 0 && (
              <Button onClick={clearFilters}>清除筛选</Button>
            )}
          </Empty>
        ) : (
          <div className={styles.groupCard}>
            {archiveList.map((trail) => (
              <div key={trail.key} className={styles.row}>
                <div className={styles.rowMain}>
                  <div className={styles.rowTitleLine}>
                    <Badge>{KIND_LABELS[trail.kind]}</Badge>
                    <a
                      className={styles.rowLink}
                      href={trailHref(q, trail.key)}
                      onClick={(e) => handleTrailClick(e, trail.key, openTrail)}
                    >
                      {trail.title}
                    </a>
                    <span className={styles.rowId}>{trail.id}</span>
                    <Badge tone={statusTone(trail)}>
                      {trailStatusLabel(trail)}
                    </Badge>
                    {trail.kind === "change" &&
                      (trail.state?.types ?? []).map((t) => (
                        <span key={t} className={styles.tag}>
                          {t}
                        </span>
                      ))}
                  </div>
                  <div className={styles.rowSubLine}>
                    {trail.kind === "change" && trail.state?.topic && (
                      <span>Topic：{trail.state.topic}</span>
                    )}
                    {trail.kind === "spike" && trail.state?.summary && (
                      <span>{trail.state.summary}</span>
                    )}
                    {trail.kind === "change" && trail.state?.cancelReason && (
                      <span>取消原因：{trail.state.cancelReason}</span>
                    )}
                    {trail.kind === "topic" && trail.state?.cancelReason && (
                      <span>取消原因：{trail.state.cancelReason}</span>
                    )}
                    {trail.kind === "topic" &&
                      !trail.state?.cancelReason &&
                      trail.state?.milestone && (
                        <span>里程碑：{trail.state.milestone}</span>
                      )}
                  </div>
                </div>
                <div className={styles.rowRight}>
                  {trail.kind === "change" && trail.pr && (
                    <PrPill pr={trail.pr} />
                  )}
                  {trail.archiveDate && (
                    <span className={styles.rowId}>{trail.archiveDate}</span>
                  )}
                  <TrailCollaborators trail={trail} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
