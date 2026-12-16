"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Theme } from "@/lib/theme";
import { useTheme } from "./theme";
import styles from "./document.module.css";

type Props = {
  source: string;
  children: ReactNode;
  renderImage: (src: string) => ReactNode;
};

export function MermaidDiagram(props: Props) {
  const [theme] = useTheme();
  return <MermaidPreview key={theme} theme={theme} {...props} />;
}

function MermaidPreview({
  source,
  theme,
  children,
  renderImage,
}: Props & { theme: Theme }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [image, setImage] = useState<string | null>();

  useLayoutEffect(() => {
    function receive(event: MessageEvent) {
      const renderer = frame.current?.contentWindow;
      if (!renderer || event.source !== renderer || event.origin !== "null") {
        return;
      }
      if (event.data?.type === "mermaid-ready") {
        renderer.postMessage({ type: "render-mermaid", source, theme }, "*");
      }
      if (event.data?.type === "mermaid-result") {
        window.clearTimeout(timeout);
        const svg = event.data.svg;
        setImage(
          typeof svg === "string"
            ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)
            : null,
        );
      }
    }
    window.addEventListener("message", receive);
    const timeout = window.setTimeout(() => setImage(null), 20_000);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  }, [source, theme]);

  if (image === null) {
    return (
      <div className={styles.diagram}>
        <small>Mermaid 图表渲染失败，已显示源码。</small>
        {children}
      </div>
    );
  }

  return (
    <div className={styles.diagram}>
      {image ? (
        <>
          <div className={styles.diagramCanvas}>{renderImage(image)}</div>
          <details className={styles.diagramSource}>
            <summary>查看图表源码</summary>
            {children}
          </details>
        </>
      ) : (
        <>
          <span className={styles.diagramLoading} role="status">
            正在渲染 Mermaid 图表…
          </span>
          <iframe
            ref={frame}
            className={styles.diagramRenderer}
            src="/diagram-renderer"
            sandbox="allow-scripts"
            title="Mermaid 渲染器"
            aria-hidden="true"
            tabIndex={-1}
          />
        </>
      )}
    </div>
  );
}
