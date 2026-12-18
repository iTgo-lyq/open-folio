import { SpecTrailError } from "./errors.ts";
import { resolvePrimaryWorktreeRoot, runGit } from "./git.ts";
import { isValidId, parseArchiveDirName } from "./schema.ts";
import { loadWorkspaceEnv } from "./storage/env.ts";
import type { EntityKind, WorkflowConfig } from "./types.ts";
import { isNonEmptyString, isValidHttpUrlNoCredentials } from "./validation.ts";

export const OPENFOLIO_URL_ENV_KEY = "OPENFOLIO_URL";

export interface ShareLinksResult {
  webUrl: string;
  agentUrl: string;
  repository: string;
}

export interface EffectiveOpenfolioUrl {
  url: string;
  source: "env" | "workflow";
}

/**
 * Resolves the effective OpenFolio base URL for a workspace:
 * non-empty `OPENFOLIO_URL` (`process.env` > `<repoRoot>/.env.local` > `<repoRoot>/.env` > `<primaryRoot>/.env.local` > `<primaryRoot>/.env`)
 * falls back to `.spectrail/workflow.json`'s `openfolioUrl`.
 */
export function resolveEffectiveOpenfolioUrl(
  repoRoot: string,
  workflowOpenfolioUrl: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): EffectiveOpenfolioUrl {
  const directOverride = processEnv[OPENFOLIO_URL_ENV_KEY]?.trim();
  if (directOverride) {
    return { url: directOverride, source: "env" };
  }
  const primaryRoot = resolvePrimaryWorktreeRoot(repoRoot);
  const env = loadWorkspaceEnv(repoRoot, primaryRoot, processEnv);
  const override = env[OPENFOLIO_URL_ENV_KEY]?.trim();
  if (override) {
    return { url: override, source: "env" };
  }
  return { url: workflowOpenfolioUrl, source: "workflow" };
}

const VALID_KINDS = new Set<EntityKind>(["topic", "change", "spike"]);

/**
 * Normalizes a Git remote URL (SSH or HTTPS) into a canonical credential-free HTTPS repository URL.
 * Returns null for unsupported local/file remotes or malformed URLs.
 */
export function normalizeCodeRepoWebUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  let normalizedInput = trimmed;
  const scpMatch = /^(?:git@|ssh:\/\/git@)([A-Za-z0-9.-]+)[:/]([^?#]+)$/.exec(trimmed);
  if (scpMatch && scpMatch[1] && scpMatch[2]) {
    normalizedInput = `https://${scpMatch[1]}/${scpMatch[2]}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalizedInput);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash
  ) {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\.git\/?$/, "").replace(/\/+$/, "");
  if (!/^\/[\w.-]+\/[\w.-]+$/.test(cleanPath)) return null;
  return `https://${parsed.hostname.toLowerCase()}${cleanPath}`;
}

export function isSafeFirstLevelDocName(value: unknown): value is string {
  if (!isNonEmptyString(value) || value !== value.trim() || value.length > 256) return false;
  if (value === "." || value === "..") return false;
  if (value.includes("/") || value.includes("\\") || /[\u0000-\u001f\u007f?#]/.test(value)) return false;
  return true;
}

export function buildShareLinks(input: {
  openfolioUrl: string;
  openfolioUrlSource?: "env" | "workflow";
  repositoryUrl: string;
  integrationBranch: string;
  kind: EntityKind;
  trail: string;
  document?: string;
}): ShareLinksResult {
  if (!VALID_KINDS.has(input.kind)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--kind 必须为 change | topic | spike，收到 "${String(input.kind)}"。`,
    });
  }
  if (!isValidId(input.trail) && !parseArchiveDirName(input.trail)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `Trail 标识 "${input.trail}" 必须为小写 kebab-case 或 YYYY-MM-DD-<id>。`,
    });
  }
  if (input.document !== undefined && !isSafeFirstLevelDocName(input.document)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--doc 须为 Trail 第一层文件名（不含 /、.. 或查询参数），收到 "${input.document}"。`,
    });
  }

  const urlLabel =
    input.openfolioUrlSource === "env"
      ? `环境配置 ${OPENFOLIO_URL_ENV_KEY}`
      : "workflow.json 中的 openfolioUrl";

  if (!isValidHttpUrlNoCredentials(input.openfolioUrl)) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `${urlLabel} 须为不含凭据的 http/https 地址。`,
    });
  }
  const baseUrl = new URL(input.openfolioUrl);
  if (baseUrl.search || baseUrl.hash) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `${urlLabel} 不能包含查询参数或片段（#）。`,
    });
  }

  const repository = normalizeCodeRepoWebUrl(input.repositoryUrl);
  if (!repository) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `当前代码仓 origin 远端地址（${input.repositoryUrl}）不是受支持的 HTTPS/SSH 托管仓库地址，无法生成分享链接。`,
    });
  }

  const basePath = baseUrl.pathname.replace(/\/+$/, "");

  const web = new URL(baseUrl.href);
  web.pathname = `${basePath}/share`;
  const webParams = new URLSearchParams({
    repository,
    kind: input.kind,
    trail: input.trail,
    integrationBranch: input.integrationBranch,
  });
  if (input.document) webParams.set("tdoc", input.document);
  web.search = webParams.toString();

  const agent = new URL(baseUrl.href);
  agent.pathname = `${basePath}/share/agent`;
  const agentParams = new URLSearchParams({
    repository,
    kind: input.kind,
    trail: input.trail,
    integrationBranch: input.integrationBranch,
  });
  if (input.document && /\.(?:md|markdown|json)$/i.test(input.document)) {
    agentParams.set("document", input.document);
  }
  agent.search = agentParams.toString();

  return {
    webUrl: web.href,
    agentUrl: agent.href,
    repository,
  };
}

/**
 * Best-effort helper for `create` / `start` / `status` outputs: returns null cleanly
 * when `origin` is missing or points to a local file remote (e.g. offline test fixtures).
 */
export function tryBuildRepoShareLinks(
  repoRoot: string,
  workflow: WorkflowConfig,
  target: { kind: EntityKind; trail: string; document?: string },
): ShareLinksResult | null {
  const res = runGit(repoRoot, ["remote", "get-url", "origin"], { allowNonZero: true });
  if (res.status !== 0 || !res.stdout.trim()) return null;
  try {
    const effective = resolveEffectiveOpenfolioUrl(repoRoot, workflow.openfolioUrl);
    return buildShareLinks({
      openfolioUrl: effective.url,
      openfolioUrlSource: effective.source,
      repositoryUrl: res.stdout.trim(),
      integrationBranch: workflow.integrationBranch,
      kind: target.kind,
      trail: target.trail,
      document: target.document,
    });
  } catch {
    return null;
  }
}
