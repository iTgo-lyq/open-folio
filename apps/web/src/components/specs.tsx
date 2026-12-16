"use client";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Folder } from "lucide-react";
import { Avatar, Badge, Button } from "@open-folio/ui";
import {
  KIND_LABELS,
  allTrails,
  trailStatusLabel,
  type SpecRef,
  type TrailRecord,
} from "@/lib/model";
import { usePersonal } from "./personal-context";
import { useWorkspace, useDocument } from "./context";
import { Empty } from "./document";
import { Reader } from "./reader";
import { ReadingDocument } from "./reading-document";
import styles from "./specs.module.css";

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
    return items.map((node) => (
      <li key={node.path}>
        <div
          className={styles.treeRow}
          data-selected={selected?.id === node.path || undefined}
          style={{ paddingLeft: depth * 14 }}
        >
          {node.children.length ? (
            <button
              className={styles.toggle}
              type="button"
              aria-label={`${closed.includes(node.path) ? "展开" : "收起"} ${node.name}`}
              aria-expanded={!closed.includes(node.path)}
              onClick={() => toggle(node.path)}
            >
              {closed.includes(node.path) ? (
                <ChevronRight strokeWidth={1.5} />
              ) : (
                <ChevronDown strokeWidth={1.5} />
              )}
            </button>
          ) : (
            <span className={styles.spacer} />
          )}
          {node.spec ? (
            <a
              className={styles.item}
              href={`?${new URLSearchParams({ ...q, m: "specs", s: node.path, anchor: "", raw: "" })}`}
              aria-current={selected?.id === node.path ? "page" : undefined}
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
                nav({ s: node.path, anchor: null, raw: null });
              }}
            >
              <FileText aria-hidden="true" />
              <span>{node.spec.title}</span>
            </a>
          ) : (
            <button
              type="button"
              className={styles.item}
              onClick={() => toggle(node.path)}
              aria-expanded={!closed.includes(node.path)}
            >
              <Folder aria-hidden="true" />
              <span>{node.name}</span>
            </button>
          )}
        </div>
        {node.children.length > 0 && !closed.includes(node.path) && (
          <ul>{nodes(node.children, depth + 1)}</ul>
        )}
      </li>
    ));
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
    <section className={styles.related} aria-labelledby="related-trails">
      <div className={styles.relatedHeading}>
        <h2 id="related-trails">相关 Trails</h2>
        <small>最近 {relatedTrails.length} 项</small>
      </div>
      <ul>
        {relatedTrails.map((trail) => (
          <li key={trail.key}>
            <a
              href={`?${new URLSearchParams({ ...q, m: "trails", trail: trail.key })}`}
              onClick={(event) => {
                event.preventDefault();
                openTrail(trail.key);
              }}
            >
              <span>
                <strong>{trail.title}</strong>
                <small>
                  {KIND_LABELS[trail.kind]} · {trail.id}
                </small>
              </span>
              <Badge>{trailStatusLabel(trail)}</Badge>
              {trail.creator && (
                <Avatar name={trail.creator.login ?? trail.creator.name} />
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
          <ul className={styles.tree}>{nodes(tree.children)}</ul>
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
          <Button onClick={() => nav({ s: null, anchor: null })}>
            返回能力目录
          </Button>
        </Empty>
      ) : (
        <Empty title="这里还没有已实现的 Specs">
          <p>
            当前仓库的 <code>{data.specsPath}</code> 下尚未收录能力文档。
          </p>
          <Button onClick={() => nav({ m: "trails" })}>查看 Trails</Button>
        </Empty>
      )}
    </Reader>
  );
}
