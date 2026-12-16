import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG_PATH = join(ROOT, "package.json");
const DIST_VERSION_PATH = join(ROOT, ".agents/skills/spec-trail/version.json");
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function parseSemver(input) {
  const m = typeof input === "string" ? SEMVER_RE.exec(input.trim()) : null;
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new Error(`Invalid SemVer comparison: ${a} vs ${b}`);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function bumpSemver(version, kind) {
  const [major, minor, patch] = parseSemver(version);
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function listReleaseTags() {
  const raw = execFileSync("git", ["tag", "-l", "v*"], { cwd: ROOT, encoding: "utf8" });
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((tag) => SEMVER_RE.test(tag.slice(1)))
    .map((tag) => tag.slice(1))
    .sort(compareSemver);
}

function readRootPkg() {
  const raw = readFileSync(PKG_PATH, "utf8");
  const pkg = JSON.parse(raw);
  if (!parseSemver(pkg.version)) {
    throw new Error(`Root package.json version must be strict X.Y.Z, got: ${String(pkg.version)}`);
  }
  return { raw, pkg };
}

function writeRootVersion(raw, nextVersion) {
  const updated = raw.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${nextVersion}$3`);
  if (updated === raw) {
    throw new Error("Failed to update version field in root package.json");
  }
  writeFileSync(PKG_PATH, updated, "utf8");
}

function parseArgs(argv) {
  const opts = { check: false, noBuild: false, bump: null, version: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") opts.check = true;
    else if (arg === "--no-build") opts.noBuild = true;
    else if (arg === "--patch" || arg === "--minor" || arg === "--major") {
      if (opts.bump || opts.version) throw new Error("Only one of --patch/--minor/--major/--version may be set.");
      opts.bump = arg.slice(2);
    } else if (arg === "--version") {
      if (opts.bump || opts.version) throw new Error("Only one of --patch/--minor/--major/--version may be set.");
      opts.version = argv[++i] ?? "";
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        [
          "Usage: node scripts/release-prepare.mjs [options]",
          "",
          "Options:",
          "  (default)          If package.json <= latest v* tag, auto-bump patch +1 and rebuild skill",
          "  --patch            Bump patch +1 from max(package.json, latest v* tag)",
          "  --minor            Bump minor +1 from max(package.json, latest v* tag)",
          "  --major            Bump major +1 from max(package.json, latest v* tag)",
          "  --version <X.Y.Z>  Set explicit version (must exceed latest v* tag)",
          "  --check            Verify package.json > latest v* tag and dist version.json matches",
          "  --no-build         Skip running scripts/build-skill.mjs after updating version",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const { raw, pkg } = readRootPkg();
const current = pkg.version;
const tags = listReleaseTags();
const latest = tags.length > 0 ? tags[tags.length - 1] : null;

if (opts.check) {
  if (!existsSync(DIST_VERSION_PATH)) {
    console.error("Missing .agents/skills/spec-trail/version.json. Run 'pnpm build:skill'.");
    process.exit(1);
  }
  const dist = JSON.parse(readFileSync(DIST_VERSION_PATH, "utf8"));
  if (dist.version !== current) {
    console.error(
      `Version mismatch: package.json (${current}) !== .agents/skills/spec-trail/version.json (${dist.version}). Run 'pnpm build:skill'.`,
    );
    process.exit(1);
  }
  if (latest && compareSemver(current, latest) <= 0) {
    console.error(
      `Release version ${current} is not greater than latest published tag v${latest}. Run 'pnpm release:prepare' on develop before merging to master.`,
    );
    process.exit(1);
  }
  console.log(`Release version check passed: v${current}${latest ? ` (previous: v${latest})` : " (initial release)"}`);
  process.exit(0);
}

let target = current;
if (opts.version) {
  if (!parseSemver(opts.version)) {
    throw new Error(`Invalid --version value (expected X.Y.Z): ${opts.version}`);
  }
  if (latest && compareSemver(opts.version, latest) <= 0) {
    throw new Error(`Target version ${opts.version} must be greater than latest tag v${latest}.`);
  }
  target = opts.version;
} else if (opts.bump) {
  const base = latest && compareSemver(latest, current) > 0 ? latest : current;
  target = bumpSemver(base, opts.bump);
} else if (latest && compareSemver(current, latest) <= 0) {
  target = bumpSemver(latest, "patch");
}

if (target !== current) {
  writeRootVersion(raw, target);
  console.log(`Updated package.json version: ${current} -> ${target}${latest ? ` (latest tag: v${latest})` : ""}`);
} else {
  console.log(`Kept package.json version: ${current}${latest ? ` (already ahead of v${latest})` : " (no prior release tags)"}`);
}

if (!opts.noBuild) {
  execFileSync(process.execPath, [join(ROOT, "scripts/build-skill.mjs")], {
    cwd: ROOT,
    stdio: "inherit",
  });
}
