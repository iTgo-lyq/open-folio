"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Folder } from "lucide-react";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { cn } from "@open-folio/ui/lib/utils";
import {
  KIND_LABELS,
  allTrails,
  trailStatusLabel,
  type SpecRef,
  type TrailRecord,
} from "@/lib/model";
import { usePersonal } from "./personal-context";
import { useWorkspace, useDocument, type Query } from "./context";
import { Empty } from "./document";
import { NamedAvatar } from "./named-avatar";
import { OverflowTooltip } from "./overflow-tooltip";
import { Reader } from "./reader";
import { ReadingDocument } from "./reading-document";

type Tree = { path: string; name: string; spec?: SpecRef; children: Tree[] };

function treeOf(specs: SpecRef[]) {
  const root: Tree = { path: "", name: "", children: [] };
  for (const spec of specs) {
    let parent = root;
    for (const name of spec.id.split("/")) {
      const path = parent.path ? `${parent.path}/${name}` : name;
      let node = parent.children.find((n) => n.path === path);
      if (!node) {
        node = { path, name, children: [] };
        parent.children.push(node);
      }
      parent = node;
    }
    parent.spec = spec;
  }
  const sort = (node: Tree) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.children.forEach(sort);
  };
  sort(root);
  return root;
}

function SpecTreeRow({
  node,
  depth,
  isSelected,
  isClosed,
  q,
  onSelect,
  onToggle,
}: {
  node: Tree;
  depth: number;
  isSelected: boolean;
  isClosed: boolean;
  q: Query;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const label = node.spec ? node.spec.title : node.name;

  return (
    <div
      data-selected={isSelected || undefined}
      style={{ paddingLeft: depth * 14 }}
      className={cn(
        "my-px flex min-w-0 items-center rounded-[7px] transition-colors duration-120 hover:bg-accent",
        isSelected && "bg-fill-selected",
      )}
    >
      {node.children.length ? (
        <button
          type="button"
          aria-label={`${isClosed ? "展开" : "收起"} ${node.name}`}
          aria-expanded={!isClosed}
          onClick={() => onToggle(node.path)}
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
      {node.spec ? (
        <OverflowTooltip
          label={label}
          textRef={textRef}
          render={
            <a
              href={`?${new URLSearchParams({ ...q, m: "specs", s: node.path, anchor: "", raw: "" })}`}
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
                onSelect(node.path);
              }}
              className={cn(
                "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[7px] pr-2 pl-0 text-left text-[13px] text-foreground-secondary no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                isSelected && "font-medium text-foreground",
              )}
            >
              <FileText
                className={cn(
                  "size-3.5 shrink-0",
                  isSelected ? "text-primary" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span ref={textRef} className="min-w-0 flex-1 truncate">
                {label}
              </span>
            </a>
          }
        />
      ) : (
        <OverflowTooltip
          label={label}
          textRef={textRef}
          render={
            <button
              type="button"
              onClick={() => onToggle(node.path)}
              aria-expanded={!isClosed}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[7px] border-0 bg-transparent pr-2 pl-0 text-left text-[13px] text-foreground-secondary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            >
              <Folder
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span ref={textRef} className="min-w-0 flex-1 truncate">
                {label}
              </span>
            </button>
          }
        />
      )}
    </div>
  );
}

export default function Specs() {
  const { data, q, nav, projectId, revealVersion, openTrail } = useWorkspace();
  const personal = usePersonal();
  const [closed, setClosed] = useState<string[]>([]);
  const specs = data?.specs ?? [];
  const selected = q.s ? specs.find((spec) => spec.id === q.s) : specs[0];

  useEffect(() => {
    if (selected && q.s !== selected.id) {
      nav({ s: selected.id }, true);
    }
  }, [selected?.id, q.s, nav]);

  const { value, error, loading } = useDocument(selected?.documentId);
  const storageKey = `openfolio.v2.tree.${personal.connection?.id ?? ""}.${projectId}.${data?.integrationBranch ?? ""}`;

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
    if (!selected?.id) return;
    setClosed((prev) => {
      const next = prev.filter((path) => !selected.id.startsWith(`${path}/`));
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [selected?.id, storageKey, revealVersion]);

  const toggle = (path: string) =>
    setClosed((prev) => {
      const next = prev.includes(path)
        ? prev.filter((p) => p !== path)
        : [...prev, path];
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
      return next;
    });

  const tree = useMemo(() => treeOf(specs), [specs]);

  function nodes(items: Tree[], depth = 0): React.ReactNode {
    return items.map((node) => {
      const isSelected = selected?.id === node.path;
      const isClosed = closed.includes(node.path);
      return (
        <li key={node.path}>
          <SpecTreeRow
            node={node}
            depth={depth}
            isSelected={isSelected}
            isClosed={isClosed}
            q={q}
            onSelect={(path) => nav({ s: path, anchor: null, raw: null })}
            onToggle={toggle}
          />
          {node.children.length > 0 && !isClosed && (
            <ul className="m-0 list-none p-0">
              {nodes(node.children, depth + 1)}
            </ul>
          )}
        </li>
      );
    });
  }

  const relatedTrails: TrailRecord[] = useMemo(() => {
    if (!data || !selected) return [];
    const keys = data.specRelatedTrails[selected.id] ?? [];
    if (!keys.length) return [];
    const byKey = new Map(allTrails(data).map((t) => [t.key, t]));
    return keys
      .map((k) => byKey.get(k))
      .filter((t): t is TrailRecord => !!t);
  }, [data, selected]);

  const doc = data?.documents.find((d) => d.id === selected?.documentId);
  const headings = [
    ...(doc?.headings.filter((h) => h.depth > 1) ?? []),
    ...(relatedTrails.length
      ? [{ id: "related-trails", text: "相关 Trails", depth: 2, line: 0 }]
      : []),
  ];

  const after = !!relatedTrails.length && (
    <section
      aria-labelledby="related-trails"
      className="mt-9 border-t-[0.5px] border-border pt-6"
    >
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2
          id="related-trails"
          className="type-section m-0 text-foreground"
        >
          相关 Trails
        </h2>
        <small className="text-xs text-muted-foreground">
          最近 {relatedTrails.length} 项
        </small>
      </div>
      <ul className="m-0 list-none p-0">
        {relatedTrails.map((trail) => (
          <li key={trail.key}>
            <a
              href={`?${new URLSearchParams({ ...q, m: "trails", trail: trail.key })}`}
              onClick={(event) => {
                event.preventDefault();
                openTrail(trail.key);
              }}
              className="-mx-2.5 flex items-center gap-2.5 rounded-[9px] p-2.5 text-foreground no-underline transition-colors duration-120 hover:bg-accent"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <strong className="font-semibold">{trail.title}</strong>
                <small className="text-xs text-muted-foreground">
                  {KIND_LABELS[trail.kind]} · {trail.id}
                </small>
              </span>
              <Badge variant="secondary">{trailStatusLabel(trail)}</Badge>
              {trail.creator && (
                <NamedAvatar
                  name={trail.creator.login ?? trail.creator.name}
                  size="default"
                />
              )}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <Reader
      paneLabel="能力目录"
      paneTitle="Specs"
      current={
        selected && {
          icon: <FileText aria-hidden="true" />,
          title: selected.title,
        }
      }
      pane={
        <nav aria-label="能力目录">
          <ul className="m-0 list-none p-0">{nodes(tree.children)}</ul>
        </nav>
      }
      headings={headings}
      pageKey={`${projectId}.${data?.integrationBranch}.${selected?.documentId ?? "empty"}`}
      anchor={q.anchor}
      onAnchor={(anchor) => nav({ anchor })}
      ready={!!value}
    >
      {!data ? (
        <Empty title="正在读取仓库 Specs…" />
      ) : selected ? (
        <ReadingDocument
          value={value}
          error={error}
          loading={loading}
          after={after}
        />
      ) : q.s ? (
        <Empty title="此来源中没有这项能力">
          <p>{q.s}</p>
          <Button
            variant="outline"
            onClick={() => nav({ s: null, anchor: null })}
          >
            返回能力目录
          </Button>
        </Empty>
      ) : (
        <Empty title="这里还没有已实现的 Specs">
          <p>
            当前仓库的 <code>{data.specsPath}</code> 下尚未收录能力文档。
          </p>
          <Button variant="outline" onClick={() => nav({ m: "trails" })}>
            查看 Trails
          </Button>
        </Empty>
      )}
    </Reader>
  );
}
