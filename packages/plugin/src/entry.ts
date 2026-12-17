import { startAntigravityServer } from "./antigravity.ts";
import { startClaudeServer } from "./claude.ts";
import { startCodexServer } from "./codex.ts";

declare const __PLUGIN_VERSION__: string | undefined;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "0.0.0";

function parseHostArg(argv: string[]): "antigravity" | "codex" | "claude" {
  let host: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host") {
      host = argv[i + 1];
      i++;
    } else if (arg?.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    }
  }
  if (host === "antigravity" || host === "codex" || host === "claude") {
    return host;
  }
  process.stderr.write(
    `SpecTrail plugin: 缺少或非法的 --host 参数（收到：${String(host ?? "")}；可选：antigravity | codex | claude）\n`,
  );
  process.exit(1);
}

const host = parseHostArg(process.argv.slice(2));
if (host === "antigravity") {
  startAntigravityServer(PLUGIN_VERSION);
} else if (host === "codex") {
  startCodexServer(PLUGIN_VERSION);
} else {
  startClaudeServer(PLUGIN_VERSION);
}
