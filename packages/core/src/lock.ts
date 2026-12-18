import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SpecTrailError } from "./errors.ts";

const CORRUPT_LOCK_GRACE_MS = 5_000;
const DEFAULT_WAIT_MS = 5_000;
const RETRY_INTERVAL_MS = 50;

// Per-process re-entrancy counter so a write command can hold one lock across sync -> mutate -> publish.
const activeLocks = new Map<string, { depth: number; token: string }>();

interface LockOwner {
  pid?: number;
  token?: string;
  createdAt?: number;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLockOwner(lockDir: string): LockOwner | null {
  try {
    const ownerFile = join(lockDir, "owner.json");
    if (!existsSync(ownerFile)) return null;
    return JSON.parse(readFileSync(ownerFile, "utf8")) as LockOwner;
  } catch {
    return null;
  }
}

/** Only treat a lock as stale if its owner PID is dead, or owner.json stayed missing/corrupt past grace period. */
function isLockStale(lockDir: string): boolean {
  try {
    const owner = readLockOwner(lockDir);
    if (owner && typeof owner.pid === "number") {
      // Never forcibly steal a lock from a living process regardless of duration.
      return !isPidAlive(owner.pid);
    }
    const stat = statSync(lockDir);
    return Date.now() - stat.mtimeMs > CORRUPT_LOCK_GRACE_MS;
  } catch {
    return true;
  }
}

function sleepSync(ms: number): void {
  const buf = new SharedArrayBuffer(4);
  const view = new Int32Array(buf);
  Atomics.wait(view, 0, 0, ms);
}

/**
 * Generic cross-process directory lock with PID-liveness stale recovery,
 * same-process re-entrancy, and owner-token verification on release.
 */
export async function withDirLock<T>(
  lockDirInput: string,
  fn: () => T | Promise<T>,
  waitMs = DEFAULT_WAIT_MS,
  busyMessage = "目标目录正被另一进程占用（获取本地锁超时），请稍后重试。",
): Promise<T> {
  const lockDir = resolve(lockDirInput);

  const held = activeLocks.get(lockDir);
  if (held) {
    held.depth += 1;
    try {
      return await fn();
    } finally {
      held.depth -= 1;
    }
  }

  mkdirSync(resolve(lockDir, ".."), { recursive: true });
  const token = randomBytes(12).toString("hex");
  const deadline = Date.now() + waitMs;
  let acquired = false;

  while (true) {
    try {
      mkdirSync(lockDir);
      writeFileSync(
        join(lockDir, "owner.json"),
        JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }),
        "utf8",
      );
      acquired = true;
      break;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        throw err;
      }
      if (isLockStale(lockDir)) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new SpecTrailError({
          code: "LOCK_TIMEOUT",
          retryable: true,
          message: busyMessage,
        });
      }
      sleepSync(RETRY_INTERVAL_MS);
    }
  }

  activeLocks.set(lockDir, { depth: 1, token });
  try {
    return await fn();
  } finally {
    activeLocks.delete(lockDir);
    if (acquired) {
      // Only remove lockDir if we still own it (verified by unique token).
      const currentOwner = readLockOwner(lockDir);
      if (currentOwner?.token === token) {
        rmSync(lockDir, { recursive: true, force: true });
      }
    }
  }
}

/**
 * Serializes sync and write operations inside a single `.spectrail/docs` checkout.
 * Supports re-entrancy within the same process and verifies owner token before releasing.
 */
export async function withDocLock<T>(
  docDir: string,
  fn: () => T | Promise<T>,
  waitMs = DEFAULT_WAIT_MS,
): Promise<T> {
  const gitDir = join(docDir, ".git");
  const lockBase = existsSync(gitDir) ? gitDir : docDir;
  const lockDir = resolve(join(lockBase, "spectrail.lock"));
  return withDirLock(
    lockDir,
    fn,
    waitMs,
    "文档仓 `.spectrail/docs` 正被另一进程占用（获取本地锁超时），请稍后重试。",
  );
}
