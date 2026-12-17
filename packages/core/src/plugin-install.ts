import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SpecTrailError } from "./errors.ts";
import { withDirLock } from "./lock.ts";
import { isSafeRelativePath } from "./schema.ts";
import {
  DEFAULT_CLI_REL_PATH,
  PLUGIN_HOSTS,
  UPSTREAM_ORIGIN,
  compareSemver,
  getUserConfigPath,
  getUserPluginLockDir,
  isValidOrigin,
  isValidSemver,
  normalizeSafeRelativePath,
  parsePluginHostList,
  readUserConfig,
  writeUserConfig,
  type InstalledPluginState,
  type PluginHost,
  type UserConfig,
  type UserPluginConfig,
} from "./user-config.ts";

export const PLUGIN_NAME = "spectrail-trails";
export const CODEX_MARKETPLACE_NAME = "spectrail-local";

export const DEFAULT_CODEX_ENV_VARS = [
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "SPECTRAIL_CONFIG",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

export interface PluginMeta {
  schemaVersion: 1;
  name: string;
  origin: string;
  version: string;
  upstreamBaseVersion: string;
  cliPriority: string[];
  extraCodexEnvVars: string[];
}

export type PluginCheckState =
  | "none"
  | "config-error"
  | "unconfigured"
  | "disabled"
  | "auto-updated"
  | "auto-update-failed"
  | "up-to-date"
  | "upstream-ahead"
  | "upstream-ignored"
  | "non-preferred";

export interface PluginStatusSummary {
  state: PluginCheckState;
  configPath: string;
  available?: { origin: string; version: string; upstreamBaseVersion: string };
  installed?: InstalledPluginState;
  preferredOrigin?: string;
  ignoredUpstreamVersion?: string;
  warnings?: string[];
  error?: string;
}

export interface HostInstallResult {
  host: PluginHost;
  installDir: string;
  warnings: string[];
}

export type CodexRegisterRunner = (installDir: string) => { ok: boolean; warning?: string };

export interface PluginInstallOptions {
  homeDir?: string;
  runCodexRegister?: CodexRegisterRunner;
}

function dedupeCliPriority(items: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(items)) {
    for (const item of items) {
      if (!isSafeRelativePath(item)) {
        throw new SpecTrailError({
          code: "CONFIG_ERROR",
          message: `插件 meta.json 的 cliPriority 含非法路径：${String(item)}`,
        });
      }
      const norm = normalizeSafeRelativePath(item);
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
  }
  if (!seen.has(DEFAULT_CLI_REL_PATH)) {
    out.push(DEFAULT_CLI_REL_PATH);
  }
  return out;
}

export function validatePluginMeta(raw: unknown): { meta: PluginMeta | null; error: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { meta: null, error: "meta.json 必须是 JSON 对象。" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    return { meta: null, error: `不支持的插件 meta schemaVersion：${String(obj.schemaVersion)}` };
  }
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    return { meta: null, error: "插件 meta.name 必须是非空字符串。" };
  }
  if (!isValidOrigin(obj.origin)) {
    return { meta: null, error: "插件 meta.origin 必须是非空标识符。" };
  }
  if (!isValidSemver(obj.version)) {
    return { meta: null, error: `插件 meta.version 必须是合法 SemVer：${String(obj.version)}` };
  }
  if (!isValidSemver(obj.upstreamBaseVersion)) {
    return {
      meta: null,
      error: `插件 meta.upstreamBaseVersion 必须是合法 SemVer：${String(obj.upstreamBaseVersion)}`,
    };
  }
  let cliPriority: string[];
  try {
    cliPriority = dedupeCliPriority(obj.cliPriority);
  } catch (err) {
    return { meta: null, error: (err as Error).message };
  }
  const extraCodexEnvVars: string[] = [];
  if (obj.extraCodexEnvVars !== undefined) {
    if (!Array.isArray(obj.extraCodexEnvVars)) {
      return { meta: null, error: "插件 meta.extraCodexEnvVars 必须是字符串数组。" };
    }
    const seen = new Set<string>();
    for (const v of obj.extraCodexEnvVars) {
      if (typeof v !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) {
        return { meta: null, error: `插件 meta.extraCodexEnvVars 含非法环境变量名：${String(v)}` };
      }
      if (!seen.has(v)) {
        seen.add(v);
        extraCodexEnvVars.push(v);
      }
    }
  }
  return {
    meta: {
      schemaVersion: 1,
      name: obj.name.trim(),
      origin: obj.origin,
      version: obj.version,
      upstreamBaseVersion: obj.upstreamBaseVersion,
      cliPriority,
      extraCodexEnvVars,
    },
    error: null,
  };
}

