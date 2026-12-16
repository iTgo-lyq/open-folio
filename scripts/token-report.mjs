import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_SKILL = join(ROOT, "skill");
const DIST_SKILL = join(ROOT, ".agents/skills/spec-trail");

function walkMd(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkMd(full, out);
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

const countTokens = (file) => encode(readFileSync(file, "utf8")).length;

const srcFiles = walkMd(SRC_SKILL);
const bases = [
  ...new Set(srcFiles.map((f) => relative(SRC_SKILL, f).replace(/\.zh\.md$/, ".md"))),
].sort();

let enTotal = 0;
let enCount = 0;
let zhTotal = 0;
let zhCount = 0;

console.log("=== Source skill/ (o200k_base) ===");
for (const base of bases) {
  const enFile = join(SRC_SKILL, base);
  const zhFile = join(SRC_SKILL, base.replace(/\.md$/, ".zh.md"));
  const enTok = existsSync(enFile) ? countTokens(enFile) : null;
  const zhTok = existsSync(zhFile) ? countTokens(zhFile) : null;
  if (enTok !== null) {
    enTotal += enTok;
    enCount += 1;
  }
  if (zhTok !== null) {
    zhTotal += zhTok;
    zhCount += 1;
  }
  console.log(
    `${base.padEnd(36)} EN=${enTok !== null ? String(enTok).padStart(4) : "   -"}  ZH=${zhTok !== null ? String(zhTok).padStart(4) : "   -"}`,
  );
}
console.log(`SOURCE TOTAL: EN=${enTotal} (${enCount} files) | ZH=${zhTotal} (${zhCount} files)`);

if (existsSync(DIST_SKILL)) {
  const distMd = walkMd(DIST_SKILL);
  const distTok = distMd.reduce((sum, f) => sum + countTokens(f), 0);
  const cliPath = join(DIST_SKILL, "cli.mjs");
  const cliInfo = existsSync(cliPath) ? ` | cli.mjs=${(statSync(cliPath).size / 1024).toFixed(1)} KB` : "";
  console.log(`\n=== Dist .agents/skills/spec-trail/ (o200k_base) ===`);
  console.log(`DIST TOTAL: ${distTok} tokens (${distMd.length} English .md files, 0 .zh.md)${cliInfo}`);
}
