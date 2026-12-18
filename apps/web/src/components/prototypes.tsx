"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Folder,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  Layers,
  Monitor,
  Smartphone,
  Tablet,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { Skeleton } from "@open-folio/ui/components/ui/skeleton";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import {
  resolvePrototypeTarget,
  resolvePrototypeViewportError,
  type IndexedPrototypeGroupNode,
  type IndexedPrototypeLeafNode,
  type IndexedPrototypeNode,
  type PrototypeViewportKey,
} from "@/lib/model";
import type { Theme } from "@/lib/theme";
import { useOptionalPersonal } from "./personal-context";
import { useWorkspace, type Query } from "./context";
import { DocumentImage, Empty } from "./document";
import { FloatingOpenLink } from "./floating-open-link";
import { OverflowTooltip } from "./overflow-tooltip";
import { Reader } from "./reader";
import { PrototypeShareManager } from "./share-manager";
import { useTheme } from "./theme";
import { ToolbarSlot } from "./toolbar-slot";
import { useMediaQuery } from "./use-media";

const EMPTY_NODES: readonly IndexedPrototypeNode[] = [];

const VIEWPORT_ORDER: readonly PrototypeViewportKey[] = [
  "pc",
  "ipad",
  "mobile",
];

const VIEWPORT_META: Record<
  PrototypeViewportKey,
  { label: string; logicalWidth: number; logicalHeight: number; icon: typeof Monitor }
> = {
  pc: { label: "PC", logicalWidth: 1280, logicalHeight: 800, icon: Monitor },
  ipad: { label: "iPad", logicalWidth: 820, logicalHeight: 1024, icon: Tablet },
  mobile: { label: "手机", logicalWidth: 390, logicalHeight: 844, icon: Smartphone },
};

function safeExternalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password) {
      return u.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function configuredViewportsOf(
  leaf: IndexedPrototypeLeafNode,
): PrototypeViewportKey[] {
  return VIEWPORT_ORDER.filter((vp) => Boolean(leaf.viewports[vp]));
}

function countLeaves(node: IndexedPrototypeNode): number {
  if (node.kind === "leaf") return 1;
  return node.children.reduce((acc, c) => acc + countLeaves(c), 0);
}

function findNodeById(
  nodes: readonly IndexedPrototypeNode[],
  id: string,
): IndexedPrototypeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind === "group") {
      const hit = findNodeById(node.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

function ancestorIdsOf(
  nodes: readonly IndexedPrototypeNode[],
  targetId: string,
  trail: string[] = [],
): string[] | null {
  for (const node of nodes) {
    if (node.id === targetId) return trail;
    if (node.kind === "group") {
      const found = ancestorIdsOf(node.children, targetId, [...trail, node.id]);
      if (found) return found;
    }
  }
  return null;
}

function PrototypeTreeRow({
  node,
  depth,
  isSelected,
  isClosed,
  q,
  sharing,
  onSelect,
  onToggle,
}: {
  node: IndexedPrototypeNode;
  depth: number;
  isSelected: boolean;
  isClosed: boolean;
  q: Query;
  sharing: boolean;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const isGroup = node.kind === "group";
  const hasChildren = isGroup && node.children.length > 0;
  const leafCount = isGroup ? countLeaves(node) : 0;

  const hrefParams = sharing ? new URLSearchParams() : new URLSearchParams(q);
  if (!sharing) hrefParams.set("m", "prototypes");
  hrefParams.set("p", node.id);
  hrefParams.delete("vp");

  return (
    <div
      data-selected={isSelected || undefined}
      style={{ paddingLeft: depth * 14 }}
      className={cn(
        "my-px flex min-w-0 items-center rounded-[7px] transition-colors duration-120 hover:bg-accent",
        isSelected && "bg-fill-selected",
      )}
    >
      {hasChildren ? (
        <button
          type="button"
          aria-label={`${isClosed ? "展开" : "收起"} ${node.title}`}
          aria-expanded={!isClosed}
          onClick={() => onToggle(node.id)}
          className="grid h-8 w-[22px] shrink-0 place-items-center rounded-[5px] border-0 bg-transparent p-0 text-foreground-secondary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          {isClosed ? (
            <ChevronRight className="size-[13px]" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="size-[13px]" strokeWidth={1.5} />
          )}
        </button>
      ) : (
        <span className="w-[22px] shrink-0" />
      )}
      <OverflowTooltip
        label={node.title}
        textRef={textRef}
        render={
          <a
            href={`?${hrefParams.toString()}`}
            data-nav-item=""
            aria-current={isSelected ? "page" : undefined}
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              event.preventDefault();
              onSelect(node.id);
            }}
            className={cn(
              "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[7px] pr-2 pl-0 text-left text-[13px] text-foreground-secondary no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
              isSelected && "font-medium text-foreground",
            )}
          >
            {isGroup ? (
              <Folder
                className={cn(
                  "size-3.5 shrink-0",
                  isSelected ? "text-primary" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
            ) : node.type === "html" ? (
              <Globe
                className={cn(
                  "size-3.5 shrink-0",
                  isSelected ? "text-primary" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
            ) : (
              <ImageIcon
                className={cn(
                  "size-3.5 shrink-0",
                  isSelected ? "text-primary" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
            )}
            <span ref={textRef} className="min-w-0 flex-1 truncate">
              {node.title}
            </span>
            {isGroup && leafCount > 0 && (
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {leafCount}
              </span>
            )}
          </a>
        }
      />
    </div>
  );
}

function ScaledIframeThumbnail({
  src,
  title,
  viewport,
  refreshVersion,
}: {
  src: string;
  title: string;
  viewport: PrototypeViewportKey;
  refreshVersion: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const iframeKey = `${src}:${refreshVersion}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loaded = loadedKey === iframeKey;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = el.clientWidth;
      if (next > 0) setWidth(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const logicalWidth = VIEWPORT_META[viewport].logicalWidth;
  const scale = width / logicalWidth;
  const logicalHeight = Math.max(
    VIEWPORT_META[viewport].logicalHeight,
    Math.ceil((width * 10) / 16 / Math.max(scale, 0.05)),
  );

  return (
    <div
      ref={containerRef}
      inert
      aria-hidden="true"
      className="relative h-full w-full overflow-hidden bg-background"
    >
      {!loaded && (
        <Skeleton className="absolute inset-0 rounded-none" aria-hidden="true" />
      )}
      <iframe
        key={iframeKey}
        src={src}
        title={title}
        loading="lazy"
        tabIndex={-1}
        aria-hidden="true"
        referrerPolicy="no-referrer"
        onLoad={() => setLoadedKey(iframeKey)}
        style={{
          width: `${logicalWidth}px`,
          height: `${logicalHeight}px`,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
        className={cn(
          "pointer-events-none block border-0 bg-background transition-opacity duration-200",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

function resolveViewportUrl(
  leaf: IndexedPrototypeLeafNode,
  vp: PrototypeViewportKey,
  theme: Theme,
  trailFileUrl: (trailRelDir: string, relFilePath: string) => string,
): { url?: string; error?: string } {
  const raw = resolvePrototypeTarget(leaf.viewports[vp], theme);
  if (!raw) return { error: `未配置 ${VIEWPORT_META[vp].label} 视口。` };
  if (leaf.source.kind === "url") {
    const safe = safeExternalUrl(raw);
    return safe ? { url: safe } : { error: "外部原型链接格式不合法。" };
  }
  if (leaf.sourceError) return { error: leaf.sourceError };
  const vpError = resolvePrototypeViewportError(leaf.viewportErrors?.[vp], theme);
  if (vpError) return { error: vpError };
  if (!leaf.trailRelDir) return { error: "未找到对应的来源 Trail。" };
  const url = trailFileUrl(leaf.trailRelDir, raw);
  return url ? { url } : { error: "正在等待仓库快照上下文。" };
}

function PrototypeGroupView({
  group,
  theme,
  onSelect,
}: {
  group: IndexedPrototypeGroupNode;
  theme: Theme;
  onSelect: (id: string) => void;
}) {
  const { trailFileUrl, refreshVersion, sharing } = useWorkspace();
  const directGroups = group.children.filter(
    (c): c is IndexedPrototypeGroupNode => c.kind === "group",
  );
  const directLeaves = group.children.filter(
    (c): c is IndexedPrototypeLeafNode => c.kind === "leaf",
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2 border-b-[0.5px] border-border pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">分组总览</Badge>
          <span className="text-xs text-muted-foreground tabular-nums">
            共 {countLeaves(group)} 个原型
          </span>
        </div>
        <h1 className="type-doc-h1 m-0 text-foreground">{group.title}</h1>
        {group.description && (
          <p className="m-0 text-sm text-foreground-secondary">
            {group.description}
          </p>
        )}
      </header>

      {directGroups.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="type-card-title m-0 text-foreground">子分组</h2>
          <div className="flex flex-col divide-y divide-border rounded-xl bg-surface-subtle shadow-[inset_0_0_0_0.5px_var(--border)]">
            {directGroups.map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => onSelect(sub.id)}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors duration-120 first:rounded-t-xl last:rounded-b-xl hover:bg-accent"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Folder
                    size={15}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {sub.title}
                  </span>
                  {sub.description && (
                    <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
                      {sub.description}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {countLeaves(sub)} 个原型
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {directLeaves.length > 0 ? (
        <section className="flex flex-col gap-3">
          {directGroups.length > 0 && (
            <h2 className="type-card-title m-0 text-foreground">原型状态</h2>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {directLeaves.map((leaf) => {
              const vps = configuredViewportsOf(leaf);
              const previewVp = vps[0] ?? "pc";
              const resolved = resolveViewportUrl(
                leaf,
                previewVp,
                theme,
                trailFileUrl,
              );
              return (
                <article
                  key={leaf.id}
                  className="group relative flex flex-col overflow-hidden rounded-xl bg-card text-left shadow-[inset_0_0_0_0.5px_var(--border)] transition-[box-shadow,transform] duration-140 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring hover:shadow-pop"
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden border-b-[0.5px] border-border bg-surface-subtle">
                    {resolved.url ? (
                      leaf.type === "html" ? (
                        <ScaledIframeThumbnail
                          src={resolved.url}
                          title={leaf.title}
                          viewport={previewVp}
                          refreshVersion={refreshVersion}
                        />
                      ) : (
                        <img
                          src={resolved.url}
                          alt={leaf.title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover object-top"
                        />
                      )
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-muted-foreground">
                        <TriangleAlert size={16} aria-hidden="true" />
                        <span className="line-clamp-2">
                          {resolved.error ?? "原型资源不可用"}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelect(leaf.id)}
                        className="min-w-0 truncate border-0 bg-transparent p-0 text-left font-medium text-foreground outline-none after:absolute after:inset-0 group-hover:text-primary"
                      >
                        {leaf.title}
                      </button>
                      <Badge variant="secondary" className="shrink-0">
                        {leaf.type === "html" ? "HTML" : "图片"}
                      </Badge>
                    </div>
                    {leaf.description && (
                      <p className="m-0 line-clamp-1 text-xs text-foreground-secondary">
                        {leaf.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-muted-foreground">
                      {vps.map((vp) => (
                        <span
                          key={vp}
                          className="rounded-sm bg-muted px-1.5 py-0.5"
                        >
                          {VIEWPORT_META[vp].label}
                        </span>
                      ))}
                      {!sharing && leaf.source.kind !== "url" && leaf.source.id && (
                        <span className="ml-auto truncate font-mono text-[11px]">
                          {leaf.source.id}
                        </span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : directGroups.length === 0 ? (
        <Empty title="该分组下暂无原型" />
      ) : null}
    </div>
  );
}

function PrototypeLeafView({
  leaf,
  activeVp,
  resolved,
  refreshVersion,
  sharing,
}: {
  leaf: IndexedPrototypeLeafNode;
  activeVp: PrototypeViewportKey;
  resolved: { url?: string; error?: string };
  refreshVersion: number;
  sharing: boolean;
}) {
  const stageFrameClass =
    activeVp === "mobile"
      ? "mx-auto w-full max-w-[390px]"
      : activeVp === "ipad"
        ? "mx-auto w-full max-w-[820px]"
        : "w-full";

  if (resolved.error || !resolved.url) {
    return (
      <div className="flex flex-col gap-4">
        <header className="flex flex-col gap-1.5 border-b-[0.5px] border-border pb-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">
              {leaf.type === "html" ? "HTML 原型" : "图片原型"}
            </Badge>
            {leaf.source.kind === "url" ? (
              <Badge variant="outline">外部链接</Badge>
            ) : !sharing && leaf.source.id ? (
              <Badge variant="outline">
                {leaf.source.kind === "change" ? "Change" : "Spike"} ·{" "}
                {leaf.source.id}
              </Badge>
            ) : null}
          </div>
          <h1 className="type-section m-0 text-foreground">{leaf.title}</h1>
          {leaf.description && (
            <p className="m-0 text-sm text-foreground-secondary">
              {leaf.description}
            </p>
          )}
        </header>
        <Alert variant="warning" role="status">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>无法加载当前视口原型</AlertTitle>
          <AlertDescription>
            {resolved.error ?? "未找到可用的原型资源路径。"}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (leaf.type === "html") {
    const iframe = (
      <iframe
        key={`${leaf.id}:${activeVp}:${resolved.url}:${refreshVersion}`}
        src={resolved.url}
        title={`${leaf.title} (${VIEWPORT_META[activeVp].label})`}
        referrerPolicy="no-referrer"
        className={cn(
          "block w-full flex-1 bg-background",
          activeVp === "pc"
            ? "h-full border-0"
            : "min-h-[560px] rounded-xl border border-border shadow-surface",
        )}
      />
    );

    if (activeVp === "pc") {
      return (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {iframe}
          <FloatingOpenLink href={resolved.url} />
        </div>
      );
    }

    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-subtle">
        <div className="flex min-h-0 flex-1 flex-col overflow-auto px-4 py-4 max-[760px]:pb-[calc(88px+env(safe-area-inset-bottom))]">
          <div className={cn(stageFrameClass, "flex min-h-full flex-1 flex-col")}>
            {iframe}
          </div>
        </div>
        <FloatingOpenLink href={resolved.url} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-[0.5px] border-border pb-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">图片原型</Badge>
            {leaf.source.kind === "url" ? (
              <Badge variant="outline">外部链接</Badge>
            ) : !sharing && leaf.source.id ? (
              <Badge variant="outline">
                {leaf.source.kind === "change" ? "Change" : "Spike"} ·{" "}
                {leaf.source.id}
              </Badge>
            ) : null}
          </div>
          <h1 className="type-section m-0 text-foreground">{leaf.title}</h1>
          {leaf.description && (
            <p className="m-0 text-sm text-foreground-secondary">
              {leaf.description}
            </p>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={
            <a href={resolved.url} target="_blank" rel="noopener noreferrer" />
          }
        >
          在新标签页打开
          <ExternalLink data-icon="inline-end" aria-hidden="true" />
        </Button>
      </header>
      <div
        className={cn(
          stageFrameClass,
          "flex justify-center rounded-xl bg-surface-subtle p-4 shadow-[inset_0_0_0_0.5px_var(--border)]",
        )}
      >
        <DocumentImage
          src={resolved.url}
          alt={`${leaf.title} (${VIEWPORT_META[activeVp].label})`}
          className="max-w-full"
        />
      </div>
    </div>
  );
}

export default function Prototypes() {
  const {
    data,
    loading,
    error,
    q,
    nav,
    projectId,
    sharing,
    refresh,
    refreshVersion,
    trailFileUrl,
    openTrail,
  } = useWorkspace();
  const personal = useOptionalPersonal();
  const [theme] = useTheme();
  const compactToolbar = useMediaQuery("(max-width: 900px)");
  const [closed, setClosed] = useState<string[]>([]);

  const protoIndex = data?.prototypes;
  const rootNodes = protoIndex?.nodes ?? EMPTY_NODES;
  const selected = useMemo(
    () => (q.p ? findNodeById(rootNodes, q.p) : rootNodes[0]),
    [rootNodes, q.p],
  );

  useEffect(() => {
    if (!q.p && selected) {
      nav({ p: selected.id }, true);
    }
  }, [selected?.id, q.p, nav]);

  const storageKey = sharing
    ? `openfolio.v2.shared-proto-tree.${projectId}`
    : `openfolio.v2.proto-tree.${personal?.connection?.id ?? ""}.${projectId}.${data?.integrationBranch ?? ""}`;

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      setClosed(
        Array.isArray(saved) ? saved.filter((p) => typeof p === "string") : [],
      );
    } catch {
      setClosed([]);
    }
  }, [storageKey]);

  useEffect(() => {
    if (!selected) return;
    const ancestors = ancestorIdsOf(rootNodes, selected.id);
    if (!ancestors?.length) return;
    setClosed((prev) => {
      const next = prev.filter((id) => !ancestors.includes(id));
      if (next.length === prev.length) return prev;
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [selected?.id, rootNodes, storageKey]);

  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = prev.includes(id)
        ? prev.filter((item) => item !== id)
        : [...prev, id];
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
      return next;
    });

  if (!data) {
    return (
      <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
        {error ? (
          <Empty title="暂时无法读取原型配置">
            <p>{error}</p>
            <Button variant="outline" onClick={() => void refresh()}>
              重试
            </Button>
          </Empty>
        ) : (
          <Empty title={loading ? "正在读取原型配置…" : "请选择仓库"} />
        )}
      </div>
    );
  }

  if (!protoIndex) {
    return (
      <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
        <Empty title="当前仓库未配置原型目录">
          <p>
            {sharing
              ? "当前仓库暂未配置可分享的原型目录。"
              : (
                  <>
                    在文档仓根目录添加 <code>prototypes.json</code> 并发布后，此处将自动展示原型工作台。
                  </>
                )}
          </p>
          {!sharing && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => nav({ m: "specs", p: null, vp: null })}
              >
                前往 Specs
              </Button>
              <Button
                variant="outline"
                onClick={() => nav({ m: "trails", p: null, vp: null })}
              >
                前往 Trails
              </Button>
            </div>
          )}
        </Empty>
      </div>
    );
  }

  function renderTree(
    items: readonly IndexedPrototypeNode[],
    depth = 0,
  ): React.ReactNode {
    return items.map((node) => {
      const isSelected = selected?.id === node.id;
      const isClosed = closed.includes(node.id);
      return (
        <li key={node.id}>
          <PrototypeTreeRow
            node={node}
            depth={depth}
            isSelected={isSelected}
            isClosed={isClosed}
            q={q}
            sharing={Boolean(sharing)}
            onSelect={(id) => nav({ p: id, vp: null })}
            onToggle={toggle}
          />
          {node.kind === "group" && node.children.length > 0 && !isClosed && (
            <ul className="m-0 list-none p-0">
              {renderTree(node.children, depth + 1)}
            </ul>
          )}
        </li>
      );
    });
  }

  const requestedViewport: PrototypeViewportKey =
    q.vp === "pc" || q.vp === "ipad" || q.vp === "mobile" ? q.vp : "pc";
  const selectedLeaf = selected?.kind === "leaf" ? selected : undefined;
  const leafViewports = selectedLeaf ? configuredViewportsOf(selectedLeaf) : [];
  const activeVp: PrototypeViewportKey = selectedLeaf
    ? leafViewports.includes(requestedViewport)
      ? requestedViewport
      : (leafViewports[0] ?? "pc")
    : "pc";
  const resolvedLeaf = selectedLeaf
    ? resolveViewportUrl(selectedLeaf, activeVp, theme, trailFileUrl)
    : undefined;
  const isBleedHtmlLeaf = Boolean(
    selectedLeaf &&
      selectedLeaf.type === "html" &&
      resolvedLeaf?.url &&
      !resolvedLeaf.error,
  );

  const pane = (
    <nav aria-label="原型目录树">
      <ul className="m-0 list-none px-1 pt-1.5 pb-4">{renderTree(rootNodes)}</ul>
    </nav>
  );

  return (
    <>
      {selected && (selectedLeaf || !sharing) && (
        <ToolbarSlot side="right">
          {selectedLeaf && leafViewports.length > 0 && (
            <ToggleGroup
              variant="segmented"
              size="sm"
              aria-label="预览视口"
              value={[activeVp]}
              onValueChange={(next) => {
                const v = next[0] as PrototypeViewportKey | undefined;
                if (v && leafViewports.includes(v)) nav({ vp: v }, true);
              }}
            >
              {leafViewports.map((vp) => {
                const Icon = VIEWPORT_META[vp].icon;
                const label = VIEWPORT_META[vp].label;
                const item = (
                  <ToggleGroupItem
                    value={vp}
                    aria-label={label}
                    className="max-[760px]:px-1.5"
                  >
                    <Icon aria-hidden="true" />
                    {!compactToolbar && <span>{label}</span>}
                  </ToggleGroupItem>
                );
                return compactToolbar ? (
                  <Tooltip key={vp}>
                    <TooltipTrigger render={item} />
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>
                ) : (
                  <span key={vp} className="contents">
                    {item}
                  </span>
                );
              })}
            </ToggleGroup>
          )}
          {!sharing &&
            selectedLeaf?.trailKey &&
            (compactToolbar ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label="查看来源 Trail"
                      onClick={() => openTrail(selectedLeaf.trailKey!)}
                    />
                  }
                >
                  <GitPullRequest aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>查看来源 Trail</TooltipContent>
              </Tooltip>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openTrail(selectedLeaf.trailKey!)}
              >
                <GitPullRequest data-icon="inline-start" aria-hidden="true" />
                <span>查看来源 Trail</span>
              </Button>
            ))}
          {!sharing && (
            <PrototypeShareManager
              nodeId={selected.id}
              viewport={selectedLeaf ? activeVp : undefined}
              compact={compactToolbar}
            />
          )}
        </ToolbarSlot>
      )}
      <Reader
        paneLabel="原型目录"
        paneTitle="原型"
        current={{
          icon: <Layers size={14} aria-hidden="true" />,
          title: selected?.title ?? (q.p ? `未找到：${q.p}` : "原型"),
        }}
        pane={pane}
        pageKey={`${data.projectId}.prototypes.${selected?.id ?? q.p ?? "root"}`}
        onAnchor={() => {}}
        ready={true}
        layout={isBleedHtmlLeaf ? "bleed" : "canvas"}
        readingControls={false}
      >
        {protoIndex.diagnostics.length > 0 &&
          (isBleedHtmlLeaf ? (
            <Alert
              variant="warning"
              role="status"
              className="shrink-0 rounded-none border-b-[0.5px] border-border py-2"
            >
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="truncate">
                prototypes.json 存在 {protoIndex.diagnostics.length} 条诊断：
                {protoIndex.diagnostics[0]?.message}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert variant="warning" role="status" className="mb-4">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>
                prototypes.json 诊断（{protoIndex.diagnostics.length}）
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-0.5">
                {protoIndex.diagnostics.slice(0, 6).map((d, idx) => (
                  <span key={idx}>• {d.message}</span>
                ))}
              </AlertDescription>
            </Alert>
          ))}

        {!selected ? (
          q.p ? (
            <Empty title="未找到对应的原型">
              <p>
                原型节点 <code>{q.p}</code> 可能已重命名或从{" "}
                <code>prototypes.json</code> 中移除。
              </p>
              <Button
                variant="outline"
                onClick={() => nav({ p: null, vp: null })}
              >
                返回原型目录
              </Button>
            </Empty>
          ) : (
            <Empty title="prototypes.json 中暂无原型节点" />
          )
        ) : selected.kind === "group" ? (
          <PrototypeGroupView
            group={selected}
            theme={theme}
            onSelect={(id) => nav({ p: id, vp: null })}
          />
        ) : (
          <PrototypeLeafView
            leaf={selected}
            activeVp={activeVp}
            resolved={resolvedLeaf!}
            refreshVersion={refreshVersion}
            sharing={Boolean(sharing)}
          />
        )}
      </Reader>
    </>
  );
}
