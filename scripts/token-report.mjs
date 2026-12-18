import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_SKILLS_ROOT = join(ROOT, "skills-src");
const DIST_SKILLS_ROOT = join(ROOT, ".agents/skills");

function walkMd(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory() && entry.name === "plugin") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkMd(full, out);
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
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

function listSkillDirs(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

const countTokens = (file) => encode(readFileSync(file, "utf8")).length;

const srcSkillNames = listSkillDirs(SRC_SKILLS_ROOT);
let enGrandTotal = 0;
let enGrandCount = 0;
let zhGrandTotal = 0;
let zhGrandCount = 0;

console.log("=== Source skills-src/ (o200k_base) ===");
for (const skillName of srcSkillNames) {
  const skillDir = join(SRC_SKILLS_ROOT, skillName);
  const srcFiles = walkMd(skillDir);
  const bases = [
    ...new Set(srcFiles.map((f) => relative(skillDir, f).replace(/\.zh\.md$/, ".md"))),
  ].sort();

  let enSub = 0;
  let zhSub = 0;
  for (const base of bases) {
    const enFile = join(skillDir, base);
    const zhFile = join(skillDir, base.replace(/\.md$/, ".zh.md"));
    const enTok = existsSync(enFile) ? countTokens(enFile) : null;
    const zhTok = existsSync(zhFile) ? countTokens(zhFile) : null;
    if (enTok !== null) {
      enSub += enTok;
      enGrandTotal += enTok;
      enGrandCount += 1;
    }
    if (zhTok !== null) {
      zhSub += zhTok;
      zhGrandTotal += zhTok;
      zhGrandCount += 1;
    }
    const label = `${skillName}/${base}`;
    console.log(
      `${label.padEnd(44)} EN=${enTok !== null ? String(enTok).padStart(4) : "   -"}  ZH=${zhTok !== null ? String(zhTok).padStart(4) : "   -"}`,
    );
  }
  console.log(`${`  [${skillName} subtotal]`.padEnd(44)} EN=${String(enSub).padStart(4)}  ZH=${String(zhSub).padStart(4)}`);
}
console.log(
  `SOURCE TOTAL: EN=${enGrandTotal} (${enGrandCount} files) | ZH=${zhGrandTotal} (${zhGrandCount} files)`,
);

const distSkillNames = listSkillDirs(DIST_SKILLS_ROOT);
if (distSkillNames.length > 0) {
  console.log("\n=== Dist .agents/skills/ (o200k_base) ===");
  let distGrandTok = 0;
  let distGrandFiles = 0;
  for (const skillName of distSkillNames) {
    const distDir = join(DIST_SKILLS_ROOT, skillName);
    const distMd = walkMd(distDir);
    const zhLeftovers = distMd.filter((f) => f.endsWith(".zh.md")).length;
    const distTok = distMd.reduce((sum, f) => sum + countTokens(f), 0);
    distGrandTok += distTok;
    distGrandFiles += distMd.length;
    const cliPath = join(distDir, "cli.mjs");
    const pluginPath = join(distDir, "plugin");
    const cliInfo = existsSync(cliPath) ? ` | cli.mjs=${(statSync(cliPath).size / 1024).toFixed(1)} KB` : "";
    const pluginInfo = existsSync(pluginPath) ? ` | plugin=${(dirSizeBytes(pluginPath) / 1024).toFixed(1)} KB` : "";
    console.log(
      `${skillName.padEnd(28)} ${String(distTok).padStart(4)} tokens (${distMd.length} EN .md, ${zhLeftovers} .zh.md)${cliInfo}${pluginInfo}`,
    );
  }
  console.log(`DIST TOTAL: ${distGrandTok} tokens (${distGrandFiles} English .md files across ${distSkillNames.length} skills)`);
}
