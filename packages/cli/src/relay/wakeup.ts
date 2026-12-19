import { execFileSync } from "node:child_process";

const WAKEUP_CLI_TIMEOUT_MS = 15_000;

export type IssueWakeupInterval = "3m" | "5m" | "10m";

export interface IssueWakeupBackoffResult {
  updated: boolean;
  currentEvery: string;
  targetEvery: IssueWakeupInterval;
  warning?: string;
}

/**
 * Deterministic backoff schedule for Issue wakeup polls:
 *   Poll #1 (+3m)  -> stay "3m"  (next poll at +6m)
 *   Poll #2 (+6m)  -> update "5m" (next poll at +11m)
 *   Poll #3 (+11m) -> stay "5m"  (next poll at +16m)
 *   Poll #4 (+16m) -> update "10m" (next poll at +26m)
 *   Poll #5+       -> stay "10m" (+36m, +46m, ...)
 */
export function desiredIssueWakeupEvery(pollCount: number): IssueWakeupInterval {
  if (pollCount < 2) return "3m";
  if (pollCount < 4) return "5m";
  return "10m";
}

function readOptionalString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function formatExecError(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { stderr?: string | Buffer };
  const stderr =
    typeof e.stderr === "string"
      ? e.stderr.trim()
      : Buffer.isBuffer(e.stderr)
        ? e.stderr.toString("utf8").trim()
        : "";
  return stderr || (err instanceof Error ? err.message : String(err));
}

/**
 * Adjust an active Issue wakeup's `--every` interval using the current task's
 * own legal `MULTICA_CLI_PATH` and inherited `MULTICA_*` env. Never strips
 * `MULTICA_TOKEN` or reads host `~/.multica` profiles.
 *
 * Fail-open: returns a `warning` on error so `poll` remains `ok: true, state: "running"`
 * and retries the interval transition on the next poll.
 */
export function maybeBackoffIssueWakeup(params: {
  issueId: string;
  wakeupId: string;
  pollCount: number;
  currentEvery: string | null;
  fallbackInstruction: string;
  cwd: string;
}): IssueWakeupBackoffResult {
  const targetEvery = desiredIssueWakeupEvery(params.pollCount);
  const effectiveCurrent = params.currentEvery ?? "3m";

  if (targetEvery === effectiveCurrent) {
    return {
      updated: false,
      currentEvery: effectiveCurrent,
      targetEvery,
    };
  }

  const cliBin = process.env.MULTICA_CLI_PATH?.trim() || "multica";
  try {
    const rawGet = execFileSync(
      cliBin,
      ["issue", "wakeup", "get", params.issueId, params.wakeupId, "--output", "json"],
      {
        cwd: params.cwd,
        encoding: "utf8",
        timeout: WAKEUP_CLI_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const existing = JSON.parse(rawGet.trim()) as Record<string, unknown>;

    const instruction = readOptionalString(existing, "instruction") ?? params.fallbackInstruction;
    const expiresAt = readOptionalString(existing, "expires_at");
    const parentCommentId = readOptionalString(existing, "parent_comment_id", "parent_id");
    const agentId = readOptionalString(existing, "agent_id");
    const onTimeout = readOptionalString(existing, "on_timeout");
    const maxFires =
      typeof existing.max_fires === "number" &&
      Number.isInteger(existing.max_fires) &&
      existing.max_fires > 0
        ? existing.max_fires
        : null;

    const updateArgs = [
      "issue",
      "wakeup",
      "update",
      params.issueId,
      params.wakeupId,
      "--kind",
      "every",
      "--every",
      targetEvery,
      "--instruction",
      instruction,
    ];
    if (expiresAt) {
      updateArgs.push("--expires-at", expiresAt);
    } else {
      updateArgs.push("--expires-in", "48h");
    }
    if (parentCommentId) {
      updateArgs.push("--parent", parentCommentId);
    }
    if (agentId) {
      updateArgs.push("--agent-id", agentId);
    }
    if (maxFires !== null) {
      updateArgs.push("--max-fires", String(maxFires));
    }
    if (onTimeout) {
      updateArgs.push("--on-timeout", onTimeout);
    }
    updateArgs.push("--output", "json");

    execFileSync(cliBin, updateArgs, {
      cwd: params.cwd,
      encoding: "utf8",
      timeout: WAKEUP_CLI_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });

    return {
      updated: true,
      currentEvery: targetEvery,
      targetEvery,
    };
  } catch (err) {
    return {
      updated: false,
      currentEvery: effectiveCurrent,
      targetEvery,
      warning: formatExecError(err),
    };
  }
}
