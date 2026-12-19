import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SESSION_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface RelayBinding {
  schemaVersion: 1;
  sessionKey: string;
  agent: string;
  cwd: string;
  acpxRecordId: string | null;
  acpxSessionId: string | null;
  eventLogPath: string | null;
  pendingRequestId: string | null;
  wakeupId: string | null;
  updatedAt: string;
}

export function validateSessionKey(key: string): string {
  const trimmed = key.trim();
  if (!SESSION_KEY_RE.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid session key "${key}": must match ${SESSION_KEY_RE.source} and contain no "..".`,
    );
  }
  return trimmed;
}

export function getBindingsDir(): string {
  return join(homedir(), ".acpx", "multica-bindings");
}

export function getBindingPath(sessionKey: string): string {
  const safeKey = validateSessionKey(sessionKey);
  return join(getBindingsDir(), `${safeKey}.json`);
}

export function getAttachmentsDir(sessionKey: string): string {
  const safeKey = validateSessionKey(sessionKey);
  return join(homedir(), ".acpx", "multica-attachments", safeKey);
}

function asNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`Corrupted binding file: "${field}" must be string or null.`);
  }
  return value;
}

export function readBinding(sessionKey: string): RelayBinding | null {
  const filePath = getBindingPath(sessionKey);
  if (!existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse binding file ${filePath}: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Corrupted binding file ${filePath}: expected JSON object.`);
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.agent !== "string" || !obj.agent.trim()) {
    throw new Error(`Corrupted binding file ${filePath}: missing "agent".`);
  }
  if (typeof obj.cwd !== "string" || !obj.cwd.trim()) {
    throw new Error(`Corrupted binding file ${filePath}: missing "cwd".`);
  }
  return {
    schemaVersion: 1,
    sessionKey: typeof obj.sessionKey === "string" && obj.sessionKey.trim() ? obj.sessionKey : sessionKey,
    agent: obj.agent,
    cwd: resolve(obj.cwd),
    acpxRecordId: asNullableString(obj.acpxRecordId, "acpxRecordId"),
    acpxSessionId: asNullableString(obj.acpxSessionId, "acpxSessionId"),
    eventLogPath: asNullableString(obj.eventLogPath, "eventLogPath"),
    pendingRequestId: asNullableString(obj.pendingRequestId, "pendingRequestId"),
    wakeupId: asNullableString(obj.wakeupId, "wakeupId"),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
  };
}

export function assertBindingLock(
  existing: RelayBinding,
  expected: { agent?: string; cwd?: string },
): void {
  if (expected.agent && existing.agent !== expected.agent) {
    throw new Error(
      `Session "${existing.sessionKey}" is locked to agent "${existing.agent}" and cannot switch to "${expected.agent}". Use a separate relay agent (distinct relay_id) for another engine.`,
    );
  }
  if (expected.cwd) {
    const normalized = resolve(expected.cwd);
    if (resolve(existing.cwd) !== normalized) {
      throw new Error(
        `Session "${existing.sessionKey}" is locked to cwd "${existing.cwd}" and cannot switch to "${normalized}".`,
      );
    }
  }
}

export function writeBindingAtomic(binding: RelayBinding): RelayBinding {
  const safeKey = validateSessionKey(binding.sessionKey);
  const targetPath = getBindingPath(safeKey);
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const next: RelayBinding = {
    ...binding,
    schemaVersion: 1,
    sessionKey: safeKey,
    cwd: resolve(binding.cwd),
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = join(dir, `.${safeKey}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, targetPath);
    return next;
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}
