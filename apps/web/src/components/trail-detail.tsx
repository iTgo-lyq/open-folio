"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ChevronLeft,
  Circle,
  Compass,
  ExternalLink,
  File,
  FileCode2,
  FileText,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  Images,
  Info,
  Layers,
  Link2,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import type { ComponentProps } from "react";
import {
  CHANGE_STAGES,
  KIND_LABELS,
  STAGE_LABELS,
  SUBSTAGE_LABELS,
  URGENCY_LABELS,
  prStateLabel,
  trailStatusLabel,
  type ChangeRecord,
  type DocumentRef,
  type PullRequestInfo,
  type SpikeRecord,
  type TopicRecord,
  type TrailRecord,
} from "@/lib/model";
import {
  orderTrailDocuments,
  resolveTrailDocRules,
  trailDocLabel,
} from "@/lib/trail-doc-rules";
import { findTrail, resolveLatestById } from "@/lib/trails-view";
import { useDocument, useWorkspace } from "./context";
import { DocumentImage, Empty } from "./document";
import { FloatingOpenLink } from "./floating-open-link";
import { OverflowTooltip } from "./overflow-tooltip";
import { useOptionalPersonal } from "./personal-context";
import { Reader } from "./reader";
import { ReadingDocument } from "./reading-document";
import { ShareManager } from "./share-manager";
import { ToolbarSlot } from "./toolbar-slot";
import { PrDiffStats } from "./pr-diff-stats";
import { TrailCollaborators } from "./trail-collaborators";
import { TrailDocRulesDialog } from "./trail-doc-rules-dialog";

type BadgeVariant = NonNullable<ComponentProps<typeof Badge>["variant"]>;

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

