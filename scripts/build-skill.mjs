import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildUnifiedPluginBundle } from "./lib/build-plugin-bundle.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_SKILLS_ROOT = join(ROOT, "skills-src");
const DIST_SKILLS_ROOT = join(ROOT, ".agents/skills");
const CLI_ENTRY = join(ROOT, "packages/cli/src/index.ts");
const RELAY_ENTRY = join(ROOT, "packages/cli/src/relay/index.ts");

// Root package.json is the sole version source of truth.
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version)) {
  console.error(`Invalid root package.json version: ${String(pkg.version)}`);
  process.exit(1);
}

if (!existsSync(SRC_SKILLS_ROOT)) {
  console.error("Missing skills-src/ source directory.");
  process.exit(1);
}

const skillNames = readdirSync(SRC_SKILLS_ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b));

if (skillNames.length === 0) {
  console.error("No skill directories found under skills-src/.");
  process.exit(1);
}

function copySkillFiles(srcDir, dstDir, rootTmp, copiedFiles) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(dstPath, { recursive: true });
      copySkillFiles(srcPath, dstPath, rootTmp, copiedFiles);
    } else if (entry.isFile()) {
      if (entry.name.endsWith(".zh.md") || entry.name === "version.json") continue;
      copyFileSync(srcPath, dstPath);
      copiedFiles.push(relative(rootTmp, dstPath));
    }
  }
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(abs);
    else if (entry.isFile()) total += statSync(abs).size;
  }
  return total;
}

mkdirSync(DIST_SKILLS_ROOT, { recursive: true });

for (const skillName of skillNames) {
  const srcSkill = join(SRC_SKILLS_ROOT, skillName);
  const distSkill = join(DIST_SKILLS_ROOT, skillName);
  const tmpSkill = join(DIST_SKILLS_ROOT, `.${skillName}.tmp-${process.pid}-${Date.now()}`);
  const copiedFiles = [];

  mkdirSync(tmpSkill, { recursive: true });

  try {
    copySkillFiles(srcSkill, tmpSkill, tmpSkill, copiedFiles);

    const hasCli = skillName === "spec-trail";
    if (hasCli) {
      const pluginDir = join(tmpSkill, "plugin");
      const { meta } = await buildUnifiedPluginBundle({ root: ROOT, outDir: pluginDir, rootPkgOverride: pkg });

      // Generate distribution version.json directly from root package.json & distribution meta.
      writeFileSync(
        join(tmpSkill, "version.json"),
        `${JSON.stringify(
          {
            version: meta.version,
            origin: meta.origin,
            upstreamBaseVersion: meta.upstreamBaseVersion,
            ...(meta.updateCheckUrl ? { updateCheckUrl: meta.updateCheckUrl } : {}),
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      copiedFiles.push("version.json");

      const cliOut = join(tmpSkill, "cli.mjs");
      await build({
        entryPoints: [CLI_ENTRY],
        outfile: cliOut,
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
      chmodSync(cliOut, 0o755);

      const relayOut = join(tmpSkill, "scripts", "relay.mjs");
      mkdirSync(dirname(relayOut), { recursive: true });
      await build({
        entryPoints: [RELAY_ENTRY],
        outfile: relayOut,
        bundle: true,
        platform: "node",
        target: "node20",
        format: "esm",
        charset: "utf8",
        minify: false,
        banner: {
          js: "#!/usr/bin/env node",
        },
      });
      chmodSync(relayOut, 0o755);
    }

    copiedFiles.sort();

    // Swap staged build into place cleanly.
    const backupDir = `${distSkill}.old-${process.pid}-${Date.now()}`;
    const hadOld = existsSync(distSkill);
    if (hadOld) renameSync(distSkill, backupDir);
    try {
      renameSync(tmpSkill, distSkill);
      if (hadOld) rmSync(backupDir, { recursive: true, force: true });
    } catch (swapErr) {
      if (hadOld && existsSync(backupDir) && !existsSync(distSkill)) {
        renameSync(backupDir, distSkill);
      }
      throw swapErr;
    }

    if (hasCli) {
      const cliBytes = statSync(join(distSkill, "cli.mjs")).size;
      const relayBytes = statSync(join(distSkill, "scripts", "relay.mjs")).size;
      const pluginBytes = dirSizeBytes(join(distSkill, "plugin"));
      console.log(
        `Built .agents/skills/${skillName} (v${pkg.version}): ${copiedFiles.length} skill files [${copiedFiles.join(", ")}] + cli.mjs (${(cliBytes / 1024).toFixed(1)} KB) + scripts/relay.mjs (${(relayBytes / 1024).toFixed(1)} KB) + plugin/ (${(pluginBytes / 1024).toFixed(1)} KB)`,
      );
    } else {
      console.log(
        `Built .agents/skills/${skillName}: ${copiedFiles.length} skill files [${copiedFiles.join(", ")}]`,
      );
    }
  } catch (err) {
    rmSync(tmpSkill, { recursive: true, force: true });
    throw err;
  }
}
