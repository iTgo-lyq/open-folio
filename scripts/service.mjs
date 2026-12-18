#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { openSync, closeSync } from "node:fs";
import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveServiceConfig } from "./lib/service-config.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const webDir = join(repoRoot, "apps", "web");
const nextBin = join(webDir, "node_modules", "next", "dist", "bin", "next");

const STOP_SIGTERM_MS = 10_000;
const STOP_SIGKILL_MS = 5_000;
const HEALTH_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 200;
const TAIL_LOG_MAX_BYTES = 256 * 1024;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== "ESRCH";
  }
}

async function isManagedNextProcess(pid) {
  if (!isProcessAlive(pid)) return false;
  try {
    const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
    const text = cmdline.replace(/\0/g, " ");
    return (
      text.includes("next-server") ||
      (text.includes("next") && text.includes("start"))
    );
  } catch {
    // Non-Linux or unreadable /proc: fall back to PID liveness
    return isProcessAlive(pid);
  }
}

function sendSignal(pid, signal) {
  try {
    process.kill(-pid, signal);
    return;
  } catch (err) {
    if (err?.code !== "ESRCH" && err?.code !== "EPERM") throw err;
  }
  try {
    process.kill(pid, signal);
  } catch (err) {
    if (err?.code !== "ESRCH") throw err;
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await sleep(100);
  }
  return !isProcessAlive(pid);
}

async function atomicWriteJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, filePath);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

