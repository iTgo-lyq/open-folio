import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SESSION_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const RELAY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type MulticaTaskContext =
  | { kind: "issue"; issueId: string; source: string }
  | { kind: "chat"; chatSessionId: string; source: string };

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
  wakeupPollCount?: number;
  wakeupEvery?: string | null;
  deliveredInterimCount?: number;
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

export function validateRelayId(relayId: string): string {
  const trimmed = relayId.trim();
  if (!RELAY_ID_RE.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid relay id "${relayId}": must match ${RELAY_ID_RE.source} and contain no "..".`,
    );
  }
  return trimmed;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readMulticaTaskContext(taskCwd = process.cwd()): {
  context: MulticaTaskContext | null;
  checkedPaths: string[];
  errors: string[];
} {
  const absCwd = resolve(taskCwd);
  const candidates = Array.from(
    new Set([
      join(absCwd, ".multica", "daemon_task_context.json"),
      join(absCwd, ".managed_env.json"),
      join(resolve(absCwd, ".."), ".managed_env.json"),
    ]),
  );
  const checkedPaths: string[] = [];
  const errors: string[] = [];

  for (const candidatePath of candidates) {
    checkedPaths.push(candidatePath);
    if (!existsSync(candidatePath)) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(candidatePath, "utf8"));
    } catch (err) {
      errors.push(`${candidatePath}: invalid JSON (${(err as Error).message})`);
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`${candidatePath}: invalid JSON (expected object)`);
      continue;
    }

    const obj = parsed as Record<string, unknown>;
    const issueId = readNonEmptyString(obj.issue_id);
    const chatSessionId = readNonEmptyString(obj.chat_session_id);

    if (issueId && chatSessionId) {
      errors.push(`${candidatePath}: contains both "issue_id" and "chat_session_id"`);
      return { context: null, checkedPaths, errors };
    }
    if (issueId) {
      return { context: { kind: "issue", issueId, source: candidatePath }, checkedPaths, errors };
    }
    if (chatSessionId) {
      return {
        context: { kind: "chat", chatSessionId, source: candidatePath },
        checkedPaths,
        errors,
      };
    }

    errors.push(`${candidatePath}: missing "issue_id" and "chat_session_id"`);
  }

  return { context: null, checkedPaths, errors };
}

function formatTaskContextFailure(
  action: string,
  checkedPaths: string[],
  errors: string[],
  fallbackHint: string,
): string {
  const details = [`Checked: ${checkedPaths.join(", ")}.`];
  if (errors.length > 0) {
    details.push(`Errors: ${errors.join("; ")}.`);
  }
  return `${action} ${details.join(" ")} Run from the Multica task working directory (not after cd'ing into --cwd), or ${fallbackHint}.`;
}

export function deriveSessionKeyFromTaskContext(
  relayId: string,
  taskCwd = process.cwd(),
): { sessionKey: string; taskContext: MulticaTaskContext } {
  const safeRelayId = validateRelayId(relayId);
  const res = readMulticaTaskContext(taskCwd);
  if (!res.context) {
    throw new Error(
      formatTaskContextFailure(
        `Could not auto-derive session key for --relay-id "${safeRelayId}" from Multica task context.`,
        res.checkedPaths,
        res.errors,
        "pass --key <issue|chat>-<id>-<relay_id> explicitly",
      ),
    );
  }
  const rawKey =
    res.context.kind === "issue"
      ? `issue-${res.context.issueId}-${safeRelayId}`
      : `chat-${res.context.chatSessionId}-${safeRelayId}`;
  return {
    sessionKey: validateSessionKey(rawKey),
    taskContext: res.context,
  };
}

export function deriveIssueIdFromTaskContext(taskCwd = process.cwd()): {
  issueId: string;
  taskContext: Extract<MulticaTaskContext, { kind: "issue" }>;
} {
  const res = readMulticaTaskContext(taskCwd);
  if (res.context?.kind === "issue") {
    return { issueId: res.context.issueId, taskContext: res.context };
  }
  if (res.context?.kind === "chat") {
    throw new Error(
      `Cannot auto-derive --issue: Multica task context at ${res.context.source} is a chat session (chat_session_id="${res.context.chatSessionId}") with no "issue_id". link-trail applies only to Issue sessions; pass --issue <convIssueId> explicitly if targeting an Issue.`,
    );
  }
  throw new Error(
    formatTaskContextFailure(
      "Could not auto-derive --issue from Multica task context.",
      res.checkedPaths,
      res.errors,
      "pass --issue <convIssueId> explicitly",
    ),
  );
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
    wakeupPollCount:
      typeof obj.wakeupPollCount === "number" &&
      Number.isInteger(obj.wakeupPollCount) &&
      obj.wakeupPollCount >= 0
        ? obj.wakeupPollCount
        : 0,
    wakeupEvery: asNullableString(obj.wakeupEvery, "wakeupEvery"),
    deliveredInterimCount:
      typeof obj.deliveredInterimCount === "number" &&
      Number.isInteger(obj.deliveredInterimCount) &&
      obj.deliveredInterimCount >= 0
        ? obj.deliveredInterimCount
        : 0,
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
