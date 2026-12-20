import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  PLUGIN_HOSTS,
  SpecTrailError,
  disablePluginCommandAction,
  getRepoRoot,
  ignoreUpstreamCommandAction,
  inspectPluginCommandAction,
  installPluginCommandAction,
  parsePluginHostList,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../args.js";
import type { CliRuntime, CommandOutput } from "../context.js";

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * Resolves an asset path under the SpecTrail skill directory strictly within `repoRoot`
 * so invoking a CLI binary from outside `repoRoot` never leaks another repository's files.
 */
export function resolveRepoSkillAsset(repoRoot: string | null, relPath: string): string | null {
  if (!repoRoot) return null;
  const normRepo = canonicalPath(repoRoot);
  const entry = process.argv[1] ? canonicalPath(process.argv[1]) : null;

  if (entry && (entry === normRepo || entry.startsWith(`${normRepo}${sep}`))) {
    const sibling = join(dirname(entry), relPath);
    if (existsSync(sibling)) {
      return sibling;
    }
  }

  const defaultAsset = join(normRepo, ".agents", "skills", "spec-trail", relPath);
  if (existsSync(defaultAsset)) {
    return defaultAsset;
  }
  return null;
}

/**
 * Resolves the bundled `plugin/` directory strictly within `repoRoot` so invoking a
 * CLI binary from outside `repoRoot` never leaks another repository's plugin bundle.
 */
export function resolveBundledPluginDir(repoRoot: string | null): string | null {
  const metaPath = resolveRepoSkillAsset(repoRoot, join("plugin", "meta.json"));
  return metaPath ? dirname(metaPath) : null;
}

function tryGetRepoRoot(cwd: string): string | null {
  try {
    return getRepoRoot(cwd);
  } catch {
    return null;
  }
}

function splitCsvFlag(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function runPlugin(
  sub: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  if (!sub) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "缺少 plugin 子命令（可选：status | install | disable | ignore-upstream）。",
    });
  }

  const repoRoot = tryGetRepoRoot(runtime.cwd);
  const bundleDir = resolveBundledPluginDir(repoRoot);

  switch (sub) {
    case "status": {
      const parsed = parseFlags(argv, {});
      assertNoExtraPositionals(parsed, 0);
      const info = inspectPluginCommandAction({ bundleDir });
      const lines = ["# SpecTrail 插件状态", ""];
      lines.push(`- 用户配置：\`${info.configPath}\`（${info.configError ? `异常：${info.configError}` : info.configExists ? "已存在" : "未配置"}）`);
      if (info.config) {
        lines.push(`- 启用状态：${info.config.enabled ? "已启用" : "已禁用"}`);
        if (info.config.enabled) {
          lines.push(`- 已选宿主：${info.config.hosts.join(", ")}`);
          lines.push(`- 偏好源：\`${info.config.preferredOrigin}\``);
        }
        if (info.config.cliPriority && info.config.cliPriority.length > 0) {
          lines.push(`- CLI 探测优先级：${info.config.cliPriority.join(" -> ")}`);
        }
        if (info.config.installed) {
          lines.push(
            `- 已装记录：\`${info.config.installed.origin}@${info.config.installed.version}\`（上游基线 \`${info.config.installed.upstreamBaseVersion}\`，宿主：${info.config.installed.hosts.join(", ")}）`,
          );
        }
        if (info.config.ignoredUpstreamVersion) {
          lines.push(`- 已忽略上游提醒版本：\`${info.config.ignoredUpstreamVersion}\``);
        }
      }
      if (info.available) {
        lines.push(
          `- 当前仓库内置插件：\`${info.available.origin}@${info.available.version}\`（上游基线 \`${info.available.upstreamBaseVersion}\`）`,
        );
      } else if (info.availableError) {
        lines.push(`- 当前仓库内置插件：异常（${info.availableError}）`);
      } else {
        lines.push("- 当前仓库内置插件：无");
      }
      lines.push("- 本机各宿主安装快照：");
      for (const h of info.hostStatus) {
        const label = h.installedMeta
          ? `${h.installedMeta.origin}@${h.installedMeta.version}（上游基线 ${h.installedMeta.upstreamBaseVersion}）`
          : "未安装";
        lines.push(`  - ${h.host}：${label}`);
      }
      return {
        text: lines.join("\n"),
        json: { ok: true, ...info },
      };
    }

    case "install": {
      const parsed = parseFlags(argv, {
        hosts: { type: "string" },
        "preferred-origin": { type: "string" },
        "cli-priority": { type: "string" },
        force: { type: "boolean" },
      });
      assertNoExtraPositionals(parsed, 0);
      const hostsFlag = getStringFlag(parsed, "hosts");
      const hostsRaw = splitCsvFlag(hostsFlag);
      if (hostsFlag !== undefined && (!hostsRaw || hostsRaw.length === 0)) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `--hosts 不能为空（可选：${PLUGIN_HOSTS.join(", ")}）。`,
        });
      }
      const hosts = hostsRaw ? parsePluginHostList(hostsRaw, "--hosts") : undefined;
      const preferredOrigin = getStringFlag(parsed, "preferred-origin");
      const cliPriority = splitCsvFlag(getStringFlag(parsed, "cli-priority"));
      const force = getBoolFlag(parsed, "force");

      const res = await installPluginCommandAction({
        bundleDir,
        hosts,
        preferredOrigin,
        cliPriority,
        force,
      });

      const lines = [
        `已安装 SpecTrail 插件 \`${res.meta.origin}@${res.meta.version}\`（上游基线 \`${res.meta.upstreamBaseVersion}\`）`,
        `- 宿主：${res.installed.hosts.join(", ")}`,
        `- 偏好源：\`${res.preferredOrigin}\``,
        `- 配置文件：\`${res.configPath}\``,
        "- 提示：如需立即生效，请在对应宿主中重载或重启 SpecTrail 插件。",
      ];
      for (const w of res.warnings) {
        lines.push(`- 告警：${w}`);
      }
      return {
        text: lines.join("\n"),
        json: {
          ok: true,
          configPath: res.configPath,
          preferredOrigin: res.preferredOrigin,
          cliPriority: res.cliPriority ?? null,
          installed: res.installed,
          warnings: res.warnings,
        },
      };
    }

    case "disable": {
      const parsed = parseFlags(argv, {});
      assertNoExtraPositionals(parsed, 0);
      const res = await disablePluginCommandAction();
      return {
        text: `已禁用本机 SpecTrail 插件自动检查与安装（配置：\`${res.configPath}\`）。如需启用，可运行 \`cli plugin install --hosts ${PLUGIN_HOSTS.join(",")}\`。`,
        json: { ok: true, configPath: res.configPath, enabled: false },
      };
    }

    case "ignore-upstream": {
      const parsed = parseFlags(argv, {});
      assertNoExtraPositionals(parsed, 1);
      const version = parsed.positionals[0];
      if (!version) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: "缺少要忽略的上游版本号，用法：`cli plugin ignore-upstream <version>`。",
        });
      }
      const res = await ignoreUpstreamCommandAction(version);
      return {
        text: `已记录忽略上游插件版本 \`${res.ignoredUpstreamVersion}\` 提醒（发生任意插件更新后将自动清空）。`,
        json: {
          ok: true,
          configPath: res.configPath,
          ignoredUpstreamVersion: res.ignoredUpstreamVersion,
        },
      };
    }

    default:
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `未知 plugin 子命令：${sub}（可选：status | install | disable | ignore-upstream）`,
      });
  }
}
