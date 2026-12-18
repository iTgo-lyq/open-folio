"use client";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Lightbox from "yet-another-react-lightbox";
import Inline from "yet-another-react-lightbox/plugins/inline";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import {
  ArrowUpRight,
  FileText,
  GitBranch,
  Hash,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@open-folio/ui/components/ui/dialog";
import {
  Empty as UiEmpty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@open-folio/ui/components/ui/empty";
import { cn } from "@open-folio/ui/lib/utils";
import {
  markdownWithoutFrontMatter,
  remarkHeadings,
  resolveDocumentLink,
  resolveExternalHttpsImageUrl,
} from "@/lib/markdown";
import type { DocumentRef, Snapshot } from "@/lib/model";
import { useWorkspace } from "./context";
import { MermaidDiagram } from "./mermaid-diagram";

export function Empty({
  title,
  children,
  icon = <FileText size={27} aria-hidden="true" />,
}: {
  title: string;
  children?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <UiEmpty>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
      </EmptyHeader>
      {children ? (
        <EmptyContent className="flex-col gap-3">{children}</EmptyContent>
      ) : null}
    </UiEmpty>
  );
}

export function Source({ document }: { document: DocumentRef }) {
  return (
    <div className="my-3 flex flex-wrap items-center gap-2 text-[11.5px] break-words text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <GitBranch size={13} aria-hidden="true" />
        {document.branch}
      </span>
      <span className="inline-flex items-center gap-1">
        <Hash size={13} aria-hidden="true" />
        <code
          title={document.commit}
          className="font-mono text-[11px] leading-[1.6]"
        >
          {document.commit.slice(0, 10)}
        </code>
      </span>
      <code className="basis-full font-mono text-[11px] leading-[1.6]">
        {document.path}
      </code>
    </div>
  );
}

const InsideDocumentLink = createContext(false);

export function DocumentImage({
  src,
  alt,
  loading,
  className,
  referrerPolicy = "no-referrer",
}: {
  src: string;
  alt: string;
  loading?: "lazy";
  className?: string;
  referrerPolicy?: React.HTMLAttributeReferrerPolicy;
}) {
  const linked = useContext(InsideDocumentLink);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;

  if (failed) {
    return (
      <span
        role="status"
        className="inline-block rounded-lg bg-surface-subtle px-3 py-2.5 text-xs text-muted-foreground"
      >
        图片加载失败：{alt || "无法加载图片"}
      </span>
    );
  }

  const image = (
    <img
      src={src}
      alt={alt}
      loading={loading}
      referrerPolicy={referrerPolicy}
      onError={() => setFailedSrc(src)}
      className="block h-auto max-w-full"
    />
  );
  if (linked) return image;

  return (
    <Dialog>
      <DialogTrigger
        render={
          <button
            type="button"
            className={cn(
              "block max-w-full cursor-zoom-in rounded-lg border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring",
              className,
            )}
            aria-label={alt ? `放大查看：${alt}` : "放大查看图片"}
          />
        }
      >
        {image}
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="of-lightbox of-glass h-[min(82dvh,780px)] max-h-[calc(100dvh-2.5rem)] w-[min(1120px,calc(100vw-2.5rem))] max-w-none gap-0 overflow-hidden rounded-3xl bg-glass p-0 shadow-[inset_0_1px_0_var(--glass-edge),inset_0_0_0_0.5px_var(--glass-line),var(--elevation-pop)] max-[760px]:h-[min(84dvh,640px)] max-[760px]:w-[calc(100vw-1.5rem)] max-[760px]:rounded-2xl"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{alt || "图片预览"}</DialogTitle>
        <Lightbox
          plugins={[Inline, Zoom]}
          slides={[{ src, alt }]}
          carousel={{ finite: true, preload: 0, imageProps: { referrerPolicy } }}
          styles={{
            container: { touchAction: "none", backgroundColor: "transparent" },
          }}
          zoom={{ maxZoomPixelRatio: 4, scrollToZoom: true }}
          labels={{ "Zoom in": "放大", "Zoom out": "缩小" }}
          render={{
            buttonPrev: () => null,
            buttonNext: () => null,
            iconError: () => <span role="status">图片加载失败</span>,
          }}
          toolbar={{
            buttons: [
              <DialogClose
                key="close"
                render={
                  <button
                    type="button"
                    className="yarl__button"
                    aria-label="关闭大图"
                    title="关闭大图"
                  />
                }
              >
                <X className="size-5" aria-hidden="true" />
              </DialogClose>,
            ],
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

type MarkdownContextValue = {
  document: DocumentRef;
  allowedPrefix: string | undefined;
  data: Snapshot | null;
  readUrl: (path: string) => string;
  follow: (href: string) => void;
};

const MarkdownRenderContext = createContext<MarkdownContextValue | null>(null);

function MarkdownPre({
  node,
  children,
  ...props
}: ComponentPropsWithoutRef<"pre"> & {
  node?: { children?: Array<{ type?: string; tagName?: string; properties?: { className?: unknown }; children?: Array<{ type?: string; value?: string }> }> };
}) {
  const code = node?.children?.[0];
  if (
    code?.type === "element" &&
    code.tagName === "code" &&
    Array.isArray(code.properties?.className) &&
    code.properties.className.includes("language-mermaid")
  ) {
    const source = (code.children ?? [])
      .map((part) => (part.type === "text" ? (part.value ?? "") : ""))
      .join("");
    return (
      <MermaidDiagram
        key={source}
        source={source}
        renderImage={(src) => <DocumentImage src={src} alt="Mermaid 图表" />}
      >
        <pre {...props}>{children}</pre>
      </MermaidDiagram>
    );
  }
  return <pre {...props}>{children}</pre>;
}

function MarkdownAnchor({
  href,
  children,
}: ComponentPropsWithoutRef<"a">) {
  const ctx = useContext(MarkdownRenderContext);
  if (!ctx) return <a href={href}>{children}</a>;
  const link = resolveDocumentLink(
    ctx.document.path,
    href ?? "",
    ctx.allowedPrefix,
  );
  const content = (
    <InsideDocumentLink.Provider value={true}>
      {children}
    </InsideDocumentLink.Provider>
  );
  return link.kind === "external" ? (
    <a href={link.url} target="_blank" rel="noopener noreferrer">
      {content}
      <ArrowUpRight
        size={11}
        className="ml-[3px] inline align-middle"
        aria-hidden="true"
      />
    </a>
  ) : (
    <a
      href={href || "#"}
      onClick={(e) => {
        e.preventDefault();
        ctx.follow(href ?? "");
      }}
    >
      {content}
    </a>
  );
}

function MarkdownImage({ src, alt }: ComponentPropsWithoutRef<"img">) {
  const ctx = useContext(MarkdownRenderContext);
  if (!ctx) return null;
  const rawSrc = typeof src === "string" ? src : "";
  const link = resolveDocumentLink(
    ctx.document.path,
    rawSrc,
    ctx.allowedPrefix,
  );
  const ref =
    link.kind === "internal"
      ? ctx.data?.documents.find(
          (d) =>
            d.path === link.path &&
            d.source === ctx.document.source &&
            d.branch === ctx.document.branch &&
            d.commit === ctx.document.commit &&
            d.kind === "image" &&
            d.readable,
        )
      : undefined;
  if (ref && ctx.data) {
    return (
      <DocumentImage
        alt={alt ?? ""}
        loading="lazy"
        src={ctx.readUrl(`assets/${ref.id}?snapshot=${ctx.data.id}`)}
      />
    );
  }
  const externalUrl = resolveExternalHttpsImageUrl(rawSrc);
  if (externalUrl) {
    return (
      <DocumentImage
        alt={alt ?? ""}
        loading="lazy"
        src={externalUrl}
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <span className="inline-block rounded-lg bg-surface-subtle px-3 py-2.5 text-xs text-muted-foreground">
      图片未预览：{alt || "仅支持同提交仓库图片或外部 HTTPS 图片"}
    </span>
  );
}

function MarkdownTable({
  children,
  ...props
}: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="my-4 overflow-x-auto rounded-[10px] shadow-[inset_0_0_0_0.5px_var(--input)]">
      <table {...props}>{children}</table>
    </div>
  );
}

function MarkdownInput(props: ComponentPropsWithoutRef<"input">) {
  return <input {...props} disabled />;
}

const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownPre as Components["pre"],
  a: MarkdownAnchor,
  img: MarkdownImage,
  table: MarkdownTable,
  input: MarkdownInput,
};

export function Markdown({
  body,
  document,
  className = "of-prose",
}: {
  body: string;
  className?: string;
  document: DocumentRef;
}) {
  const { data, openDocument, notice, nav, q, readUrl } = useWorkspace();
  const prose = useRef<HTMLDivElement>(null);

  const allowedPrefix =
    document.source === "code" ? data?.specsPath : undefined;

  const follow = useCallback(
    (href: string) => {
      const specsPrefix = data ? `${data.specsPath}/` : "";
      const hashAt = href.indexOf("#");
      const rawHrefPath = hashAt < 0 ? href : href.slice(0, hashAt);
      const rawHash =
        hashAt < 0 ? "" : decodeURIComponent(href.slice(hashAt + 1));

      if (document.source === "documents" && specsPrefix && rawHrefPath) {
        let cleaned = "";
        try {
          cleaned = decodeURIComponent(rawHrefPath).replace(
            /^(?:\.\.\/)+|^\/+/,
            "",
          );
        } catch {
          cleaned = "";
        }
        if (cleaned.startsWith(specsPrefix)) {
          const codeTarget = data?.documents.find(
            (d) => d.source === "code" && d.path === cleaned,
          );
          if (codeTarget) {
            if (!codeTarget.readable) {
              notice(
                codeTarget.diagnostics[0]?.message ?? "此文件不支持预览。",
              );
            } else {
              openDocument(codeTarget.id, rawHash);
            }
            return;
          }
        }
      }

      const link = resolveDocumentLink(document.path, href, allowedPrefix);
      if (link.kind !== "internal") {
        notice("此链接不在可读取的工程文档范围内。");
        return;
      }
      const target = data?.documents.find((d) => {
        if (d.path !== link.path) return false;
        if (specsPrefix && link.path.startsWith(specsPrefix)) {
          return d.source === "code";
        }
        return (
          d.source === document.source &&
          d.branch === document.branch &&
          d.commit === document.commit
        );
      });
      if (!target) {
        notice(`当前提交中找不到 ${link.path}`);
        return;
      }
      if (target.id === document.id) {
        const el = link.hash
          ? prose.current?.querySelector(`#${CSS.escape(link.hash)}`)
          : prose.current;
        if (el) el.scrollIntoView({ block: "start" });
        else if (link.hash) notice("当前文档中未找到该章节。");
        nav(q.doc ? { da: link.hash || null } : { anchor: link.hash || null });
      } else if (!target.readable) {
        notice(target.diagnostics[0]?.message ?? "此文件不支持预览。");
      } else {
        openDocument(target.id, link.hash);
      }
    },
    [data, document, allowedPrefix, openDocument, notice, nav, q.doc],
  );

  const contextValue = useMemo<MarkdownContextValue>(
    () => ({ document, allowedPrefix, data, readUrl, follow }),
    [document, allowedPrefix, data, readUrl, follow],
  );

  return (
    <MarkdownRenderContext.Provider value={contextValue}>
      <div className={className} ref={prose}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkHeadings]}
          skipHtml
          components={MARKDOWN_COMPONENTS}
        >
          {markdownWithoutFrontMatter(body)}
        </ReactMarkdown>
      </div>
    </MarkdownRenderContext.Provider>
  );
}
