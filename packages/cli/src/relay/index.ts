import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  createJournalCursor,
  defaultEventLogPath,
  ensureAcpxSession,
  getAcpxStatus,
  hasAnyJournalFile,
  queueAcpxPrompt,
  readCompletedTurnReply,
  scanJournalFull,
  scanJournalIncremental,
  showAcpxSession,
  sleepMs,
  type AcpxStatusSnapshot,
  type TurnResultEntry,
} from "./acpx.ts";
import {
  assertBindingLock,
  deriveIssueIdFromTaskContext,
  deriveSessionKeyFromTaskContext,
  getAttachmentsDir,
  readBinding,
  validateSessionKey,
  writeBindingAtomic,
  type MulticaTaskContext,
  type RelayBinding,
} from "./bindings.ts";
import { inspectMulticaContext, linkTrailToConversationIssue } from "./trails.ts";
import { maybeBackoffIssueWakeup } from "./wakeup.ts";

const DEFAULT_WAIT_SECONDS = 900;
const DEFAULT_INTERVAL_MS = 2_000;
const STATUS_CHECK_EVERY_MS = 10_000;

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "--help";
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument "${token}".`);
    }
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function requireStringFlag(flags: Record<string, string | boolean>, name: string): string {
  const val = flags[name];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Missing required flag --${name}.`);
  }
  return val.trim();
}

function optionalStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  if (typeof val === "string" && val.trim()) return val.trim();
  return undefined;
}

function optionalNumberFlag(
  flags: Record<string, string | boolean>,
  name: string,
  fallback: number,
  min = 0,
): number {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  if (typeof raw !== "string") throw new Error(`Flag --${name} requires a number.`);
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min) {
    throw new Error(`Invalid --${name} value "${raw}": expected number >= ${min}.`);
  }
  return num;
}

function printJson(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: node .agents/skills/spec-trail/scripts/relay.mjs <command> [options]",
      "",
      "Thin deterministic helper for Multica pure-agent relays (isolated from SpecTrail cli.mjs).",
      "",
      "Commands:",
      "  context     --cwd <dir> (--relay-id <relayId> | --key <sessionKey>) [--issue <issueId>]",
      "  send        --cwd <dir> --agent <agent> (--relay-id <relayId> | --key <sessionKey>) --file <promptFile> [--wait 900] [--interval-ms 2000]",
      "  poll        --cwd <dir> (--relay-id <relayId> | --key <sessionKey>) [--agent <agent>] [--issue <issueId>]",
      "  set-wakeup  (--relay-id <relayId> | --key <sessionKey>) (--wakeup-id <id> [--every 3m] | --clear)",
      "  link-trail  --cwd <dir> [--issue <convIssueId>] --trail <topic|change|spike>/<id>",
      "",
    ].join("\n"),
  );
}

function resolveSessionTarget(flags: Record<string, string | boolean>): {
  sessionKey: string;
  taskContext: MulticaTaskContext | null;
} {
  const keyFlag = optionalStringFlag(flags, "key");
  const relayIdFlag = optionalStringFlag(flags, "relay-id");
  if (keyFlag && relayIdFlag) {
    throw new Error("Specify either --key <sessionKey> or --relay-id <relayId>, not both.");
  }
  if (keyFlag) {
    return { sessionKey: validateSessionKey(keyFlag), taskContext: null };
  }
  if (relayIdFlag) {
    return deriveSessionKeyFromTaskContext(relayIdFlag);
  }
  throw new Error("Missing required flag: specify --relay-id <relayId> or --key <sessionKey>.");
}

function withSessionMeta(
  payload: Record<string, unknown>,
  sessionKey: string,
  taskContext: MulticaTaskContext | null,
): Record<string, unknown> {
  return {
    ...payload,
    sessionKey,
    ...(taskContext ? { taskContext } : {}),
  };
}

