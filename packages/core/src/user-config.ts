import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { SpecTrailError } from "./errors.ts";
import { isSafeRelativePath } from "./schema.ts";

export const PLUGIN_HOSTS = ["antigravity", "codex"] as const;
export type PluginHost = (typeof PLUGIN_HOSTS)[number];

export const DEFAULT_CLI_REL_PATH = ".agents/skills/spec-trail/cli.mjs";
export const UPSTREAM_ORIGIN = "upstream";

export interface InstalledPluginState {
  origin: string;
  version: string;
  upstreamBaseVersion: string;
  hosts: PluginHost[];
  updatedAt: string;
}

export interface UserPluginConfig {
  enabled: boolean;
  hosts: PluginHost[];
  preferredOrigin?: string;
  cliPriority?: string[];
  ignoredUpstreamVersion?: string;
  installed?: InstalledPluginState;
}

export interface UserUpdateCheckConfig {
  enabled?: boolean;
  ignoredVersion?: string;
}

export interface UserConfig {
  schemaVersion: 1;
  plugin?: UserPluginConfig;
  updateCheck?: UserUpdateCheckConfig;
}

export interface ReadUserConfigResult {
  exists: boolean;
  path: string;
  config: UserConfig | null;
  error: string | null;
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const HOST_SET = new Set<string>(PLUGIN_HOSTS);

export function isValidOrigin(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/\s/.test(value);
}

export function isValidSemver(value: unknown): value is string {
  return typeof value === "string" && SEMVER_RE.test(value);
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(version: string): ParsedSemver {
  const m = SEMVER_RE.exec(version);
  if (!m) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `非法 SemVer 版本号：${version}`,
    });
  }
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

