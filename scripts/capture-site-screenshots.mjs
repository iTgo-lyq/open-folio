#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "..");
const distDir = path.join(repoRoot, "apps/site/dist");

const CAPTURE_TARGETS = ["trails-board", "specs-reader", "trail-overview"];
const THEMES = ["light", "dark"];
const LANGS = ["zh", "en"];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function parseArgs(argv) {
  let outDir = path.join(os.tmpdir(), "open-folio-site-shots");
  let skipBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      console.log(`Usage: node scripts/capture-site-screenshots.mjs [options]

Capture deterministic 2x light/dark & zh/en workbench screenshots from apps/site/dist.

Options:
  --out <dir>     Output directory (default: ${outDir})
  --skip-build    Skip running 'pnpm --filter @open-folio/site build' before capture
  -h, --help      Show this help`);
      process.exit(0);
    }
    if (arg === "--skip-build") {
      skipBuild = true;
      continue;
    }
    if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--out requires a directory path");
      }
      outDir = path.resolve(next);
      i += 1;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { outDir, skipBuild };
}

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of ["playwright", "playwright-core"]) {
    try {
      return req(candidate);
    } catch {
      // Try global npm root next
    }
  }

  try {
    const globalRoot = execFileSync("npm", ["root", "-g"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (globalRoot) {
      for (const candidate of ["playwright", "playwright-core"]) {
        const target = path.join(globalRoot, candidate);
        if (fs.existsSync(target)) {
          return req(target);
        }
      }
    }
  } catch {
    // Fall through to explicit actionable error
  }

  throw new Error(
    "Playwright is not installed locally or globally.\n" +
      "Install it before running capture:site:\n" +
      "  npm install -g playwright && playwright install chromium",
  );
}

function startStaticServer(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    if (!relPath || relPath.endsWith("/")) {
      relPath = path.join(relPath, "index.html");
    }

    const filePath = path.resolve(resolvedRoot, relPath);
    if (
      filePath !== resolvedRoot &&
      !filePath.startsWith(resolvedRoot + path.sep)
    ) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to resolve ephemeral HTTP server port"));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  const { outDir, skipBuild } = parseArgs(process.argv.slice(2));

  if (!skipBuild) {
    const res = spawnSync("pnpm", ["--filter", "@open-folio/site", "build"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
    if (res.error) {
      throw new Error(`Failed to execute pnpm build: ${res.error.message}`);
    }
    if (res.status !== 0) {
      process.exit(res.status ?? 1);
    }
  }

  const indexFile = path.join(distDir, "index.html");
  if (!fs.existsSync(indexFile)) {
    throw new Error(
      `Missing built site artifact at ${indexFile}. Run 'pnpm build:site' first.`,
    );
  }

  const { chromium } = loadPlaywright();
  fs.mkdirSync(outDir, { recursive: true });

  const { server, baseUrl } = await startStaticServer(distDir);
  let browser = null;
  const captured = [];

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") pageErrors.push(msg.text());
    });

    for (const target of CAPTURE_TARGETS) {
      for (const theme of THEMES) {
        for (const lang of LANGS) {
          const url = `${baseUrl}/?capture=${target}&theme=${theme}&lang=${lang}`;
          await page.goto(url, { waitUntil: "networkidle" });

          const selector = `[data-capture-root="${target}"]`;
          await page.locator(selector).waitFor({ state: "visible" });
          await page.waitForFunction(
            (expectDark) =>
              document.documentElement.classList.contains("dark") === expectDark,
            theme === "dark",
          );
          await page.evaluate(async () => {
            if (document.fonts?.ready) await document.fonts.ready;
            await new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
          });

          const filename = `${target}-${theme}-${lang}.png`;
          const outPath = path.join(outDir, filename);
          await page.locator(selector).screenshot({ path: outPath });
          captured.push(outPath);
        }
      }
    }

    if (pageErrors.length > 0) {
      throw new Error(
        `Capture completed with runtime errors:\n- ${pageErrors.join("\n- ")}`,
      );
    }

    console.log(`Captured ${captured.length} screenshots in ${outDir}:`);
    for (const file of captured) {
      console.log(`  ${file}`);
    }
    console.log(
      `\nUpload to object storage:\n  node .agents/skills/spec-trail/cli.mjs media upload ${captured.join(" ")} --rm`,
    );
  } finally {
    try {
      if (browser) {
        await browser.close();
      }
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
