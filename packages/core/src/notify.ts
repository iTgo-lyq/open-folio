import { runGit } from "./git.ts";
import { normalizeCodeRepoWebUrl, resolveEffectiveOpenfolioUrl } from "./share.ts";
import { isValidHttpUrlNoCredentials } from "./validation.ts";

const DEFAULT_NOTIFY_TIMEOUT_MS = 1_500;

export interface NotifyOpenfolioOptions {
  repoRoot: string;
  workflowOpenfolioUrl: string;
  integrationBranch: string;
  timeoutMs?: number;
  processEnv?: NodeJS.ProcessEnv;
}

function isReservedExampleHost(hostname: string): boolean {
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
 * Best-effort, fire-and-wait-briefly wake-up call to OpenFolio's unauthenticated
 * `POST /api/sync/notify` endpoint after a successful doc-repo push.
 * Always fails open silently (never throws, never writes to stdout/stderr).
 */
export async function notifyOpenfolioSync(options: NotifyOpenfolioOptions): Promise<void> {
  const {
    repoRoot,
    workflowOpenfolioUrl,
    integrationBranch,
    timeoutMs = DEFAULT_NOTIFY_TIMEOUT_MS,
    processEnv = process.env,
  } = options;

  try {
    const effective = resolveEffectiveOpenfolioUrl(repoRoot, workflowOpenfolioUrl, processEnv);
    if (!effective.url || !isValidHttpUrlNoCredentials(effective.url)) return;

    const baseUrl = new URL(effective.url);
    if (baseUrl.search || baseUrl.hash || isReservedExampleHost(baseUrl.hostname)) return;

    const originRes = runGit(repoRoot, ["remote", "get-url", "origin"], { allowNonZero: true });
    if (originRes.status !== 0 || !originRes.stdout.trim()) return;

    const repository = normalizeCodeRepoWebUrl(originRes.stdout.trim());
    if (!repository) return;

    const basePath = baseUrl.pathname.replace(/\/+$/, "");
    const endpoint = new URL(baseUrl.href);
    endpoint.pathname = `${basePath}/api/sync/notify`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "SpecTrail-CLI",
      },
      body: JSON.stringify({
        repository,
        integrationBranch,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel().catch(() => {});
  } catch {
    // Silent best-effort notification: never block or fail CLI pushes.
  }
}
