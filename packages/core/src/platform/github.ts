import { execFileSync } from "node:child_process";
import { SpecTrailError } from "../errors.ts";
import { stripGitEnv } from "../git.ts";
import type { PlatformContext, PrLifecycleState, PrPlatformAdapter, PrStateResult } from "./types.ts";

function classifyGhError(
  stderr: string,
  errnoCode?: string,
): "AUTH_ERROR" | "NETWORK_ERROR" | "NOT_FOUND" | "PLATFORM_ERROR" {
  if (errnoCode === "ENOENT") return "PLATFORM_ERROR";
  const s = stderr.toLowerCase();
  if (
    s.includes("not logged into") ||
    s.includes("gh auth login") ||
    s.includes("http 401") ||
    s.includes("http 403") ||
    s.includes("authentication") ||
    s.includes("bad credentials")
  ) {
    return "AUTH_ERROR";
  }
  // Check specific NOT_FOUND before generic "could not resolve" network matcher!
  if (s.includes("http 404") || s.includes("could not resolve to a pullrequest") || s.includes("not found")) {
    return "NOT_FOUND";
  }
  if (
    s.includes("could not resolve") ||
    s.includes("connection refused") ||
    s.includes("timed out") ||
    s.includes("timeout") ||
    s.includes("dial tcp") ||
    s.includes("network") ||
    s.includes("eof")
  ) {
    return "NETWORK_ERROR";
  }
  return "PLATFORM_ERROR";
}

function runGh(args: string[], cwd: string): string {
  try {
    return execFileSync("gh", args, {
      cwd,
      env: { ...stripGitEnv(process.env), LC_ALL: "C", LANG: "C" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
  } catch (error: unknown) {
    const err = error as { code?: string; stderr?: string | Buffer; message?: string };
    const stderr = typeof err.stderr === "string" ? err.stderr : err.stderr?.toString("utf8") ?? err.message ?? "";
    if (err.code === "ENOENT") {
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        message: "未找到本机 `gh` CLI，无法查询或更新 GitHub PR 状态，请先安装并登录 `gh`（或替换平台适配器）。",
      });
    }
    const code = classifyGhError(stderr, err.code);
    throw new SpecTrailError({
      code,
      retryable: code === "NETWORK_ERROR",
      message: `GitHub PR 操作失败（gh ${args.join(" ")}）：${stderr.trim() || "未知错误"}`,
    });
  }
}

function isGitHubPrUrl(prUrl: string): boolean {
  try {
    const parsed = new URL(prUrl);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && /\/pull\/\d+(?:\/|$)/.test(parsed.pathname);
  } catch {
    return false;
  }
}

export const githubAdapter: PrPlatformAdapter = {
  id: "github",

  matches(prUrl: string): boolean {
    return isGitHubPrUrl(prUrl);
  },

  async getPrState(prUrl: string, ctx: PlatformContext): Promise<PrStateResult> {
    const raw = runGh(
      ["pr", "view", prUrl, "--json", "state,isDraft,headRefName,baseRefName,mergeCommit"],
      ctx.repoCwd ?? ctx.cwd,
    );
    let parsed: {
      state?: string;
      isDraft?: boolean;
      headRefName?: string;
      baseRefName?: string;
      mergeCommit?: { oid?: string } | null;
    };
    try {
      parsed = JSON.parse(raw) as {
        state?: string;
        isDraft?: boolean;
        headRefName?: string;
        baseRefName?: string;
        mergeCommit?: { oid?: string } | null;
      };
    } catch {
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        message: `无法解析 gh pr view 输出：${raw.trim()}`,
      });
    }
    const state = parsed.state?.toUpperCase();
    if (state !== "OPEN" && state !== "MERGED" && state !== "CLOSED") {
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        message: `无法识别的 PR 状态 "${parsed.state ?? ""}"（${prUrl}）`,
      });
    }
    const mergeCommit =
      typeof parsed.mergeCommit?.oid === "string" && parsed.mergeCommit.oid ? parsed.mergeCommit.oid : undefined;
    return {
      state: state as PrLifecycleState,
      isDraft: typeof parsed.isDraft === "boolean" ? parsed.isDraft : undefined,
      headBranch: typeof parsed.headRefName === "string" && parsed.headRefName ? parsed.headRefName : undefined,
      baseBranch: typeof parsed.baseRefName === "string" && parsed.baseRefName ? parsed.baseRefName : undefined,
      mergeCommit,
    };
  },

  async setPrDraft(prUrl: string, draft: boolean, ctx: PlatformContext): Promise<void> {
    const args = draft ? ["pr", "ready", "--undo", prUrl] : ["pr", "ready", prUrl];
    runGh(args, ctx.repoCwd ?? ctx.cwd);
  },
};
