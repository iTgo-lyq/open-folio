import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  createJournalCursor,
  defaultEventLogPath,
  hasAnyJournalFile,
  inspectTurnJournal,
  readCompletedTurnReply,
  RelayError,
  scanJournalFull,
  scanJournalIncremental,
  sleepMs,
  type AcpxStatusSnapshot,
  type JournalCursor,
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
import {
  ensureAcpxSession,
  getAcpxStatus,
  getBrokerStatus,
  queueAcpxPrompt,
  runBrokerServer,
  showAcpxSession,
  startBrokerDetached,
  stopBroker,
  type AcpxTransport,
} from "./broker.ts";
import { inspectMulticaContext, linkTrailToConversationIssue } from "./trails.ts";
import { maybeBackoffIssueWakeup } from "./wakeup.ts";

const DEFAULT_WAIT_SECONDS = 900;
const DEFAULT_POLL_WAIT_SECONDS = 0;
const DEFAULT_INTERVAL_MS = 2_000;
const DEFAULT_INTERIM_DEBOUNCE_MS = 3_000;
const STATUS_CHECK_EVERY_MS = 10_000;

interface ParsedArgs {
  command: string;
  subcommand?: string;
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "--help";
  let subcommand: string | undefined;
  let startIdx = 1;
  if (command === "broker" && argv[1] && !argv[1].startsWith("--")) {
    subcommand = argv[1];
    startIdx = 2;
  }
  const flags: Record<string, string | boolean> = {};
  for (let i = startIdx; i < argv.length; i++) {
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
  return { command, subcommand, flags };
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
      "  send        --cwd <dir> --agent <agent> (--relay-id <relayId> | --key <sessionKey>) --file <promptFile> [--wait 900] [--interval-ms 2000] [--interim-debounce-ms 3000]",
      "  poll        --cwd <dir> (--relay-id <relayId> | --key <sessionKey>) [--agent <agent>] [--issue <issueId>] [--wait 0] [--interval-ms 2000] [--interim-debounce-ms 3000]",
      "  set-wakeup  (--relay-id <relayId> | --key <sessionKey>) (--wakeup-id <id> [--every 3m] | --clear)",
      "  link-trail  --cwd <dir> [--issue <convIssueId>] --trail <topic|change|spike>/<id>",
      "  broker      <start|run|status|stop>   Manage the optional clean-host acpx broker (~/.acpx/relay-broker.sock)",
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
  acpxTransport?: AcpxTransport;
}): Promise<Record<string, unknown>> {
  if (params.turnResult.status !== "completed") {
    const clearedBinding = writeBindingAtomic({
      ...params.binding,
      pendingRequestId: null,
      wakeupPollCount: 0,
      wakeupEvery: null,
      deliveredInterimCount: 0,
    });
    return {
      ok: true,
      state: params.turnResult.status,
      requestId: params.requestId,
      ...(params.acpxTransport ? { acpxTransport: params.acpxTransport } : {}),
      ...(params.turnResult.stopReason ? { stopReason: params.turnResult.stopReason } : {}),
      ...(params.turnResult.error ? { error: params.turnResult.error } : {}),
      ...(params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {}),
      binding: clearedBinding,
    };
  }

  // Extract reply BEFORE clearing pendingRequestId so transient read failures never drop the reply.
  const { reply, emptyReply, show } = await readCompletedTurnReply(
    () => showAcpxSession(params.cwd, params.agent, params.sessionKey),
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
    deliveredInterimCount: 0,
  });

  return {
    ok: true,
    state: "completed",
    requestId: params.requestId,
    ...(params.acpxTransport ? { acpxTransport: params.acpxTransport } : {}),
    stopReason: params.turnResult.stopReason ?? "end_turn",
    reply,
    ...(emptyReply ? { emptyReply: true } : {}),
    ...(params.supersededRequestId ? { supersededRequestId: params.supersededRequestId } : {}),
    binding: finalBinding,
  };
}

