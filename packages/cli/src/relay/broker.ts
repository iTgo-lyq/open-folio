import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACPX_SHOW_MAX_BUFFER,
  acpxActionTimeoutMs,
  buildSanitizedAcpxEnv,
  execAcpxAction,
  MULTICA_TASK_TEMP_RE,
  parseEnsureResult,
  parsePromptQueuedResult,
  parseStatusSnapshot,
  RelayError,
  sleepMs,
  type AcpxActionRequest,
  type AcpxEnsureResult,
  type AcpxPromptQueuedResult,
  type AcpxShowResult,
  type AcpxStatusSnapshot,
  type RelayErrorCode,
} from "./acpx.ts";

export const BROKER_PROTOCOL_VERSION = 1;
export const BROKER_MAX_IN_FLIGHT = 64;

const BROKER_MAX_REQUEST_BYTES = 64 * 1024;
const BROKER_MAX_RESPONSE_BYTES = ACPX_SHOW_MAX_BUFFER + 1024 * 1024;
const BROKER_REQUEST_READ_TIMEOUT_MS = 5_000;
const BROKER_CONTROL_TIMEOUT_MS = 3_000;
const BROKER_CLIENT_TIMEOUT_BUFFER_MS = 5_000;
const BROKER_LOCK_WAIT_MS = 5_000;
const BROKER_LOCK_STALE_MS = 15_000;
const BROKER_START_WAIT_MS = 5_000;
const BROKER_STOP_WAIT_MS = 5_000;
const BROKER_SHUTDOWN_DRAIN_MS = 3_000;
const BROKER_LOG_MAX_BYTES = 1024 * 1024;
const POSIX_SUN_PATH_LIMIT = 104;

const MULTICA_UNSAFE_EXACT_ENV_KEYS = new Set([
  "MULTICA_AGENT_ID",
  "MULTICA_DAEMON_PORT",
  "MULTICA_DSH_SESSION_ROOT",
  "DSH_SESSION_ROOT",
]);

export type AcpxTransport = "broker" | "direct_sanitized";

export type BrokerRequest =
  | { protocolVersion: number; op: "ping" }
  | { protocolVersion: number; op: "shutdown" }
  | {
      protocolVersion: number;
      op: "acpx";
      action: "ensure" | "show" | "status";
      cwd: string;
      agent: string;
      sessionKey: string;
    }
  | {
      protocolVersion: number;
      op: "acpx";
      action: "prompt";
      cwd: string;
      agent: string;
      sessionKey: string;
      promptFile: string;
    };

export type BrokerResponse =
  | {
      protocolVersion: number;
      ok: true;
      pid?: number;
      startedAt?: string;
      endpoint?: string;
      scriptPath?: string;
      inFlight?: number;
      result?: Record<string, unknown>;
    }
  | {
      protocolVersion: number;
      ok: false;
      errorCode: RelayErrorCode;
      error: string;
    };

export interface BrokerPingInfo {
  protocolVersion: number;
  pid: number;
  startedAt: string;
  endpoint: string;
  scriptPath: string;
  inFlight: number;
}

export function getRelayScriptPath(): string {
  return fileURLToPath(import.meta.url);
}

function getAcpxHomeDir(): string {
  return join(homedir(), ".acpx");
}

export function getBrokerEndpoint(): string {
  if (process.platform === "win32") {
    const hash = createHash("sha256")
      .update(resolve(homedir()).toLowerCase())
      .digest("hex")
      .slice(0, 16);
    return `\\\\.\\pipe\\acpx-relay-broker-${hash}`;
  }
  return join(getAcpxHomeDir(), "relay-broker.sock");
}

function getBrokerLockPath(): string {
  return join(getAcpxHomeDir(), ".relay-broker.lock");
}

function getBrokerLogPath(): string {
  return join(getAcpxHomeDir(), "relay-broker.log");
}

