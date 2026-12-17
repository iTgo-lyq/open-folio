import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_NAME = "spectrail-trails";
const PLUGIN_PKG_DIR = join(ROOT, "packages", "plugin");
const DEFAULT_OUT_DIR = join(PLUGIN_PKG_DIR, "dist", PLUGIN_NAME);
const GLOBAL_INSTALL_DIR = join(homedir(), ".gemini", "config", "plugins", PLUGIN_NAME);

// Root package.json is the sole version source of truth.
const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
if (typeof rootPkg.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(rootPkg.version)) {
  console.error(`Invalid root package.json version: ${String(rootPkg.version)}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let shouldInstall = false;
let outDir = DEFAULT_OUT_DIR;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--install") {
    shouldInstall = true;
  } else if (arg === "--out" && args[i + 1]) {
    outDir = resolve(args[++i]);
  }
}

function swapIntoPlace(stagedDir, targetDir) {
  mkdirSync(dirname(targetDir), { recursive: true });
  const backupDir = `${targetDir}.old-${process.pid}-${Date.now()}`;
  const hadOld = existsSync(targetDir);
  if (hadOld) renameSync(targetDir, backupDir);
  try {
    renameSync(stagedDir, targetDir);
    if (hadOld) rmSync(backupDir, { recursive: true, force: true });
  } catch (err) {
    if (hadOld && existsSync(backupDir) && !existsSync(targetDir)) {
      renameSync(backupDir, targetDir);
    }
    throw err;
  }
}

const stagedDir = join(dirname(outDir), `.${PLUGIN_NAME}.tmp-${process.pid}-${Date.now()}`);
mkdirSync(join(stagedDir, "dist"), { recursive: true });
mkdirSync(join(stagedDir, "assets"), { recursive: true });
mkdirSync(join(stagedDir, "rules"), { recursive: true });

try {
  // 1. Bundle stdio MCP server (ESM, self-contained)
  await build({
    entryPoints: [join(PLUGIN_PKG_DIR, "src", "server.ts")],
    outfile: join(stagedDir, "dist", "server.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    charset: "utf8",
    legalComments: "none",
    define: {
      __PLUGIN_VERSION__: JSON.stringify(rootPkg.version),
    },
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });

  // 2. Bundle PreInvocation fast-path & prefetch hook (zero external deps)
  await build({
    entryPoints: [join(PLUGIN_PKG_DIR, "src", "hook.ts")],
    outfile: join(stagedDir, "dist", "hook.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    charset: "utf8",
    legalComments: "none",
  });

  // 3. Bundle browser client (IIFE) and inline into single-file inline.html
  const clientRes = await build({
    entryPoints: [join(PLUGIN_PKG_DIR, "src", "client.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    target: "es2022",
    charset: "utf8",
    legalComments: "none",
    minify: true,
    define: {
      __PLUGIN_VERSION__: JSON.stringify(rootPkg.version),
    },
  });

  const clientCode = clientRes.outputFiles[0].text;
  const template = readFileSync(join(PLUGIN_PKG_DIR, "src", "template.html"), "utf8");
  const safeScript = clientCode.replace(/<\/script/gi, "<\\/script");
  const inlineHtml = template.replace("/*__INLINE_SCRIPT__*/", () => safeScript);
  writeFileSync(join(stagedDir, "dist", "inline.html"), inlineHtml, "utf8");

  // 3. Copy static plugin assets, rules, and docs
  copyFileSync(join(PLUGIN_PKG_DIR, "assets", "logo.svg"), join(stagedDir, "assets", "logo.svg"));
  copyFileSync(join(PLUGIN_PKG_DIR, "rules", "AGENTS.md"), join(stagedDir, "rules", "AGENTS.md"));
  copyFileSync(join(PLUGIN_PKG_DIR, "README.md"), join(stagedDir, "README.md"));

  // 4. Emit plugin.json & mcp_config.json
  const pluginManifest = {
    name: PLUGIN_NAME,
    displayName: "SpecTrail",
    version: rootPkg.version,
    description:
      "通过右侧 SpecTrail 辅助面板或对话中 @SpecTrail 同步并展示当前仓库进行中与待合入的 SpecTrail（Change / Topic / Spike），支持手动与可见自动刷新、一键确认现状及单选附加为上下文芯片。",
    logo: "assets/logo.svg",
    suggestedPrompts: [
      "@SpecTrail",
      "@SpecTrail 看看当前进行中的任务",
      "@SpecTrail 检查当前活跃 Change 与待合入项",
    ],
  };
  writeFileSync(
    join(stagedDir, "plugin.json"),
    `${JSON.stringify(pluginManifest, null, 2)}\n`,
    "utf8"
  );

  const mcpConfig = {
    mcpServers: {
      trails: {
        command: "node",
        args: ["${PLUGIN_ROOT}/dist/server.mjs"],
        tools: {
          show_active_trails: {
            eager: true,
          },
        },
      },
    },
  };
  writeFileSync(
    join(stagedDir, "mcp_config.json"),
    `${JSON.stringify(mcpConfig, null, 2)}\n`,
    "utf8"
  );

  const hooksConfig = {
    "spectrail-fast-trigger": {
      SessionStart: [
        {
          type: "command",
          command: "node ./dist/hook.mjs",
          timeout: 5,
        },
      ],
      PreInvocation: [
        {
          type: "command",
          command: "node ./dist/hook.mjs",
          timeout: 5,
        },
      ],
      PostInvocation: [
        {
          type: "command",
          command: "node ./dist/hook.mjs",
          timeout: 5,
        },
      ],
    },
  };
  writeFileSync(
    join(stagedDir, "hooks.json"),
    `${JSON.stringify(hooksConfig, null, 2)}\n`,
    "utf8"
  );

  swapIntoPlace(stagedDir, outDir);

  const serverKiB = (statSync(join(outDir, "dist", "server.mjs")).size / 1024).toFixed(1);
  const hookKiB = (statSync(join(outDir, "dist", "hook.mjs")).size / 1024).toFixed(1);
  const htmlKiB = (statSync(join(outDir, "dist", "inline.html")).size / 1024).toFixed(1);
  console.log(`Built ${PLUGIN_NAME} (v${rootPkg.version}) -> ${outDir} (server.mjs ${serverKiB} KiB, hook.mjs ${hookKiB} KiB, inline.html ${htmlKiB} KiB)`);

  if (shouldInstall) {
    const installStage = join(dirname(GLOBAL_INSTALL_DIR), `.${PLUGIN_NAME}.install-${process.pid}-${Date.now()}`);
    cpSync(outDir, installStage, { recursive: true });
    try {
      swapIntoPlace(installStage, GLOBAL_INSTALL_DIR);
    } catch (err) {
      rmSync(installStage, { recursive: true, force: true });
      throw err;
    }
    console.log(`Installed ${PLUGIN_NAME} (v${rootPkg.version}) -> ${GLOBAL_INSTALL_DIR}`);
  }
} catch (err) {
  rmSync(stagedDir, { recursive: true, force: true });
  throw err;
}
