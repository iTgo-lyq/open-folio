"use client";
import { useEffect, useRef } from "react";
import { FileText, X } from "lucide-react";
import {
  Button,
  IconButton,
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@open-folio/ui";
import type { DocumentRef } from "@/lib/model";
import { DocumentImage, Empty, Markdown, Source } from "./document";
import { useWorkspace, useDocument } from "./context";
import styles from "./reader.module.css";

export function ReadingDocument({
  value,
  error,
  loading,
  after,
}: {
  value: { document: DocumentRef; body: string } | null;
  error: string;
  loading: boolean;
  after?: React.ReactNode;
}) {
  const { q, nav, refresh } = useWorkspace();
  const trigger = useRef<HTMLButtonElement>(null);
  if (error) {
    return (
      <Empty title="暂时无法读取文档">
        <p>{error}</p>
        <Button onClick={() => void refresh()}>读取最新版本</Button>
      </Empty>
    );
  }
  if (!value) {
    return <Empty title={loading ? "正在读取文档…" : "选择一份文档"} />;
  }
  const doc = value.document;
  return (
    <>
      <div className={styles.docMeta} role="group" aria-label="文档来源">
        <code title={doc.path}>{doc.path}</code>
        <span aria-hidden="true">·</span>
        <code title={doc.commit}>{doc.commit.slice(0, 7)}</code>
        <IconButton
          ref={trigger}
          aria-label="查看原文"
          tooltip
          onClick={() => nav({ raw: "1" })}
        >
          <FileText />
        </IconButton>
      </div>
      {doc.kind === "json" ? (
        <>
          <h1>{doc.title}</h1>
          <pre className={styles.raw}>{value.body}</pre>
        </>
      ) : (
        <Markdown body={value.body} document={doc} className={styles.prose} />
      )}
      {after}
      <Sheet
        open={!!q.raw}
        onOpenChange={(open) => {
          if (!open) nav({ raw: null });
        }}
      >
        <SheetContent
          className={styles.documentSheet}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <SheetHeader className={styles.documentHeader}>
            <SheetTitle>原文</SheetTitle>
            <IconButton
              aria-label="关闭原文"
              onClick={() => nav({ raw: null })}
            >
              <X />
            </IconButton>
          </SheetHeader>
          <SheetBody className={styles.documentBody}>
            <div className={styles.docMeta}>
              <code>{doc.path}</code>
              <span aria-hidden="true">·</span>
              <code title={doc.commit}>{doc.commit.slice(0, 7)}</code>
            </div>
            <pre className={styles.raw} tabIndex={0}>
              {value.body}
            </pre>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function DocumentSheet() {
  const { q, nav, data, readUrl } = useWorkspace();
  const doc = data?.documents.find((d) => d.id === q.doc);
  const { value, error, loading } = useDocument(
    doc?.kind === "image" ? undefined : q.doc,
  );
  const focus = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!q.da || !value || !bodyRef.current) return;
    const frame = requestAnimationFrame(() => {
      const target = bodyRef.current?.querySelector<HTMLElement>(
        `#${CSS.escape(q.da)}`,
      );
      target?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [q.da, value]);
  return (
    <Sheet
      open={!!q.doc}
      onOpenChange={(open) => {
        if (!open) nav({ doc: null, da: null, raw: null });
      }}
    >
      <SheetContent
        className={styles.documentSheet}
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          focus.current = window.document.activeElement as HTMLElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (focus.current?.isConnected) focus.current.focus();
        }}
      >
        <SheetHeader className={styles.documentHeader}>
          <SheetTitle>{doc?.title ?? "文档"}</SheetTitle>
          <IconButton
            aria-label="关闭文档"
            onClick={() => nav({ doc: null, da: null, raw: null })}
          >
            <X />
          </IconButton>
        </SheetHeader>
        <SheetBody ref={bodyRef} className={styles.documentBody}>
          {doc?.kind === "image" ? (
            <>
              <DocumentImage
                className={styles.image}
                src={readUrl(`assets/${doc.id}?snapshot=${data!.id}`)}
                alt={doc.title}
              />
              <Source document={doc} />
            </>
          ) : error ? (
            <Empty title="暂时无法读取文档">
              <p>{error}</p>
            </Empty>
          ) : !value ? (
            <Empty title={loading ? "正在读取文档…" : "选择一份文档"} />
          ) : (
            <>
              <Source document={value.document} />
              {q.raw || value.document.kind === "json" ? (
                <pre className={styles.raw} tabIndex={0}>
                  {value.body}
                </pre>
              ) : (
                <Markdown
                  body={value.body}
                  document={value.document}
                  className={styles.prose}
                />
              )}
            </>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
