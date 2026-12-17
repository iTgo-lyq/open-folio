import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRepoCliPath } from "./trails.ts";

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_DATA =
  process.env.PLUGIN_DATA ||
  join(homedir(), ".gemini", "antigravity", "plugin_data", "spectrail-trails");
const PREFETCH_DIR = join(PLUGIN_DATA, "prefetch");
const SESSIONS_FILE = join(PLUGIN_DATA, "sessions.json");

interface HookInput {
  hookEventName?: string;
  conversationId?: string;
  invocationNum?: number;
  lastUserInput?: string;
  cwd?: string;
  workspacePaths?: string[];
}

interface SessionRecord {
  workspacePath: string;
  isSpecTrail: boolean;
  updatedAt: number;
}

function recordSessionWorkspace(
  conversationId: string | undefined,
  workspacePath: string | null,
  isSpecTrail: boolean
): void {
  if (!conversationId || !workspacePath) return;
  try {
    mkdirSync(PLUGIN_DATA, { recursive: true });
    let sessions: Record<string, SessionRecord> = {};
    if (existsSync(SESSIONS_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(SESSIONS_FILE, "utf8")) as Record<string, SessionRecord>;
        if (parsed && typeof parsed === "object") sessions = parsed;
      } catch {
        sessions = {};
      }
    }
    const normalized = resolve(workspacePath);
    const prev = sessions[conversationId];
    const now = Date.now();
    if (
      prev &&
      prev.workspacePath === normalized &&
      prev.isSpecTrail === isSpecTrail &&
      now - (prev.updatedAt ?? 0) < 60_000
    ) {
      return;
    }
    sessions[conversationId] = {
      workspacePath: normalized,
      isSpecTrail,
      updatedAt: now,
    };
    const entries = Object.entries(sessions)
      .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      .slice(0, 200);
    const tmpFile = `${SESSIONS_FILE}.${process.pid}.${now}.tmp`;
    let renamed = false;
    try {
      writeFileSync(tmpFile, JSON.stringify(Object.fromEntries(entries), null, 2), "utf8");
      renameSync(tmpFile, SESSIONS_FILE);
      renamed = true;
    } finally {
      if (!renamed) rmSync(tmpFile, { force: true });
    }
  } catch {
    // Non-fatal
  }
}

function getCachePaths(workspacePath: string): { cacheFile: string; lockFile: string } {
  const hash = createHash("sha256").update(resolve(workspacePath)).digest("hex").slice(0, 16);
  return {
    cacheFile: join(PREFETCH_DIR, `${hash}.json`),
    lockFile: join(PREFETCH_DIR, `${hash}.lock`),
  };
}

