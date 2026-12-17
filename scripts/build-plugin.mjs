import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CODEX_MARKETPLACE_NAME,
  DEFAULT_CODEX_ENV_VARS,
  PLUGIN_NAME,
  getUserPluginLockDir,
  installBundledPluginToHosts,
  withDirLock,
} from "../packages/core/src/index.ts";
import { buildUnifiedPluginBundle } from "./lib/build-plugin-bundle.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_PKG_DIR = join(ROOT, "packages", "plugin");
const args = process.argv.slice(2);

const host = args.includes("--codex") ? "codex" : args.includes("--claude") ? "claude" : "antigravity";
const shouldInstall = args.includes("--install");
let outDir = join(PLUGIN_PKG_DIR, "dist", host === "antigravity" ? PLUGIN_NAME : host);

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out" && args[i + 1]) {
    outDir = resolve(args[++i]);
  }
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function copyFileContent(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, readFileSync(src));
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

function emitHostLayout(bundleDir, meta, targetHost, targetDir) {
  const staged = join(dirname(targetDir), `.${PLUGIN_NAME}.${targetHost}.tmp-${process.pid}-${Date.now()}`);
  mkdirSync(staged, { recursive: true });
  try {
    if (targetHost === "antigravity") {
      mkdirSync(join(staged, "dist"), { recursive: true });
      mkdirSync(join(staged, "assets"), { recursive: true });
      mkdirSync(join(staged, "rules"), { recursive: true });
      copyFileContent(join(bundleDir, "server.mjs"), join(staged, "dist", "server.mjs"));
      copyFileContent(join(bundleDir, "hook.mjs"), join(staged, "dist", "hook.mjs"));
      copyFileContent(join(bundleDir, "ui.html"), join(staged, "dist", "ui.html"));
      copyFileContent(join(bundleDir, "meta.json"), join(staged, "dist", "meta.json"));
      copyFileContent(join(bundleDir, "logo.svg"), join(staged, "assets", "logo.svg"));
      copyFileContent(join(bundleDir, "AGENTS.md"), join(staged, "rules", "AGENTS.md"));
      copyFileContent(join(bundleDir, "README.md"), join(staged, "README.md"));
      writeJson(join(staged, "plugin.json"), {
        name: meta.name,
        displayName: "SpecTrail",
        version: meta.version,
        description:
          "通过右侧 SpecTrail 辅助面板或对话中 @SpecTrail 同步并展示当前仓库进行中与待合入的 SpecTrail（Change / Topic / Spike），支持手动与可见自动刷新、一键确认现状及单选附加为上下文芯片。",
        logo: "assets/logo.svg",
        suggestedPrompts: [
          "@SpecTrail",
          "@SpecTrail 看看当前进行中的任务",
          "@SpecTrail 检查当前活跃 Change 与待合入项",
        ],
      });
      writeJson(join(staged, "mcp_config.json"), {
        mcpServers: {
          trails: {
            command: "node",
            args: ["${PLUGIN_ROOT}/dist/server.mjs", "--host", "antigravity"],
            tools: { show_active_trails: { eager: true } },
          },
        },
      });
      writeJson(join(staged, "hooks.json"), {
        "spectrail-fast-trigger": {
          SessionStart: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
          PreInvocation: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
          PostInvocation: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
        },
      });
    } else if (targetHost === "codex") {
      const pluginDir = join(staged, "plugins", PLUGIN_NAME);
      mkdirSync(join(pluginDir, "dist"), { recursive: true });
      mkdirSync(join(pluginDir, "assets"), { recursive: true });
      mkdirSync(join(pluginDir, ".codex-plugin"), { recursive: true });
      mkdirSync(join(staged, ".agents", "plugins"), { recursive: true });
      copyFileContent(join(bundleDir, "server.mjs"), join(pluginDir, "dist", "server.mjs"));
      copyFileContent(join(bundleDir, "ui.html"), join(pluginDir, "dist", "ui.html"));
      copyFileContent(join(bundleDir, "meta.json"), join(pluginDir, "dist", "meta.json"));
      copyFileContent(join(bundleDir, "logo.svg"), join(pluginDir, "assets", "logo.svg"));
      copyFileContent(join(bundleDir, "CODEX.md"), join(pluginDir, "README.md"));
      writeJson(join(staged, ".agents", "plugins", "marketplace.json"), {
        name: CODEX_MARKETPLACE_NAME,
        plugins: [
          {
            name: PLUGIN_NAME,
            source: { source: "local", path: `./plugins/${PLUGIN_NAME}` },
            category: "Productivity",
          },
        ],
      });
      writeJson(join(pluginDir, ".codex-plugin", "plugin.json"), {
        name: PLUGIN_NAME,
        version: meta.version,
        description: "在输入框选择并引用当前工作区的 SpecTrail 任务，在对话面板中同步和检查任务。",
        interface: { displayName: "SpecTrail", logo: "./assets/logo.svg" },
        mcpServers: "./.mcp.json",
      });
      const envVars = [...new Set([...DEFAULT_CODEX_ENV_VARS, ...meta.extraCodexEnvVars])];
      writeJson(join(pluginDir, ".mcp.json"), {
        mcpServers: {
          spectrail: {
            command: "node",
            args: [join(targetDir, "plugins", PLUGIN_NAME, "dist", "server.mjs"), "--host", "codex"],
            env_vars: envVars,
          },
        },
      });
    } else {
      mkdirSync(join(staged, "dist"), { recursive: true });
      copyFileContent(join(bundleDir, "server.mjs"), join(staged, "dist", "server.mjs"));
      copyFileContent(join(bundleDir, "meta.json"), join(staged, "dist", "meta.json"));
    }
    swapIntoPlace(staged, targetDir);
  } catch (err) {
    rmSync(staged, { recursive: true, force: true });
    throw err;
  }
}

const bundleTmp = mkdtempSync(join(tmpdir(), "spectrail-plugin-bundle-"));
try {
  const { meta } = await buildUnifiedPluginBundle({ root: ROOT, outDir: bundleTmp });
  emitHostLayout(bundleTmp, meta, host, outDir);
  console.log(`Built ${PLUGIN_NAME} for ${host} (v${meta.version}, origin=${meta.origin}) -> ${outDir}`);

  if (shouldInstall) {
    const [res] = await withDirLock(getUserPluginLockDir(), () =>
      installBundledPluginToHosts(bundleTmp, meta, [host], { homeDir: homedir() }),
    );
    console.log(`Installed ${PLUGIN_NAME} for ${host} (v${meta.version}) -> ${res.installDir}`);
    for (const w of res.warnings) {
      console.warn(`Warning: ${w}`);
    }
  }
} finally {
  rmSync(bundleTmp, { recursive: true, force: true });
}