export function readPluginMeta(filePath: string): { exists: boolean; meta: PluginMeta | null; error: string | null } {
  if (!existsSync(filePath)) {
    return { exists: false, meta: null, error: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    const { meta, error } = validatePluginMeta(parsed);
    return { exists: true, meta, error };
  } catch (err) {
    return { exists: true, meta: null, error: `读取 ${filePath} 失败：${(err as Error).message}` };
  }
}

export function getHostInstallDir(host: PluginHost, homeDir = homedir()): string {
  const home = resolve(homeDir);
  if (host === "antigravity") {
    return join(home, ".gemini", "config", "plugins", PLUGIN_NAME);
  }
  if (host === "codex") {
    return join(home, ".local", "share", PLUGIN_NAME, "codex");
  }
  return join(home, ".local", "share", PLUGIN_NAME, "claude");
}

export function getHostMetaPath(host: PluginHost, homeDir = homedir()): string {
  const dir = getHostInstallDir(host, homeDir);
  if (host === "codex") {
    return join(dir, "plugins", PLUGIN_NAME, "dist", "meta.json");
  }
  return join(dir, "dist", "meta.json");
}

function writeJsonFile(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// Use read+write instead of copyFileSync to avoid Linux 5.4 overlayfs copy_file_range hangs on small plugin files.
function copyFileContent(src: string, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, readFileSync(src));
}

function swapIntoPlace(stagedDir: string, targetDir: string): void {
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

function requireBundleFile(bundleDir: string, rel: string): string {
  const abs = join(bundleDir, rel);
  if (!existsSync(abs)) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `内置插件包缺少必要文件：${rel}`,
    });
  }
  return abs;
}

function defaultRunCodexRegister(installDir: string): { ok: boolean; warning?: string } {
  try {
    execFileSync("codex", ["plugin", "marketplace", "add", installDir], {
      stdio: "pipe",
      timeout: 15_000,
    });
    execFileSync("codex", ["plugin", "add", `${PLUGIN_NAME}@${CODEX_MARKETPLACE_NAME}`], {
      stdio: "pipe",
      timeout: 15_000,
    });
    return { ok: true };
  } catch (err) {
    const e = err as { code?: string; stderr?: Buffer | string; message?: string };
    const reason =
      e.code === "ENOENT"
        ? "未找到 codex 命令"
        : (typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") || e.message || "注册失败").trim();
    return {
      ok: false,
      warning: `Codex 插件文件已更新到 ${installDir}，但自动执行 codex 注册失败（${reason}）；请手动运行：codex plugin marketplace add "${installDir}" && codex plugin add ${PLUGIN_NAME}@${CODEX_MARKETPLACE_NAME}`,
    };
  }
}

function readAndValidateClaudeConfig(homeDir: string): {
  claudeConfigPath: string;
  data: Record<string, unknown>;
} {
  const claudeConfigPath = join(resolve(homeDir), ".claude.json");
  let data: Record<string, unknown> = {};

  if (existsSync(claudeConfigPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(claudeConfigPath, "utf8"));
    } catch (err) {
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        message: `无法解析 ${claudeConfigPath}（已拒绝覆盖，请先修复 JSON 格式）：${(err as Error).message}`,
      });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        message: `${claudeConfigPath} 根节点不是 JSON 对象（已拒绝覆盖）。`,
      });
    }
    data = { ...(parsed as Record<string, unknown>) };
  }

  const existingServers = data.mcpServers;
  if (
    existingServers !== undefined &&
    (!existingServers || typeof existingServers !== "object" || Array.isArray(existingServers))
  ) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `${claudeConfigPath} 的 mcpServers 字段不是对象（已拒绝覆盖）。`,
    });
  }
  return { claudeConfigPath, data };
}

