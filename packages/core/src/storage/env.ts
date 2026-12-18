import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SpecTrailError } from "../errors.ts";

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const line = trimmed.startsWith("export ") ? trimmed.slice("export ".length).trim() : trimmed;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1).replace(/\\([nrt"\\])/g, (_, ch: string) => {
        if (ch === "n") return "\n";
        if (ch === "r") return "\r";
        if (ch === "t") return "\t";
        return ch;
      });
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(" #");
      if (commentIdx >= 0) {
        value = value.slice(0, commentIdx).trim();
      }
    }
    result[key] = value;
  }
  return result;
}

function readEnvFile(absPath: string): Record<string, string> {
  if (!existsSync(absPath)) return {};
  try {
    return parseDotEnv(readFileSync(absPath, "utf8"));
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return {};
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: `无法读取环境文件 \`${absPath}\`：${(err as Error)?.message ?? String(err)}`,
    });
  }
}

function mergeNonEmptyEnv(
  target: Record<string, string | undefined>,
  source: Record<string, string | undefined>,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value.trim().length > 0) {
      target[key] = value;
    }
  }
}

/**
 * Loads env values with precedence: non-empty processEnv > `<primaryRoot>/.env.local` > `<primaryRoot>/.env`.
 * Blank values in `.env.local` do not clobber non-empty values in `.env`.
 */
export function loadPrimaryWorkspaceEnv(
  primaryRoot: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  return loadWorkspaceEnv(primaryRoot, primaryRoot, processEnv);
}

/**
 * Loads workspace env values with precedence:
 * non-empty processEnv > `<repoRoot>/.env.local` > `<repoRoot>/.env` > `<primaryRoot>/.env.local` > `<primaryRoot>/.env`.
 * Blank values in higher-precedence `.env` files do not clobber non-empty values from the primary workspace.
 */
export function loadWorkspaceEnv(
  repoRoot: string,
  primaryRoot: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  mergeNonEmptyEnv(merged, readEnvFile(join(primaryRoot, ".env")));
  mergeNonEmptyEnv(merged, readEnvFile(join(primaryRoot, ".env.local")));
  if (resolve(repoRoot) !== resolve(primaryRoot)) {
    mergeNonEmptyEnv(merged, readEnvFile(join(repoRoot, ".env")));
    mergeNonEmptyEnv(merged, readEnvFile(join(repoRoot, ".env.local")));
  }
  mergeNonEmptyEnv(merged, processEnv);
  return merged;
}
