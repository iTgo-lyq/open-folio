import { SpecTrailError } from "./errors.ts";
import { resolvePrimaryWorktreeRoot, runGit } from "./git.ts";
import { isValidId, parseArchiveDirName } from "./schema.ts";
import { loadWorkspaceEnv } from "./storage/env.ts";
import type { EntityKind, WorkflowConfig } from "./types.ts";
import { isNonEmptyString, isValidHttpUrlNoCredentials } from "./validation.ts";

export const OPENFOLIO_URL_ENV_KEY = "OPENFOLIO_URL";
const DEFAULT_LINK_TIMEOUT_MS = 1_500;
const SHORT_WORKBENCH_PATH_RE = /^\/w\/[A-Za-z0-9_-]{22}$/;
const SHORT_SHARE_PATH_RE = /^\/s\/[A-Za-z0-9_-]{22}$/;
const SHORT_AGENT_PATH_RE = /^\/s\/[A-Za-z0-9_-]{22}\/agent$/;

export type OpenfolioLinkMode = "workbench" | "share";

export interface ShareLinksResult {
  webUrl: string;
  agentUrl: string;
  repository: string;
}

export interface WorkbenchLongLinkResult {
  webUrl: string;
  repository: string;
}

export interface ResolvedOpenfolioLink {
  mode: OpenfolioLinkMode;
  webUrl: string;
  agentUrl?: string;
  repository: string;
  shortened: boolean;
}

export interface LinkBatchHint {
  serverUnreachable?: boolean;
}

export interface EffectiveOpenfolioUrl {
  url: string;
  source: "env" | "workflow";
}

export function isReservedExampleHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "example.com" ||
    lower === "example.org" ||
    lower === "example.net" ||
    lower.endsWith(".example.com") ||
    lower.endsWith(".example.org") ||
    lower.endsWith(".example.net") ||
    lower.endsWith(".invalid")
  );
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
  if (value === "." || value === ".." || value.startsWith("__")) return false;
  if (value.includes("/") || value.includes("\\") || /[\u0000-\u001f\u007f?#]/.test(value)) return false;
  return true;
}

interface LinkBuildInput {
  openfolioUrl: string;
  openfolioUrlSource?: "env" | "workflow";
  repositoryUrl: string;
  integrationBranch: string;
  kind: EntityKind;
  trail: string;
  document?: string;
}

function validateLinkBuildInput(input: LinkBuildInput): {
  baseUrl: URL;
  basePath: string;
  repository: string;
} {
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
      message: `--doc 须为 Trail 第一层文件名（不含 /、..、__ 前缀或查询参数），收到 "${input.document}"。`,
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
      message: `当前代码仓 origin 远端地址（${input.repositoryUrl}）不是受支持的 HTTPS/SSH 托管仓库地址，无法生成 OpenFolio 链接。`,
    });
  }

  return {
    baseUrl,
    basePath: baseUrl.pathname.replace(/\/+$/, ""),
    repository,
  };
}

export function buildWorkbenchLongLink(input: LinkBuildInput): WorkbenchLongLinkResult {
  const { baseUrl, basePath, repository } = validateLinkBuildInput(input);
  const web = new URL(baseUrl.href);
  web.pathname = `${basePath}/open`;
  const params = new URLSearchParams({
    repository,
    kind: input.kind,
    trail: input.trail,
    integrationBranch: input.integrationBranch,
  });
  if (input.document) params.set("tdoc", input.document);
  web.search = params.toString();
  return {
    webUrl: web.href,
    repository,
  };
}

