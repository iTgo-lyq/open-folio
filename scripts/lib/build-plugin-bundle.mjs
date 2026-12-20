import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(LIB_DIR, "..", "..");
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const DEFAULT_CLI_REL_PATH = ".agents/skills/spec-trail/cli.mjs";

function isStrictSafeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) return false;
  if (value.startsWith("/") || value.includes("\\") || /^[a-zA-Z]:/.test(value)) return false;
  const parts = value.split("/");
  return !parts.some((p) => p === "" || p === "." || p === "..");
}

function copyFileContent(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, readFileSync(src));
}

export function resolveDistributionMeta(rootPkg) {
  if (typeof rootPkg?.version !== "string" || !SEMVER_RE.test(rootPkg.version)) {
    throw new Error(`Invalid root package.json version: ${String(rootPkg?.version)}`);
  }
  const spectrail = rootPkg.spectrail && typeof rootPkg.spectrail === "object" ? rootPkg.spectrail : {};
  const origin =
    typeof spectrail.origin === "string" && spectrail.origin.trim().length > 0
      ? spectrail.origin.trim()
      : "upstream";
  if (/\s/.test(origin)) {
    throw new Error(`Invalid root package.json spectrail.origin: ${origin}`);
  }

  let upstreamBaseVersion;
  if (origin === "upstream") {
    upstreamBaseVersion =
      typeof spectrail.upstreamBaseVersion === "string" ? spectrail.upstreamBaseVersion : rootPkg.version;
  } else {
    if (typeof spectrail.upstreamBaseVersion !== "string" || !SEMVER_RE.test(spectrail.upstreamBaseVersion)) {
      throw new Error(
        `Downstream fork (spectrail.origin="${origin}") must explicitly declare a valid SemVer spectrail.upstreamBaseVersion in root package.json.`,
      );
    }
    upstreamBaseVersion = spectrail.upstreamBaseVersion;
  }
  if (!SEMVER_RE.test(upstreamBaseVersion)) {
    throw new Error(`Invalid spectrail.upstreamBaseVersion: ${String(upstreamBaseVersion)}`);
  }

  const cliPriority = [];
  const seenCli = new Set();
  if (Array.isArray(spectrail.cliPriority)) {
    for (const item of spectrail.cliPriority) {
      if (!isStrictSafeRelativePath(item)) {
        throw new Error(`Invalid spectrail.cliPriority entry: ${String(item)}`);
      }
      if (!seenCli.has(item)) {
        seenCli.add(item);
        cliPriority.push(item);
      }
    }
  }
  if (!seenCli.has(DEFAULT_CLI_REL_PATH)) {
    cliPriority.push(DEFAULT_CLI_REL_PATH);
  }

  const extraCodexEnvVars = [];
  const seenEnv = new Set();
  if (Array.isArray(spectrail.extraCodexEnvVars)) {
    for (const v of spectrail.extraCodexEnvVars) {
      if (typeof v !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) {
        throw new Error(`Invalid spectrail.extraCodexEnvVars entry: ${String(v)}`);
      }
      if (!seenEnv.has(v)) {
        seenEnv.add(v);
        extraCodexEnvVars.push(v);
      }
    }
  }

  let updateCheckUrl;
  if (spectrail.updateCheckUrl !== undefined) {
    if (typeof spectrail.updateCheckUrl !== "string" || spectrail.updateCheckUrl.trim().length === 0 || spectrail.updateCheckUrl.trim().length > 2048) {
      throw new Error(`Invalid spectrail.updateCheckUrl: ${String(spectrail.updateCheckUrl)}`);
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(spectrail.updateCheckUrl.trim());
    } catch {
      throw new Error(`Invalid spectrail.updateCheckUrl: ${String(spectrail.updateCheckUrl)}`);
    }
    if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.username || parsedUrl.password) {
      throw new Error(`Invalid spectrail.updateCheckUrl (must be http/https without credentials): ${String(spectrail.updateCheckUrl)}`);
    }
    updateCheckUrl = parsedUrl.toString();
  }

  return {
    schemaVersion: 1,
    name: "spectrail-trails",
    origin,
    version: rootPkg.version,
    upstreamBaseVersion,
    cliPriority,
    extraCodexEnvVars,
    ...(updateCheckUrl ? { updateCheckUrl } : {}),
  };
}

/**
 * Builds the unified, unminified, zero-zod/ajv multi-host SpecTrail plugin bundle
 * directly into `outDir` (server.mjs, hook.mjs, ui.html, meta.json, assets & docs).
 */
export async function buildUnifiedPluginBundle({ root = DEFAULT_ROOT, outDir, rootPkgOverride } = {}) {
  const rootPkg = rootPkgOverride ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const meta = resolveDistributionMeta(rootPkg);
  const pluginPkgDir = join(root, "packages", "plugin");

  mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [join(pluginPkgDir, "src", "entry.ts")],
    outfile: join(outDir, "server.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    charset: "utf8",
    minify: false,
    legalComments: "none",
    define: {
      __PLUGIN_VERSION__: JSON.stringify(meta.version),
    },
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });

  await build({
    entryPoints: [join(pluginPkgDir, "src", "hook.ts")],
    outfile: join(outDir, "hook.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    charset: "utf8",
    minify: false,
    legalComments: "none",
  });

  const clientRes = await build({
    entryPoints: [join(pluginPkgDir, "src", "client.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    target: "es2022",
    charset: "utf8",
    minify: false,
    legalComments: "none",
    define: {
      __PLUGIN_VERSION__: JSON.stringify(meta.version),
    },
  });

  const clientCode = clientRes.outputFiles[0].text;
  const template = readFileSync(join(pluginPkgDir, "src", "template.html"), "utf8");
  const safeScript = clientCode.replace(/<\/script/gi, "<\\/script");
  const uiHtml = template.replace("/*__INLINE_SCRIPT__*/", () => safeScript);
  writeFileSync(join(outDir, "ui.html"), uiHtml, "utf8");

  copyFileContent(join(pluginPkgDir, "assets", "logo.svg"), join(outDir, "logo.svg"));
  copyFileContent(join(pluginPkgDir, "rules", "AGENTS.md"), join(outDir, "AGENTS.md"));
  copyFileContent(join(pluginPkgDir, "README.md"), join(outDir, "README.md"));
  copyFileContent(join(pluginPkgDir, "CODEX.md"), join(outDir, "CODEX.md"));
  const { updateCheckUrl: _omitUpdateCheckUrl, ...pluginMeta } = meta;
  writeFileSync(join(outDir, "meta.json"), `${JSON.stringify(pluginMeta, null, 2)}\n`, "utf8");

  return { meta, outDir };
}
