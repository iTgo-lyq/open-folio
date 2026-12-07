(() => {
  const origin = location.origin;
  const maxTextSize = 50_000;
  const palettes = {
    light: {
      mainBkg: "#fffdfb",
      primaryColor: "#fffdfb",
      primaryBorderColor: "#c5b6a9",
      primaryTextColor: "#272321",
      lineColor: "#826d5f",
      edgeLabelBackground: "#f8f8f6",
      clusterBkg: "#f2efeb",
      clusterBorder: "#d7cec5",
      tertiaryColor: "#f2efeb",
      textColor: "#272321",
    },
    dark: {
      darkMode: true,
      mainBkg: "#292525",
      primaryColor: "#292525",
      primaryBorderColor: "#79675c",
      primaryTextColor: "#f4e9e3",
      lineColor: "#c5a18a",
      edgeLabelBackground: "#19191b",
      clusterBkg: "#252224",
      clusterBorder: "#534741",
      tertiaryColor: "#252224",
      textColor: "#f4e9e3",
    },
  };

  function openFlowchartArrowheads(svg) {
    for (const marker of svg.querySelectorAll("marker[id]")) {
      const point = /-point(?:Start|End)(-margin)?(?:_.+)?$/.exec(marker.id);
      if (!point) continue;

      marker.setAttribute("viewBox", "0 0 11 10");
      marker.setAttribute("markerWidth", "11");
      marker.setAttribute("markerHeight", "10");
      marker.setAttribute("refX", "8.5");
      marker.setAttribute("refY", "5");
      marker.setAttribute("orient", "auto-start-reverse");

      const arrow = svg.ownerDocument.createElementNS(svg.namespaceURI, "path");
      const stroke = marker.firstElementChild?.getAttribute("stroke");
      if (stroke) arrow.setAttribute("stroke", stroke);
      // The margin marker covers the 4px Mermaid reserves at a pointed end.
      const shaft = point[1] ? " M4.5 5 H8.5" : "";
      arrow.setAttribute("d", "M1.5 1.5 L8.5 5 L1.5 8.5" + shaft);
      arrow.setAttribute("fill", "none");
      arrow.setAttribute("stroke-width", "1.25");
      arrow.setAttribute("stroke-linecap", "round");
      arrow.setAttribute("stroke-linejoin", "round");
      marker.replaceChildren(arrow);
    }
  }

  async function render(source, theme) {
    if (!source.trim() || source.length > maxTextSize) return null;
    const mermaid = globalThis.mermaid;
    const palette = palettes[theme];
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      htmlLabels: false,
      maxTextSize,
      layout: "elk",
      look: "neo",
      theme: "base",
      fontFamily:
        'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
      themeVariables: { ...palette, fontSize: "14px" },
      themeCSS: `
        .node[data-look="neo"] > rect.basic {
          rx: 7px;
          stroke: ${palette.primaryBorderColor};
          filter: none;
        }
        .cluster[data-look="neo"] > rect {
          rx: 12px;
          stroke: ${palette.clusterBorder};
          filter: none;
        }
        .flowchart-link.edge-thickness-normal {
          stroke-width: 1.28px;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
      `,
    });
    const { svg, diagramType } = await mermaid.render(
      "openfolio-diagram",
      source,
    );
    const result = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = result.documentElement;
    if (root.localName !== "svg") return null;
    root.style.backgroundColor = palette.edgeLabelBackground;
    if (diagramType.startsWith("flowchart")) openFlowchartArrowheads(root);

    // Mermaid sizes its inline SVG to its parent. An image needs intrinsic dimensions.
    const viewBox = root.getAttribute("viewBox")?.split(/\s+/).map(Number);
    if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) {
      root.setAttribute("width", String(Math.ceil(viewBox[2])));
      root.setAttribute("height", String(Math.ceil(viewBox[3])));
    }
    return new XMLSerializer().serializeToString(root);
  }

  async function receive(event) {
    if (event.source !== parent || event.origin !== origin) return;
    const { type, source, theme } = event.data ?? {};
    if (
      type !== "render-mermaid" ||
      typeof source !== "string" ||
      (theme !== "light" && theme !== "dark")
    )
      return;

    window.removeEventListener("message", receive);
    const svg = await render(source, theme).catch(() => null);
    parent.postMessage({ type: "mermaid-result", svg }, origin);
  }

  if (window === parent) return;
  window.addEventListener("message", receive);
  parent.postMessage({ type: "mermaid-ready" }, origin);
})();
