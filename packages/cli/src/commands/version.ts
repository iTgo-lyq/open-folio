import { assertNoExtraPositionals, parseFlags } from "../args.js";
import { getCliVersion, type CommandOutput } from "../context.js";

export async function runVersion(argv: string[]): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {});
  assertNoExtraPositionals(parsed, 0);
  const version = getCliVersion();
  return {
    text: version,
    json: { version },
  };
}