export function buildShareLinks(input: LinkBuildInput): ShareLinksResult {
  const { baseUrl, basePath, repository } = validateLinkBuildInput(input);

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

function joinSubpath(baseUrl: URL, basePath: string, relPath: string): string {
  const target = new URL(baseUrl.href);
  target.pathname = `${basePath}${relPath}`;
  target.search = "";
  target.hash = "";
  return target.href;
}

/**
 * Resolves an OpenFolio link for a Trail:
 * - Defaults to `"workbench"` mode (online short link `/w/<shortId>`, offline fallback `/open?...`).
 * - Supports `"share"` mode (online short links `/s/<shortId>` + `/s/<shortId>/agent`, offline fallback `/share?...` + `/share/agent?...`).
 * - Online shortening is best-effort with a short timeout and always falls back cleanly to the offline long URL.
 */
export async function resolveOpenfolioLink(
  input: LinkBuildInput & {
    mode?: OpenfolioLinkMode;
    offline?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    batchHint?: LinkBatchHint;
  },
): Promise<ResolvedOpenfolioLink> {
  const mode: OpenfolioLinkMode = input.mode ?? "workbench";
  const { baseUrl, basePath, repository } = validateLinkBuildInput(input);

  const fallback: ResolvedOpenfolioLink =
    mode === "share"
      ? {
          mode: "share",
          ...buildShareLinks(input),
          shortened: false,
        }
      : {
          mode: "workbench",
          ...buildWorkbenchLongLink(input),
          shortened: false,
        };

  if (
    input.offline ||
    input.batchHint?.serverUnreachable ||
    isReservedExampleHost(baseUrl.hostname)
  ) {
    return fallback;
  }

  const endpoint = new URL(baseUrl.href);
  endpoint.pathname = `${basePath}/api/cli/links`;
  endpoint.search = "";
  endpoint.hash = "";

  const timeoutSignal = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_LINK_TIMEOUT_MS);
  const signal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "SpecTrail-CLI",
      },
      body: JSON.stringify({
        mode,
        repository,
        kind: input.kind,
        trail: input.trail,
        integrationBranch: input.integrationBranch,
        ...(input.document ? { tdoc: input.document } : {}),
      }),
      redirect: "manual",
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fallback;
    }
    const payload = (await res.json()) as {
      mode?: unknown;
      web?: unknown;
      agent?: unknown;
    };
    if (
      mode === "workbench" &&
      typeof payload?.web === "string" &&
      SHORT_WORKBENCH_PATH_RE.test(payload.web)
    ) {
      return {
        mode: "workbench",
        webUrl: joinSubpath(baseUrl, basePath, payload.web),
        repository,
        shortened: true,
      };
    }
    if (
      mode === "share" &&
      typeof payload?.web === "string" &&
      SHORT_SHARE_PATH_RE.test(payload.web) &&
      typeof payload?.agent === "string" &&
      SHORT_AGENT_PATH_RE.test(payload.agent)
    ) {
      return {
        mode: "share",
        webUrl: joinSubpath(baseUrl, basePath, payload.web),
        agentUrl: joinSubpath(baseUrl, basePath, payload.agent),
        repository,
        shortened: true,
      };
    }
    return fallback;
  } catch {
    if (input.batchHint) {
      input.batchHint.serverUnreachable = true;
    }
    return fallback;
  }
}

/**
 * Best-effort async helper for `create` / `start` / `rename` / `status` / Multica outputs:
 * defaults to workbench short links with silent offline fallback, returning null cleanly when
 * `origin` is missing or points to a local file remote (e.g. offline test fixtures).
 */
export async function tryResolveRepoLink(
  repoRoot: string,
  workflow: WorkflowConfig,
  target: {
    kind: EntityKind;
    trail: string;
    document?: string;
    mode?: OpenfolioLinkMode;
    offline?: boolean;
    timeoutMs?: number;
  },
  batchHint?: LinkBatchHint,
): Promise<ResolvedOpenfolioLink | null> {
  const res = runGit(repoRoot, ["remote", "get-url", "origin"], { allowNonZero: true });
  if (res.status !== 0 || !res.stdout.trim()) return null;
  try {
    const effective = resolveEffectiveOpenfolioUrl(repoRoot, workflow.openfolioUrl);
    return await resolveOpenfolioLink({
      openfolioUrl: effective.url,
      openfolioUrlSource: effective.source,
      repositoryUrl: res.stdout.trim(),
      integrationBranch: workflow.integrationBranch,
      kind: target.kind,
      trail: target.trail,
      document: target.document,
      mode: target.mode ?? "workbench",
      offline: target.offline,
      timeoutMs: target.timeoutMs,
      batchHint,
    });
  } catch {
    return null;
  }
}
