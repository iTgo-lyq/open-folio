import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
      message: `无法读取主工作区环境文件 \`${absPath}\`：${(err as Error)?.message ?? String(err)}`,
    });
  }
}

/**
 * Loads env values with precedence: non-empty processEnv > `<primaryRoot>/.env.local` > `<primaryRoot>/.env`.
 */
export function loadPrimaryWorkspaceEnv(
  primaryRoot: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {
    ...readEnvFile(join(primaryRoot, ".env")),
    ...readEnvFile(join(primaryRoot, ".env.local")),
  };
  for (const [key, value] of Object.entries(processEnv)) {
    if (typeof value === "string" && value.trim().length > 0) {
      merged[key] = value;
    }
  }
  return merged;
}
