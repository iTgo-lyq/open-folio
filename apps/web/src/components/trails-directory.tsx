"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  Compass,
  CornerDownRight,
  Filter,
  FlaskConical,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Images,
  Kanban,
  Layers,
  LayoutList,
  Signal,
  SignalHigh,
  SignalLow,
  TriangleAlert,
  User,
  X,
} from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@open-folio/ui/components/ui/dropdown-menu";
import { Separator } from "@open-folio/ui/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@open-folio/ui/components/ui/tabs";
import { Toggle } from "@open-folio/ui/components/ui/toggle";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import { cn } from "@open-folio/ui/lib/utils";
import type { ComponentProps } from "react";
import {
  CHANGE_STAGES,
  KIND_LABELS,
  STAGE_LABELS,
  SUBSTAGE_LABELS,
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
  type TrailsSort,
} from "@/lib/trails-view";
import { usePersonal } from "./personal-context";
import { useWorkspace } from "./context";
import { Empty } from "./document";
import { PrDiffStats } from "./pr-diff-stats";
import { TrailCollaborators } from "./trail-collaborators";
import { useMediaQuery } from "./use-media";

type BadgeVariant = NonNullable<ComponentProps<typeof Badge>["variant"]>;

function urgencyVariant(u: Urgency): BadgeVariant {
  if (u === "urgent") return "destructive";
  if (u === "high") return "warning";
  return "secondary";
}

function statusVariant(trail: TrailRecord): BadgeVariant {
  if (trail.kind === "change") {
    const s = trail.state?.status;
    if (s === "merged") return "success";
    if (s === "archived") return "warning";
    if (s === "cancelled") return "destructive";
    if (s === "active") return "accent";
    return "destructive";
  }
  if (trail.kind === "topic") {
    const s = trail.state?.status;
    if (s === "archived") return "success";
    if (s === "cancelled") return "destructive";
    if (s === "active") return "accent";
    return "destructive";
  }
  const s = trail.state?.status;
  if (s === "settled") return "success";
  if (s === "dropped") return "secondary";
  if (s === "active") return "warning";
  return "destructive";
}

function PrPill({
  pr,
  compact = false,
}: {
  pr: PullRequestInfo;
  compact?: boolean;
}) {
  const compactMerge = compact && pr.state === "merged";
  const title = pr.title || pr.url;
  const number = pr.number ? `#${pr.number}` : "PR";
  const variant: BadgeVariant =
    pr.state === "merged"
      ? "success"
      : pr.state === "open"
        ? "accent"
        : pr.state === "closed"
          ? "destructive"
          : "secondary";

  return (
    <span
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-1.5",
        compact &&
          "@3xl:col-span-4 @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-0 @3xl:pl-3",
      )}
    >
      <Badge
        variant={variant}
        className={cn(
          "font-mono leading-none",
          compact && "@3xl:justify-self-end",
        )}
        render={
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={compactMerge ? `已合入 · ${title}` : title}
            aria-label={compactMerge ? `${number} 已合入` : undefined}
            onClick={(e) => e.stopPropagation()}
          />
        }
      >
        {compactMerge ? (
          <GitMerge aria-hidden="true" />
        ) : (
          <GitPullRequest aria-hidden="true" />
        )}
        <span className="[text-box:trim-both_cap_alphabetic]">{number}</span>
        {!compactMerge && (
          <>
            <span className="[text-box:trim-both_cap_alphabetic]">
              {prStateLabel(pr.state)}
            </span>
            <ArrowUpRight aria-hidden="true" />
          </>
        )}
      </Badge>
      <PrDiffStats pr={pr} variant={compact ? "archive" : "compact"} />
    </span>
  );
}

