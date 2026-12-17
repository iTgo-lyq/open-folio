import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_SERVICE_HOST = "::";
export const DEFAULT_SERVICE_PORT = 11117;

export function resolveServiceConfig(env = process.env) {
  const rawHost = env.OPENFOLIO_HOST;
  const host = (rawHost === undefined ? DEFAULT_SERVICE_HOST : rawHost).trim();
  if (!host || /[\s/\\?#\x00-\x1f\x7f]/.test(host)) {
    throw new Error(`Invalid OPENFOLIO_HOST: ${JSON.stringify(rawHost)}`);
  }

  const rawPort = env.OPENFOLIO_PORT;
  const port =
    rawPort === undefined || rawPort.trim() === ""
      ? DEFAULT_SERVICE_PORT
      : Number(rawPort.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid OPENFOLIO_PORT: ${JSON.stringify(rawPort)} (must be an integer 1..65535)`,
    );
  }

  const rawDataDir = env.OPENFOLIO_DATA_DIR;
  const dataDir = resolve(
    rawDataDir && rawDataDir.trim()
      ? rawDataDir.trim()
      : join(homedir(), ".local", "share", "open-folio-v2"),
  );

  const serviceDir = join(dataDir, "service");
  const stateFile = join(serviceDir, "service.json");
  const logFile = join(serviceDir, "service.log");

  const probeUrls = buildProbeUrls(host, port);

  return {
    host,
    port,
    dataDir,
    serviceDir,
    stateFile,
    logFile,
    probeUrls,
  };
}

export function buildProbeUrls(host, port) {
  if (host === "::" || host === "[::]") {
    return [
      `http://[::1]:${port}/api/session`,
      `http://127.0.0.1:${port}/api/session`,
    ];
  }
  if (host === "0.0.0.0") {
    return [`http://127.0.0.1:${port}/api/session`];
  }
  const clean = host.replace(/^\[|\]$/g, "");
  if (clean.includes(":")) {
    return [`http://[${clean}]:${port}/api/session`];
  }
  return [`http://${clean}:${port}/api/session`];
}