function prVariant(state: PullRequestInfo["state"]): BadgeVariant {
  if (state === "merged") return "success";
  if (state === "open") return "accent";
  if (state === "closed") return "destructive";
  return "secondary";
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
    <div className="flex flex-col gap-2.5 rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <GitPullRequest
            size={16}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          {label && <Badge variant="secondary">{label}</Badge>}
          <Badge variant={prVariant(pr.state)}>{prStateLabel(pr.state)}</Badge>
          <strong className="text-sm font-semibold text-foreground">
            {pr.number ? `#${pr.number} ` : ""}
            {pr.title || pr.url}
          </strong>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pr.embedUrl && onOpenEmbed && (
            <Button size="sm" onClick={onOpenEmbed}>
              内嵌查看 Diff
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={
              <a href={pr.url} target="_blank" rel="noopener noreferrer" />
            }
          >
            查看 PR
            <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={
              <a href={pr.diffUrl} target="_blank" rel="noopener noreferrer" />
            }
          >
            Files Diff
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
        {pr.baseBranch && pr.headBranch && (
          <span>
            <code className="rounded-sm bg-muted px-1.5 py-0.5 text-foreground-secondary">
              {pr.headBranch}
            </code>{" "}
            →{" "}
            <code className="rounded-sm bg-muted px-1.5 py-0.5 text-foreground-secondary">
              {pr.baseBranch}
            </code>
          </span>
        )}
        <PrDiffStats pr={pr} variant="detailed" />
        {pr.mergedAt && (
          <span>
            合入于{" "}
            {new Date(pr.mergedAt).toLocaleString("zh-CN", { hour12: false })}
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

function DocKindIcon({ kind }: { kind: DocumentRef["kind"] }) {
  if (kind === "html") return <Globe size={15} aria-hidden="true" />;
  if (kind === "json") return <FileCode2 size={15} aria-hidden="true" />;
  if (kind === "image") return <ImageIcon size={15} aria-hidden="true" />;
  if (kind === "unsupported") return <File size={15} aria-hidden="true" />;
  return <FileText size={15} aria-hidden="true" />;
}

function PaneDocButton({
  relPath,
  label,
  isMapped,
  kind,
  active,
  className,
  onSelect,
}: {
  relPath: string;
  label: string;
  isMapped: boolean;
  kind: DocumentRef["kind"];
  active: boolean;
  className: string;
  onSelect: () => void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const button = (
    <button
      type="button"
      data-nav-item=""
      className={className}
      aria-current={active ? "page" : undefined}
      onClick={onSelect}
    >
      <DocKindIcon kind={kind} />
      <span ref={textRef} className="min-w-0 flex-1 truncate">
        {label}
      </span>
    </button>
  );

  if (isMapped) {
    return (
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipContent side="right">
          {label} · {relPath}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <OverflowTooltip
      label={relPath}
      textRef={textRef}
      render={button}
    />
  );
}

export function TrailDetail({ trailRef }: { trailRef: string }) {
  const personal = useOptionalPersonal();
  const {
    data,
    q,
    nav,
    openTrail,
    readUrl,
    trailFileUrl,
    refreshVersion,
    sharing,
  } = useWorkspace();
  const [rulesDialogScope, setRulesDialogScope] = useState<string | null>(null);
  const trail = useMemo(() => findTrail(data, trailRef), [data, trailRef]);

  useEffect(() => {
    if (sharing || !trail || trail.key === trailRef) return;
    nav({ trail: trail.key }, true);
  }, [sharing, trail, trailRef, nav]);

  const { rules: activeDocRules, isCustom: hasCustomDocRules } = useMemo(
    () =>
      resolveTrailDocRules(
        sharing
          ? undefined
          : personal?.session?.workspace?.preferences.trailDocRules,
        data?.projectId,
      ),
    [
      sharing,
      personal?.session?.workspace?.preferences.trailDocRules,
      data?.projectId,
    ],
  );

  const orderedDocuments = useMemo(
    () => (trail ? orderTrailDocuments(trail.documents, activeDocRules) : []),
    [trail, activeDocRules],
  );

  const currentRulesScope =
    !sharing && personal?.connection && data?.projectId
      ? `${personal.connection.id}:${data.projectId}`
      : null;
  if (rulesDialogScope !== null && rulesDialogScope !== currentRulesScope) {
    setRulesDialogScope(null);
  }
  const canConfigureDocRules = currentRulesScope !== null;
  const rulesDialogOpen =
    currentRulesScope !== null && rulesDialogScope === currentRulesScope;

  const activeDocKey = q.tdoc ?? "__overview__";
  const selectedDocEntry = trail?.documents.find(
    (d) => d.relPath === activeDocKey,
  );
  const selectedDocId =
    activeDocKey === "__state__"
      ? trail?.stateDocumentId
      : selectedDocEntry?.documentId;

  const isTextSelected =
    activeDocKey === "__state__" ||
    selectedDocEntry?.kind === "markdown" ||
    selectedDocEntry?.kind === "json";

  const { value, error, loading } = useDocument(
    isTextSelected ? selectedDocId : undefined,
  );

  const embeddablePrs = useMemo(() => {
    if (!trail) return [];
    const list: PullRequestInfo[] = [];
    if (trail.kind === "change") {
      if (safeEmbedUrl(trail.pr?.embedUrl)) list.push(trail.pr!);
      for (const [, sub] of Object.entries(trail.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (safeEmbedUrl(sub.pr.embedUrl)) list.push(sub.pr);
      }
    }
    if (trail.kind === "topic") {
      for (const pr of trail.prs) {
        if (safeEmbedUrl(pr.embedUrl)) list.push(pr);
      }
      for (const [, subList] of Object.entries(trail.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        for (const pr of subList) {
          if (safeEmbedUrl(pr.embedUrl)) list.push(pr);
        }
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
    nav({
      trail: null,
      tdoc: null,
      anchor: null,
      raw: null,
      doc: null,
      da: null,
    });

  if (!data) {
    return (
      <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
        <Empty title="正在读取 Trail 详情…" />
      </div>
    );
  }

  if (!trail) {
    return (
      <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
        <Empty title="未找到对应的 Trail">
          <p>该条目可能已被删除或目录名已变更：{trailRef}</p>
          <Button variant="outline" onClick={backToList}>
            返回 Trails 列表
          </Button>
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

  const paneButtonClass = (active: boolean) =>
    cn(
      "flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-[7px] text-left text-[13px] transition-colors duration-100 hover:bg-accent hover:text-foreground",
      active
        ? "bg-fill-selected font-medium text-foreground [&>svg]:text-primary"
        : "text-foreground-secondary [&>svg]:text-muted-foreground",
    );

  const pane = (
    <nav aria-label="Trail 材料目录">
      <ul className="m-0 flex list-none flex-col gap-0.5 px-1 pt-1.5 pb-4">
        <li>
          <button
            type="button"
            data-nav-item=""
            className={paneButtonClass(activeDocKey === "__overview__")}
            aria-current={activeDocKey === "__overview__" ? "page" : undefined}
            onClick={() => nav({ tdoc: null, anchor: null, raw: null })}
          >
            <Info size={15} aria-hidden="true" />
            <span className="truncate">概览</span>
          </button>
        </li>
        {embeddablePrs.map((pr, idx) => (
          <li key={pr.url}>
            <button
              type="button"
              data-nav-item=""
              className={paneButtonClass(activeDocKey === `__pr_embed__:${idx}`)}
              aria-current={
                activeDocKey === `__pr_embed__:${idx}` ? "page" : undefined
              }
              onClick={() =>
                nav({ tdoc: `__pr_embed__:${idx}`, anchor: null, raw: null })
              }
            >
              <GitPullRequest size={15} aria-hidden="true" />
              <span className="truncate">
                {embeddablePrs.length > 1
                  ? `PR 变更 ${pr.number ? `#${pr.number}` : `#${idx + 1}`}`
                  : "PR 变更"}
              </span>
            </button>
          </li>
        ))}
        {orderedDocuments.length > 0 && (
          <li className="flex items-center justify-between gap-1 px-2.5 pt-3 pb-1 text-xs font-medium text-muted-foreground">
            <span>文档</span>
            {canConfigureDocRules && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-pane-action=""
                      aria-label="配置文档排序与名称"
                      onClick={() => setRulesDialogScope(currentRulesScope)}
                    />
                  }
                >
                  <SlidersHorizontal aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent side="right">配置文档排序与名称</TooltipContent>
              </Tooltip>
            )}
          </li>
        )}
        {orderedDocuments.map((doc) => {
          const { label, isMapped } = trailDocLabel(doc.relPath, activeDocRules);
          return (
            <li key={doc.relPath}>
              <PaneDocButton
                relPath={doc.relPath}
                label={label}
                isMapped={isMapped}
                kind={doc.kind}
                active={activeDocKey === doc.relPath}
                className={paneButtonClass(activeDocKey === doc.relPath)}
                onSelect={() =>
                  nav({ tdoc: doc.relPath, anchor: null, raw: null })
                }
              />
            </li>
          );
        })}
        {trail.assets.length > 0 && (
          <>
            <li className="px-2.5 pt-3 pb-1 text-xs font-medium text-muted-foreground">
              资源
            </li>
            <li>
              <button
                type="button"
                data-nav-item=""
                className={paneButtonClass(activeDocKey === "__assets__")}
                aria-current={
                  activeDocKey === "__assets__" ? "page" : undefined
                }
                onClick={() =>
                  nav({ tdoc: "__assets__", anchor: null, raw: null })
                }
              >
                <Images size={15} aria-hidden="true" />
                <span className="truncate">
                  截图与资源 ({trail.assets.length})
                </span>
              </button>
            </li>
          </>
        )}
        {trail.stateDocumentId && (
          <>
            <li className="px-2.5 pt-3 pb-1 text-xs font-medium text-muted-foreground">
              元数据
            </li>
            <li>
              <button
                type="button"
                data-nav-item=""
                className={paneButtonClass(activeDocKey === "__state__")}
                aria-current={activeDocKey === "__state__" ? "page" : undefined}
                onClick={() =>
                  nav({ tdoc: "__state__", anchor: null, raw: null })
                }
              >
                <FileCode2 size={15} aria-hidden="true" />
                <span className="truncate">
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
            : selectedDocEntry
              ? trailDocLabel(selectedDocEntry.relPath, activeDocRules).label
              : activeDocKey;

  const selectedStaticUrl =
    selectedDocEntry &&
    (selectedDocEntry.kind === "html" || selectedDocEntry.kind === "image")
      ? trailFileUrl(trail.relDir, selectedDocEntry.relPath)
      : "";

  const isHtmlDoc = selectedDocEntry?.kind === "html";
  const isReadableHtmlDoc = Boolean(
    isHtmlDoc && selectedDocEntry?.readable && selectedStaticUrl,
  );
  const isImageDoc = selectedDocEntry?.kind === "image";
  const isUnsupportedDoc = selectedDocEntry?.kind === "unsupported";
  const readerLayout = isReadableHtmlDoc
    ? "bleed"
    : isImageDoc || !!activeEmbedPr
      ? "canvas"
      : activeDocKey === "__assets__"
        ? "wide"
        : "prose";

  return (
    <>
      <ToolbarSlot side="left">
        {!sharing && (
          <Button
            variant="ghost"
            size="sm"
            onClick={backToList}
            aria-label="返回 Trails 列表"
          >
            <ChevronLeft data-icon="inline-start" aria-hidden="true" />
            <span>Trails</span>
          </Button>
        )}
        <span
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5",
            sharing && "max-[760px]:hidden",
          )}
        >
          <KindIcon
            size={15}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span
            className="max-w-[340px] truncate font-medium text-foreground max-[760px]:max-w-[160px]"
            title={trail.title}
          >
            {trail.title}
          </span>
        </span>
      </ToolbarSlot>
      {!sharing && (
        <ToolbarSlot side="right">
          <ShareManager trail={trail} />
        </ToolbarSlot>
      )}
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
          isHtmlDoc ||
          isImageDoc ||
          isUnsupportedDoc ||
          !!value
        }
        layout={readerLayout}
        readingControls={
          !isHtmlDoc &&
          !isImageDoc &&
          !isUnsupportedDoc &&
          activeDocKey !== "__assets__" &&
          !activeEmbedPr
        }
      >
        {activeDocKey === "__overview__" ? (
          <TrailOverview
            trail={trail}
            onOpenTrail={openTrail}
            onOpenEmbed={openEmbedAt}
            onOpenAssets={() =>
              nav({ tdoc: "__assets__", anchor: null, raw: null })
            }
          />
        ) : activeDocKey === "__assets__" ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2 border-b-[0.5px] border-border pb-4">
              <h1 className="type-doc-h1 m-0 text-foreground">
                截图与资源 ({trail.assets.length})
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                <span>
                  来自{" "}
                  <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">
                    {trail.relDir}
                  </code>
                </span>
              </div>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5">
              {trail.assets.map((asset) => (
                <figure
                  key={asset.documentId}
                  className="m-0 flex flex-col overflow-hidden rounded-xl bg-surface-subtle shadow-[inset_0_0_0_0.5px_var(--border)]"
                >
                  <div className="grid aspect-4/3 place-items-center overflow-hidden bg-window p-2 [&_img]:max-h-full [&_img]:object-contain">
                    <DocumentImage
                      src={readUrl(
                        `assets/${asset.documentId}?snapshot=${data.id}`,
                      )}
                      alt={asset.relPath}
                      loading="lazy"
                    />
                  </div>
                  <figcaption
                    className="truncate border-t-[0.5px] border-border px-2.5 py-2 font-mono text-[11.5px] text-foreground-secondary"
                    title={asset.relPath}
                  >
                    {asset.relPath}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        ) : activeEmbedPr && safeEmbedUrl(activeEmbedPr.embedUrl) ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <strong className="text-sm font-semibold text-foreground">
                PR #{activeEmbedPr.number ?? ""} {activeEmbedPr.title ?? ""}
              </strong>
              <Button
                size="sm"
                variant="outline"
                nativeButton={false}
                render={
                  <a
                    href={activeEmbedPr.diffUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                在新标签页打开
                <ExternalLink data-icon="inline-end" aria-hidden="true" />
              </Button>
            </div>
            <iframe
              className="h-[calc(100dvh-190px)] min-h-[480px] w-full rounded-xl border border-border bg-background"
              src={safeEmbedUrl(activeEmbedPr.embedUrl)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              title={`PR ${activeEmbedPr.number ?? ""} Diff`}
              referrerPolicy="no-referrer"
            />
          </div>
        ) : isHtmlDoc && selectedDocEntry ? (
          !selectedDocEntry.readable || !selectedStaticUrl ? (
            <Empty title="该 HTML 文档暂不可预览">
              <p>
                {docObj?.diagnostics[0]?.message ??
                  "文档体积超出代理上限或快照上下文不可用。"}
              </p>
            </Empty>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <iframe
                key={`${trail.key}:${selectedDocEntry.relPath}:${refreshVersion}`}
                src={selectedStaticUrl}
                title={selectedDocEntry.relPath}
                sandbox={
                  sharing ? "allow-scripts allow-forms allow-popups" : undefined
                }
                referrerPolicy="no-referrer"
                className="block h-full w-full flex-1 border-0 bg-background"
              />
              <FloatingOpenLink
                href={selectedStaticUrl}
                avoidMobileNav={!sharing}
              />
            </div>
          )
        ) : isImageDoc && selectedDocEntry ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <code className="truncate font-mono text-xs text-foreground-secondary">
                {trail.relDir}/{selectedDocEntry.relPath}
              </code>
              {selectedStaticUrl && (
                <Button
                  size="sm"
                  variant="outline"
                  nativeButton={false}
                  render={
                    <a
                      href={selectedStaticUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  在新标签页打开
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                </Button>
              )}
            </div>
            <div className="flex justify-center rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
              <DocumentImage
                src={
                  selectedStaticUrl ||
                  readUrl(`assets/${selectedDocEntry.documentId}?snapshot=${data.id}`)
                }
                alt={selectedDocEntry.relPath}
                className="max-w-full"
              />
            </div>
          </div>
        ) : isUnsupportedDoc && selectedDocEntry ? (
          <Empty title="此文件格式暂不支持在线预览">
            <p>
              文件{" "}
              <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">
                {selectedDocEntry.relPath}
              </code>
              {docObj ? `（${docObj.bytes.toLocaleString()} B）` : ""}
              暂不支持在 OpenFolio 工作台内直接渲染。
            </p>
          </Empty>
        ) : (
          <ReadingDocument value={value} error={error} loading={loading} />
        )}
      </Reader>
      {rulesDialogOpen && currentRulesScope && (
        <TrailDocRulesDialog
          key={currentRulesScope}
          repoKey={data.projectId}
          repoName={data.projectName}
          rules={activeDocRules}
          isCustom={hasCustomDocRules}
          onClose={() => setRulesDialogScope(null)}
        />
      )}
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
  const { data, readUrl, openPrototype, sharing } = useWorkspace();
  if (!data) return null;
  const linkedPrototypes = data.prototypes?.trailPrototypes[trail.key] ?? [];

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2.5 border-b-[0.5px] border-border pb-4.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">{KIND_LABELS[trail.kind]}</Badge>
          <Badge variant={statusVariant(trail)}>
            {trailStatusLabel(trail)}
          </Badge>
          {trail.kind === "change" &&
            trail.state?.status === "active" &&
            trail.state.substage && (
              <Badge variant="accent">
                <Bot aria-hidden="true" />
                {SUBSTAGE_LABELS[trail.state.substage]}
              </Badge>
            )}
          {trail.kind === "change" &&
            trail.state?.urgency &&
            trail.state.urgency !== "normal" && (
              <Badge
                variant={
                  trail.state.urgency === "urgent"
                    ? "destructive"
                    : trail.state.urgency === "high"
                      ? "warning"
                      : "secondary"
                }
              >
                {URGENCY_LABELS[trail.state.urgency]}
              </Badge>
            )}
          {trail.kind === "change" &&
            (trail.state?.types ?? []).map((t) => (
              <Badge key={t} variant="secondary">
                {t}
              </Badge>
            ))}
        </div>
        <h1 className="type-doc-h1 m-0 text-foreground">{trail.title}</h1>
        <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-muted-foreground">
          <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">
            {trail.id}
          </code>
          {trail.kind === "change" && trail.state?.branch && (
            <span className="inline-flex items-center gap-1">
              <GitBranch size={13} aria-hidden="true" />
              <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">
                {trail.state.branch}
              </code>
            </span>
          )}
          {trail.kind === "topic" && trail.state?.branch && (
            <span className="inline-flex items-center gap-1">
              <GitBranch size={13} aria-hidden="true" />
              <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">
                {trail.state.branch}
              </code>
            </span>
          )}
          {trail.kind === "spike" && trail.state?.branch && (
            <span className="inline-flex items-center gap-1">
              <GitBranch size={13} aria-hidden="true" />
              <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary">
                {trail.state.branch}
              </code>
            </span>
          )}
          {trail.state?.multica && (
            <a
              href={trail.state.multica.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-foreground-secondary transition-colors hover:bg-muted/80 hover:text-foreground"
              title={`在 Multica 查看 ${trail.state.multica.identifier}`}
            >
              <span>Multica {trail.state.multica.identifier}</span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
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
        <Alert variant="warning" role="status">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>来源诊断（{trail.diagnostics.length}）</AlertTitle>
          <AlertDescription className="flex flex-col gap-0.5">
            {trail.diagnostics.map((d, idx) => (
              <span key={idx}>• {d.message}</span>
            ))}
          </AlertDescription>
        </Alert>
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

      {linkedPrototypes.length > 0 && (
        <section className="flex flex-col gap-2 border-t-[0.5px] border-border pt-4">
          <h2 className="type-section m-0 flex items-center gap-2 text-foreground">
            <Layers
              size={16}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            关联原型（{linkedPrototypes.length}）
          </h2>
          <div className="flex flex-col">
            {linkedPrototypes.map((proto) =>
              sharing ? (
                <div
                  key={proto.id}
                  className="flex items-center justify-between gap-2.5 py-2 text-[13.5px] text-foreground"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {proto.type === "html" ? (
                      <Globe
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : (
                      <ImageIcon
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate font-medium text-foreground">
                      {proto.title}
                    </span>
                  </span>
                  <Badge variant="secondary">
                    {proto.type === "html" ? "HTML" : "图片"}
                  </Badge>
                </div>
              ) : (
                <RelationRowButton
                  key={proto.id}
                  onClick={() => openPrototype(proto.id)}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {proto.type === "html" ? (
                      <Globe
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : (
                      <ImageIcon
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate font-medium text-foreground">
                      {proto.title}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Badge variant="secondary">
                      {proto.type === "html" ? "HTML" : "图片"}
                    </Badge>
                    <ArrowUpRight
                      size={14}
                      className="text-muted-foreground"
                      aria-hidden="true"
                    />
                  </span>
                </RelationRowButton>
              ),
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function RelationRowButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mx-2.5 flex w-[calc(100%+1.25rem)] items-center justify-between gap-2.5 rounded-[9px] border-0 bg-transparent px-2.5 py-2 text-left text-[13.5px] text-foreground transition-colors duration-120 hover:bg-accent"
    >
      {children}
    </button>
  );
}

function ReadOnlyRelationRow({
  label,
  statusLabel,
}: {
  label: string;
  statusLabel: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2.5 py-2 text-[13.5px] text-foreground">
      <span className="truncate">{label}</span>
      <Badge variant="secondary">{statusLabel}</Badge>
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
  const { data, sharing, sharedRelations } = useWorkspace();
  const state = change.state;
  if (!data || !state) return null;

  const stageIdx =
    state.status === "archived" ? 3 : CHANGE_STAGES.indexOf(state.stage);

  const topicRecord = !sharing && state.topic
    ? resolveLatestById(data.topics, state.topic)
    : undefined;
  const parentRecord = !sharing && state.parent
    ? resolveLatestById(data.changes, state.parent)
    : undefined;
  const childRecords = !sharing
    ? (state.children ?? []).map((cid) => resolveLatestById(data.changes, cid))
    : [];
  const depRecords = !sharing
    ? (state.dependsOn ?? []).map((did) => ({
        id: did,
        record: resolveLatestById(data.changes, did),
      }))
    : [];
  const spikeRecords = !sharing
    ? (state.spikes ?? [])
        .map((sid) => resolveLatestById(data.spikes, sid))
        .filter((s): s is SpikeRecord => !!s)
    : [];

  const sharedTopic = sharing ? sharedRelations?.topic : undefined;
  const sharedParent = sharing ? sharedRelations?.parent : undefined;
  const sharedChildren = sharing ? (sharedRelations?.children ?? []) : [];
  const sharedDeps = sharing ? (sharedRelations?.dependsOn ?? []) : [];
  const sharedSpikes = sharing ? (sharedRelations?.spikes ?? []) : [];

  return (
    <>
      {(state.status === "active" || state.status === "archived") && (
        <div className="@container">
          <div
            aria-label="Change 阶段进度"
            className="grid grid-cols-2 gap-2 @[560px]:grid-cols-4"
          >
            {CHANGE_STAGES.map((stage, i) => {
              const past = i < stageIdx;
              const current = i === stageIdx;
              const activeSubstage =
                current && state.status === "active"
                  ? state.substage
                  : undefined;
              return (
                <div
                  key={stage}
                  data-past={past || undefined}
                  data-current={current || undefined}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg px-3 py-2.5 text-[12.5px]",
                    current
                      ? "bg-primary-soft font-semibold text-primary-text shadow-[inset_0_0_0_0.5px_var(--primary-line)]"
                      : past
                        ? "bg-surface-subtle text-foreground-secondary shadow-[inset_0_0_0_0.5px_var(--border)]"
                        : "bg-surface-subtle/60 text-muted-foreground shadow-[inset_0_0_0_0.5px_var(--border)]",
                  )}
                >
                  <span className="inline-flex items-center gap-2">
                    {past ? (
                      <CheckCircle2 size={15} aria-hidden="true" />
                    ) : (
                      <Circle size={15} aria-hidden="true" />
                    )}
                    <span>{STAGE_LABELS[stage]}</span>
                  </span>
                  {activeSubstage && (
                    <Badge variant="accent">
                      <Bot aria-hidden="true" />
                      {SUBSTAGE_LABELS[activeSubstage]}
                    </Badge>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {state.status === "cancelled" && state.cancelReason && (
        <section className="flex flex-col gap-1.5 rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
          <h2 className="type-card-title m-0 text-foreground">取消原因</h2>
          <p className="m-0 leading-relaxed text-foreground-secondary">
            {state.cancelReason}
          </p>
        </section>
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

      {change.submodulePrs && Object.keys(change.submodulePrs).length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h2 className="type-card-title m-0 text-foreground">
            子模块 PR ({Object.keys(change.submodulePrs).length})
          </h2>
          {Object.entries(change.submodulePrs)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([subPath, sub]) => (
              <div key={subPath} className="flex flex-col gap-1.5">
                <PullRequestCard
                  pr={sub.pr}
                  label={subPath}
                  onOpenEmbed={
                    safeEmbedUrl(sub.pr.embedUrl)
                      ? () => onOpenEmbed(sub.pr.url)
                      : undefined
                  }
                />
                {sub.previousPrs.length > 0 && (
                  <ul className="m-0 flex list-none flex-col pl-4">
                    {sub.previousPrs.map((prev) => (
                      <li key={prev.url}>
                        <a
                          href={prev.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="-mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-foreground-secondary no-underline transition-colors hover:bg-accent hover:text-foreground"
                        >
                          <span className="truncate">
                            历史：{prev.number ? `#${prev.number} ` : ""}
                            {prev.title || prev.url}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-2">
                            <PrDiffStats pr={prev} />
                            <Badge variant={prVariant(prev.state)}>
                              {prStateLabel(prev.state)}
                            </Badge>
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
        </section>
      )}

      {change.previousPrs.length > 0 && (
        <section className="flex flex-col gap-2 border-t-[0.5px] border-border pt-5">
          <h2 className="type-card-title m-0 text-foreground">
            历史 PR ({change.previousPrs.length})
          </h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {change.previousPrs.map((pr) => (
              <li key={pr.url}>
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="-mx-2.5 flex items-center justify-between gap-2.5 rounded-[9px] px-2.5 py-2 text-[13.5px] text-foreground no-underline transition-colors hover:bg-accent"
                >
                  <span className="truncate">
                    {pr.number ? `#${pr.number} ` : ""}
                    {pr.title || pr.url}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-2">
                    <PrDiffStats pr={pr} />
                    <Badge variant={prVariant(pr.state)}>
                      {prStateLabel(pr.state)}
                    </Badge>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(topicRecord ||
        parentRecord ||
        childRecords.some(Boolean) ||
        depRecords.length > 0 ||
        spikeRecords.length > 0 ||
        sharedTopic ||
        sharedParent ||
        sharedChildren.length > 0 ||
        sharedDeps.length > 0 ||
        sharedSpikes.length > 0) && (
        <div className="flex flex-col gap-6 border-t-[0.5px] border-border pt-5">
          {(topicRecord || parentRecord || sharedTopic || sharedParent) && (
            <section className="flex flex-col gap-1.5">
              <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
                <Link2
                  size={15}
                  className="text-muted-foreground"
                  aria-hidden="true"
                />
                归属与层级
              </h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {topicRecord && (
                  <li>
                    <RelationRowButton
                      onClick={() => onOpenTrail(topicRecord.key)}
                    >
                      <span className="truncate">
                        Topic：{topicRecord.title}
                      </span>
                      <Badge variant={statusVariant(topicRecord)}>
                        {trailStatusLabel(topicRecord)}
                      </Badge>
                    </RelationRowButton>
                  </li>
                )}
                {sharedTopic && (
                  <li>
                    <ReadOnlyRelationRow
                      label={`Topic：${sharedTopic.title}`}
                      statusLabel={sharedTopic.statusLabel}
                    />
                  </li>
                )}
                {parentRecord && (
                  <li>
                    <RelationRowButton
                      onClick={() => onOpenTrail(parentRecord.key)}
                    >
                      <span className="truncate">
                        父 Change：{parentRecord.title}
                      </span>
                      <Badge variant={statusVariant(parentRecord)}>
                        {trailStatusLabel(parentRecord)}
                      </Badge>
                    </RelationRowButton>
                  </li>
                )}
                {sharedParent && (
                  <li>
                    <ReadOnlyRelationRow
                      label={`父 Change：${sharedParent.title}`}
                      statusLabel={sharedParent.statusLabel}
                    />
                  </li>
                )}
              </ul>
            </section>
          )}

          {(childRecords.some(Boolean) || sharedChildren.length > 0) && (
            <section className="flex flex-col gap-1.5">
              <h2 className="type-card-title m-0 text-foreground">
                子 Change (
                {sharing
                  ? sharedChildren.length
                  : childRecords.filter(Boolean).length}
                )
              </h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {childRecords
                  .filter((c): c is ChangeRecord => !!c)
                  .map((child) => (
                    <li key={child.key}>
                      <RelationRowButton onClick={() => onOpenTrail(child.key)}>
                        <span className="truncate">{child.title}</span>
                        <Badge variant={statusVariant(child)}>
                          {trailStatusLabel(child)}
                        </Badge>
                      </RelationRowButton>
                    </li>
                  ))}
                {sharedChildren.map((child) => (
                  <li key={child.key}>
                    <ReadOnlyRelationRow
                      label={child.title}
                      statusLabel={child.statusLabel}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(depRecords.length > 0 || sharedDeps.length > 0) && (
            <section className="flex flex-col gap-1.5">
              <h2 className="type-card-title m-0 text-foreground">
                前置依赖 ({sharing ? sharedDeps.length : depRecords.length})
              </h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {depRecords.map(({ id, record }) => (
                  <li key={id}>
                    {record ? (
                      <RelationRowButton
                        onClick={() => onOpenTrail(record.key)}
                      >
                        <span className="truncate">{record.title}</span>
                        <Badge variant={statusVariant(record)}>
                          {trailStatusLabel(record)}
                        </Badge>
                      </RelationRowButton>
                    ) : (
                      <span className="flex items-center justify-between gap-2.5 py-2 text-[13.5px] text-foreground-secondary">
                        <span>{id}</span>
                        <Badge variant="warning">未找到</Badge>
                      </span>
                    )}
                  </li>
                ))}
                {sharedDeps.map((dep) => (
                  <li key={dep.key}>
                    <ReadOnlyRelationRow
                      label={dep.title}
                      statusLabel={dep.statusLabel}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(spikeRecords.length > 0 || sharedSpikes.length > 0) && (
            <section className="flex flex-col gap-1.5">
              <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
                <FlaskConical
                  size={15}
                  className="text-warning"
                  aria-hidden="true"
                />
                关联 Spike ({sharing ? sharedSpikes.length : spikeRecords.length})
              </h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {spikeRecords.map((spike) => (
                  <li key={spike.key}>
                    <RelationRowButton onClick={() => onOpenTrail(spike.key)}>
                      <span className="truncate">
                        {spike.title}
                        {spike.assets.length > 0 && (
                          <small className="ml-1 text-xs text-muted-foreground">
                            · {spike.assets.length} 张截图
                          </small>
                        )}
                      </span>
                      <Badge variant={statusVariant(spike)}>
                        {trailStatusLabel(spike)}
                      </Badge>
                    </RelationRowButton>
                  </li>
                ))}
                {sharedSpikes.map((spike) => (
                  <li key={spike.key}>
                    <ReadOnlyRelationRow
                      label={spike.title}
                      statusLabel={spike.statusLabel}
                    />
                  </li>
                ))}
              </ul>
            </section>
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
  const { data, sharing, sharedRelations } = useWorkspace();
  const state = topic.state;
  if (!data || !state) return null;

  const topicChanges = sharing
    ? []
    : data.changes.filter((c) => c.state?.topic === topic.id);
  const topicSpikes = sharing
    ? []
    : data.spikes.filter((s) => s.state?.topic === topic.id);
  const sharedTopicChanges = sharing ? (sharedRelations?.topicChanges ?? []) : [];
  const sharedTopicSpikes = sharing ? (sharedRelations?.topicSpikes ?? []) : [];
  const changeCount = sharing ? sharedTopicChanges.length : topicChanges.length;
  const spikeCount = sharing ? sharedTopicSpikes.length : topicSpikes.length;

  return (
    <>
      <section className="flex flex-col gap-1.5 rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
        <h2 className="type-card-title m-0 text-foreground">归档里程碑</h2>
        <p className="m-0 leading-relaxed text-foreground-secondary">
          {state.milestone}
        </p>
      </section>

      {state.status === "cancelled" && state.cancelReason && (
        <section className="flex flex-col gap-1.5 rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
          <h2 className="type-card-title m-0 text-foreground">取消原因</h2>
          <p className="m-0 leading-relaxed text-foreground-secondary">
            {state.cancelReason}
          </p>
        </section>
      )}

      {topic.prs.length > 0 && (
        <div className="flex flex-col gap-3">
          {topic.prs.map((pr, i) => (
            <PullRequestCard
              key={pr.url}
              pr={pr}
              label={`批次 PR #${i + 1}`}
              onOpenEmbed={
                safeEmbedUrl(pr.embedUrl)
                  ? () => onOpenEmbed(pr.url)
                  : undefined
              }
            />
          ))}
        </div>
      )}

      {(() => {
        const subTopicPrEntries = Object.entries(topic.submodulePrs ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([subPath, prs]) => prs.map((pr, i) => ({ subPath, pr, index: i })));
        if (subTopicPrEntries.length === 0) return null;
        return (
          <section className="flex flex-col gap-2.5">
            <h2 className="type-card-title m-0 text-foreground">
              子模块批次 PR
            </h2>
            {subTopicPrEntries.map(({ subPath, pr, index }) => (
              <PullRequestCard
                key={`${subPath}:${pr.url}`}
                pr={pr}
                label={`${subPath} #${index + 1}`}
                onOpenEmbed={
                  safeEmbedUrl(pr.embedUrl)
                    ? () => onOpenEmbed(pr.url)
                    : undefined
                }
              />
            ))}
          </section>
        );
      })()}

      <div className="flex flex-col gap-6 border-t-[0.5px] border-border pt-5">
        <section className="flex flex-col gap-1.5">
          <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
            <GitPullRequest
              size={15}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            关联 Change ({changeCount})
          </h2>
          {changeCount ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {topicChanges.map((c) => (
                <li key={c.key}>
                  <RelationRowButton onClick={() => onOpenTrail(c.key)}>
                    <span className="truncate">{c.title}</span>
                    <Badge variant={statusVariant(c)}>
                      {trailStatusLabel(c)}
                    </Badge>
                  </RelationRowButton>
                </li>
              ))}
              {sharedTopicChanges.map((c) => (
                <li key={c.key}>
                  <ReadOnlyRelationRow
                    label={c.title}
                    statusLabel={c.statusLabel}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-muted-foreground">
              暂无关联 Change。
            </p>
          )}
        </section>

        <section className="flex flex-col gap-1.5">
          <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
            <FlaskConical
              size={15}
              className="text-warning"
              aria-hidden="true"
            />
            关联 Spike ({spikeCount})
          </h2>
          {spikeCount ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {topicSpikes.map((s) => (
                <li key={s.key}>
                  <RelationRowButton onClick={() => onOpenTrail(s.key)}>
                    <span className="truncate">
                      {s.title}
                      {s.assets.length > 0 && (
                        <small className="ml-1 text-xs text-muted-foreground">
                          · {s.assets.length} 张截图
                        </small>
                      )}
                    </span>
                    <Badge variant={statusVariant(s)}>
                      {trailStatusLabel(s)}
                    </Badge>
                  </RelationRowButton>
                </li>
              ))}
              {sharedTopicSpikes.map((s) => (
                <li key={s.key}>
                  <ReadOnlyRelationRow
                    label={s.title}
                    statusLabel={s.statusLabel}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-muted-foreground">
              暂无关联 Spike。
            </p>
          )}
        </section>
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
  const { data, sharing, sharedRelations } = useWorkspace();
  const state = spike.state;
  if (!data || !state) return null;

  const topicRecord = !sharing && state.topic
    ? resolveLatestById(data.topics, state.topic)
    : undefined;
  const changeRecord = !sharing && state.change
    ? resolveLatestById(data.changes, state.change)
    : undefined;
  const sharedTopic = sharing ? sharedRelations?.topic : undefined;
  const sharedChange = sharing ? sharedRelations?.change : undefined;

  return (
    <>
      <section className="flex flex-col gap-1.5 rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]">
        <h2 className="type-card-title m-0 text-foreground">
          {state.summary ? "探索结论" : "探索状态"}
        </h2>
        <p className="m-0 leading-relaxed text-foreground-secondary">
          {state.summary ??
            "当前为探索分支（严禁直接合入集成分支）；定型后结论可沉淀至正式 Change 重新设计实现。"}
        </p>
      </section>

      {(topicRecord || changeRecord || sharedTopic || sharedChange) && (
        <section className="flex flex-col gap-1.5 border-t-[0.5px] border-border pt-5">
          <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
            <Link2
              size={15}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            关联上下文
          </h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {topicRecord && (
              <li>
                <RelationRowButton onClick={() => onOpenTrail(topicRecord.key)}>
                  <span className="truncate">Topic：{topicRecord.title}</span>
                  <Badge variant={statusVariant(topicRecord)}>
                    {trailStatusLabel(topicRecord)}
                  </Badge>
                </RelationRowButton>
              </li>
            )}
            {sharedTopic && (
              <li>
                <ReadOnlyRelationRow
                  label={`Topic：${sharedTopic.title}`}
                  statusLabel={sharedTopic.statusLabel}
                />
              </li>
            )}
            {changeRecord && (
              <li>
                <RelationRowButton
                  onClick={() => onOpenTrail(changeRecord.key)}
                >
                  <span className="truncate">Change：{changeRecord.title}</span>
                  <Badge variant={statusVariant(changeRecord)}>
                    {trailStatusLabel(changeRecord)}
                  </Badge>
                </RelationRowButton>
              </li>
            )}
            {sharedChange && (
              <li>
                <ReadOnlyRelationRow
                  label={`Change：${sharedChange.title}`}
                  statusLabel={sharedChange.statusLabel}
                />
              </li>
            )}
          </ul>
        </section>
      )}

      {spike.assets.length > 0 && (
        <section className="flex flex-col gap-3 border-t-[0.5px] border-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="type-card-title m-0 flex items-center gap-1.5 text-foreground">
              <Images
                size={15}
                className="text-muted-foreground"
                aria-hidden="true"
              />
              原型与探索截图 ({spike.assets.length})
            </h2>
            {spike.assets.length > 4 && (
              <Button size="sm" variant="ghost" onClick={onOpenAssets}>
                查看全部
              </Button>
            )}
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5">
            {spike.assets.slice(0, 6).map((asset) => (
              <figure
                key={asset.documentId}
                className="m-0 flex flex-col overflow-hidden rounded-xl bg-surface-subtle shadow-[inset_0_0_0_0.5px_var(--border)]"
              >
                <div className="grid aspect-4/3 place-items-center overflow-hidden bg-window p-2 [&_img]:max-h-full [&_img]:object-contain">
                  <DocumentImage
                    src={readUrl(
                      `assets/${asset.documentId}?snapshot=${snapshotId}`,
                    )}
                    alt={asset.relPath}
                    loading="lazy"
                  />
                </div>
                <figcaption
                  className="truncate border-t-[0.5px] border-border px-2.5 py-2 font-mono text-[11.5px] text-foreground-secondary"
                  title={asset.relPath}
                >
                  {asset.relPath}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
