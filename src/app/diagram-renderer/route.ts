import { version } from "mermaid/package.json";

export const dynamic = "force-static";

export function GET() {
  return new Response(
    `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Mermaid 渲染器</title>
<script defer src="/diagram-renderer/library?v=${version}"></script>
<script defer src="/mermaid-renderer.js"></script>
</head>
<body></body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": [
          "default-src 'none'",
          "frame-ancestors 'self'",
          "base-uri 'none'",
          "script-src 'self'",
          "style-src 'unsafe-inline'",
        ].join("; "),
      },
    },
  );
}