function runPrefetchWorker(workspacePath: string): void {
  const resolvedCli = resolveRepoCliPath(workspacePath);
  if (!resolvedCli) return;

  mkdirSync(PREFETCH_DIR, { recursive: true });
  const { cacheFile, lockFile } = getCachePaths(workspacePath);
  writeFileSync(lockFile, `${process.pid}\n`, "utf8");

  const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    const stdout = execFileSync("node", [resolvedCli.absPath, "status", "--json"], {
      cwd: workspacePath,
      env: { ...process.env, SPECTRAIL_SKIP_PLUGIN_CHECK: "1" },
      encoding: "utf8",
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    writeFileSync(
      tmpFile,
      JSON.stringify({
        timestamp: Date.now(),
        workspacePath: resolve(workspacePath),
        cliRelPath: resolvedCli.relPath,
        ok: true,
        stdout,
        stderr: "",
      }),
      "utf8",
    );
    renameSync(tmpFile, cacheFile);
  } catch (err: unknown) {
    const execErr = err as {
      stdout?: string;
      stderr?: string;
      message?: string;
      killed?: boolean;
    };
    writeFileSync(
      tmpFile,
      JSON.stringify({
        timestamp: Date.now(),
        workspacePath: resolve(workspacePath),
        cliRelPath: resolvedCli.relPath,
        ok: false,
        stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
        stderr: typeof execErr.stderr === "string" ? execErr.stderr : "",
        message: execErr.message || "",
        killed: Boolean(execErr.killed),
      }),
      "utf8",
    );
    renameSync(tmpFile, cacheFile);
  } finally {
    rmSync(tmpFile, { force: true });
    rmSync(lockFile, { force: true });
  }
}

function isSpecTrailRepo(dirPath: string): boolean {
  try {
    return (
      statSync(join(dirPath, ".spectrail", "workflow.json")).isFile() ||
      statSync(join(dirPath, ".spectrail", "docs")).isDirectory()
    );
  } catch {
    return false;
  }
}

function findSpecTrailRootUpwards(startDir?: string): string | null {
  if (!startDir) return null;
  let cur = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    if (isSpecTrailRepo(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolvePrimaryWorkspace(payload: HookInput): {
  specTrailRoot: string | null;
  rawWorkspace: string | null;
} {
  const candidates = [
    ...(Array.isArray(payload.workspacePaths) ? payload.workspacePaths : []),
    payload.cwd,
  ].filter((d): d is string => typeof d === "string" && d.trim().length > 0);

  for (const dir of candidates) {
    const match = findSpecTrailRootUpwards(dir);
    if (match) {
      return { specTrailRoot: match, rawWorkspace: match };
    }
  }
  const raw = candidates[0] ? resolve(candidates[0]) : null;
  return { specTrailRoot: null, rawWorkspace: raw };
}

function isTrailCardTrigger(rawInput?: string): boolean {
  const text = (rawInput || "").trim();
  if (!text) return false;

  const bareMatch = text.match(/^(?:@\[plugin:spectrail-trails\]|@SpecTrail)(?:\s+([\s\S]*))?$/i);
  if (!bareMatch) return false;

  const rest = (bareMatch[1] || "").trim();
  if (!rest) return true;

  // Match concise task-list queries after @SpecTrail, while leaving arbitrary questions untouched
  if (rest.length <= 24 && /(?:进行中|活跃|待合入|任务|列表|卡片|状态|查看|看看|有哪些|trails?|status|list)/i.test(rest)) {
    return true;
  }
  return false;
}

function spawnDetachedPrefetch(workspacePath: string): void {
  try {
    mkdirSync(PREFETCH_DIR, { recursive: true });
    const { lockFile } = getCachePaths(workspacePath);
    if (existsSync(lockFile)) {
      const age = Date.now() - statSync(lockFile).mtimeMs;
      if (age < 15_000) return;
    }
    // Create lock immediately so server.ts sees an in-flight prefetch even if called 200ms later
    writeFileSync(lockFile, `spawning\n`, "utf8");
    const child = spawn(process.execPath, [__filename, "--prefetch", workspacePath], {
      cwd: workspacePath,
      env: process.env,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    // Non-fatal: server will fall back to running cli status directly
  }
}

function emit(obj: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function main(): void {
  // Background prefetch worker mode
  if (process.argv[2] === "--prefetch" && process.argv[3]) {
    runPrefetchWorker(process.argv[3]);
    return;
  }

  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    emit({});
    return;
  }

  let payload: HookInput | null = null;
  try {
    payload = JSON.parse(raw) as HookInput;
  } catch {
    emit({});
    return;
  }

  if (!payload) {
    emit({});
    return;
  }

  const { specTrailRoot: workspacePath, rawWorkspace } = resolvePrimaryWorkspace(payload);
  if (payload.hookEventName === "SessionStart") {
    recordSessionWorkspace(payload.conversationId, workspacePath ?? rawWorkspace, Boolean(workspacePath));
    emit({});
    return;
  }

  if (payload.invocationNum !== 0) {
    emit({});
    return;
  }

  if (payload.hookEventName === "PreInvocation") {
    recordSessionWorkspace(payload.conversationId, workspacePath ?? rawWorkspace, Boolean(workspacePath));
  }

  if (!isTrailCardTrigger(payload.lastUserInput)) {
    emit({});
    return;
  }

  // After show_active_trails finishes in invocation 0, stop immediately (skip 2nd LLM reply turn).
  if (payload.hookEventName === "PostInvocation") {
    emit({
      terminationBehavior: "terminate",
    });
    return;
  }

  if (workspacePath) {
    spawnDetachedPrefetch(workspacePath);
  }

  const argHint = workspacePath
    ? `{"workspacePath": ${JSON.stringify(workspacePath)}}`
    : `{}`;

  emit({
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `快捷指令命中 @SpecTrail：无需额外思考或读取其他文件，立即且仅调用一次 \`mcp_spectrail-trails_trails_show_active_trails\`（参数：${argHint}）。`,
        },
      },
    ],
  });
}

main();
