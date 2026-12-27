import {
  SpecTrailError,
  assertNoMulticaSyncLock,
  createDefaultPlatformRegistry,
  isSpecTrailError,
  type PlatformRegistry,
} from "@open-folio/core";
import { runChange } from "./commands/change/index.js";
import { runCi } from "./commands/ci.js";
import { runDoc } from "./commands/doc.js";
import { runHook } from "./commands/hook.js";
import { runInit } from "./commands/init.js";
import { runMedia } from "./commands/media.js";
import { runMultica } from "./commands/multica.js";
import { runPlugin } from "./commands/plugin.js";
import { runShare } from "./commands/share.js";
import { runSpike } from "./commands/spike.js";
import { runStatus } from "./commands/status.js";
import { runTopic } from "./commands/topic.js";
import { runVersion } from "./commands/version.js";
import type { CliRuntime, CommandOutput } from "./context.js";
import { HELP_TEXT, TOP_HELP } from "./help.js";

const GROUP_COMMANDS = new Set(["topic", "change", "spike", "doc", "media", "share", "multica", "plugin", "hook", "ci"]);

export interface RunCliOptions {
  cwd?: string;
  platform?: PlatformRegistry;
  stdin?: string;
}

export interface RunCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function wantsHelp(args: string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "-h" || arg === "--help") return true;
  }
  return false;
}

function wantsJson(args: string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--json") return true;
  }
  return false;
}

function resolveHelpText(argv: string[]): string | null {
  if (argv.length === 0) return TOP_HELP;
  const first = argv[0]!;
  if (first === "-h" || first === "--help" || first === "help") {
    const rest = argv.slice(1).filter((a) => !a.startsWith("-"));
    const key = rest.join(" ");
    return HELP_TEXT[key] ?? TOP_HELP;
  }
  if (GROUP_COMMANDS.has(first)) {
    const second = argv[1];
    if (!second || second === "-h" || second === "--help") {
      return HELP_TEXT[first] ?? TOP_HELP;
    }
    if (!second.startsWith("-") && wantsHelp(argv.slice(2))) {
      return HELP_TEXT[`${first} ${second}`] ?? HELP_TEXT[first] ?? TOP_HELP;
    }
    return null;
  }
  if (wantsHelp(argv.slice(1))) {
    return HELP_TEXT[first] ?? TOP_HELP;
  }
  return null;
}

export async function runCli(argv: string[], options: RunCliOptions = {}): Promise<RunCliResult> {
  const helpText = resolveHelpText(argv);
  if (helpText !== null) {
    return { exitCode: 0, stdout: `${helpText}\n`, stderr: "" };
  }

  const jsonMode = wantsJson(argv);
  const runtime: CliRuntime = {
    cwd: options.cwd ?? process.cwd(),
    platform: options.platform ?? createDefaultPlatformRegistry(),
    stdin: options.stdin,
  };

  try {
    const cmd = argv[0]!;
    const isMulticaVerify = cmd === "multica" && argv[1] === "verify";
    if (cmd !== "version" && !isMulticaVerify) {
      assertNoMulticaSyncLock(runtime.cwd);
    }

    let output: CommandOutput;

    switch (cmd) {
      case "status":
        output = await runStatus(argv.slice(1), runtime);
        break;
      case "init":
        output = await runInit(argv.slice(1), runtime);
        break;
      case "version":
        output = await runVersion(argv.slice(1));
        break;
      case "topic":
        output = await runTopic(argv[1], argv.slice(2), runtime);
        break;
      case "change":
        output = await runChange(argv[1], argv.slice(2), runtime);
        break;
      case "spike":
        output = await runSpike(argv[1], argv.slice(2), runtime);
        break;
      case "doc":
        output = await runDoc(argv[1], argv.slice(2), runtime);
        break;
      case "media":
        output = await runMedia(argv[1], argv.slice(2), runtime);
        break;
      case "share":
        output = await runShare(argv[1], argv.slice(2), runtime);
        break;
      case "multica":
        output = await runMultica(argv[1], argv.slice(2), runtime);
        break;
      case "plugin":
        output = await runPlugin(argv[1], argv.slice(2), runtime);
        break;
      case "hook":
        output = await runHook(argv[1], argv.slice(2), runtime);
        break;
      case "ci":
        output = await runCi(argv[1], argv.slice(2), runtime);
        break;
      default:
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: `未知命令：${cmd}（运行 \`cli --help\` 查看可用命令）`,
        });
    }

    const exitCode = output.exitCode ?? 0;
    const body = jsonMode ? `${JSON.stringify(output.json, null, 2)}\n` : `${output.text}\n`;
    return { exitCode, stdout: body, stderr: "" };
  } catch (err: unknown) {
    const stErr = isSpecTrailError(err)
      ? err
      : new SpecTrailError({
          code: "GIT_ERROR",
          message: (err as Error)?.message ?? String(err),
        });

    if (jsonMode) {
      return {
        exitCode: stErr.exitCode,
        stdout: `${JSON.stringify(stErr.toPayload(), null, 2)}\n`,
        stderr: "",
      };
    }
    return {
      exitCode: stErr.exitCode,
      stdout: "",
      stderr: `SpecTrail：${stErr.message}\n`,
    };
  }
}

async function main(): Promise<void> {
  const result = await runCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}

// Run automatically when executed as CLI entrypoint (including bundled `.agents/skills/spec-trail/cli.mjs`).
const entryPath = process.argv[1];
if (entryPath && (entryPath.endsWith("cli.mjs") || entryPath.endsWith("index.ts") || entryPath.endsWith("index.js"))) {
  void main();
}
