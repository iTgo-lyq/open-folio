import { SpecTrailError } from "@open-folio/core";

export interface FlagSpec {
  type: "string" | "boolean";
  alias?: string;
}

export interface ParsedArgs {
  flags: Record<string, string | boolean | undefined>;
  positionals: string[];
  help: boolean;
  json: boolean;
}

export function parseFlags(
  argv: string[],
  spec: Record<string, FlagSpec>,
): ParsedArgs {
  const fullSpec: Record<string, FlagSpec> = {
    help: { type: "boolean", alias: "h" },
    json: { type: "boolean" },
    ...spec,
  };

  const aliasToLong = new Map<string, string>();
  for (const [longName, def] of Object.entries(fullSpec)) {
    if (def.alias) aliasToLong.set(def.alias, longName);
  }

  const flags: Record<string, string | boolean | undefined> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      const inlineValue = eq >= 0 ? token.slice(eq + 1) : undefined;
      const def = fullSpec[name];
      if (!def) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `未知选项：--${name}`,
        });
      }
      if (def.type === "boolean") {
        if (inlineValue !== undefined) {
          throw new SpecTrailError({
            code: "INVALID_ARGS",
            message: `布尔选项 --${name} 不接受参数值。`,
          });
        }
        flags[name] = true;
      } else {
        if (inlineValue !== undefined) {
          flags[name] = inlineValue;
        } else {
          if (i + 1 >= argv.length) {
            throw new SpecTrailError({
              code: "INVALID_ARGS",
              message: `选项 --${name} 缺少参数值。`,
            });
          }
          flags[name] = argv[++i]!;
        }
      }
      continue;
    }
    if (token.startsWith("-") && token.length === 2) {
      const short = token.slice(1);
      const longName = aliasToLong.get(short);
      if (!longName) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `未知选项：-${short}`,
        });
      }
      const def = fullSpec[longName]!;
      if (def.type === "boolean") {
        flags[longName] = true;
      } else {
        if (i + 1 >= argv.length) {
          throw new SpecTrailError({
            code: "INVALID_ARGS",
            message: `选项 -${short} 缺少参数值。`,
          });
        }
        flags[longName] = argv[++i]!;
      }
      continue;
    }
    positionals.push(token);
  }

  return {
    flags,
    positionals,
    help: Boolean(flags.help),
    json: Boolean(flags.json),
  };
}

export function getStringFlag(parsed: ParsedArgs, name: string): string | undefined {
  const v = parsed.flags[name];
  return typeof v === "string" ? v : undefined;
}

export function requireStringFlag(parsed: ParsedArgs, name: string, label?: string): string {
  const v = getStringFlag(parsed, name);
  if (v === undefined || v.trim().length === 0) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `缺少必填参数 --${name}${label ? `（${label}）` : ""}。`,
    });
  }
  return v.trim();
}

export function getBoolFlag(parsed: ParsedArgs, name: string): boolean {
  return parsed.flags[name] === true;
}

export function assertNoExtraPositionals(parsed: ParsedArgs, maxAllowed = 0): void {
  if (parsed.positionals.length > maxAllowed) {
    const extra = parsed.positionals.slice(maxAllowed).join(" ");
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `存在多余的位置参数：${extra}`,
    });
  }
}