function mergeClaudeMcpConfig(homeDir: string, serverAbsPath: string): void {
  const { claudeConfigPath, data } = readAndValidateClaudeConfig(homeDir);
  const existingServers = data.mcpServers as Record<string, unknown> | undefined;

  data.mcpServers = {
    ...existingServers,
    spectrail: {
      type: "stdio",
      command: "node",
      args: [serverAbsPath, "--host", "claude"],
      env: {},
    },
  };

  mkdirSync(dirname(claudeConfigPath), { recursive: true });
  const tmp = `${claudeConfigPath}.${process.pid}.${Date.now()}.tmp`;
  let renamed = false;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    renameSync(tmp, claudeConfigPath);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
}

function installSingleHost(
  bundleDir: string,
  meta: PluginMeta,
  host: PluginHost,
  options: PluginInstallOptions,
): HostInstallResult {
  const homeDir = options.homeDir ?? homedir();
  const targetDir = getHostInstallDir(host, homeDir);
  const stageDir = join(dirname(targetDir), `.${PLUGIN_NAME}.${host}.tmp-${process.pid}-${Date.now()}`);
  const warnings: string[] = [];

  mkdirSync(stageDir, { recursive: true });
  try {
    if (host === "antigravity") {
      mkdirSync(join(stageDir, "dist"), { recursive: true });
      mkdirSync(join(stageDir, "assets"), { recursive: true });
      mkdirSync(join(stageDir, "rules"), { recursive: true });

      copyFileContent(requireBundleFile(bundleDir, "server.mjs"), join(stageDir, "dist", "server.mjs"));
      copyFileContent(requireBundleFile(bundleDir, "hook.mjs"), join(stageDir, "dist", "hook.mjs"));
      copyFileContent(requireBundleFile(bundleDir, "ui.html"), join(stageDir, "dist", "ui.html"));
      copyFileContent(requireBundleFile(bundleDir, "logo.svg"), join(stageDir, "assets", "logo.svg"));
      copyFileContent(requireBundleFile(bundleDir, "AGENTS.md"), join(stageDir, "rules", "AGENTS.md"));
      copyFileContent(requireBundleFile(bundleDir, "README.md"), join(stageDir, "README.md"));
      writeJsonFile(join(stageDir, "dist", "meta.json"), meta);

      writeJsonFile(join(stageDir, "plugin.json"), {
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
      writeJsonFile(join(stageDir, "mcp_config.json"), {
        mcpServers: {
          trails: {
            command: "node",
            args: ["${PLUGIN_ROOT}/dist/server.mjs", "--host", "antigravity"],
            tools: {
              show_active_trails: { eager: true },
            },
          },
        },
      });
      writeJsonFile(join(stageDir, "hooks.json"), {
        "spectrail-fast-trigger": {
          SessionStart: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
          PreInvocation: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
          PostInvocation: [{ type: "command", command: "node ./dist/hook.mjs", timeout: 5 }],
        },
      });
      swapIntoPlace(stageDir, targetDir);
      return { host, installDir: targetDir, warnings };
    }

    if (host === "codex") {
      const pluginDir = join(stageDir, "plugins", PLUGIN_NAME);
      mkdirSync(join(pluginDir, "dist"), { recursive: true });
      mkdirSync(join(pluginDir, "assets"), { recursive: true });
      mkdirSync(join(pluginDir, ".codex-plugin"), { recursive: true });
      mkdirSync(join(stageDir, ".agents", "plugins"), { recursive: true });

      copyFileContent(requireBundleFile(bundleDir, "server.mjs"), join(pluginDir, "dist", "server.mjs"));
      copyFileContent(requireBundleFile(bundleDir, "ui.html"), join(pluginDir, "dist", "ui.html"));
      copyFileContent(requireBundleFile(bundleDir, "logo.svg"), join(pluginDir, "assets", "logo.svg"));
      copyFileContent(requireBundleFile(bundleDir, "CODEX.md"), join(pluginDir, "README.md"));
      writeJsonFile(join(pluginDir, "dist", "meta.json"), meta);

      writeJsonFile(join(stageDir, ".agents", "plugins", "marketplace.json"), {
        name: CODEX_MARKETPLACE_NAME,
        plugins: [
          {
            name: PLUGIN_NAME,
            source: { source: "local", path: `./plugins/${PLUGIN_NAME}` },
            category: "Productivity",
          },
        ],
      });
      writeJsonFile(join(pluginDir, ".codex-plugin", "plugin.json"), {
        name: PLUGIN_NAME,
        version: meta.version,
        description: "在输入框选择并引用当前工作区的 SpecTrail 任务，在对话面板中同步和检查任务。",
        interface: { displayName: "SpecTrail", logo: "./assets/logo.svg" },
        mcpServers: "./.mcp.json",
      });
      const envVars = [...new Set([...DEFAULT_CODEX_ENV_VARS, ...meta.extraCodexEnvVars])];
      const finalServerPath = join(targetDir, "plugins", PLUGIN_NAME, "dist", "server.mjs");
      writeJsonFile(join(pluginDir, ".mcp.json"), {
        mcpServers: {
          spectrail: {
            command: "node",
            args: [finalServerPath, "--host", "codex"],
            env_vars: envVars,
          },
        },
      });
      swapIntoPlace(stageDir, targetDir);

      const runner = options.runCodexRegister ?? defaultRunCodexRegister;
      const reg = runner(targetDir);
      if (!reg.ok && reg.warning) warnings.push(reg.warning);
      return { host, installDir: targetDir, warnings };
    }

    // Claude Code CLI (`--host claude` MCP resources)
    mkdirSync(join(stageDir, "dist"), { recursive: true });
    copyFileContent(requireBundleFile(bundleDir, "server.mjs"), join(stageDir, "dist", "server.mjs"));
    writeJsonFile(join(stageDir, "dist", "meta.json"), meta);
    const finalServerPath = join(targetDir, "dist", "server.mjs");
    // Pre-validate ~/.claude.json before swapping, then swap files first and atomically update ~/.claude.json.
    readAndValidateClaudeConfig(homeDir);
    swapIntoPlace(stageDir, targetDir);
    mergeClaudeMcpConfig(homeDir, finalServerPath);
    return { host, installDir: targetDir, warnings };
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

export function installBundledPluginToHosts(
  bundleDir: string,
  meta: PluginMeta,
  hosts: PluginHost[],
  options: PluginInstallOptions = {},
): HostInstallResult[] {
  const homeDir = options.homeDir ?? homedir();
  // Pre-validate ~/.claude.json before mutating any other host directory to avoid partial multi-host updates.
  if (hosts.includes("claude")) {
    readAndValidateClaudeConfig(homeDir);
  }
  const results: HostInstallResult[] = [];
  for (const host of hosts) {
    results.push(installSingleHost(bundleDir, meta, host, options));
  }
  return results;
}

function isHostInstallAligned(host: PluginHost, expected: { origin: string; version: string }, homeDir: string): boolean {
  const res = readPluginMeta(getHostMetaPath(host, homeDir));
  return Boolean(res.exists && res.meta && res.meta.origin === expected.origin && res.meta.version === expected.version);
}

function shouldAutoUpdatePreferred(
  repoMeta: PluginMeta,
  pluginCfg: UserPluginConfig,
  homeDir: string,
): boolean {
  const installed = pluginCfg.installed;
  if (!installed) return true;

  if (installed.origin === repoMeta.origin) {
    const cmp = compareSemver(repoMeta.version, installed.version);
    if (cmp > 0) return true;
    if (cmp === 0) {
      return pluginCfg.hosts.some((h) => !isHostInstallAligned(h, repoMeta, homeDir));
    }
    return false;
  }

  // Switching back to preferredOrigin from a forced non-preferred install:
  // only auto-switch when preferred source's upstreamBaseVersion catches up (>= installed.upstreamBaseVersion).
  return compareSemver(repoMeta.upstreamBaseVersion, installed.upstreamBaseVersion) >= 0;
}

export interface ReconcilePluginStatusOptions {
  bundleDir: string | null;
  configPath?: string;
  homeDir?: string;
  runCodexRegister?: CodexRegisterRunner;
}

export interface ReconcilePluginStatusResult {
  summary: PluginStatusSummary | null;
  statusLine?: string;
  actions: string[];
}

export async function reconcilePluginStatus(
  options: ReconcilePluginStatusOptions,
): Promise<ReconcilePluginStatusResult> {
  const configPath = getUserConfigPath(options.configPath);
  const homeDir = options.homeDir ?? homedir();
  const actions: string[] = [];

  if (!options.bundleDir) {
    return { summary: null, actions };
  }
  const metaRes = readPluginMeta(join(options.bundleDir, "meta.json"));
  if (!metaRes.exists || !metaRes.meta) {
    if (metaRes.error) {
      actions.push(`当前仓库内置插件元信息异常（${metaRes.error}），已跳过插件检查。`);
      return {
        summary: { state: "config-error", configPath, error: metaRes.error },
        actions,
      };
    }
    return { summary: null, actions };
  }

  const repoMeta = metaRes.meta;
  const available = {
    origin: repoMeta.origin,
    version: repoMeta.version,
    upstreamBaseVersion: repoMeta.upstreamBaseVersion,
  };

  const cfgRes = readUserConfig(configPath);
  if (cfgRes.error) {
    actions.push(`用户级插件配置异常（${configPath}：${cfgRes.error}），请先手动修复。`);
    return {
      summary: { state: "config-error", configPath, available, error: cfgRes.error },
      actions,
    };
  }

  const pluginCfg = cfgRes.config?.plugin;
  if (!pluginCfg) {
    actions.push(
      `尚未配置本机 SpecTrail 插件偏好（不会自动探测宿主）：请先询问用户是否需要安装插件及支持哪些宿主（${PLUGIN_HOSTS.join(" / ")}）；同意后运行 \`cli plugin install --hosts <列表>\`，不需要则运行 \`cli plugin disable\`。`,
    );
    return {
      summary: { state: "unconfigured", configPath, available },
      actions,
    };
  }

  if (!pluginCfg.enabled) {
    return {
      summary: {
        state: "disabled",
        configPath,
        available,
        preferredOrigin: pluginCfg.preferredOrigin,
        installed: pluginCfg.installed,
      },
      actions,
    };
  }

  // Case A: preferred origin -> auto-update when newer or host files missing
  if (repoMeta.origin === pluginCfg.preferredOrigin) {
    if (!shouldAutoUpdatePreferred(repoMeta, pluginCfg, homeDir)) {
      return {
        summary: {
          state: "up-to-date",
          configPath,
          available,
          preferredOrigin: pluginCfg.preferredOrigin,
          installed: pluginCfg.installed,
          ignoredUpstreamVersion: pluginCfg.ignoredUpstreamVersion,
        },
        actions,
      };
    }

    try {
      return await withDirLock(
        getUserPluginLockDir(configPath),
        () => {
          // Re-read inside lock to avoid double work under concurrency.
          const lockedCfgRes = readUserConfig(configPath);
          if (lockedCfgRes.error) {
            actions.push(`用户级插件配置异常（${configPath}：${lockedCfgRes.error}），请先手动修复。`);
            return {
              summary: {
                state: "config-error",
                configPath,
                available,
                error: lockedCfgRes.error,
              },
              actions,
            };
          }
          const latestCfg = lockedCfgRes.config?.plugin;
          if (!latestCfg) {
            actions.push(
              `尚未配置本机 SpecTrail 插件偏好（不会自动探测宿主）：请先询问用户是否需要安装插件及支持哪些宿主（${PLUGIN_HOSTS.join(" / ")}）；同意后运行 \`cli plugin install --hosts <列表>\`，不需要则运行 \`cli plugin disable\`。`,
            );
            return {
              summary: { state: "unconfigured", configPath, available },
              actions,
            };
          }
          if (!latestCfg.enabled) {
            return {
              summary: {
                state: "disabled",
                configPath,
                available,
                preferredOrigin: latestCfg.preferredOrigin,
                installed: latestCfg.installed,
              },
              actions,
            };
          }
          if (repoMeta.origin !== latestCfg.preferredOrigin) {
            return {
              summary: {
                state: "non-preferred",
                configPath,
                available,
                preferredOrigin: latestCfg.preferredOrigin,
                installed: latestCfg.installed,
                ignoredUpstreamVersion: latestCfg.ignoredUpstreamVersion,
              },
              actions,
            };
          }
          if (!shouldAutoUpdatePreferred(repoMeta, latestCfg, homeDir)) {
            return {
              summary: {
                state: "up-to-date",
                configPath,
                available,
                preferredOrigin: latestCfg.preferredOrigin,
                installed: latestCfg.installed,
                ignoredUpstreamVersion: latestCfg.ignoredUpstreamVersion,
              },
              actions,
            };
          }

          const results = installBundledPluginToHosts(options.bundleDir!, repoMeta, latestCfg.hosts, {
            homeDir,
            runCodexRegister: options.runCodexRegister,
          });
          const warnings = results.flatMap((r) => r.warnings);
          const nextInstalled: InstalledPluginState = {
            origin: repoMeta.origin,
            version: repoMeta.version,
            upstreamBaseVersion: repoMeta.upstreamBaseVersion,
            hosts: [...latestCfg.hosts],
            updatedAt: new Date().toISOString(),
          };
          const nextPlugin: UserPluginConfig = {
            enabled: true,
            hosts: [...latestCfg.hosts],
            preferredOrigin: latestCfg.preferredOrigin,
            ...(latestCfg.cliPriority ? { cliPriority: latestCfg.cliPriority } : {}),
            installed: nextInstalled,
            // Clear ignoredUpstreamVersion whenever an install/update succeeds.
          };
          writeUserConfig({ schemaVersion: 1, plugin: nextPlugin }, configPath);
          for (const w of warnings) actions.push(w);
          return {
            summary: {
              state: "auto-updated",
              configPath,
              available,
              preferredOrigin: nextPlugin.preferredOrigin,
              installed: nextInstalled,
              ...(warnings.length > 0 ? { warnings } : {}),
            },
            statusLine: `已自动更新 ${repoMeta.origin}@${repoMeta.version}（宿主：${latestCfg.hosts.join(", ")}；如需立即生效请在宿主重载插件）`,
            actions,
          };
        },
        5_000,
        "本机 SpecTrail 插件配置正被另一进程更新（获取锁超时），请稍后重试。",
      );
    } catch (err) {
      const msg = (err as Error).message || String(err);
      actions.push(`SpecTrail 插件自动更新失败（${msg}），可修复后运行 \`cli plugin install\` 重试。`);
      return {
        summary: {
          state: "auto-update-failed",
          configPath,
          available,
          preferredOrigin: pluginCfg.preferredOrigin,
          installed: pluginCfg.installed,
          ignoredUpstreamVersion: pluginCfg.ignoredUpstreamVersion,
          error: msg,
        },
        actions,
      };
    }
  }

  // Case B: non-preferred origin, current repo is upstream and ahead of installed upstreamBaseVersion
  const installed = pluginCfg.installed;
  if (
    repoMeta.origin === UPSTREAM_ORIGIN &&
    installed &&
    compareSemver(repoMeta.version, installed.upstreamBaseVersion) > 0
  ) {
    if (
      pluginCfg.ignoredUpstreamVersion &&
      compareSemver(repoMeta.version, pluginCfg.ignoredUpstreamVersion) <= 0
    ) {
      return {
        summary: {
          state: "upstream-ignored",
          configPath,
          available,
          preferredOrigin: pluginCfg.preferredOrigin,
          installed,
          ignoredUpstreamVersion: pluginCfg.ignoredUpstreamVersion,
        },
        actions,
      };
    }

    actions.push(
      `当前仓库上游插件版本为 \`${repoMeta.version}\`，高于已装偏好源 \`${installed.origin}@${installed.version}\` 所基于的上游版本 \`${installed.upstreamBaseVersion}\`：请询问用户是否更新（同步下游后更新、运行 \`cli plugin install --force\` 临时切到当前上游版本，或运行 \`cli plugin ignore-upstream ${repoMeta.version}\` 忽略此版本提醒）。`,
    );
    return {
      summary: {
        state: "upstream-ahead",
        configPath,
        available,
        preferredOrigin: pluginCfg.preferredOrigin,
        installed,
        ignoredUpstreamVersion: pluginCfg.ignoredUpstreamVersion,
      },
      actions,
    };
  }

  return {
    summary: {
      state: "non-preferred",
      configPath,
      available,
      preferredOrigin: pluginCfg.preferredOrigin,
      installed,
      ignoredUpstreamVersion: pluginCfg.ignoredUpstreamVersion,
    },
    actions,
  };
}

export interface InstallPluginCommandInput {
  bundleDir: string | null;
  hosts?: PluginHost[];
  preferredOrigin?: string;
  cliPriority?: string[];
  force?: boolean;
  configPath?: string;
  homeDir?: string;
  runCodexRegister?: CodexRegisterRunner;
}

export async function installPluginCommandAction(input: InstallPluginCommandInput): Promise<{
  configPath: string;
  meta: PluginMeta;
  installed: InstalledPluginState;
  preferredOrigin: string;
  cliPriority?: string[];
  results: HostInstallResult[];
  warnings: string[];
}> {
  if (!input.bundleDir) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: "当前仓库未包含内置插件包（缺少 `.agents/skills/spec-trail/plugin/meta.json`），无法安装。",
    });
  }
  const metaRes = readPluginMeta(join(input.bundleDir, "meta.json"));
  if (!metaRes.exists || !metaRes.meta) {
    throw new SpecTrailError({
      code: metaRes.exists ? "CONFIG_ERROR" : "NOT_FOUND",
      message: metaRes.error || "当前仓库缺少 `.agents/skills/spec-trail/plugin/meta.json`。",
    });
  }
  const repoMeta = metaRes.meta;
  const configPath = getUserConfigPath(input.configPath);
  const homeDir = input.homeDir ?? homedir();

  return withDirLock(
    getUserPluginLockDir(configPath),
    () => {
      const cfgRes = readUserConfig(configPath);
      if (cfgRes.error) {
        throw new SpecTrailError({
          code: "CONFIG_ERROR",
          message: `用户级插件配置损坏（${configPath}）：${cfgRes.error}`,
        });
      }
      const existing = cfgRes.config?.plugin;
      const hosts = input.hosts && input.hosts.length > 0 ? parsePluginHostList(input.hosts) : existing?.hosts ?? [];
      if (hosts.length === 0) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `请通过 --hosts 明确指定要安装的宿主（可选：${PLUGIN_HOSTS.join(", ")}），CLI 不会自动探测宿主。`,
        });
      }

      if (input.preferredOrigin !== undefined && !isValidOrigin(input.preferredOrigin)) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `非法 --preferred-origin：${input.preferredOrigin}`,
        });
      }

      const nextPreferred = input.preferredOrigin ?? existing?.preferredOrigin ?? repoMeta.origin;
      if (repoMeta.origin !== nextPreferred && !input.force) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `当前偏好源为 \`${nextPreferred}\`，与本仓库插件源 \`${repoMeta.origin}\` 不一致。如需临时覆盖安装请加 \`--force\`，或同时传 \`--preferred-origin ${repoMeta.origin}\` 切换偏好源。`,
        });
      }

      let nextCliPriority = existing?.cliPriority;
      if (input.cliPriority !== undefined) {
        const cleaned: string[] = [];
        const seen = new Set<string>();
        for (const p of input.cliPriority) {
          if (!isSafeRelativePath(p)) {
            throw new SpecTrailError({
              code: "INVALID_ARGS",
              message: `--cli-priority 含非法相对路径：${p}`,
            });
          }
          const norm = normalizeSafeRelativePath(p);
          if (!seen.has(norm)) {
            seen.add(norm);
            cleaned.push(norm);
          }
        }
        nextCliPriority = cleaned.length > 0 ? cleaned : undefined;
      }

      const results = installBundledPluginToHosts(input.bundleDir!, repoMeta, hosts, {
        homeDir,
        runCodexRegister: input.runCodexRegister,
      });
      const warnings = results.flatMap((r) => r.warnings);
      const installed: InstalledPluginState = {
        origin: repoMeta.origin,
        version: repoMeta.version,
        upstreamBaseVersion: repoMeta.upstreamBaseVersion,
        hosts,
        updatedAt: new Date().toISOString(),
      };
      const nextConfig: UserConfig = {
        schemaVersion: 1,
        plugin: {
          enabled: true,
          hosts,
          preferredOrigin: nextPreferred,
          ...(nextCliPriority ? { cliPriority: nextCliPriority } : {}),
          installed,
          // Always clear ignoredUpstreamVersion on any install/update.
        },
      };
      writeUserConfig(nextConfig, configPath);

      return {
        configPath,
        meta: repoMeta,
        installed,
        preferredOrigin: nextPreferred,
        cliPriority: nextCliPriority,
        results,
        warnings,
      };
    },
    5_000,
    "本机 SpecTrail 插件配置正被另一进程占用（获取锁超时），请稍后重试。",
  );
}

