"use client";
import { createContext, useContext, useRef } from "react";
import ReactMarkdown from "react-markdown";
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
} from "@/lib/markdown";
import type { DocumentRef } from "@/lib/model";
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
        <EmptyContent className="text-[13.5px] leading-relaxed text-foreground-secondary [&_p]:m-0">
          {children}
        </EmptyContent>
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
}: {
  src: string;
  alt: string;
  loading?: "lazy";
  className?: string;
}) {
  const linked = useContext(InsideDocumentLink);
  const image = (
    <img
      src={src}
      alt={alt}
      loading={loading}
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
        className="of-lightbox"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{alt || "图片预览"}</DialogTitle>
        <Lightbox
          plugins={[Inline, Zoom]}
          slides={[{ src, alt }]}
          carousel={{ finite: true, preload: 0 }}
          styles={{ container: { touchAction: "none" } }}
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
                <X aria-hidden="true" />
              </DialogClose>,
            ],
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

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

  const follow = (href: string) => {
    const specsPrefix = data ? `${data.specsPath}/` : "";
    const hashAt = href.indexOf("#");
    const rawHrefPath = hashAt < 0 ? href : href.slice(0, hashAt);
    const rawHash =
      hashAt < 0 ? "" : decodeURIComponent(href.slice(hashAt + 1));

    // Support direct or ../ relative links from Trail docs pointing into code-repo specsPath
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
  };

  return (
    <div className={className} ref={prose}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkHeadings]}
        skipHtml
        components={{
          pre: ({ node, children, ...props }) => {
            const code = node?.children[0];
            if (
              code?.type === "element" &&
              code.tagName === "code" &&
              Array.isArray(code.properties.className) &&
              code.properties.className.includes("language-mermaid")
            ) {
              const source = code.children
                .map((part) => (part.type === "text" ? part.value : ""))
                .join("");
              return (
                <MermaidDiagram
                  key={source}
                  source={source}
                  renderImage={(src) => (
                    <DocumentImage src={src} alt="Mermaid 图表" />
                  )}
                >
                  <pre {...props}>{children}</pre>
                </MermaidDiagram>
              );
            }
            return <pre {...props}>{children}</pre>;
          },
          a: ({ href, children }) => {
            const link = resolveDocumentLink(
              document.path,
              href ?? "",
              allowedPrefix,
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
                  follow(href ?? "");
                }}
              >
                {content}
              </a>
            );
          },
          img: ({ src, alt }) => {
            const link = resolveDocumentLink(
              document.path,
              typeof src === "string" ? src : "",
              allowedPrefix,
            );
            const ref =
              link.kind === "internal"
                ? data?.documents.find(
                    (d) =>
                      d.path === link.path &&
                      d.source === document.source &&
                      d.branch === document.branch &&
                      d.commit === document.commit &&
                      d.kind === "image" &&
                      d.readable,
                  )
                : undefined;
            return ref ? (
              <DocumentImage
                alt={alt ?? ""}
                loading="lazy"
                src={readUrl(`assets/${ref.id}?snapshot=${data!.id}`)}
              />
            ) : (
              <span className="inline-block rounded-lg bg-surface-subtle px-3 py-2.5 text-xs text-muted-foreground">
                图片未预览：{alt || "仅支持同一提交内的仓库图片"}
              </span>
            );
          },
          table: ({ children, ...props }) => (
            <div className="my-4 overflow-x-auto rounded-[10px] shadow-[inset_0_0_0_0.5px_var(--input)]">
              <table {...props}>{children}</table>
            </div>
          ),
          input: (props) => <input {...props} disabled />,
        }}
      >
        {markdownWithoutFrontMatter(body)}
      </ReactMarkdown>
    </div>
  );
}
