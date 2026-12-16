import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_SKILL = join(ROOT, "skill");
const DIST_SKILL = join(ROOT, ".agents/skills/spec-trail");
const TMP_SKILL = join(ROOT, `.agents/skills/.spec-trail.tmp-${process.pid}-${Date.now()}`);
const CLI_ENTRY = join(ROOT, "packages/cli/src/index.ts");
const CLI_OUT = join(TMP_SKILL, "cli.mjs");

// Root package.json is the sole version source of truth.
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version)) {
  console.error(`Invalid root package.json version: ${String(pkg.version)}`);
  process.exit(1);
}

// Build in temporary directory first so failures never wipe out the existing working distribution bundle.
mkdirSync(TMP_SKILL, { recursive: true });
const copiedFiles = [];

function copySkillFiles(srcDir, dstDir) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(dstPath, { recursive: true });
      copySkillFiles(srcPath, dstPath);
    } else if (entry.isFile()) {
      if (entry.name.endsWith(".zh.md") || entry.name === "version.json") continue;
      copyFileSync(srcPath, dstPath);
      copiedFiles.push(relative(TMP_SKILL, dstPath));
    }
  }
}

try {
  copySkillFiles(SRC_SKILL, TMP_SKILL);

  // Generate distribution version.json directly from root package.json.
  writeFileSync(join(TMP_SKILL, "version.json"), `${JSON.stringify({ version: pkg.version }, null, 2)}\n`, "utf8");
  copiedFiles.push("version.json");
  copiedFiles.sort();

  await build({
    entryPoints: [CLI_ENTRY],
    outfile: CLI_OUT,
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    charset: "utf8",
    minify: false,
    define: {
      __SPECTRAIL_VERSION__: JSON.stringify(pkg.version),
    },
    banner: {
      js: "#!/usr/bin/env node",
    },
  });

  chmodSync(CLI_OUT, 0o755);

  // Swap staged build into place cleanly.
  const backupDir = `${DIST_SKILL}.old-${process.pid}-${Date.now()}`;
  const hadOld = existsSync(DIST_SKILL);
  if (hadOld) renameSync(DIST_SKILL, backupDir);
  try {
    renameSync(TMP_SKILL, DIST_SKILL);
    if (hadOld) rmSync(backupDir, { recursive: true, force: true });
  } catch (swapErr) {
    if (hadOld && existsSync(backupDir) && !existsSync(DIST_SKILL)) {
      renameSync(backupDir, DIST_SKILL);
    }
    throw swapErr;
  }
} catch (err) {
  rmSync(TMP_SKILL, { recursive: true, force: true });
  throw err;
}

const cliBytes = statSync(join(DIST_SKILL, "cli.mjs")).size;
console.log(
  `Built .agents/skills/spec-trail (v${pkg.version}): ${copiedFiles.length} skill files [${copiedFiles.join(", ")}] + cli.mjs (${(cliBytes / 1024).toFixed(1)} KB)`,
);