function ensureAcpxHomeDir(): string {
  const dir = getAcpxHomeDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function isPosixSocketPath(filePath: string): boolean {
  if (process.platform === "win32") return false;
  try {
    return lstatSync(filePath).isSocket();
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function findDaemonTaskContextMarker(startCwd: string): string | null {
  let dir = resolve(startCwd);
  while (true) {
    const contextMarker = join(dir, ".multica", "daemon_task_context.json");
    if (existsSync(contextMarker)) return contextMarker;
    const managedMarker = join(dir, ".managed_env.json");
    if (existsSync(managedMarker)) return managedMarker;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Refuse to start the host broker inside a Multica managed task environment.
 * Allows human personal MULTICA_TOKEN (non-`mat_`) in clean host shells.
 */
export function assertCleanHostEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): void {
  const reasons: string[] = [];

  for (const [key, rawValue] of Object.entries(env)) {
    if (typeof rawValue !== "string") continue;
    const value = rawValue.trim();
    if (!value) continue;
    const upper = key.toUpperCase();

    if (upper.startsWith("MULTICA_TASK_")) {
      reasons.push(`env ${key}`);
      continue;
    }
    if (MULTICA_UNSAFE_EXACT_ENV_KEYS.has(upper)) {
      reasons.push(`env ${key}`);
      continue;
    }
    if (upper === "DSH_PROFILE" && value.toLowerCase() === "multica") {
      reasons.push(`env ${key}=multica`);
      continue;
    }
    if (upper === "MULTICA_TOKEN" && value.startsWith("mat_")) {
      reasons.push(`env ${key} (mat_ task token)`);
      continue;
    }
    if ((upper === "TMPDIR" || upper === "TMP" || upper === "TEMP") && MULTICA_TASK_TEMP_RE.test(value)) {
      reasons.push(`env ${key} (Multica task temp dir)`);
    }
  }

  const marker = findDaemonTaskContextMarker(cwd);
  if (marker) {
    reasons.push(`task context marker ${marker}`);
  }

  if (reasons.length > 0) {
    throw new RelayError(
      "BROKER_ENV_UNSAFE",
      `Refusing to start relay broker inside a Multica task environment (detected: ${reasons.join(", ")}). Run this command manually in a clean host terminal outside any Multica task.`,
    );
  }
}

function formatBrokerRestartHint(scriptPath: string): string {
  return `\`node ${scriptPath} broker stop && node ${scriptPath} broker start\``;
}

function formatBrokerStartHint(scriptPath: string): string {
  return `\`node ${scriptPath} broker start\``;
}

async function withBrokerLock<T>(fn: () => Promise<T>): Promise<T> {
  ensureAcpxHomeDir();
  const lockPath = getBrokerLockPath();
  const ownerToken = `${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const deadline = Date.now() + BROKER_LOCK_WAIT_MS;

  while (true) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, token: ownerToken, startedAt: new Date().toISOString() }),
          "utf8",
        );
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code !== "EEXIST") {
        throw err;
      }

      let st;
      try {
        st = statSync(lockPath);
      } catch (statErr) {
        if ((statErr as NodeJS.ErrnoException).code === "ENOENT") {
          continue;
        }
        throw statErr;
      }

      const ageMs = Date.now() - st.mtimeMs;
      let stale = ageMs > BROKER_LOCK_STALE_MS;
      if (!stale) {
        try {
          const raw = readFileSync(lockPath, "utf8");
          const parsed = JSON.parse(raw) as { pid?: unknown };
          if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
            stale = true;
          }
        } catch (readErr) {
          if ((readErr as NodeJS.ErrnoException).code === "ENOENT") {
            continue;
          }
          // A freshly created lock may still be mid-write (0-byte/partial JSON); wait rather than stealing it.
          stale = false;
        }
      }

      if (stale) {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // retry loop will contend cleanly
        }
        continue;
      }

      if (Date.now() >= deadline) {
        throw new RelayError(
          "BROKER_TIMEOUT",
          `Timed out waiting for relay broker startup lock (${lockPath}).`,
        );
      }
      await sleepMs(50);
    }
  }

  try {
    return await fn();
  } finally {
    try {
      const current = JSON.parse(readFileSync(lockPath, "utf8")) as { token?: unknown };
      if (current.token === ownerToken) {
        rmSync(lockPath, { force: true });
      }
    } catch {
      // already released or replaced
    }
  }
}

async function sendBrokerRequest(
  req: BrokerRequest,
  timeoutMs: number,
  options: { allowFallbackConnectError?: boolean } = {},
): Promise<{ unavailable: true } | { unavailable: false; response: BrokerResponse }> {
  const endpoint = getBrokerEndpoint();
  const scriptPath = getRelayScriptPath();

  // On POSIX, check existsSync before net.createConnection so long HOME paths (>=104B)
  // fall back cleanly when no broker is running instead of throwing EINVAL.
  if (options.allowFallbackConnectError && process.platform !== "win32" && !existsSync(endpoint)) {
    return { unavailable: true };
  }

  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let connected = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const socket = createConnection(endpoint);

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.on("error", () => {});
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      fn();
    };

    socket.setTimeout(timeoutMs, () => {
      finish(() => {
        rejectPromise(
          new RelayError(
            "BROKER_TIMEOUT",
            `Relay broker request timed out after ${timeoutMs}ms. Check or restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
          ),
        );
      });
    });

    socket.on("connect", () => {
      connected = true;
      try {
        socket.write(`${JSON.stringify(req)}\n`, "utf8");
      } catch (err) {
        finish(() => {
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Failed to send request to relay broker (${(err as Error).message}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
            ),
          );
        });
      }
    });

    socket.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > BROKER_MAX_RESPONSE_BYTES) {
        finish(() => {
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Relay broker response exceeded ${BROKER_MAX_RESPONSE_BYTES} bytes.`,
            ),
          );
        });
        return;
      }
      chunks.push(chunk);
      if (chunk.includes(0x0a)) {
        const raw = Buffer.concat(chunks).toString("utf8");
        const nlIdx = raw.indexOf("\n");
        const line = raw.slice(0, nlIdx).trim();
        finish(() => {
          try {
            const parsed = JSON.parse(line) as BrokerResponse;
            if (!parsed || typeof parsed !== "object" || typeof parsed.ok !== "boolean") {
              rejectPromise(
                new RelayError("BROKER_UNAVAILABLE", "Relay broker returned malformed JSON response."),
              );
              return;
            }
            resolvePromise({ unavailable: false, response: parsed });
          } catch (err) {
            rejectPromise(
              new RelayError(
                "BROKER_UNAVAILABLE",
                `Relay broker returned invalid JSON (${(err as Error).message}).`,
              ),
            );
          }
        });
      }
    });

    socket.on("error", (err: NodeJS.ErrnoException) => {
      finish(() => {
        if (!connected && (err.code === "ENOENT" || err.code === "ECONNREFUSED")) {
          if (options.allowFallbackConnectError) {
            resolvePromise({ unavailable: true });
            return;
          }
          rejectPromise(
            new RelayError(
              "BROKER_UNAVAILABLE",
              `Relay broker is not running. Start it manually in a clean host terminal: ${formatBrokerStartHint(scriptPath)} (never start it from inside a Multica task).`,
            ),
          );
          return;
        }
        rejectPromise(
          new RelayError(
            "BROKER_UNAVAILABLE",
            `Relay broker connection error (${err.code ?? err.message}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
          ),
        );
      });
    });

    socket.on("close", () => {
      finish(() => {
        if (!connected && options.allowFallbackConnectError) {
          resolvePromise({ unavailable: true });
          return;
        }
        rejectPromise(
          new RelayError(
            "BROKER_UNAVAILABLE",
            `Relay broker closed connection unexpectedly before responding. Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
          ),
        );
      });
    });
  });
}

async function pingBroker(timeoutMs = BROKER_CONTROL_TIMEOUT_MS): Promise<BrokerPingInfo | null> {
  const res = await sendBrokerRequest(
    { protocolVersion: BROKER_PROTOCOL_VERSION, op: "ping" },
    timeoutMs,
    { allowFallbackConnectError: true },
  );
  if (res.unavailable) return null;
  if (!res.response.ok) {
    throw new RelayError(res.response.errorCode, res.response.error);
  }
  const r = res.response;
  return {
    protocolVersion: typeof r.protocolVersion === "number" ? r.protocolVersion : -1,
    pid: typeof r.pid === "number" ? r.pid : -1,
    startedAt: typeof r.startedAt === "string" ? r.startedAt : "",
    endpoint: typeof r.endpoint === "string" ? r.endpoint : getBrokerEndpoint(),
    scriptPath: typeof r.scriptPath === "string" ? r.scriptPath : "",
    inFlight: typeof r.inFlight === "number" ? r.inFlight : 0,
  };
}

/**
 * Dual-layer acpx dispatcher:
 * 1. If a clean-host broker is reachable, execute through it (100% native host env).
 * 2. If no broker is running (POSIX missing socket or pre-connect ENOENT/ECONNREFUSED),
 *    automatically fall back to direct sanitized execution.
 * 3. Any post-connect error, protocol mismatch, timeout, or acpx error fails explicitly
 *    without falling back (never risks duplicate submissions or masking broken brokers).
 */
export async function dispatchAcpxAction(
  req: AcpxActionRequest,
): Promise<{ result: Record<string, unknown>; transport: AcpxTransport }> {
  const scriptPath = getRelayScriptPath();
  const timeoutMs = acpxActionTimeoutMs(req.action) + BROKER_CLIENT_TIMEOUT_BUFFER_MS;
  const wireReq: BrokerRequest =
    req.action === "prompt"
      ? {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          op: "acpx",
          action: "prompt",
          cwd: req.cwd,
          agent: req.agent,
          sessionKey: req.sessionKey,
          promptFile: req.promptFile,
        }
      : {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          op: "acpx",
          action: req.action,
          cwd: req.cwd,
          agent: req.agent,
          sessionKey: req.sessionKey,
        };

  const brokerRes = await sendBrokerRequest(wireReq, timeoutMs, {
    allowFallbackConnectError: true,
  });

  if (brokerRes.unavailable) {
    const result = await execAcpxAction(req, { env: buildSanitizedAcpxEnv(process.env) });
    return { result, transport: "direct_sanitized" };
  }

  const resp = brokerRes.response;
  if (!resp.ok) {
    if (resp.errorCode === "BROKER_PROTOCOL_MISMATCH") {
      throw new RelayError(
        "BROKER_PROTOCOL_MISMATCH",
        `Relay broker protocol mismatch (broker v${resp.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
      );
    }
    if (
      resp.errorCode.startsWith("BROKER_") &&
      resp.errorCode !== "BROKER_INVALID_REQUEST" &&
      !resp.error.includes("broker start") &&
      !resp.error.includes("broker stop")
    ) {
      const trimmed = resp.error.replace(/\.$/, "");
      throw new RelayError(
        resp.errorCode,
        `${trimmed}. Restart it manually in a clean host terminal if needed: ${formatBrokerRestartHint(scriptPath)}.`,
      );
    }
    throw new RelayError(resp.errorCode, resp.error);
  }
  if (resp.protocolVersion !== BROKER_PROTOCOL_VERSION) {
    throw new RelayError(
      "BROKER_PROTOCOL_MISMATCH",
      `Relay broker protocol mismatch (broker v${resp.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
    );
  }
  return { result: resp.result ?? {}, transport: "broker" };
}

export async function ensureAcpxSession(
  cwd: string,
  agent: string,
  sessionKey: string,
): Promise<AcpxEnsureResult & { transport: AcpxTransport }> {
  const { result, transport } = await dispatchAcpxAction({
    action: "ensure",
    cwd,
    agent,
    sessionKey,
  });
  return { ...parseEnsureResult(result), transport };
}

export async function showAcpxSession(
  cwd: string,
  agent: string,
  sessionKey: string,
): Promise<AcpxShowResult> {
  const { result } = await dispatchAcpxAction({
    action: "show",
    cwd,
    agent,
    sessionKey,
  });
  return result as unknown as AcpxShowResult;
}

export async function queueAcpxPrompt(
  cwd: string,
  agent: string,
  sessionKey: string,
  absPromptFile: string,
): Promise<AcpxPromptQueuedResult & { transport: AcpxTransport }> {
  const { result, transport } = await dispatchAcpxAction({
    action: "prompt",
    cwd,
    agent,
    sessionKey,
    promptFile: absPromptFile,
  });
  return { ...parsePromptQueuedResult(result), transport };
}

export async function getAcpxStatus(
  cwd: string,
  agent: string,
  sessionKey: string,
): Promise<AcpxStatusSnapshot> {
  const { result } = await dispatchAcpxAction({
    action: "status",
    cwd,
    agent,
    sessionKey,
  });
  return parseStatusSnapshot(result);
}

function writeSocketResponse(
  socket: Socket,
  payload: BrokerResponse,
  onFlushed?: () => void,
): void {
  if (socket.destroyed) {
    onFlushed?.();
    return;
  }
  const line = `${JSON.stringify(payload)}\n`;
  try {
    socket.end(line, "utf8", () => {
      onFlushed?.();
    });
  } catch {
    onFlushed?.();
  }
}

function listenServer(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      rejectPromise(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(endpoint);
  });
}

function unlinkSocketIfOwned(endpoint: string, boundInode: number | null): void {
  if (process.platform === "win32" || boundInode === null) return;
  try {
    const st = lstatSync(endpoint);
    if (st.isSocket() && st.ino === boundInode) {
      unlinkSync(endpoint);
    }
  } catch {
    // already removed or replaced
  }
}

export async function runBrokerServer(): Promise<void> {
  assertCleanHostEnvironment();

  const endpoint = getBrokerEndpoint();
  const scriptPath = getRelayScriptPath();
  if (process.platform !== "win32" && Buffer.byteLength(endpoint, "utf8") >= POSIX_SUN_PATH_LIMIT) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Unix socket path "${endpoint}" exceeds ${POSIX_SUN_PATH_LIMIT - 1} bytes (OS sun_path limit).`,
    );
  }

  const startedAt = new Date().toISOString();
  let shuttingDown = false;
  let boundInode: number | null = null;
  let inFlight = 0;
  const activeAborts = new Set<AbortController>();
  const activeTasks = new Set<Promise<void>>();
  let shutdownPromise: Promise<void> | null = null;

  const server = createServer({ allowHalfOpen: false }, (socket) => {
    let handled = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];

    const readTimer = setTimeout(() => {
      if (handled) return;
      handled = true;
      writeSocketResponse(socket, {
        protocolVersion: BROKER_PROTOCOL_VERSION,
        ok: false,
        errorCode: "BROKER_TIMEOUT",
        error: "Timed out waiting for broker request line.",
      });
    }, BROKER_REQUEST_READ_TIMEOUT_MS);

    socket.on("error", () => {
      // swallow EPIPE / ECONNRESET on client disconnect
    });

    socket.on("data", (chunk: Buffer) => {
      if (handled) return;
      totalBytes += chunk.length;
      if (totalBytes > BROKER_MAX_REQUEST_BYTES) {
        handled = true;
        clearTimeout(readTimer);
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Request exceeds ${BROKER_MAX_REQUEST_BYTES} byte limit.`,
        });
        return;
      }
      chunks.push(chunk);
      if (!chunk.includes(0x0a)) return;

      handled = true;
      clearTimeout(readTimer);
      const raw = Buffer.concat(chunks).toString("utf8");
      const line = raw.slice(0, raw.indexOf("\n")).trim();

      let req: Record<string, unknown>;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected JSON object");
        }
        req = parsed as Record<string, unknown>;
      } catch (err) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Invalid JSON request (${(err as Error).message}).`,
        });
        return;
      }

      const op = req.op;
      if (op === "ping") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: true,
          pid: process.pid,
          startedAt,
          endpoint,
          scriptPath,
          inFlight,
        });
        return;
      }

      if (op === "shutdown") {
        shuttingDown = true;
        writeSocketResponse(
          socket,
          {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: true,
            pid: process.pid,
          },
          () => {
            void gracefulShutdown();
          },
        );
        return;
      }

      if (op !== "acpx") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Unsupported broker operation "${String(op)}".`,
        });
        return;
      }

      if (shuttingDown) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_SHUTTING_DOWN",
          error: "Relay broker is shutting down.",
        });
        return;
      }

      if (req.protocolVersion !== BROKER_PROTOCOL_VERSION) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_PROTOCOL_MISMATCH",
          error: `Relay broker protocol mismatch (broker v${BROKER_PROTOCOL_VERSION}, client v${String(req.protocolVersion)}).`,
        });
        return;
      }

      if (inFlight >= BROKER_MAX_IN_FLIGHT) {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_OVERLOADED",
          error: `Relay broker concurrency limit (${BROKER_MAX_IN_FLIGHT}) reached.`,
        });
        return;
      }

      const action = req.action;
      if (action !== "ensure" && action !== "show" && action !== "status" && action !== "prompt") {
        writeSocketResponse(socket, {
          protocolVersion: BROKER_PROTOCOL_VERSION,
          ok: false,
          errorCode: "BROKER_INVALID_REQUEST",
          error: `Unsupported acpx action "${String(action)}".`,
        });
        return;
      }

      const acpxReq: AcpxActionRequest =
        action === "prompt"
          ? {
              action: "prompt",
              cwd: String(req.cwd ?? ""),
              agent: String(req.agent ?? ""),
              sessionKey: String(req.sessionKey ?? ""),
              promptFile: String(req.promptFile ?? ""),
            }
          : {
              action,
              cwd: String(req.cwd ?? ""),
              agent: String(req.agent ?? ""),
              sessionKey: String(req.sessionKey ?? ""),
            };

      const abortController = new AbortController();
      let responseWritten = false;
      inFlight += 1;
      activeAborts.add(abortController);

      const onClientClose = (): void => {
        if (!responseWritten) {
          abortController.abort();
        }
      };
      socket.once("close", onClientClose);

      const task = (async () => {
        try {
          const result = await execAcpxAction(acpxReq, {
            env: process.env,
            signal: abortController.signal,
          });
          responseWritten = true;
          writeSocketResponse(socket, {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: true,
            result,
          });
        } catch (err) {
          responseWritten = true;
          const code: RelayErrorCode = err instanceof RelayError ? err.code : "ACPX_FAILED";
          const message = err instanceof Error ? err.message : String(err);
          writeSocketResponse(socket, {
            protocolVersion: BROKER_PROTOCOL_VERSION,
            ok: false,
            errorCode: code,
            error: message,
          });
        } finally {
          socket.off("close", onClientClose);
          activeAborts.delete(abortController);
          inFlight = Math.max(0, inFlight - 1);
        }
      })();

      activeTasks.add(task);
      void task.finally(() => {
        activeTasks.delete(task);
      });
    });

    socket.on("close", () => {
      clearTimeout(readTimer);
    });
  });

  const gracefulShutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      try {
        server.close();
      } catch {
        // ignore
      }
      unlinkSocketIfOwned(endpoint, boundInode);
      for (const ac of activeAborts) {
        ac.abort();
      }
      if (activeTasks.size > 0) {
        await Promise.race([
          Promise.allSettled(Array.from(activeTasks)),
          sleepMs(BROKER_SHUTDOWN_DRAIN_MS),
        ]);
      }
      process.exit(0);
    })();
    return shutdownPromise;
  };

  await withBrokerLock(async () => {
    if (process.platform !== "win32" && existsSync(endpoint) && !isPosixSocketPath(endpoint)) {
      throw new RelayError(
        "BROKER_INVALID_REQUEST",
        `Refusing to remove non-socket file at broker endpoint: ${endpoint}`,
      );
    }

    // Do NOT swallow non-connect ping errors (e.g. BROKER_TIMEOUT / EACCES / EOF):
    // only a genuine null (ENOENT / ECONNREFUSED) proves the socket is dead and safe to unlink.
    const existing = await pingBroker(1_000);
    if (existing) {
      throw new RelayError(
        "BROKER_UNAVAILABLE",
        `Relay broker is already running (pid=${existing.pid}, endpoint=${existing.endpoint}).`,
      );
    }

    if (process.platform !== "win32" && existsSync(endpoint)) {
      if (!isPosixSocketPath(endpoint)) {
        throw new RelayError(
          "BROKER_INVALID_REQUEST",
          `Refusing to remove non-socket file at broker endpoint: ${endpoint}`,
        );
      }
      unlinkSync(endpoint);
    }

    ensureAcpxHomeDir();
    if (process.platform !== "win32") {
      const prevUmask = process.umask(0o077);
      try {
        await listenServer(server, endpoint);
        chmodSync(endpoint, 0o600);
        boundInode = lstatSync(endpoint).ino;
      } finally {
        process.umask(prevUmask);
      }
    } else {
      await listenServer(server, endpoint);
    }
  });

  server.on("error", (err) => {
    try {
      process.stderr.write(`Relay broker server error: ${err.message}\n`);
    } catch {
      // ignore stderr write failures
    }
  });

  process.on("SIGTERM", () => {
    void gracefulShutdown();
  });
  process.on("SIGINT", () => {
    void gracefulShutdown();
  });

  // Keep foreground process alive until gracefulShutdown exits.
  await new Promise<void>(() => {});
}

function readLogTailSince(logPath: string, offset: number): string {
  try {
    const st = statSync(logPath);
    const start = Math.max(0, Math.min(offset, st.size));
    const byteLen = Math.min(st.size - start, 8 * 1024);
    if (byteLen <= 0) return "";
    const buf = Buffer.allocUnsafe(byteLen);
    const fd = openSync(logPath, "r");
    try {
      const read = readSync(fd, buf, 0, byteLen, start);
      return buf.subarray(0, read).toString("utf8").trim();
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

function parseChildStartupError(logTail: string): { errorCode?: RelayErrorCode; error?: string } | null {
  if (!logTail) return null;
  const candidates = [logTail];
  const lastJsonStart = logTail.lastIndexOf("\n{");
  if (lastJsonStart !== -1) {
    candidates.push(logTail.slice(lastJsonStart + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { ok?: unknown; errorCode?: unknown; error?: unknown };
      if (parsed && typeof parsed === "object" && parsed.ok === false && typeof parsed.error === "string") {
        return {
          errorCode: typeof parsed.errorCode === "string" ? (parsed.errorCode as RelayErrorCode) : undefined,
          error: parsed.error,
        };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function startBrokerDetached(): Promise<Record<string, unknown>> {
  assertCleanHostEnvironment();
  const scriptPath = getRelayScriptPath();
  const endpoint = getBrokerEndpoint();

  if (process.platform !== "win32" && Buffer.byteLength(endpoint, "utf8") >= POSIX_SUN_PATH_LIMIT) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Unix socket path "${endpoint}" exceeds ${POSIX_SUN_PATH_LIMIT - 1} bytes (OS sun_path limit).`,
    );
  }
  if (process.platform !== "win32" && existsSync(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Refusing to use non-socket file at broker endpoint: ${endpoint}`,
    );
  }

  // Fail closed on real ping errors (timeout / EACCES / malformed) rather than spawning a duplicate broker.
  const existing = await pingBroker(1_000);
  if (existing) {
    if (existing.protocolVersion !== BROKER_PROTOCOL_VERSION) {
      throw new RelayError(
        "BROKER_PROTOCOL_MISMATCH",
        `Relay broker is already running with incompatible protocol v${existing.protocolVersion} (expected v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
      );
    }
    return {
      ok: true,
      action: "already_running",
      ...existing,
    };
  }

  ensureAcpxHomeDir();
  const logPath = getBrokerLogPath();
  let logOffset = 0;
  try {
    const st = statSync(logPath);
    if (st.size > BROKER_LOG_MAX_BYTES) {
      truncateSync(logPath, 0);
      logOffset = 0;
    } else {
      logOffset = st.size;
    }
  } catch {
    logOffset = 0;
  }

  const spawnState: { exited: boolean; exitCode: number | null; error: Error | null } = {
    exited: false,
    exitCode: null,
    error: null,
  };
  const logFd = openSync(logPath, "a", 0o600);
  let child;
  try {
    child = spawn(process.execPath, [...process.execArgv, scriptPath, "broker", "run"], {
      detached: true,
      cwd: homedir(),
      env: process.env,
      // Capture both stdout (where main().catch prints JSON errors) and stderr into broker log.
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
  } finally {
    closeSync(logFd);
  }

  child.once("error", (err) => {
    spawnState.error = err;
  });
  child.once("exit", (code) => {
    spawnState.exited = true;
    spawnState.exitCode = code;
  });

  const deadline = Date.now() + BROKER_START_WAIT_MS;
  while (Date.now() < deadline) {
    if (spawnState.error) {
      throw new RelayError("BROKER_UNAVAILABLE", `Failed to spawn relay broker: ${spawnState.error.message}`);
    }
    const live = await pingBroker(500).catch((err) => {
      if (spawnState.exited) throw err;
      return null;
    });
    if (live) {
      child.unref();
      if (live.protocolVersion !== BROKER_PROTOCOL_VERSION) {
        throw new RelayError(
          "BROKER_PROTOCOL_MISMATCH",
          `Relay broker protocol mismatch (broker v${live.protocolVersion}, client v${BROKER_PROTOCOL_VERSION}). Restart it manually: ${formatBrokerRestartHint(scriptPath)}.`,
        );
      }
      return {
        ok: true,
        action: spawnState.exited ? "already_running" : "started",
        ...live,
      };
    }
    if (spawnState.exited) {
      const winner = await pingBroker(500);
      if (winner) {
        if (winner.protocolVersion !== BROKER_PROTOCOL_VERSION) {
          throw new RelayError(
            "BROKER_PROTOCOL_MISMATCH",
            `Relay broker is already running with incompatible protocol v${winner.protocolVersion} (expected v${BROKER_PROTOCOL_VERSION}). Restart it manually in a clean host terminal: ${formatBrokerRestartHint(scriptPath)}.`,
          );
        }
        return {
          ok: true,
          action: "already_running",
          ...winner,
        };
      }
      const detail = readLogTailSince(logPath, logOffset);
      const parsed = parseChildStartupError(detail);
      if (parsed?.error) {
        throw new RelayError(parsed.errorCode ?? "BROKER_UNAVAILABLE", parsed.error);
      }
      throw new RelayError(
        "BROKER_UNAVAILABLE",
        `Relay broker exited during startup (code=${spawnState.exitCode ?? "unknown"})${detail ? `: ${detail}` : "."}`,
      );
    }
    await sleepMs(50);
  }

  throw new RelayError(
    "BROKER_TIMEOUT",
    `Timed out waiting for relay broker to start within ${BROKER_START_WAIT_MS}ms.`,
  );
}

export async function getBrokerStatus(): Promise<Record<string, unknown>> {
  const endpoint = getBrokerEndpoint();
  if (process.platform !== "win32" && existsSync(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Non-socket file exists at broker endpoint: ${endpoint}`,
    );
  }
  const live = await pingBroker(BROKER_CONTROL_TIMEOUT_MS);
  if (live) {
    return {
      ok: true,
      running: true,
      ...live,
      protocolCompatible: live.protocolVersion === BROKER_PROTOCOL_VERSION,
    };
  }
  return {
    ok: true,
    running: false,
    endpoint,
    staleSocket: process.platform !== "win32" && existsSync(endpoint) && isPosixSocketPath(endpoint),
  };
}

export async function stopBroker(): Promise<Record<string, unknown>> {
  const endpoint = getBrokerEndpoint();
  if (process.platform !== "win32" && existsSync(endpoint) && !isPosixSocketPath(endpoint)) {
    throw new RelayError(
      "BROKER_INVALID_REQUEST",
      `Refusing to remove non-socket file at broker endpoint: ${endpoint}`,
    );
  }
  const res = await sendBrokerRequest(
    { protocolVersion: BROKER_PROTOCOL_VERSION, op: "shutdown" },
    BROKER_CONTROL_TIMEOUT_MS,
    { allowFallbackConnectError: true },
  );

  if (res.unavailable) {
    let stillLive: BrokerPingInfo | null = null;
    await withBrokerLock(async () => {
      // Fail closed on timeout/EACCES/EOF rather than unlinking a live hung broker's socket.
      stillLive = await pingBroker(500);
      if (!stillLive && process.platform !== "win32" && existsSync(endpoint) && isPosixSocketPath(endpoint)) {
        unlinkSync(endpoint);
      }
    });
    if (!stillLive) {
      return {
        ok: true,
        action: "already_stopped",
        endpoint,
      };
    }
    // A concurrent broker just came up; shut it down cleanly on retry.
    const retry = await sendBrokerRequest(
      { protocolVersion: BROKER_PROTOCOL_VERSION, op: "shutdown" },
      BROKER_CONTROL_TIMEOUT_MS,
      { allowFallbackConnectError: false },
    );
    if (retry.unavailable || !retry.response.ok) {
      throw new RelayError("BROKER_UNAVAILABLE", "Failed to stop concurrent relay broker.");
    }
    const retryPid = typeof retry.response.pid === "number" ? retry.response.pid : null;
    await waitForBrokerExit(retryPid);
    return {
      ok: true,
      action: "stopped",
      ...(retryPid !== null ? { pid: retryPid } : {}),
      endpoint,
    };
  }

  if (!res.response.ok) {
    throw new RelayError(res.response.errorCode, res.response.error);
  }

  const pid = typeof res.response.pid === "number" ? res.response.pid : null;
  await waitForBrokerExit(pid);
  return {
    ok: true,
    action: "stopped",
    ...(pid !== null ? { pid } : {}),
    endpoint,
  };
}

async function waitForBrokerExit(pid: number | null): Promise<void> {
  const deadline = Date.now() + BROKER_STOP_WAIT_MS;
  while (Date.now() < deadline) {
    let endpointAlive = false;
    try {
      const live = await pingBroker(300);
      endpointAlive = live !== null;
    } catch {
      // Treat timeout/EOF during drain as still alive rather than gone.
      endpointAlive = true;
    }
    const pidGone = pid === null || !isPidAlive(pid);
    if (!endpointAlive && pidGone) {
      return;
    }
    await sleepMs(50);
  }
  throw new RelayError(
    "BROKER_TIMEOUT",
    `Relay broker${pid !== null ? ` (pid=${pid})` : ""} did not exit within ${BROKER_STOP_WAIT_MS}ms.`,
  );
}
