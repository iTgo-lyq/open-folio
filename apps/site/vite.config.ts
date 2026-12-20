import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "../..");
const rootPkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
) as { version: string };

const FIRST_PARTY_SKILLS = [
  "spec-trail",
  "requirement-clarify",
  "tech-design",
  "frontend-development",
  "code-review",
  "blackbox-acceptance",
] as const;

const skillEntryTokens: Record<string, number> = {};
for (const skillId of FIRST_PARTY_SKILLS) {
  const skillMdPath = path.join(repoRoot, ".agents/skills", skillId, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    throw new Error(`Missing built skill entry file: ${skillMdPath}`);
  }
  const content = fs.readFileSync(skillMdPath, "utf8");
  skillEntryTokens[skillId] = encode(content).length;
}

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(`v${rootPkg.version}`),
    __SKILL_ENTRY_TOKENS__: JSON.stringify(skillEntryTokens),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 10685,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 10685,
    strictPort: true,
  },
});