function StageDots({ change }: { change: ChangeRecord }) {
  const state = change.state;
  if (!state) return <Badge variant="destructive">状态异常</Badge>;
  if (state.status === "archived") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-foreground-secondary">
        <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
          {CHANGE_STAGES.map((st, idx) => (
            <i
              key={st}
              className={cn(
                "block size-1.5 rounded-full",
                idx === 3
                  ? "scale-[1.18] bg-primary"
                  : idx < 3
                    ? "bg-primary opacity-45"
                    : "bg-input",
              )}
            />
          ))}
        </span>
        <Badge variant="warning">待合入</Badge>
      </span>
    );
  }
  const currentIdx = CHANGE_STAGES.indexOf(state.stage);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-foreground-secondary">
      <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
        {CHANGE_STAGES.map((st, idx) => (
          <i
            key={st}
            className={cn(
              "block size-1.5 rounded-full",
              idx === currentIdx
                ? "scale-[1.18] bg-primary"
                : idx < currentIdx
                  ? "bg-primary opacity-45"
                  : "bg-input",
            )}
          />
        ))}
      </span>
      <span>{STAGE_LABELS[state.stage]}</span>
      {state.status === "active" && state.substage && (
        <Badge variant="accent">
          <Bot aria-hidden="true" />
          {SUBSTAGE_LABELS[state.substage]}
        </Badge>
      )}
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
        style={depth > 0 ? { paddingLeft: 10 + depth * 22 } : undefined}
        className="-mx-2.5 flex flex-wrap items-center gap-3 rounded-[10px] border-b-[0.5px] border-border px-2.5 py-2.5 transition-colors duration-120 last:border-b-0 hover:bg-accent"
      >
        <div className="flex min-w-[min(100%,15rem)] flex-1 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {depth > 0 && (
              <span
                className="mr-0.5 inline-flex items-center text-foreground-subtle"
                aria-hidden="true"
              >
                <CornerDownRight size={13} />
              </span>
            )}
            <a
              href={trailHref(q, change.key)}
              onClick={(e) => handleTrailClick(e, change.key, onOpenTrail)}
              className="text-[13.5px] leading-snug font-medium text-foreground no-underline hover:text-primary-text"
            >
              {change.title}
            </a>
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {change.id}
            </span>
            {state?.urgency && state.urgency !== "normal" && (
              <Badge variant={urgencyVariant(state.urgency)}>
                {URGENCY_LABELS[state.urgency]}
              </Badge>
            )}
            {(state?.types ?? []).map((t) => (
              <Badge key={t} variant="secondary">
                {t}
              </Badge>
            ))}
            {hasError && (
              <Badge variant="destructive">
                <TriangleAlert aria-hidden="true" />
                诊断
              </Badge>
            )}
          </div>
          {(attachedSpikes.length > 0 ||
            (state?.dependsOn && state.dependsOn.length > 0)) && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {state?.dependsOn && state.dependsOn.length > 0 && (
                <span>依赖：{state.dependsOn.join("、")}</span>
              )}
              {attachedSpikes.map((spike) => (
                <Badge
                  key={spike.key}
                  variant="warning"
                  render={
                    <a
                      href={trailHref(q, spike.key)}
                      onClick={(e) =>
                        handleTrailClick(e, spike.key, onOpenTrail)
                      }
                    />
                  }
                >
                  <FlaskConical aria-hidden="true" />
                  <span>{spike.title}</span>
                  {spike.assets.length > 0 && (
                    <span className="inline-flex items-center gap-0.5">
                      <Images className="size-3" aria-hidden="true" />{" "}
                      {spike.assets.length}
                    </span>
                  )}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          {change.pr && <PrPill pr={change.pr} />}
          {change.submodulePrs && Object.keys(change.submodulePrs).length > 0 && (
            <Badge variant="secondary">+{Object.keys(change.submodulePrs).length} 子仓</Badge>
          )}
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
    <div className="-mx-2.5 flex flex-wrap items-center gap-3 rounded-[10px] border-b-[0.5px] border-border px-2.5 py-2.5 transition-colors duration-120 last:border-b-0 hover:bg-accent">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <FlaskConical
            size={14}
            className="shrink-0 text-warning"
            aria-hidden="true"
          />
          <a
            href={trailHref(q, spike.key)}
            onClick={(e) => handleTrailClick(e, spike.key, onOpenTrail)}
            className="text-[13.5px] leading-snug font-medium text-foreground no-underline hover:text-primary-text"
          >
            {spike.title}
          </a>
          <span className="font-mono text-[11.5px] text-muted-foreground">
            {spike.id}
          </span>
          <Badge variant={statusVariant(spike)}>
            {trailStatusLabel(spike)}
          </Badge>
          {spike.assets.length > 0 && (
            <Badge variant="secondary">
              <Images aria-hidden="true" />
              {spike.assets.length} 张截图
            </Badge>
          )}
        </div>
        {spike.state?.summary && (
          <div className="text-xs text-muted-foreground">
            {spike.state.summary}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {spike.state?.branch && (
          <span className="inline-flex items-center gap-1 font-mono text-[11.5px] text-muted-foreground">
            <GitBranch size={12} aria-hidden="true" />
            {spike.state.branch}
          </span>
        )}
        <TrailCollaborators trail={spike} />
      </div>
    </div>
  );
}

function TopicGroupSection({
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
    <section
      aria-label={`Topic ${topic.title}`}
      className="flex flex-col gap-1"
    >
      <header className="flex items-start justify-between gap-3 border-b-[0.5px] border-border pb-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={trailHref(q, topic.key)}
              onClick={(e) => handleTrailClick(e, topic.key, onOpenTrail)}
              className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-foreground no-underline hover:text-primary-text"
            >
              <Compass
                size={16}
                className="shrink-0 text-primary"
                aria-hidden="true"
              />
              <span>{topic.title}</span>
            </a>
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {topic.id}
            </span>
            <Badge variant={statusVariant(topic)}>
              {trailStatusLabel(topic)}
            </Badge>
          </div>
          {topic.state?.milestone && (
            <p className="m-0 text-[12.5px] leading-snug text-foreground-secondary">
              里程碑：{topic.state.milestone}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {counts.activeChanges} 进行中
              {counts.pendingMergeChanges > 0
                ? ` · ${counts.pendingMergeChanges} 待合入`
                : ""}
              {counts.mergedChanges > 0
                ? ` · ${counts.mergedChanges} 已合入`
                : ""}
              {counts.activeSpikes > 0
                ? ` · ${counts.activeSpikes} 个探索中 Spike`
                : ""}
            </span>
            {topic.state?.branch && (
              <code className="rounded-sm bg-muted px-1.5 py-0.5 text-[11.5px] text-foreground-secondary">
                {topic.state.branch}
              </code>
            )}
            {topic.prs.map((pr) => (
              <PrPill key={pr.url} pr={pr} />
            ))}
            {topic.submodulePrs && Object.keys(topic.submodulePrs).length > 0 && (
              <Badge variant="secondary">+{Object.keys(topic.submodulePrs).length} 子仓</Badge>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <TrailCollaborators trail={topic} />
        </div>
      </header>

      <div className="flex flex-col">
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
          <div className="py-3 text-[12.5px] text-muted-foreground">
            当前筛选下暂无进行中的 Change 或 Spike。
          </div>
        )}
      </div>

      {archivedChanges.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
            className="-mx-2 inline-flex items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {showArchived ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
            <span>
              {showArchived ? "收起" : "查看"}该 Topic 下{" "}
              {archivedChanges.length} 个已结束 Change
            </span>
          </button>
          {showArchived && (
            <div className="mt-1 flex flex-col">
              {archivedChanges.map((change) => (
                <div
                  key={change.key}
                  className="-mx-2.5 flex flex-wrap items-center gap-3 rounded-[10px] border-b-[0.5px] border-border px-2.5 py-2 transition-colors duration-120 last:border-b-0 hover:bg-accent"
                >
                  <div className="flex min-w-[min(100%,15rem)] flex-1 flex-wrap items-center gap-1.5">
                    <a
                      href={trailHref(q, change.key)}
                      onClick={(e) =>
                        handleTrailClick(e, change.key, onOpenTrail)
                      }
                      className="text-[13.5px] leading-snug font-medium text-foreground no-underline hover:text-primary-text"
                    >
                      {change.title}
                    </a>
                    <span className="font-mono text-[11.5px] text-muted-foreground">
                      {change.id}
                    </span>
                    <Badge variant={statusVariant(change)}>
                      {trailStatusLabel(change)}
                    </Badge>
                  </div>
                  <div className="flex max-w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                    {change.pr && <PrPill pr={change.pr} />}
                    {change.submodulePrs && Object.keys(change.submodulePrs).length > 0 && (
                      <Badge variant="secondary">+{Object.keys(change.submodulePrs).length} 子仓</Badge>
                    )}
                    {change.archiveDate && (
                      <span className="font-mono text-[11.5px] text-muted-foreground">
                        {change.archiveDate}
                      </span>
                    )}
                    <TrailCollaborators trail={change} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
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

  const view = useMemo(() => {
    if (!data) return null;
    if (filter.tab === "archive") {
      return { archiveList: buildArchiveList(data, filter, identity) };
    }
    if (desktop && filter.view === "board") {
      return { board: buildKanbanBoard(data, filter, identity) };
    }
    return { grouped: buildGroupedActiveTrails(data, filter, identity) };
  }, [data, filter, identity, desktop]);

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

  if (!data || !view) {
    return (
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain pt-[var(--bar-h)] text-foreground">
        <Empty
          title={loading ? "正在读取 Trails…" : "选择仓库以查看 Trails"}
        />
      </div>
    );
  }

  const { grouped, board, archiveList } = view;
  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain pt-[var(--bar-h)] text-foreground">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 px-10 pt-4.5 pb-24 min-[1600px]:max-w-[1480px] max-[760px]:px-5 max-[760px]:pt-4 max-[760px]:pb-[calc(96px+env(safe-area-inset-bottom))] max-[360px]:px-4">
        <h1 className="type-page-title mt-2 mb-0 text-foreground">Trails</h1>

        {data.documentStorage.message && (
          <Alert variant="warning">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{data.documentStorage.message}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b-[0.5px] border-border pb-3">
          <div className="flex flex-wrap items-center gap-2">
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

          <div className="flex flex-wrap items-center gap-2">
            {filter.tab === "active" && desktop && (
              <ToggleGroup
                variant="segmented"
                aria-label="视图切换"
                value={[filter.view]}
                onValueChange={(next) => {
                  const v = next[0];
                  if (v === "grouped" || v === "board") {
                    nav({ view: v === "board" ? "board" : null });
                  }
                }}
              >
                <ToggleGroupItem value="grouped">
                  <LayoutList aria-hidden="true" />
                  关联视图
                </ToggleGroupItem>
                <ToggleGroupItem value="board">
                  <Kanban aria-hidden="true" />
                  阶段看板
                </ToggleGroupItem>
              </ToggleGroup>
            )}

            <Toggle
              variant="outline"
              pressed={filter.mine}
              onPressedChange={(pressed) => nav({ mine: pressed ? "1" : null })}
            >
              <User aria-hidden="true" />
              与我相关
            </Toggle>

            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" />}>
                <Filter data-icon="inline-start" aria-hidden="true" />
                筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                aria-label="筛选与排序"
                className="max-h-[min(520px,var(--available-height,calc(100dvh-24px)))]"
              >
                <DropdownMenuGroup>
                  <DropdownMenuLabel>对象类型</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={filter.kind ?? "all"}
                    onValueChange={(v) =>
                      nav({ kind: v === "all" ? null : (v as EntityKind) })
                    }
                  >
                    <DropdownMenuRadioItem value="all">
                      全部（Topic / Change / Spike）
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="topic">
                      仅 Topic
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="change">
                      仅 Change
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="spike">
                      仅 Spike
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>

                <DropdownMenuSeparator />
                {filter.tab === "active" ? (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>交付状态</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={filter.statusFilter ?? "all"}
                      onValueChange={(v) =>
                        nav({ status: v === "all" ? null : v })
                      }
                    >
                      <DropdownMenuRadioItem value="all">
                        全部进行中
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="pending-merge">
                        仅待合入 PR
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                ) : (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>归档结果</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={filter.statusFilter ?? "all"}
                      onValueChange={(v) =>
                        nav({ status: v === "all" ? null : v })
                      }
                    >
                      <DropdownMenuRadioItem value="all">
                        全部结果
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="completed">
                        已合入 / 已归档 / 已定型
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="cancelled">
                        已取消 / 已废弃
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                )}

                {topicsList.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>所属 Topic</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={filter.topic ?? "all"}
                        onValueChange={(v) =>
                          nav({ topic: v === "all" ? null : v })
                        }
                      >
                        <DropdownMenuRadioItem value="all">
                          全部 Topic
                        </DropdownMenuRadioItem>
                        {topicsList.map((t) => (
                          <DropdownMenuRadioItem key={t.key} value={t.id}>
                            {t.title}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                  </>
                )}

                {typesList.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>标签</DropdownMenuLabel>
                      {typesList.map((tag) => (
                        <DropdownMenuCheckboxItem
                          key={tag}
                          closeOnClick={false}
                          checked={filter.types.includes(tag)}
                          onCheckedChange={() => toggleType(tag)}
                        >
                          {tag}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuGroup>
                  </>
                )}

                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>紧急程度</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={filter.urgency ?? "all"}
                    onValueChange={(v) =>
                      nav({ urgency: v === "all" ? null : v })
                    }
                  >
                    <DropdownMenuRadioItem value="all">
                      全部
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="urgent">
                      紧急
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="high">
                      高
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="normal">
                      普通
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="low">
                      低
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>

                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>排序</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={filter.sort}
                    onValueChange={(v) =>
                      nav({ sort: v === "urgency" ? "urgency" : null })
                    }
                  >
                    <DropdownMenuRadioItem value="recent">
                      最新优先
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="urgency">
                      紧急程度优先
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {activeFilterCount > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {filter.mine && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                与我相关
                <button
                  type="button"
                  aria-label="清除与我相关筛选"
                  onClick={() => nav({ mine: null })}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {filter.kind && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                类型：{KIND_LABELS[filter.kind]}
                <button
                  type="button"
                  aria-label="清除类型筛选"
                  onClick={() => nav({ kind: null })}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {filter.topic && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                Topic：{filter.topic}
                <button
                  type="button"
                  aria-label="清除 Topic 筛选"
                  onClick={() => nav({ topic: null })}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {filter.statusFilter && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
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
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {filter.urgency && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                紧急度：{URGENCY_LABELS[filter.urgency]}
                <button
                  type="button"
                  aria-label="清除紧急度筛选"
                  onClick={() => nav({ urgency: null })}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {filter.types.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary"
              >
                #{t}
                <button
                  type="button"
                  aria-label={`移除标签 ${t}`}
                  onClick={() => toggleType(t)}
                  className="inline-flex items-center text-muted-foreground hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            ))}
            <Button size="xs" variant="ghost" onClick={clearFilters}>
              清除全部
            </Button>
          </div>
        )}

        {board ? (
          <>
            {(board.activeTopics.length > 0 ||
              board.unattachedSpikes.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-subtle px-3 py-2.5">
                {board.activeTopics.length > 0 && (
                  <>
                    <span className="text-xs font-medium text-muted-foreground">
                      Topic 聚焦：
                    </span>
                    {board.activeTopics.map((t) => {
                      const active = filter.topic === t.id;
                      return (
                        <button
                          key={t.key}
                          type="button"
                          data-active={active ? "true" : undefined}
                          onClick={() =>
                            nav({ topic: active ? null : t.id })
                          }
                          className={cn(
                            "inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs transition-colors duration-120",
                            active
                              ? "bg-primary-soft font-medium text-primary-text"
                              : "bg-card text-foreground-secondary shadow-xs hover:text-foreground",
                          )}
                        >
                          <Compass size={12} aria-hidden="true" />
                          <span>{t.title}</span>
                        </button>
                      );
                    })}
                  </>
                )}
                {board.unattachedSpikes.length > 0 && (
                  <>
                    <span className="text-xs font-medium text-muted-foreground">
                      探索中 Spike：
                    </span>
                    {board.unattachedSpikes.map((s) => (
                      <Badge
                        key={s.key}
                        variant="warning"
                        render={
                          <button
                            type="button"
                            onClick={() => openTrail(s.key)}
                          />
                        }
                      >
                        <FlaskConical aria-hidden="true" />
                        <span>{s.title}</span>
                      </Badge>
                    ))}
                  </>
                )}
              </div>
            )}

            <div
              className="grid grid-cols-4 items-start gap-3"
              aria-label="Change 四阶段看板"
            >
              {board.columns.map((col) => (
                <section
                  key={col.stage}
                  className="flex min-h-[220px] flex-col gap-2 rounded-xl bg-surface-subtle p-2.5"
                >
                  <div className="flex items-center justify-between px-1 pt-0.5 pb-1">
                    <strong className="text-[12.5px] font-semibold text-foreground-secondary">
                      {STAGE_LABELS[col.stage]}
                    </strong>
                    <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                      {col.changes.length}
                    </span>
                  </div>
                  {col.changes.length === 0 ? (
                    <div className="px-2 py-4.5 text-center text-xs text-foreground-subtle">
                      暂无项
                    </div>
                  ) : (
                    col.changes.map(({ change, topic, attachedSpikes }) => (
                      <article
                        key={change.key}
                        className="flex flex-col gap-2 rounded-lg bg-card p-3 shadow-xs transition-shadow duration-120 hover:shadow-pop"
                      >
                        {topic && (
                          <button
                            type="button"
                            onClick={() => openTrail(topic.key)}
                            className="inline-flex w-fit items-center gap-1 text-[11px] text-primary-text hover:underline"
                          >
                            <Compass size={11} aria-hidden="true" />
                            <span>{topic.title}</span>
                          </button>
                        )}
                        <a
                          href={trailHref(q, change.key)}
                          onClick={(e) =>
                            handleTrailClick(e, change.key, openTrail)
                          }
                          className="text-[13px] leading-snug font-medium text-foreground no-underline hover:text-primary-text"
                        >
                          {change.title}
                        </a>
                        <div className="flex flex-wrap items-center gap-1">
                          {change.state?.status === "active" &&
                            change.state.substage && (
                              <Badge variant="accent">
                                <Bot aria-hidden="true" />
                                {SUBSTAGE_LABELS[change.state.substage]}
                              </Badge>
                            )}
                          {isTrailPendingMerge(change) && (
                            <Badge variant="warning">待合入</Badge>
                          )}
                          {change.state?.urgency &&
                            change.state.urgency !== "normal" && (
                              <Badge
                                variant={urgencyVariant(change.state.urgency)}
                              >
                                {URGENCY_LABELS[change.state.urgency]}
                              </Badge>
                            )}
                          {change.state?.parent && (
                            <Badge variant="secondary">
                              子项 · {change.state.parent}
                            </Badge>
                          )}
                          {(change.state?.types ?? []).map((t) => (
                            <Badge key={t} variant="secondary">
                              {t}
                            </Badge>
                          ))}
                          {attachedSpikes.map((s) => (
                            <Badge
                              key={s.key}
                              variant="warning"
                              render={
                                <button
                                  type="button"
                                  onClick={() => openTrail(s.key)}
                                />
                              }
                            >
                              <FlaskConical aria-hidden="true" />
                              {s.title}
                            </Badge>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t-[0.5px] border-border pt-2">
                          <div
                            className={
                              change.pr
                                ? "flex min-w-0 flex-wrap items-center gap-1.5"
                                : "flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
                            }
                          >
                            {change.pr ? (
                              <PrPill pr={change.pr} />
                            ) : (
                              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                                {change.id}
                              </span>
                            )}
                            {change.submodulePrs && Object.keys(change.submodulePrs).length > 0 && (
                              <Badge variant="secondary">+{Object.keys(change.submodulePrs).length} 子仓</Badge>
                            )}
                          </div>
                          <TrailCollaborators trail={change} />
                        </div>
                      </article>
                    ))
                  )}
                </section>
              ))}
            </div>
          </>
        ) : grouped ? (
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
                <Button variant="outline" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : (
                <p>
                  通过 SpecTrail CLI 创建 Topic、Change 或 Spike
                  并发布文档仓后，会展示在这里。
                </p>
              )}
            </Empty>
          ) : (
            <div className="flex flex-col gap-8">
              {grouped.topicGroups.map((group) => (
                <TopicGroupSection
                  key={group.topic.key}
                  group={group}
                  q={q}
                  onOpenTrail={openTrail}
                />
              ))}

              {grouped.standaloneChanges.length > 0 && (
                <section className="flex flex-col gap-1">
                  {grouped.topicGroups.length > 0 && (
                    <h2 className="m-0 border-b-[0.5px] border-border pb-2 text-[13px] font-semibold text-foreground">
                      独立 Change
                      <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
                        {grouped.standaloneChanges.length}
                      </span>
                    </h2>
                  )}
                  <div className="flex flex-col">
                    {grouped.standaloneChanges.map((node) => (
                      <ChangeRow
                        key={node.change.key}
                        node={node}
                        q={q}
                        onOpenTrail={openTrail}
                      />
                    ))}
                  </div>
                </section>
              )}

              {grouped.standaloneSpikes.length > 0 && (
                <section className="flex flex-col gap-1">
                  <h2 className="m-0 border-b-[0.5px] border-border pb-2 text-[13px] font-semibold text-foreground">
                    独立探索 Spike
                    <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">
                      {grouped.standaloneSpikes.length}
                    </span>
                  </h2>
                  <div className="flex flex-col">
                    {grouped.standaloneSpikes.map((spike) => (
                      <SpikeRow
                        key={spike.key}
                        spike={spike}
                        q={q}
                        onOpenTrail={openTrail}
                      />
                    ))}
                  </div>
                </section>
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
              <Button variant="outline" onClick={clearFilters}>
                清除筛选
              </Button>
            )}
          </Empty>
        ) : (
          <ArchiveList items={archiveList} sort={filter.sort} />
        )}
      </div>
    </div>
  );
}

function beijingToday() {
  // Archive directory dates are calendar days in UTC+8.
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function ArchiveDate({
  date,
  today,
  inline,
}: {
  date?: string;
  today: string;
  inline: boolean;
}) {
  if (!date) return <>日期未知</>;
  const [year, month, day] = date.split("-");
  const sameYear = year === today.slice(0, 4);
  const short = sameYear ? date.slice(5) : date;
  const heading = `${sameYear ? "" : year + " 年 "}${Number(month)} 月 ${Number(day)} 日`;
  return (
    <time dateTime={date} title={date}>
      {inline ? short : date === today ? `今天 · ${heading}` : heading}
    </time>
  );
}

function ArchivePriority({ urgency }: { urgency?: Urgency }) {
  if (!urgency || urgency === "normal") return null;
  const Icon =
    urgency === "urgent" ? Signal : urgency === "high" ? SignalHigh : SignalLow;
  const label = `优先级：${URGENCY_LABELS[urgency]}`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "relative col-start-2 row-start-1 mt-1.5 ml-1.5 inline-flex h-5 items-center",
        urgency === "urgent" && "text-destructive",
        urgency === "high" && "text-warning",
        urgency === "low" && "text-foreground-secondary",
      )}
    >
      {urgency !== "urgent" && (
        <Signal
          size={16}
          strokeWidth={3}
          className="absolute text-muted-foreground opacity-30"
          aria-hidden="true"
        />
      )}
      <Icon size={16} strokeWidth={3} className="relative" aria-hidden="true" />
    </span>
  );
}

function archiveSummary(trail: TrailRecord) {
  if (trail.kind === "spike") return trail.state?.summary;
  if (trail.state?.cancelReason) return `取消原因：${trail.state.cancelReason}`;
  if (trail.kind === "topic" && trail.state?.milestone) {
    return `里程碑：${trail.state.milestone}`;
  }
}

function ArchiveSummary({ trail }: { trail: TrailRecord }) {
  const summary = archiveSummary(trail);
  const topic = trail.kind === "change" && trail.state?.topic;
  if (!topic && !summary) return null;
  return (
    <div className="col-start-3 -col-end-1 row-start-2 flex min-w-0 flex-col gap-1 pb-1.5 pl-2 text-xs wrap-anywhere text-muted-foreground">
      {topic && <span>Topic：{topic}</span>}
      {summary && <span className="line-clamp-2">{summary}</span>}
    </div>
  );
}

function ArchiveRow({
  trail,
  date,
}: {
  trail: TrailRecord;
  date?: React.ReactNode;
}) {
  const { q, openTrail } = useWorkspace();
  const change = trail.kind === "change" ? trail : undefined;
  const merged =
    change?.state?.status === "merged" && change.pr?.state === "merged";
  const submodules =
    trail.kind !== "spike" && trail.submodulePrs
      ? Object.keys(trail.submodulePrs).length
      : 0;
  const hasMetadata = Boolean(change?.pr || date || submodules);

  return (
    <article className="col-span-full -mx-2.5 grid grid-cols-subgrid items-start rounded-[10px] px-2.5 py-2 transition-colors duration-120 hover:bg-accent">
      <Badge
        variant="secondary"
        className="col-start-1 row-start-1 mt-1.5 w-full"
      >
        {trail.kind === "spike" && (
          <FlaskConical data-icon="inline-start" aria-hidden="true" />
        )}
        {trail.kind === "topic" && (
          <Layers data-icon="inline-start" aria-hidden="true" />
        )}
        {KIND_LABELS[trail.kind]}
      </Badge>
      <ArchivePriority urgency={change?.state?.urgency} />
      <div
        className={cn(
          "col-start-3 row-start-1 flex min-w-0 items-start gap-1.5 py-1.5 pl-2",
          hasMetadata && "-col-end-1 @3xl:col-end-4",
        )}
      >
        <div className="max-w-full shrink-0 text-[13.5px] leading-5 wrap-anywhere [@media(max-width:760px)]:text-pretty">
          <a
            href={trailHref(q, trail.key)}
            onClick={(e) => handleTrailClick(e, trail.key, openTrail)}
            className="font-medium text-foreground no-underline hover:text-primary-text"
          >
            {trail.title}
          </a>
          {!merged && (
            <Badge variant={statusVariant(trail)} className="ml-1.5 align-top">
              {trailStatusLabel(trail)}
            </Badge>
          )}
          {change?.state?.types?.map((type) => (
            <Badge
              key={type}
              variant="secondary"
              className="ml-1.5 max-w-[calc(100%-0.375rem)] align-top"
            >
              <span className="truncate" title={type}>
                {type}
              </span>
            </Badge>
          ))}
        </div>
        <span className="@container/id hidden min-w-0 flex-1 min-[761px]:block">
          <span
            className="hidden truncate font-mono text-[11.5px] leading-5 text-muted-foreground @[40px]/id:block"
            title={trail.id}
          >
            {trail.id}
          </span>
        </span>
      </div>
      <ArchiveSummary trail={trail} />
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-0",
          hasMetadata
            ? "col-span-full row-start-3 @3xl:col-start-4 @3xl:-col-end-1 @3xl:row-start-1"
            : "col-start-4 -col-end-1 row-start-1",
        )}
      >
        {change?.pr && <PrPill pr={change.pr} compact />}
        {submodules > 0 && (
          <Badge variant="secondary" className="@3xl:col-start-5 @3xl:ml-2">
            +{submodules} 子仓
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-2 @3xl:col-span-2 @3xl:col-start-6 @3xl:ml-0 @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-0">
          {date && (
            <span className="text-right font-mono text-[11.5px] text-muted-foreground @3xl:pl-3">
              {date}
            </span>
          )}
          <div className="flex min-h-8 items-center @3xl:col-start-2 @3xl:justify-end @3xl:pl-2">
            <TrailCollaborators trail={trail} variant="avatars" />
          </div>
        </div>
      </div>
    </article>
  );
}

function ArchiveList({
  items,
  sort,
}: {
  items: TrailRecord[];
  sort: TrailsSort;
}) {
  const [today, setToday] = useState(beijingToday);
  useEffect(() => {
    const nextDay = Date.parse(`${today}T00:00:00+08:00`) + 86_400_000;
    const timer = window.setTimeout(
      () => setToday(beijingToday()),
      nextDay - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [today]);

  const inline = sort === "urgency";
  return (
    <div className="@container">
      {/* Kind, signal and title, then PR, files, additions, deletions, submodules, date and collaborators. */}
      <div className="grid grid-cols-[max-content_max-content_minmax(0,1fr)_max-content] @3xl:grid-cols-[max-content_max-content_minmax(0,1fr)_repeat(7,max-content)]">
        {items.map((trail, index) => {
          const newDay =
            index === 0 || trail.archiveDate !== items[index - 1].archiveDate;
          const date = (
            <ArchiveDate
              date={trail.archiveDate}
              today={today}
              inline={inline}
            />
          );
          return (
            <Fragment key={trail.key}>
              {!inline && newDay && (
                <h2 className="col-span-full mt-5 mb-1 flex items-center gap-3 text-xs font-semibold text-foreground-secondary first:mt-0">
                  <span className="shrink-0">{date}</span>
                  <Separator className="min-w-0 flex-1" />
                </h2>
              )}
              <ArchiveRow trail={trail} date={inline ? date : undefined} />
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