async function resolveTerminalTurn(params: {
  cwd: string;
  agent: string;
  sessionKey: string;
  requestId: string;
  eventLogPath: string;
  turnResult: TurnResultEntry;
  binding: RelayBinding;
  supersededRequestId?: string | null;
}): Promise<Record<string, unknown>> {
  if (params.turnResult.status !== "completed") {
    const clearedBinding = writeBindingAtomic({
      ...params.binding,
      pendingRequestId: null,
      wakeupPollCount: 0,
      wakeupEvery: null,
    });
    return {
      ok: true,
      state: params.turnResult.status,
      requestId: params.requestId,
      ...(params.turnResult.stopReason ? { stopReason: params.turnResult.stopReason } : {}),
      ...(params.turnResult.error ? { error: params.turnResult.error } : {}),
      ...(params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {}),
      binding: clearedBinding,
    };
  }

  // Extract reply BEFORE clearing pendingRequestId so transient read failures never drop the reply.
  const { reply, emptyReply, show } = await readCompletedTurnReply(
    params.cwd,
    params.agent,
    params.sessionKey,
    params.requestId,
    params.eventLogPath,
  );

  const resolvedSessionId =
    show?.acpSessionId ?? show?.acpxSessionId ?? params.binding.acpxSessionId;
  const resolvedLogPath = show?.eventLog?.active_path ?? params.binding.eventLogPath;

  const finalBinding = writeBindingAtomic({
    ...params.binding,
    acpxSessionId: resolvedSessionId,
    eventLogPath: resolvedLogPath,
    pendingRequestId: null,
    wakeupPollCount: 0,
    wakeupEvery: null,
  });

  return {
    ok: true,
    state: "completed",
    requestId: params.requestId,
    stopReason: params.turnResult.stopReason ?? "end_turn",
    reply,
    ...(emptyReply ? { emptyReply: true } : {}),
    ...(params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {}),
    binding: finalBinding,
  };
}

function handleNonAliveStatus(params: {
  eventLogPath: string;
  requestId: string;
  status: AcpxStatusSnapshot;
  binding: RelayBinding;
  cwd: string;
  agent: string;
  sessionKey: string;
  supersededRequestId?: string | null;
}): Promise<Record<string, unknown>> | Record<string, unknown> {
  // Re-read journal once to eliminate race where turn finished just before owner exited.
  const recheck = scanJournalFull(params.eventLogPath, params.requestId);
  if (recheck.turnResult) {
    return resolveTerminalTurn({
      cwd: params.cwd,
      agent: params.agent,
      sessionKey: params.sessionKey,
      requestId: params.requestId,
      eventLogPath: params.eventLogPath,
      turnResult: recheck.turnResult,
      binding: params.binding,
      supersededRequestId: params.supersededRequestId,
    });
  }
  const cleared = writeBindingAtomic({
    ...params.binding,
    pendingRequestId: null,
    wakeupPollCount: 0,
    wakeupEvery: null,
  });
  return {
    ok: true,
    state: "dead",
    requestId: params.requestId,
    error: `acpx session is not alive (status="${params.status.status}"${params.status.summary ? `: ${params.status.summary}` : ""}).`,
    status: params.status,
    ...(params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {}),
    binding: cleared,
  };
}

async function cmdContext(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const issueId =
    optionalStringFlag(flags, "issue") ??
    (taskContext?.kind === "issue" ? taskContext.issueId : undefined);

  const binding = readBinding(sessionKey);
  const { multica, issue } = inspectMulticaContext(cwd, issueId);

  printJson(
    withSessionMeta(
      {
        ok: true,
        cwd,
        binding,
        attachmentsDir: getAttachmentsDir(sessionKey),
        multica,
        ...(issue ? { issue } : {}),
      },
      sessionKey,
      taskContext,
    ),
  );
}