/** SemVer 2.0 precedence comparison. Returns -1, 0, or 1. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const [x, y] of [
    [pa.major, pb.major],
    [pa.minor, pb.minor],
    [pa.patch, pb.patch],
  ] as const) {
    if (x !== y) return x < y ? -1 : 1;
  }

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const na = Number(ai);
      const nb = Number(bi);
      if (na !== nb) return na < nb ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

export function normalizeSafeRelativePath(value: string): string {
  return posix.normalize(value.trim().replaceAll("\\", "/"));
}

export function parsePluginHostList(values: unknown, label = "hosts"): PluginHost[] {
  if (!Array.isArray(values)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `${label} 必须是字符串数组。`,
    });
  }
  const out: PluginHost[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    if (typeof item !== "string" || !HOST_SET.has(item.trim())) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `不支持的宿主：${String(item)}（可选：${PLUGIN_HOSTS.join(", ")}）`,
      });
    }
    const host = item.trim() as PluginHost;
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}

export function getUserConfigPath(overridePath?: string): string {
  if (overridePath && overridePath.trim()) {
    return resolve(overridePath.trim());
  }
  const envPath = process.env.SPECTRAIL_CONFIG?.trim();
  if (envPath) {
    return resolve(envPath);
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? resolve(xdg) : join(homedir(), ".config");
  return join(base, "spectrail", "config.json");
}

export function getUserPluginLockDir(configPath?: string): string {
  return join(dirname(getUserConfigPath(configPath)), ".plugin.lock");
}

export function getUpdateCheckCachePath(configPath?: string): string {
  return join(dirname(getUserConfigPath(configPath)), "update-check.json");
}

function validateInstalledState(raw: unknown): { value?: InstalledPluginState; error?: string } {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "plugin.installed 必须是对象。" };
  }
  const obj = raw as Record<string, unknown>;
  if (!isValidOrigin(obj.origin)) return { error: "plugin.installed.origin 必须是非空标识符。" };
  if (!isValidSemver(obj.version)) return { error: "plugin.installed.version 必须是合法 SemVer。" };
  if (!isValidSemver(obj.upstreamBaseVersion)) {
    return { error: "plugin.installed.upstreamBaseVersion 必须是合法 SemVer。" };
  }
  if (!Array.isArray(obj.hosts)) return { error: "plugin.installed.hosts 必须是宿主数组。" };
  let hosts: PluginHost[];
  try {
    hosts = parsePluginHostList(obj.hosts, "plugin.installed.hosts");
  } catch (err) {
    return { error: (err as Error).message };
  }
  if (typeof obj.updatedAt !== "string" || !obj.updatedAt.trim()) {
    return { error: "plugin.installed.updatedAt 必须是非空时间字符串。" };
  }
  return {
    value: {
      origin: obj.origin,
      version: obj.version,
      upstreamBaseVersion: obj.upstreamBaseVersion,
      hosts,
      updatedAt: obj.updatedAt,
    },
  };
}

function validateUpdateCheckConfig(raw: unknown): { value?: UserUpdateCheckConfig; error?: string } {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "updateCheck 字段必须是对象。" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
    return { error: "updateCheck.enabled 必须是布尔值。" };
  }
  if (obj.ignoredVersion !== undefined && !isValidSemver(obj.ignoredVersion)) {
    return {
      error: `updateCheck.ignoredVersion 必须是合法 SemVer：${String(obj.ignoredVersion)}`,
    };
  }
  const out: UserUpdateCheckConfig = {};
  if (typeof obj.enabled === "boolean") out.enabled = obj.enabled;
  if (typeof obj.ignoredVersion === "string") out.ignoredVersion = obj.ignoredVersion;
  return { value: out };
}

export function validateUserConfig(raw: unknown): { config: UserConfig | null; error: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: null, error: "配置文件根节点必须是 JSON 对象。" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    return { config: null, error: `不支持的 schemaVersion：${String(obj.schemaVersion)}（期望 1）。` };
  }

  const updateCheckRes = validateUpdateCheckConfig(obj.updateCheck);
  if (updateCheckRes.error) {
    return { config: null, error: updateCheckRes.error };
  }

  if (obj.plugin === undefined) {
    return {
      config: {
        schemaVersion: 1,
        ...(updateCheckRes.value !== undefined ? { updateCheck: updateCheckRes.value } : {}),
      },
      error: null,
    };
  }

  if (!obj.plugin || typeof obj.plugin !== "object" || Array.isArray(obj.plugin)) {
    return { config: null, error: "plugin 字段必须是对象。" };
  }
  const p = obj.plugin as Record<string, unknown>;
  if (typeof p.enabled !== "boolean") {
    return { config: null, error: "plugin.enabled 必须是布尔值。" };
  }
  if (!Array.isArray(p.hosts)) {
    return { config: null, error: "plugin.hosts 必须是数组。" };
  }
  let hosts: PluginHost[];
  try {
    hosts = parsePluginHostList(p.hosts, "plugin.hosts");
  } catch (err) {
    return { config: null, error: (err as Error).message };
  }
  if (p.enabled && hosts.length === 0) {
    return { config: null, error: "plugin.enabled 为 true 时，plugin.hosts 不能为空。" };
  }
  if (p.enabled && !isValidOrigin(p.preferredOrigin)) {
    return { config: null, error: "plugin.enabled 为 true 时，plugin.preferredOrigin 必须是非空标识符。" };
  }
  if (p.preferredOrigin !== undefined && !isValidOrigin(p.preferredOrigin)) {
    return { config: null, error: "plugin.preferredOrigin 必须是非空标识符。" };
  }

  let cliPriority: string[] | undefined;
  if (p.cliPriority !== undefined) {
    if (!Array.isArray(p.cliPriority)) {
      return { config: null, error: "plugin.cliPriority 必须是相对路径字符串数组。" };
    }
    const seen = new Set<string>();
    cliPriority = [];
    for (const item of p.cliPriority) {
      if (!isSafeRelativePath(item)) {
        return { config: null, error: `plugin.cliPriority 含非法路径：${String(item)}` };
      }
      const norm = normalizeSafeRelativePath(item);
      if (!seen.has(norm)) {
        seen.add(norm);
        cliPriority.push(norm);
      }
    }
  }

  let ignoredUpstreamVersion: string | undefined;
  if (p.ignoredUpstreamVersion !== undefined) {
    if (!isValidSemver(p.ignoredUpstreamVersion)) {
      return {
        config: null,
        error: `plugin.ignoredUpstreamVersion 必须是合法 SemVer：${String(p.ignoredUpstreamVersion)}`,
      };
    }
    ignoredUpstreamVersion = p.ignoredUpstreamVersion;
  }

  const inst = validateInstalledState(p.installed);
  if (inst.error) {
    return { config: null, error: inst.error };
  }

  const pluginCfg: UserPluginConfig = {
    enabled: p.enabled,
    hosts,
    ...(typeof p.preferredOrigin === "string" ? { preferredOrigin: p.preferredOrigin } : {}),
    ...(cliPriority && cliPriority.length > 0 ? { cliPriority } : {}),
    ...(ignoredUpstreamVersion ? { ignoredUpstreamVersion } : {}),
    ...(inst.value ? { installed: inst.value } : {}),
  };

  return {
    config: {
      schemaVersion: 1,
      plugin: pluginCfg,
      ...(updateCheckRes.value !== undefined ? { updateCheck: updateCheckRes.value } : {}),
    },
    error: null,
  };
}

export function readUserConfig(overridePath?: string): ReadUserConfigResult {
  const path = getUserConfigPath(overridePath);
  if (!existsSync(path)) {
    return { exists: false, path, config: null, error: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      exists: true,
      path,
      config: null,
      error: `JSON 解析失败：${(err as Error).message}`,
    };
  }
  const { config, error } = validateUserConfig(parsed);
  return { exists: true, path, config, error };
}

export function writeUserConfig(config: UserConfig, overridePath?: string): string {
  const { config: validated, error } = validateUserConfig(config);
  if (!validated || error) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `无法写入用户配置：${error ?? "配置校验失败"}`,
    });
  }
  const path = getUserConfigPath(overridePath);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  let renamed = false;
  try {
    writeFileSync(tmp, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
    renameSync(tmp, path);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
  return path;
}
