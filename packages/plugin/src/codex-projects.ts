import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "smol-toml";
import type { McpStdioServer } from "./mcp-stdio.ts";

export function projectId(path: string) {
  return createHash("sha256").update(path).digest("hex").slice(0, 16);
}

export interface Project {
  id: string;
  name: string;
  path: string;
}

// The desktop app can open a pane in a shared, projectless draft thread.
// Only check exact entries from its trust list. Never search parent folders.
function trustedProjects(): Project[] {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  let config;
  try {
    config = parse(readFileSync(join(home, "config.toml"), "utf8"));
  } catch {
    // Parse errors may contain unrelated configuration values.
    return [];
  }

  const projects: Project[] = [];
  for (const [path, entry] of Object.entries(config.projects ?? {})) {
    if (
      !isAbsolute(path) ||
      !entry ||
      typeof entry !== "object" ||
      !("trust_level" in entry) ||
      entry.trust_level !== "trusted"
    ) {
      continue;
    }
    try {
      const marker = join(path, ".spectrail", "workflow.json");
      if (realpathSync(path) !== path || realpathSync(marker) !== marker || !statSync(marker).isFile()) continue;
      projects.push({ id: projectId(path), name: basename(path), path });
    } catch {
      // Former worktrees and projects without SpecTrail are common.
    }
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

export async function sharedProjects(server: McpStdioServer): Promise<{ projects: Project[]; selected?: Project }> {
  const projects = trustedProjects();
  if (!server.getClientCapabilities()?.roots) return { projects };
  try {
    const { roots } = await server.listRoots({ timeout: 1500 });
    if (!roots.length) return { projects };
    if (roots.length === 1) {
      const path = fileURLToPath(roots[0]!.uri);
      const selected = projects.find((project) => project.path === path);
      if (selected) return { projects: [selected], selected };
    }
  } catch {
    // A failed or unusable scope must not broaden automatic discovery.
  }
  return { projects: [] };
}