async function handleNonAliveStatus(params: {
  eventLogPath: string;
  requestId: string;
  status: AcpxStatusSnapshot;
  binding: RelayBinding;
  cwd: string;
  agent: string;
  sessionKey: string;
  supersededRequestId?: string | null;
  acpxTransport?: AcpxTransport;
}): Promise<Record<string, unknown>> {
  // Re-read journal once to eliminate race where turn finished just before owner exited.
  const recheck = scanJournalFull(params.eventLogPath, params.requestId);
  if (recheck.turnResult) {
    return await resolveTerminalTurn({
      cwd: params.cwd,
      agent: params.agent,
      sessionKey: params.sessionKey,
      requestId: params.requestId,
      eventLogPath: params.eventLogPath,
      turnResult: recheck.turnResult,
      binding: params.binding,
      supersededRequestId: params.supersededRequestId,
      acpxTransport: params.acpxTransport,
    });
  }
  const cleared = writeBindingAtomic({
    ...params.binding,
    pendingRequestId: null,
    wakeupPollCount: 0,
    wakeupEvery: null,
    deliveredInterimCount: 0,
  });
  return {
    ok: true,
    state: "dead",
    requestId: params.requestId,
    ...(params.acpxTransport ? { acpxTransport: params.acpxTransport } : {}),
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

async function waitForTurn(params: {
  cwd: string;
  agent: string;
  sessionKey: string;
  requestId: string;
  eventLogPath: string;
  binding: RelayBinding;
  cursor: JournalCursor;
  waitSec: number;
  intervalMs: number;
  interimDebounceMs: number;
  supersededRequestId?: string | null;
  acpxTransport?: AcpxTransport;
}): Promise<Record<string, unknown>> {
  const {
    cwd,
    agent,
    sessionKey,
    requestId,
    eventLogPath,
    binding,
    cursor,
    waitSec,
    intervalMs,
    interimDebounceMs,
    supersededRequestId,
    acpxTransport,
  } = params;

  const startedAt = Date.now();
  const deadline = startedAt + waitSec * 1_000;
  let lastStatusAt = startedAt;
  let lastStatus: AcpxStatusSnapshot | null = null;
  let firstInterimSeenAt: number | null = null;
  const delivered = binding.deliveredInterimCount ?? 0;

  while (true) {
    const scan = scanJournalIncremental(eventLogPath, requestId, cursor);
    if (scan.turnResult) {
      return await resolveTerminalTurn({
        cwd,
        agent,
        sessionKey,
        requestId,
        eventLogPath,
        turnResult: scan.turnResult,
        binding,
        supersededRequestId,
        acpxTransport,
      });
    }

    if (waitSec > 0) {
      if (scan.settledSegments.length > delivered) {
        const nowInterim = Date.now();
        if (firstInterimSeenAt === null) {
          firstInterimSeenAt = nowInterim;
        }
        if (nowInterim - firstInterimSeenAt >= interimDebounceMs) {
          // One incremental read to catch any newly appended segment or turn_result before emitting interim.
          const latest = scanJournalIncremental(eventLogPath, requestId, cursor);
          if (latest.turnResult) {
            return await resolveTerminalTurn({
              cwd,
              agent,
              sessionKey,
              requestId,
              eventLogPath,
              turnResult: latest.turnResult,
              binding,
              supersededRequestId,
              acpxTransport,
            });
          }
          const newSegments = latest.settledSegments.slice(delivered);
          if (newSegments.length > 0) {
            const updatedBinding = writeBindingAtomic({
              ...binding,
              deliveredInterimCount: latest.settledSegments.length,
            });
            return {
              ok: true,
              state: "interim",
              requestId,
              ...(acpxTransport ? { acpxTransport } : {}),
              interimReply: newSegments.join("\n\n"),
              deliveredInterimCount: latest.settledSegments.length,
              ...(latest.recentTool ? { recentTool: latest.recentTool } : {}),
              elapsedMs: Date.now() - startedAt,
              nextAction: "continue_poll_wait",
              ...(supersededRequestId ? { supersededRequestId } : {}),
              binding: updatedBinding,
            };
          }
        }
      } else {
        firstInterimSeenAt = null;
      }
    }

    const now = Date.now();
    if (now >= deadline) break;

    if (now - lastStatusAt >= STATUS_CHECK_EVERY_MS) {
      lastStatus = await getAcpxStatus(cwd, agent, sessionKey);
      lastStatusAt = now;
      if (lastStatus.status !== "alive") {
        return await handleNonAliveStatus({
          eventLogPath,
          requestId,
          status: lastStatus,
          binding,
          cwd,
          agent,
          sessionKey,
          supersededRequestId,
          acpxTransport,
        });
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const debounceRemaining =
      firstInterimSeenAt !== null
        ? Math.max(0, interimDebounceMs - (Date.now() - firstInterimSeenAt))
        : Number.POSITIVE_INFINITY;
    await sleepMs(Math.min(intervalMs, remaining, debounceRemaining));
  }

  // Final check at wait window end: journal check + status check.
  const finalScan = scanJournalIncremental(eventLogPath, requestId, cursor);
  if (finalScan.turnResult) {
    return await resolveTerminalTurn({
      cwd,
      agent,
      sessionKey,
      requestId,
      eventLogPath,
      turnResult: finalScan.turnResult,
      binding,
      supersededRequestId,
      acpxTransport,
    });
  }

  const status = await getAcpxStatus(cwd, agent, sessionKey);
  if (status.status !== "alive") {
    return await handleNonAliveStatus({
      eventLogPath,
      requestId,
      status,
      binding,
      cwd,
      agent,
      sessionKey,
      supersededRequestId,
      acpxTransport,
    });
  }

  // Fail honestly if journal is completely missing after waiting while session claims alive.
  if (waitSec > 0 && !hasAnyJournalFile(eventLogPath)) {
    throw new Error(
      `acpx event journal not found at "${eventLogPath}" for session "${sessionKey}" (cannot track completion).`,
    );
  }

  return {
    ok: true,
    state: "running",
    requestId,
    ...(acpxTransport ? { acpxTransport } : {}),
    elapsedMs: Date.now() - startedAt,
    status,
    ...(supersededRequestId ? { supersededRequestId } : {}),
    binding,
  };
}

async function cmdSend(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const agent = requireStringFlag(flags, "agent");
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const rawFile = requireStringFlag(flags, "file");
  const waitSec = optionalNumberFlag(flags, "wait", DEFAULT_WAIT_SECONDS, 0);
  const intervalMs = optionalNumberFlag(flags, "interval-ms", DEFAULT_INTERVAL_MS, 50);
  const interimDebounceMs = optionalNumberFlag(
    flags,
    "interim-debounce-ms",
    DEFAULT_INTERIM_DEBOUNCE_MS,
    0,
  );

  // Resolve relative prompt path against relay's own process.cwd(), NOT the business repo --cwd.
  const absPromptFile = resolve(rawFile);
  if (!existsSync(absPromptFile)) {
    throw new Error(`Prompt file not found: ${absPromptFile}`);
  }

  const existing = readBinding(sessionKey);
  if (existing) {
    assertBindingLock(existing, { agent, cwd });
  }

  const ensured = await ensureAcpxSession(cwd, agent, sessionKey);
  let eventLogPath =
    existing && existing.acpxRecordId === ensured.acpxRecordId ? existing.eventLogPath : null;
  let acpxSessionId = ensured.acpxSessionId ?? existing?.acpxSessionId ?? null;

  if (!eventLogPath) {
    try {
      const shown = await showAcpxSession(cwd, agent, sessionKey);
      eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(ensured.acpxRecordId);
      acpxSessionId = shown.acpSessionId ?? shown.acpxSessionId ?? acpxSessionId;
    } catch (err) {
      if (err instanceof RelayError && err.code.startsWith("BROKER_")) {
        throw err;
      }
      eventLogPath = defaultEventLogPath(ensured.acpxRecordId);
    }
  }

  const supersededRequestId = existing?.pendingRequestId ?? null;
  let cursor = createJournalCursor(eventLogPath, true);

  const queued = await queueAcpxPrompt(cwd, agent, sessionKey, absPromptFile);
  const acpxTransport = queued.transport;
  const effectiveRecordId = queued.acpxRecordId || ensured.acpxRecordId;
  if (effectiveRecordId !== ensured.acpxRecordId) {
    eventLogPath = defaultEventLogPath(effectiveRecordId);
    // New journal file: start scanning from byte 0 so turn_result written by queueAcpxPrompt is seen.
    cursor = createJournalCursor(eventLogPath, false, queued.requestId);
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
    wakeupEvery: existing?.wakeupId ? (existing.wakeupEvery ?? null) : null,
    deliveredInterimCount: 0,
    updatedAt: new Date().toISOString(),
  });

  const payload = await waitForTurn({
    cwd,
    agent,
    sessionKey,
    requestId: queued.requestId,
    eventLogPath,
    binding,
    cursor,
    waitSec,
    intervalMs,
    interimDebounceMs,
    supersededRequestId,
    acpxTransport,
  });
  printJson(withSessionMeta(payload, sessionKey, taskContext));
}

async function cmdPoll(flags: Record<string, string | boolean>): Promise<void> {
  const cwd = resolve(requireStringFlag(flags, "cwd"));
  const { sessionKey, taskContext } = resolveSessionTarget(flags);
  const agentFlag = optionalStringFlag(flags, "agent");
  const waitSec = optionalNumberFlag(flags, "wait", DEFAULT_POLL_WAIT_SECONDS, 0);
  const intervalMs = optionalNumberFlag(flags, "interval-ms", DEFAULT_INTERVAL_MS, 50);
  const interimDebounceMs = optionalNumberFlag(
    flags,
    "interim-debounce-ms",
    DEFAULT_INTERIM_DEBOUNCE_MS,
    0,
  );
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
    const shown = await showAcpxSession(cwd, binding.agent, sessionKey);
    eventLogPath = shown.eventLog?.active_path ?? defaultEventLogPath(shown.acpxRecordId);
  }

  // Foreground continuation mode (--wait > 0): wait for interim/terminal without touching wakeup backoff.
  if (waitSec > 0) {
    const cursor = createJournalCursor(eventLogPath, false, binding.pendingRequestId);
    const payload = await waitForTurn({
      cwd,
      agent: binding.agent,
      sessionKey,
      requestId: binding.pendingRequestId,
      eventLogPath,
      binding,
      cursor,
      waitSec,
      intervalMs,
      interimDebounceMs,
    });
    printJson(withSessionMeta(payload, sessionKey, taskContext));
    return;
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

  const status = await getAcpxStatus(cwd, binding.agent, sessionKey);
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

  // Instant wakeup check mode (--wait 0): stay state="running" so wakeup turns checkin cleanly.
  const inspected = inspectTurnJournal(eventLogPath, binding.pendingRequestId);
  const delivered = binding.deliveredInterimCount ?? 0;
  const newSegments = inspected.settledSegments.slice(delivered);
  const interimReply = newSegments.length > 0 ? newSegments.join("\n\n") : null;
  const nextDeliveredCount =
    newSegments.length > 0 ? inspected.settledSegments.length : delivered;

  let updatedBinding = binding;
  let wakeupBackoff:
    | { pollCount: number; updated: boolean; currentEvery: string; targetEvery: string; warning?: string }
    | undefined;

  if (issueId && binding.wakeupId) {
    const nextPollCount = (binding.wakeupPollCount ?? 0) + 1;
    const fallbackInstruction = `Poll with relay.mjs poll --cwd ${cwd} --key ${sessionKey} --issue ${issueId}; on completed/failed/cancelled/dead clean up this wakeup and reply; on running call wakeup checkin silently; on idle delete silently.`;
    const backoff = maybeBackoffIssueWakeup({
      issueId,
      wakeupId: binding.wakeupId,
      pollCount: nextPollCount,
      currentEvery: binding.wakeupEvery ?? null,
      fallbackInstruction,
    });
    updatedBinding = writeBindingAtomic({
      ...binding,
      wakeupPollCount: nextPollCount,
      wakeupEvery: backoff.currentEvery,
      deliveredInterimCount: nextDeliveredCount,
    });
    wakeupBackoff = {
      pollCount: nextPollCount,
      ...backoff,
    };
  } else if (newSegments.length > 0) {
    updatedBinding = writeBindingAtomic({
      ...binding,
      deliveredInterimCount: nextDeliveredCount,
    });
  }

  printJson(
    withSessionMeta(
      {
        ok: true,
        state: "running",
        requestId: binding.pendingRequestId,
        status,
        ...(interimReply ? { interimReply } : {}),
        ...(inspected.recentTool ? { recentTool: inspected.recentTool } : {}),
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

async function cmdBroker(subcommand: string | undefined): Promise<void> {
  switch (subcommand) {
    case "start":
      printJson(await startBrokerDetached());
      break;
    case "run":
      await runBrokerServer();
      break;
    case "status":
      printJson(await getBrokerStatus());
      break;
    case "stop":
      printJson(await stopBroker());
      break;
    default:
      throw new RelayError(
        "BROKER_INVALID_REQUEST",
        `Unknown broker subcommand "${String(subcommand ?? "")}". Expected one of: start, run, status, stop.`,
      );
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return;
  }
  const { command, subcommand, flags } = parseCliArgs(argv);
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
    case "broker":
      await cmdBroker(subcommand);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

main().catch((err: unknown) => {
  const payload: Record<string, unknown> = {
    ok: false,
    ...(err instanceof RelayError ? { errorCode: err.code } : {}),
    error: err instanceof Error ? err.message : String(err),
  };
  printJson(payload);
  process.exit(1);
});
