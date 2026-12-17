"use client";
import { useEffect, useRef } from "react";
import { ExternalLink, FileText } from "lucide-react";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@open-folio/ui/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { parseTrailDocPath, type DocumentRef } from "@/lib/model";
import { DocumentImage, Empty, Markdown, Source } from "./document";
import { useWorkspace, useDocument } from "./context";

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
        <Button variant="outline" onClick={() => void refresh()}>
          读取最新版本
        </Button>
      </Empty>
    );
  }
  if (!value) {
    return <Empty title={loading ? "正在读取文档…" : "选择一份文档"} />;
  }
  const doc = value.document;
  return (
    <>
      <div
        role="group"
        aria-label="文档来源"
        className="mb-4.5 flex flex-nowrap items-center gap-2 text-xs text-muted-foreground max-[760px]:mb-4"
      >
        <code
          title={doc.path}
          className="min-w-0 flex-initial truncate font-mono text-[11px]"
        >
          {doc.path}
        </code>
        <span aria-hidden="true">·</span>
        <code
          title={doc.commit}
          className="shrink-0 font-mono text-[11px]"
        >
          {doc.commit.slice(0, 7)}
        </code>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={trigger}
                variant="ghost"
                size="icon"
                aria-label="查看原文"
                className="ml-auto shrink-0"
                onClick={() => nav({ raw: "1" })}
              />
            }
          >
            <FileText aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>查看原文</TooltipContent>
        </Tooltip>
      </div>
      {doc.kind === "json" ? (
        <>
          <h1 className="type-doc-h1 mb-4.5 text-foreground">{doc.title}</h1>
          <pre className="m-0 overflow-auto p-4 font-mono text-[12.5px] leading-[1.75] whitespace-pre text-foreground">
            {value.body}
          </pre>
        </>
      ) : (
        <Markdown body={value.body} document={doc} className="of-prose" />
      )}
      {after}
      <Sheet
        open={!!q.raw}
        onOpenChange={(open) => {
          if (!open) nav({ raw: null });
        }}
      >
        <SheetContent
          aria-describedby={undefined}
          finalFocus={trigger}
          className="w-[min(960px,calc(100vw-48px))] max-[760px]:top-6 max-[760px]:max-h-none max-[760px]:w-screen"
        >
          <SheetHeader className="pt-4 pr-12 pb-3 pl-7 max-[760px]:pt-3.5 max-[760px]:pl-5">
            <SheetTitle>原文</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-auto px-7 pt-2 pb-7 max-[760px]:px-4 max-[760px]:pt-1.5 max-[760px]:pb-6">
            <div className="mb-4 flex flex-nowrap items-center gap-2 text-xs text-muted-foreground">
              <code className="min-w-0 flex-initial truncate font-mono text-[11px]">
                {doc.path}
              </code>
              <span aria-hidden="true">·</span>
              <code
                title={doc.commit}
                className="shrink-0 font-mono text-[11px]"
              >
                {doc.commit.slice(0, 7)}
              </code>
            </div>
            <pre
              tabIndex={0}
              className="m-0 overflow-auto p-0 font-mono text-[13px] leading-[1.75] break-words whitespace-pre-wrap text-foreground"
            >
              {value.body}
            </pre>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function DocumentSheet() {
  const { q, nav, data, readUrl, trailFileUrl } = useWorkspace();
  const doc = data?.documents.find((d) => d.id === q.doc);
  const isTextDoc = doc?.kind === "markdown" || doc?.kind === "json";
  const { value, error, loading } = useDocument(isTextDoc ? q.doc : undefined);
  const parsedTrail =
    doc?.source === "documents" ? parseTrailDocPath(doc.path) : null;
  const staticUrl =
    parsedTrail && data
      ? trailFileUrl(parsedTrail.relDir, parsedTrail.relPath)
      : "";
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
        aria-describedby={undefined}
        className="w-[min(960px,calc(100vw-48px))] max-[760px]:top-6 max-[760px]:max-h-none max-[760px]:w-screen"
        initialFocus={() => {
          focus.current = window.document.activeElement as HTMLElement;
          return true;
        }}
        finalFocus={() => (focus.current?.isConnected ? focus.current : false)}
      >
        <SheetHeader className="pt-4 pr-12 pb-3 pl-7 max-[760px]:pt-3.5 max-[760px]:pl-5">
          <SheetTitle>{doc?.title ?? "文档"}</SheetTitle>
        </SheetHeader>
        <div
          ref={bodyRef}
          className="min-h-0 flex-1 overflow-auto px-7 pt-2 pb-7 max-[760px]:px-4 max-[760px]:pt-1.5 max-[760px]:pb-6"
        >
          {doc?.kind === "image" ? (
            <>
              <DocumentImage
                className="mx-auto mb-5"
                src={
                  staticUrl ||
                  readUrl(`assets/${doc.id}?snapshot=${data!.id}`)
                }
                alt={doc.title}
              />
              <Source document={doc} />
            </>
          ) : doc?.kind === "html" ? (
            !doc.readable || !staticUrl ? (
              <Empty title="该 HTML 文档暂不可预览">
                <p>
                  {doc.diagnostics[0]?.message ??
                    "文档体积超出限制或缺少有效静态文件路径。"}
                </p>
              </Empty>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <Source document={doc} />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    nativeButton={false}
                    render={
                      <a
                        href={staticUrl}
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
                  src={staticUrl}
                  title={doc.title}
                  referrerPolicy="no-referrer"
                  className="h-[calc(100dvh-180px)] min-h-[460px] w-full rounded-xl border border-border bg-background"
                />
              </div>
            )
          ) : doc?.kind === "unsupported" ? (
            <Empty title="此文件格式暂不支持在线预览">
              <p>
                文件 <code>{doc.path}</code>（{doc.bytes.toLocaleString()} B）暂不支持在工作台内直接渲染。
              </p>
            </Empty>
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
                <pre
                  tabIndex={0}
                  className="m-0 overflow-auto p-0 font-mono text-[13px] leading-[1.75] break-words whitespace-pre-wrap text-foreground"
                >
                  {value.body}
                </pre>
              ) : (
                <Markdown
                  body={value.body}
                  document={value.document}
                  className="of-prose"
                />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