export async function disablePluginCommandAction(options: { configPath?: string } = {}): Promise<{
  configPath: string;
}> {
  const configPath = getUserConfigPath(options.configPath);
  return withDirLock(getUserPluginLockDir(configPath), () => {
    const cfgRes = readUserConfig(configPath);
    if (cfgRes.error) {
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        message: `用户级插件配置损坏（${configPath}）：${cfgRes.error}`,
      });
    }
    const prev = cfgRes.config?.plugin;
    const nextConfig: UserConfig = {
      schemaVersion: 1,
      plugin: {
        enabled: false,
        hosts: [],
        ...(prev?.preferredOrigin ? { preferredOrigin: prev.preferredOrigin } : {}),
        ...(prev?.cliPriority ? { cliPriority: prev.cliPriority } : {}),
        ...(prev?.installed ? { installed: prev.installed } : {}),
      },
    };
    writeUserConfig(nextConfig, configPath);
    return { configPath };
  });
}

export async function ignoreUpstreamCommandAction(
  version: string,
  options: { configPath?: string } = {},
): Promise<{ configPath: string; ignoredUpstreamVersion: string }> {
  if (!isValidSemver(version)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `版本号必须是合法 SemVer：${version}`,
    });
  }
  const configPath = getUserConfigPath(options.configPath);
  return withDirLock(getUserPluginLockDir(configPath), () => {
    const cfgRes = readUserConfig(configPath);
    if (cfgRes.error) {
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        message: `用户级插件配置损坏（${configPath}）：${cfgRes.error}`,
      });
    }
    const prev = cfgRes.config?.plugin;
    if (!prev || !prev.enabled) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: "尚未启用 SpecTrail 插件，无需忽略上游版本提醒。",
      });
    }
    writeUserConfig(
      {
        schemaVersion: 1,
        plugin: {
          ...prev,
          ignoredUpstreamVersion: version,
        },
      },
      configPath,
    );
    return { configPath, ignoredUpstreamVersion: version };
  });
}

