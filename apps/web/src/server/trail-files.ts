import "server-only";
import { AppError } from "./errors.ts";

export const TRAIL_FILE_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

export function mimeForTrailFile(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "application/octet-stream";
  const ext = base.slice(dot).toLowerCase();
  return TRAIL_FILE_MIME[ext] ?? "application/octet-stream";
}

export function validateTrailFileSegments(fileSegments: string[]): string {
  if (!fileSegments.length) {
    throw new AppError("INVALID_PARAMETER", "静态文件路径参数不完整。", 400);
  }
  for (const seg of fileSegments) {
    if (
      !seg ||
      seg === "." ||
      seg === ".." ||
      seg.includes("/") ||
      seg.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(seg)
    ) {
      throw new AppError("INVALID_PARAMETER", "静态文件路径包含非法段。", 400);
    }
  }
  return fileSegments.join("/");
}