async function readState(stateFile) {
  try {
    const raw = JSON.parse(await readFile(stateFile, "utf8"));
    if (
      raw &&
      typeof raw === "object" &&
      Number.isInteger(raw.pid) &&
      (raw.slot === "a" || raw.slot === "b")
    ) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

async function probeUrl(url) {
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(2_000),
      redirect: "manual",
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function probeAll(urls) {
  for (const url of urls) {
    if (!(await probeUrl(url))) return false;
  }
  return true;
}

async function isPortAccepting(host, port) {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port });
    let done = false;
    const finish = (accepted) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolvePromise(accepted);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function assertPortAvailable(cfg) {
  for (const rawUrl of cfg.probeUrls) {
    const u = new URL(rawUrl);
    const targetHost = u.hostname.replace(/^\[|\]$/g, "");
    if (await isPortAccepting(targetHost, cfg.port)) {
      throw new Error(
        `Port ${cfg.port} is already in use (${targetHost}:${cfg.port}). Stop the existing process or set OPENFOLIO_PORT.`,
      );
    }
  }
}

async function tailLog(logFile, lines = 40) {
  let fh;
  try {
    fh = await open(logFile, "r");
    const info = await fh.stat();
    const length = Math.min(info.size, TAIL_LOG_MAX_BYTES);
    if (length === 0) return "";
    const offset = info.size - length;
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    let text = buf.subarray(0, bytesRead).toString("utf8");
    if (offset > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline >= 0) text = text.slice(firstNewline + 1);
    }
    const list = text.replace(/\r?\n$/, "").split(/\r?\n/);
    return list.slice(Math.max(0, list.length - lines)).join("\n");
  } catch {
    return "";
  } finally {
    await fh?.close().catch(() => {});
  }
}

function slotBuildDir(slot) {
  return `.next-service-${slot}`;
}

async function writeSlotTsconfig(slot) {
  const buildDir = slotBuildDir(slot);
  const tsconfigPath = join(webDir, `tsconfig.service-${slot}.json`);
  const content = {
    extends: "./tsconfig.json",
    include: [
      "next-env.d.ts",
      "**/*.ts",
      "**/*.tsx",
      `${buildDir}/types/**/*.ts`,
    ],
    exclude: [
      "node_modules",
      ".next",
      ".next-e2e",
      ".next-service-a",
      ".next-service-b",
    ],
  };
  await writeFile(tsconfigPath, `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

async function buildSlot(slot) {
  const buildDir = slotBuildDir(slot);
  await writeSlotTsconfig(slot);
  console.log(`[openfolio-service] Building web production bundle into ${buildDir}...`);
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      "pnpm",
      ["--filter", "@open-folio/web", "build"],
      {
        cwd: repoRoot,
        stdio: "inherit",
        env: {
          ...process.env,
          OPENFOLIO_BUILD_DIR: buildDir,
        },
      },
    );
    child.on("error", rejectPromise);
    child.on("close", (code, sig) => {
      if (code === 0 && !sig) resolvePromise();
      else {
        rejectPromise(
          new Error(
            `Web build failed (slot=${slot}, code=${code ?? "null"}, signal=${sig ?? "none"})`,
          ),
        );
      }
    });
  });
}

async function ensureSlotBuilt(slot) {
  const buildIdPath = join(webDir, slotBuildDir(slot), "BUILD_ID");
  try {
    await access(buildIdPath);
  } catch {
    throw new Error(
      `Slot "${slot}" (${slotBuildDir(slot)}) is not built yet. Re-run without --no-build.`,
    );
  }
}

async function stopService(cfg) {
  const state = await readState(cfg.stateFile);
  if (!state) {
    console.log("[openfolio-service] Service is not running (no state file).");
    return false;
  }

  const running = await isManagedNextProcess(state.pid);
  if (!running) {
    await unlink(cfg.stateFile).catch(() => {});
    console.log(
      `[openfolio-service] Cleaned stale state for exited PID ${state.pid}.`,
    );
    return false;
  }

  console.log(
    `[openfolio-service] Stopping PID ${state.pid} (slot=${state.slot}, ${state.host}:${state.port})...`,
  );
  sendSignal(state.pid, "SIGTERM");
  let exited = await waitForExit(state.pid, STOP_SIGTERM_MS);
  if (!exited) {
    console.warn(
      `[openfolio-service] PID ${state.pid} did not exit within ${STOP_SIGTERM_MS}ms; sending SIGKILL...`,
    );
    sendSignal(state.pid, "SIGKILL");
    exited = await waitForExit(state.pid, STOP_SIGKILL_MS);
    if (!exited) {
      throw new Error(`Failed to stop PID ${state.pid} after SIGKILL.`);
    }
  }
  await unlink(cfg.stateFile).catch(() => {});
  console.log(`[openfolio-service] Stopped PID ${state.pid}.`);
  return true;
}

async function startInSlot(slot, cfg) {
  await ensureSlotBuilt(slot);
  await access(nextBin);
  await assertPortAvailable(cfg);
  await mkdir(cfg.serviceDir, { recursive: true, mode: 0o700 });

  const buildDir = slotBuildDir(slot);
  const logFd = openSync(cfg.logFile, "a", 0o600);
  let child;
  try {
    child = spawn(
      process.execPath,
      [nextBin, "start", "--hostname", cfg.host, "--port", String(cfg.port)],
      {
        cwd: webDir,
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: {
          ...process.env,
          NODE_ENV: "production",
          OPENFOLIO_BUILD_DIR: buildDir,
          OPENFOLIO_DATA_DIR: cfg.dataDir,
        },
      },
    );
  } finally {
    closeSync(logFd);
  }

  const pid = child.pid;
  if (!pid) {
    throw new Error("Failed to spawn OpenFolio Next.js production server.");
  }

  let earlyExit = null;
  child.once("exit", (code, sig) => {
    earlyExit = { code, sig };
  });
  child.unref();

  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (earlyExit || !isProcessAlive(pid)) {
      const tail = await tailLog(cfg.logFile, 40);
      throw new Error(
        `OpenFolio exited early before becoming healthy (pid=${pid}, code=${earlyExit?.code ?? "unknown"}, signal=${earlyExit?.sig ?? "none"}).\n--- Recent service.log ---\n${tail}`,
      );
    }
    if (await probeAll(cfg.probeUrls)) {
      const nextState = {
        pid,
        slot,
        buildDir,
        host: cfg.host,
        port: cfg.port,
        dataDir: cfg.dataDir,
        startedAt: new Date().toISOString(),
        cwd: repoRoot,
      };
      await atomicWriteJson(cfg.stateFile, nextState);
      console.log(
        `[openfolio-service] Running (pid=${pid}, slot=${slot}, listen=${cfg.host}:${cfg.port}, probes=${cfg.probeUrls.join(", ")})`,
      );
      return nextState;
    }
    await sleep(POLL_INTERVAL_MS);
  }

  sendSignal(pid, "SIGTERM");
  if (!(await waitForExit(pid, 3_000))) {
    sendSignal(pid, "SIGKILL");
    await waitForExit(pid, 2_000);
  }
  const tail = await tailLog(cfg.logFile, 40);
  throw new Error(
    `OpenFolio failed health probes (${cfg.probeUrls.join(", ")}) within ${HEALTH_TIMEOUT_MS}ms.\n--- Recent service.log ---\n${tail}`,
  );
}

async function cmdStart(cfg, noBuild) {
  const state = await readState(cfg.stateFile);
  if (state) {
    const alive = await isManagedNextProcess(state.pid);
    if (alive && state.port === cfg.port && (await probeAll(cfg.probeUrls))) {
      console.log(
        `[openfolio-service] Already running and healthy (pid=${state.pid}, slot=${state.slot}, listen=${state.host}:${state.port}).`,
      );
      return;
    }
    if (!alive) {
      await unlink(cfg.stateFile).catch(() => {});
    } else {
      throw new Error(
        `Existing OpenFolio process (pid=${state.pid}, ${state.host}:${state.port}) is still alive. Use "pnpm service:restart" or "pnpm service:stop" first.`,
      );
    }
  }

  const slot = state?.slot === "b" ? "b" : "a";
  if (!noBuild) {
    await buildSlot(slot);
  }
  await startInSlot(slot, cfg);
}

async function cmdRestart(cfg, noBuild) {
  const state = await readState(cfg.stateFile);
  const running = state ? await isManagedNextProcess(state.pid) : false;
  const activeSlot = running ? state.slot : state?.slot === "b" ? "b" : "a";

  if (noBuild) {
    const targetSlot = activeSlot;
    await ensureSlotBuilt(targetSlot);
    if (running) await stopService(cfg);
    else if (state) await unlink(cfg.stateFile).catch(() => {});
    await startInSlot(targetSlot, cfg);
    return;
  }

  // Build into the inactive slot FIRST so any build error keeps the live service untouched.
  const nextSlot = running ? (activeSlot === "a" ? "b" : "a") : "a";
  await buildSlot(nextSlot);
  if (running) {
    await stopService(cfg);
  } else if (state) {
    await unlink(cfg.stateFile).catch(() => {});
  }
  await startInSlot(nextSlot, cfg);
}

async function cmdStatus(cfg) {
  const state = await readState(cfg.stateFile);
  if (!state) {
    console.log(
      `[openfolio-service] stopped (configured listen=${cfg.host}:${cfg.port}, dataDir=${cfg.dataDir})`,
    );
    process.exitCode = 1;
    return;
  }
  const alive = await isManagedNextProcess(state.pid);
  if (!alive) {
    console.log(
      `[openfolio-service] stopped (stale pid=${state.pid}, slot=${state.slot})`,
    );
    process.exitCode = 1;
    return;
  }
  const healthy = await probeAll(cfg.probeUrls);
  console.log(
    `[openfolio-service] ${healthy ? "running" : "unhealthy"} (pid=${state.pid}, slot=${state.slot}, listen=${state.host}:${state.port}, startedAt=${state.startedAt}, log=${cfg.logFile})`,
  );
  if (!healthy) process.exitCode = 1;
}

async function cmdLogs(cfg, lines) {
  const out = await tailLog(cfg.logFile, lines);
  if (!out) {
    console.log(`[openfolio-service] No logs yet at ${cfg.logFile}`);
    return;
  }
  console.log(out);
}

function parseArgs(argv) {
  const [command = "status", ...rest] = argv;
  if (command === "-h" || command === "--help") {
    return { command: "help", noBuild: false, lines: 80 };
  }
  let noBuild = false;
  let lines = 80;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--") {
      continue;
    } else if (arg === "--no-build") {
      noBuild = true;
    } else if (arg === "--lines") {
      const val = Number(rest[++i]);
      if (!Number.isInteger(val) || val < 1 || val > 5000) {
        throw new Error(`Invalid --lines value: ${rest[i]}`);
      }
      lines = val;
    } else if (arg === "-h" || arg === "--help") {
      return { command: "help", noBuild, lines };
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { command, noBuild, lines };
}

async function main() {
  const { command, noBuild, lines } = parseArgs(process.argv.slice(2));
  if (command === "help") {
    console.log(
      [
        "Usage: node scripts/service.mjs <start|stop|restart|status|logs> [options]",
        "",
        "Options:",
        "  --no-build    Skip pnpm build:web (start/restart reuses active slot)",
        "  --lines <N>   Number of log lines to display (logs, default 80)",
        "",
        "Environment:",
        "  OPENFOLIO_HOST      Listen host (default ::)",
        "  OPENFOLIO_PORT      Listen port (default 11117)",
        "  OPENFOLIO_DATA_DIR  Persistent data dir (default ~/.local/share/open-folio-v2)",
      ].join("\n"),
    );
    return;
  }

  const cfg = resolveServiceConfig();
  if (command === "start") await cmdStart(cfg, noBuild);
  else if (command === "stop") await stopService(cfg);
  else if (command === "restart") await cmdRestart(cfg, noBuild);
  else if (command === "status") await cmdStatus(cfg);
  else if (command === "logs") await cmdLogs(cfg, lines);
  else {
    throw new Error(
      `Unknown command "${command}". Expected one of: start, stop, restart, status, logs`,
    );
  }
}

main().catch((err) => {
  console.error(`[openfolio-service] ERROR: ${err?.message ?? err}`);
  process.exit(1);
});