export function inspectPluginCommandAction(options: {
  bundleDir: string | null;
  configPath?: string;
  homeDir?: string;
}): {
  configPath: string;
  configExists: boolean;
  configError: string | null;
  config: UserPluginConfig | null;
  available: PluginMeta | null;
  availableError: string | null;
  hostStatus: Array<{
    host: PluginHost;
    installDir: string;
    installedMeta: PluginMeta | null;
  }>;
} {
  const configPath = getUserConfigPath(options.configPath);
  const homeDir = options.homeDir ?? homedir();
  const cfgRes = readUserConfig(configPath);
  const metaRes = options.bundleDir
    ? readPluginMeta(join(options.bundleDir, "meta.json"))
    : { exists: false, meta: null, error: null };

  const hostStatus = PLUGIN_HOSTS.map((host) => {
    const installDir = getHostInstallDir(host, homeDir);
    const hostMeta = readPluginMeta(getHostMetaPath(host, homeDir));
    return {
      host,
      installDir,
      installedMeta: hostMeta.meta,
    };
  });

  return {
    configPath,
    configExists: cfgRes.exists,
    configError: cfgRes.error,
    config: cfgRes.config?.plugin ?? null,
    available: metaRes.meta,
    availableError: metaRes.error,
    hostStatus,
  };
}