async function cmdSend(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const agent = requireStringFlag(flags, "agent");
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const rawFile = requireStringFlag(flags, "file");
  const waitSec = optionalNumberFlag(flags, "wait", DEFAULT_WAIT_SECONDS, 0);
  const intervalMs = optionalNumberFlag(flags, "interval-ms", DEFAULT_INTERVAL_MS, 50);

  // Resolve relative prompt path against relay's own process.cwd(), NOT the business repo --cwd.
  const absPromptFile = resolve(rawFile);
  if (!existsSync(absPromptFile)) {
    throw new Error(`Prompt file not found: ${absPromptFile}`);
  }

  const existing = readBinding(sessionKey);
  if (existing) {
    assertBindingLock(existing, { agent, cwd });
  }

  const ensured = ensureAcpxSession(cwd, agent, sessionKey);
  let eventLogPath =
    existing && existing.acpxRecordId === ensured.acpxRecordId ? existing.eventLogPath : null;
  let acpxSessionId = ensured.acpxSessionId ?? existing?.acpxSessionId ?? null;

  if (!eventLogPath) {
    try {
      const shown = showAcpxSession(cwd, agent, sessionKey);
      eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(ensured.acpxRecordId);
      acpxSessionId = shown.acpSessionId ?? shown.acpxSessionId ?? acpxSessionId;
    } catch {
      eventLogPath = defaultEventLogPath(ensured.acpxRecordId);
    }
  }

  const supersededRequestId = existing?.pendingRequestId ?? null;
  let cursor = createJournalCursor(eventLogPath, true);

  const queued = queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile);
  const effectiveRecordId = queued.acpxRecordId || ensured.acpxRecordId;
  if (effectiveRecordId !== ensured.acpxRecordId) {
    eventLogPath = defaultEventLogPath(effectiveRecordId);
    // New journal file: start scanning from byte 0 so turn_result written by queueAcpxPrompt is seen.
    cursor = createJournalCursor(eventLogPath, false);
  }

  const binding = writeBindingAtomic({
    schemaVersion: 1,
    sessionKey,
    agent,
    cwd,
    acpxRecordId: effectiveRecordId,
    acpxSessionId,
    eventLogPath,
    pendingRequestId: queued.requestId,
    wakeupId: existing?.wakeupId ?? null,
    wakeupPollCount: 0,
    wakeupEvery: null,
    updatedAt: new Date().toISOString(),
  });

  const startedAt = Date.now();
  const deadline = startedAt + waitSec * 1_000;
  let lastStatusAt = startedAt;
  let lastStatus: AcpxStatusSnapshot | null = null;

  while (true) {
    const scan = scanJournalIncremental(eventLogPath, queued.requestId, cursor);
    if (scan.turnResult) {
      const payload = await resolveTerminalTurn({
        cwd,
        agent,
        sessionKey,
        requestId: queued.requestId,
        eventLogPath,
        turnResult: scan.turnResult,
        binding,
        supersededRequestId,
      });
      printJson(withSessionMeta(payload, sessionKey, taskContext));
      return;
    }

    const now = Date.now();
    if (now >= deadline) break;

    if (now - lastStatusAt >= STATUS_CHECK_EVERY_MS) {
      lastStatus = getAcpxStatus(cwd, agent, sessionKey);
      lastStatusAt = now;
      if (lastStatus.status !== "alive") {
        const payload = await handleNonAliveStatus({
          eventLogPath,
          requestId: queued.requestId,
          status: lastStatus,
          binding,
          cwd,
          agent,
          sessionKey,
          supersededRequestId,
        });
        printJson(withSessionMeta(payload, sessionKey, taskContext));
        return;
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepMs(Math.min(intervalMs, remaining));
  }

  // Final check at wait window end: journal check + status check.
  const finalScan = scanJournalIncremental(eventLogPath, queued.requestId, cursor);
  if (finalScan.turnResult) {
    const payload = await resolveTerminalTurn({
      cwd,
      agent,
      sessionKey,
      requestId: queued.requestId,
      eventLogPath,
      turnResult: finalScan.turnResult,
      binding,
      supersededRequestId,
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }

  const status = getAcpxStatus(cwd, agent, sessionKey);
  if (status.status !== "alive") {
    const payload = await handleNonAliveStatus({
      eventLogPath,
      requestId: queued.requestId,
      status,
      binding,
      cwd,
      agent,
      sessionKey,
      supersededRequestId,
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }

  // Fail honestly if journal is completely missing after waiting while session claims alive.
  if (waitSec > 0 && !hasAnyJournalFile(eventLogPath)) {
    throw new Error(
      `acpx event journal not found at "${eventLogPath}" for session "${sessionKey}" (cannot track completion).`,
    );
  }

  printJson(
    withSessionMeta(
      {
        ok: true,
        state: "running",
        requestId: queued.requestId,
        elapsedMs: Date.now() - startedAt,
        status,
        ...(supersededRequestId ? { supersededRequestId } : {}),
        binding,
      },
      sessionKey,
      taskContext,
    ),
  );
}

async function cmdPoll(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const agentFlag = optionalStringFlag(flags, "agent");
  const issueId =
    optionalStringFlag(flags, "issue") ??
    (taskContext?.kind === "issue" ? taskContext.issueId : undefined);

  const binding = readBinding(sessionKey);
  if (!binding) {
    throw new Error(`No binding found for session "${sessionKey}".`);
  }
  assertBindingLock(binding, { agent: agentFlag, cwd });

  if (!binding.pendingRequestId) {
    printJson(withSessionMeta({ ok: true, state: "idle", binding }, sessionKey, taskContext));
    return;
  }

  let eventLogPath = binding.eventLogPath;
  if (!eventLogPath && binding.acpxRecordId) {
    eventLogPath = defaultEventLogPath(binding.acpxRecordId);
  }
  if (!eventLogPath) {
    const shown = showAcpxSession(cwd, binding.agent, sessionKey);
    eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(shown.acpxRecordId);
  }

  const scan = scanJournalFull(eventLogPath, binding.pendingRequestId);
  if (scan.turnResult) {
    const payload = await resolveTerminalTurn({
      cwd,
      agent: binding.agent,
      sessionKey,
      requestId: binding.pendingRequestId,
      eventLogPath,
      turnResult: scan.turnResult,
      binding,
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }

  const status = getAcpxStatus(cwd, binding.agent, sessionKey);
  if (status.status !== "alive") {
    const payload = await handleNonAliveStatus({
      eventLogPath,
      requestId: binding.pendingRequestId,
      status,
      binding,
      cwd,
      agent: binding.agent,
      sessionKey,
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
  }

  if (!hasAnyJournalFile(eventLogPath)) {
    throw new Error(
      `acpx event journal not found at "${eventLogPath}" for session "${sessionKey}" (cannot track completion).`,
    );
  }

  let updatedBinding = binding;
  let wakeupBackoff:
    | { pollCount: number; updated: boolean; currentEvery: string; targetEvery: string; warning?: string }
    | undefined;

  if (issueId && binding.wakeupId) {
    const nextPollCount = (binding.wakeupPollCount ?? 0) + 1;
    const fallbackInstruction = `Poll with relay.mjs poll --cwd ${cwd} --key ${sessionKey}; on completed/failed/cancelled/dead clean up this wakeup and reply; on running call wakeup checkin silently; on idle delete silently.`;
    const backoff = maybeBackoffIssueWakeup({
      issueId,
      wakeupId: binding.wakeupId,
      pollCount: nextPollCount,
      currentEvery: binding.wakeupEvery ?? null,
      fallbackInstruction,
      cwd,
    });
    updatedBinding = writeBindingAtomic({
      ...binding,
      wakeupPollCount: nextPollCount,
      wakeupEvery: backoff.currentEvery,
    });
    wakeupBackoff = {
      pollCount: nextPollCount,
      ...backoff,
    };
  }

  printJson(
    withSessionMeta(
      {
        ok: true,
        state: "running",
        requestId: binding.pendingRequestId,
        status,
        ...(wakeupBackoff ? { wakeupBackoff } : {}),
        binding: updatedBinding,
      },
      sessionKey,
      taskContext,
    ),
  );
}

async function cmdSetWakeup(flags: Record<string, string | boolean>): Promise<void> {
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const clear = flags.clear === true;
  const wakeupId = optionalStringFlag(flags, "wakeup-id");
  const everyFlag = optionalStringFlag(flags, "every");
  if ((clear && wakeupId) || (!clear && !wakeupId)) {
    throw new Error("Specify exactly one of --wakeup-id <id> or --clear.");
  }

  const existing = readBinding(sessionKey);
  if (!existing) {
    throw new Error(`No binding found for session "${sessionKey}".`);
  }

  const updated = writeBindingAtomic({
    ...existing,
    wakeupId: clear ? null : wakeupId!,
    wakeupPollCount: 0,
    wakeupEvery: clear ? null : (everyFlag ?? "3m"),
  });
  printJson(withSessionMeta({ ok: true, binding: updated }, sessionKey, taskContext));
}

async function cmdLinkTrail(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const issueFlag = optionalStringFlag(flags, "issue");
  const issueId = issueFlag ?? deriveIssueIdFromTaskContext().issueId;
  const trailRef = requireStringFlag(flags, "trail");

  const res = linkTrailToConversationIssue({ cwd, issueId, trailRef });
  printJson(res);
  if (res.ok === false) process.exit(1);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return;
  }
  const { command, flags } = parseCliArgs(argv);
  if (flags.help === true) {
    printHelp();
    return;
  }
  switch (command) {
    case "context":
      await cmdContext(flags);
      break;
    case "send":
      await cmdSend(flags);
      break;
    case "poll":
      await cmdPoll(flags);
      break;
    case "set-wakeup":
      await cmdSetWakeup(flags);
      break;
    case "link-trail":
      await cmdLinkTrail(flags);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

main().catch((err: unknown) => {
  printJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
