import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import http from "node:http";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI_BIN = join(ROOT, ".agents/skills/spec-trail/cli.mjs");

function git(cwd, args, extraEnv = {}) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "SpecTrail Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "SpecTrail Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...extraEnv,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Creates an isolated sandbox with bare code remote, bare doc remote, primary clone on develop, and fake `gh` shim. */
function createFixture() {
  const baseDir = mkdtempSync(join(tmpdir(), "spectrail-e2e-"));
  const homeDir = join(baseDir, "home");
  const userConfigPath = join(baseDir, "user-config.json");
  const binDir = join(baseDir, "bin");
  const prStateFile = join(baseDir, "gh-prs.json");
  const prLogFile = join(baseDir, "gh-log.jsonl");
  const codeRemote = join(baseDir, "code-remote.git");
  const docRemote = join(baseDir, "doc-remote.git");
  const codeRepo = join(baseDir, "my-app");

  mkdirSync(homeDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(prStateFile, JSON.stringify({}), "utf8");
  writeFileSync(prLogFile, "", "utf8");

  // Fake `gh` executable in PATH to test the real GitHub adapter subprocess end-to-end.
  const ghShim = `#!/usr/bin/env node
const fs = require("node:fs");
const stateFile = process.env.FAKE_GH_STATE;
const logFile = process.env.FAKE_GH_LOG;
const args = process.argv.slice(2);
const store = JSON.parse(fs.readFileSync(stateFile, "utf8"));
fs.appendFileSync(logFile, JSON.stringify(args) + "\\n");

if (args[0] === "pr" && args[1] === "view") {
  const url = args[2];
  const pr = store[url];
  if (!pr) {
    console.error("GraphQL: Could not resolve to a PullRequest with the number");
    process.exit(1);
  }
  console.log(JSON.stringify({
    state: pr.state,
    isDraft: Boolean(pr.isDraft),
    headRefName: pr.headBranch,
    baseRefName: pr.baseBranch,
    ...(pr.mergeCommit ? { mergeCommit: { oid: pr.mergeCommit } } : { mergeCommit: null }),
  }));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "ready") {
  const undo = args.includes("--undo");
  const url = args[args.length - 1];
  const pr = store[url];
  if (!pr || pr.failReady) {
    console.error(pr && pr.failReady ? "HTTP 500: ready failed" : "HTTP 404: pull request not found");
    process.exit(1);
  }
  pr.isDraft = undo;
  fs.writeFileSync(stateFile, JSON.stringify(store, null, 2));
  process.exit(0);
}
console.error("Unsupported fake gh args: " + args.join(" "));
process.exit(1);
`;
  const ghPath = join(binDir, "gh");
  writeFileSync(ghPath, ghShim, "utf8");
  chmodSync(ghPath, 0o755);

  // Bare remotes
  mkdirSync(codeRemote, { recursive: true });
  git(codeRemote, ["init", "--bare", "--initial-branch=develop"]);
  mkdirSync(docRemote, { recursive: true });
  git(docRemote, ["init", "--bare", "--initial-branch=main"]);

  // Seed doc remote with initial commit on main
  const docSeed = join(baseDir, "doc-seed");
  git(baseDir, ["clone", docRemote, docSeed]);
  git(docSeed, ["checkout", "-b", "main"]);
  writeFileSync(join(docSeed, ".gitkeep"), "", "utf8");
  git(docSeed, ["add", ".gitkeep"]);
  git(docSeed, ["commit", "-m", "init docs repo"]);
  git(docSeed, ["push", "-u", "origin", "main"]);
  rmSync(docSeed, { recursive: true, force: true });

  // Seed code repo on develop + master, WITH real `.agents/skills/spec-trail/cli.mjs` installed so real hooks run!
  git(baseDir, ["clone", codeRemote, codeRepo]);
  git(codeRepo, ["checkout", "-b", "develop"]);
  writeFileSync(join(codeRepo, ".gitignore"), ".spectrail/docs/\n", "utf8");
  mkdirSync(join(codeRepo, "docs/project/specs"), { recursive: true });
  writeFileSync(join(codeRepo, "docs/project/specs/README.md"), "# Specs\n", "utf8");
  mkdirSync(join(codeRepo, ".agents/skills/spec-trail"), { recursive: true });
  copyFileSync(CLI_BIN, join(codeRepo, ".agents/skills/spec-trail/cli.mjs"));
  writeFileSync(join(codeRepo, "app.txt"), "v0\n", "utf8");
  git(codeRepo, ["add", "-A"]);
  git(codeRepo, ["commit", "-m", "initial commit"]);
  git(codeRepo, ["push", "-u", "origin", "develop"]);
  git(codeRepo, ["branch", "master"]);
  git(codeRepo, ["push", "-u", "origin", "master"]);

  const writeWorkflow = () => {
    mkdirSync(join(codeRepo, ".spectrail"), { recursive: true });
    writeFileSync(
      join(codeRepo, ".spectrail/workflow.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          integrationBranch: "develop",
          releaseBranch: "master",
          openfolioUrl: "https://folio.example.com",
          specsPath: "docs/project/specs",
          documentRepo: {
            repository: docRemote,
            branch: "main",
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    git(codeRepo, ["add", ".spectrail/workflow.json"]);
    git(codeRepo, ["commit", "-m", "add workflow.json"]);
    git(codeRepo, ["push", "origin", "develop"]);
  };

  const setPr = (url, state, isDraft = true, extra = {}) => {
    const store = JSON.parse(readFileSync(prStateFile, "utf8"));
    store[url] = { state, isDraft, ...extra };
    writeFileSync(prStateFile, JSON.stringify(store, null, 2), "utf8");
  };

  const getPr = (url) => JSON.parse(readFileSync(prStateFile, "utf8"))[url];

  const getGhLog = () =>
    readFileSync(prLogFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));

  const cli = (args, opts = {}) => {
    const cwd = opts.cwd ?? codeRepo;
    const env = {
      ...process.env,
      HOME: homeDir,
      SPECTRAIL_CONFIG: userConfigPath,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      FAKE_GH_STATE: prStateFile,
      FAKE_GH_LOG: prLogFile,
      GIT_AUTHOR_NAME: "SpecTrail Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "SpecTrail Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      OPENFOLIO_URL: "",
      ...(opts.env ?? {}),
    };
    try {
      const stdout = execFileSync("node", [CLI_BIN, ...args], {
        cwd,
        env,
        input: opts.stdin,
        encoding: "utf8",
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      });
      return { status: 0, stdout, stderr: "" };
    } catch (err) {
      return {
        status: typeof err.status === "number" ? err.status : 1,
        stdout: err.stdout?.toString("utf8") ?? "",
        stderr: err.stderr?.toString("utf8") ?? "",
      };
    }
  };

  const cleanup = () => rmSync(baseDir, { recursive: true, force: true });

  return { baseDir, homeDir, userConfigPath, codeRepo, codeRemote, docRemote, writeWorkflow, setPr, getPr, getGhLog, cli, cleanup };
}

test("help hides hook/ci and version matches root package.json", () => {
  const f = createFixture();
  try {
    const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const distVersion = JSON.parse(readFileSync(join(ROOT, ".agents/skills/spec-trail/version.json"), "utf8"));
    assert.equal(distVersion.version, rootPkg.version);

    const top = f.cli(["--help"]);
    assert.equal(top.status, 0);
    assert.ok(top.stdout.includes("status [id]"));
    assert.ok(!/^\s+hook\s+/m.test(top.stdout));
    assert.ok(!/^\s+ci\s+/m.test(top.stdout));

    // Hidden groups still respond to explicit --help
    assert.equal(f.cli(["hook", "pre-push", "--help"]).status, 0);
    assert.equal(f.cli(["ci", "check-pr", "--help"]).status, 0);

    const ver = f.cli(["version"]);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), rootPkg.version);

    // Verify ALL 44 `--help` blocks in docs/project/specs/spec-trail/cli-help.zh.md match bundled cli.mjs byte-for-byte!
    const helpDoc = readFileSync(join(ROOT, "docs/project/specs/spec-trail/cli-help.zh.md"), "utf8");
    const blocks = [...helpDoc.matchAll(/```text\n\$ cli ([^\n]+)\n\n([\s\S]*?)\n```/g)];
    assert.equal(blocks.length, 44);
    for (const [, cmd, expected] of blocks) {
      const res = f.cli(cmd.split(/\s+/));
      assert.equal(res.status, 0, `cli ${cmd} failed`);
      assert.equal(res.stdout.replace(/\n$/, ""), expected, `help mismatch for: cli ${cmd}`);
    }
  } finally {
    f.cleanup();
  }
});

test("cold-start init, status, and missing workflow onboarding", () => {
  const f = createFixture();
  try {
    const s0 = f.cli(["status"]);
    assert.equal(s0.status, 0);
    assert.match(s0.stdout, /workflow\.json.*缺失/);

    const i0 = f.cli(["init"]);
    assert.equal(i0.status, 1);
    assert.match(i0.stdout, /接入指南/);

    // Structured JSON error on missing workflow
    const i0Json = f.cli(["init", "--json"]);
    assert.equal(i0Json.status, 1);
    const errPayload = JSON.parse(i0Json.stdout);
    assert.equal(errPayload.ok, false);
    assert.equal(errPayload.error.code, "WORKFLOW_INVALID");

    f.writeWorkflow();
    const i1 = f.cli(["init"]);
    assert.equal(i1.status, 0);
    assert.match(i1.stdout, /已克隆/);
    assert.ok(existsSync(join(f.codeRepo, ".spectrail/docs/.git")));
    assert.ok(existsSync(join(f.codeRepo, ".git/hooks/pre-push")));
    assert.ok(existsSync(join(f.codeRepo, ".git/hooks/pre-commit")));

    const i2 = f.cli(["init", "--json"]);
    assert.equal(i2.status, 0);
    const i2Data = JSON.parse(i2.stdout);
    assert.equal(i2Data.doc.status, "up-to-date");
    assert.equal("submodulesInstalled" in i2Data.hooks, false);
  } finally {
    f.cleanup();
  }
});

test("status checks fast-forward and prompts for the current worktree doc checkout", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    const linked = join(f.baseDir, "linked");
    git(f.codeRepo, ["worktree", "add", "--detach", linked]);
    assert.equal(f.cli(["init"], { cwd: linked }).status, 0);

    const primaryDocs = join(f.codeRepo, ".spectrail/docs");
    const linkedDocs = join(linked, ".spectrail/docs");
    const primaryHead = git(primaryDocs, ["rev-parse", "HEAD"]);
    writeFileSync(join(primaryDocs, ".gitkeep"), "primary edit\n");

    const remoteWriter = join(f.baseDir, "doc-writer");
    git(f.baseDir, ["clone", f.docRemote, remoteWriter]);
    writeFileSync(join(remoteWriter, ".gitkeep"), "remote edit\n");
    git(remoteWriter, ["add", ".gitkeep"]);
    git(remoteWriter, ["commit", "-m", "remote doc commit"]);
    git(remoteWriter, ["push", "origin", "main"]);

    const statusArgs = ["status", "--skip-plugin-check"];
    const pausePrompt = /当前工作区的文档仓 .*无法快进同步。请暂停当前任务，询问用户是否要先处理，并等待答复。/;
    const linkedSynced = f.cli(statusArgs, { cwd: linked });
    assert.equal(linkedSynced.status, 0);
    assert.match(linkedSynced.stdout, /文档仓：.*（已同步）/);
    assert.doesNotMatch(linkedSynced.stdout, pausePrompt);
    assert.equal(git(linkedDocs, ["rev-parse", "HEAD"]), git(remoteWriter, ["rev-parse", "HEAD"]));
    assert.equal(git(primaryDocs, ["rev-parse", "origin/main"]), primaryHead);

    const blocked = f.cli(statusArgs);
    assert.equal(blocked.status, 0);
    assert.match(blocked.stdout.split("\n")[0], pausePrompt);
    assert.match(blocked.stdout, /无法快进（本地领先 0 \/ 远端领先 1，未提交 1 个文件）/);
    assert.doesNotMatch(blocked.stdout, /cli doc publish/);
    assert.equal(git(primaryDocs, ["rev-parse", "HEAD"]), primaryHead);
    assert.equal(readFileSync(join(primaryDocs, ".gitkeep"), "utf8"), "primary edit\n");

    git(primaryDocs, ["add", ".gitkeep"]);
    git(primaryDocs, ["commit", "-m", "primary doc commit"]);
    const diverged = f.cli([...statusArgs, "--json"]);
    assert.equal(diverged.status, 0);
    const primaryStatus = JSON.parse(diverged.stdout);
    assert.equal(primaryStatus.doc.state, "diverged");
    assert.equal(primaryStatus.doc.ahead, 1);
    assert.match(primaryStatus.actions[0], pausePrompt);
    assert.ok(primaryStatus.actions.every((action) => !action.includes("cli doc publish")));

    git(linkedDocs, ["commit", "--allow-empty", "-m", "linked doc commit"]);
    git(remoteWriter, ["commit", "--allow-empty", "-m", "second remote doc commit"]);
    git(remoteWriter, ["push", "origin", "main"]);
    const linkedStatus = f.cli(statusArgs, { cwd: linked });
    assert.equal(linkedStatus.status, 0);
    assert.equal(linkedStatus.stdout.split("\n")[0], blocked.stdout.split("\n")[0]);
    assert.match(linkedStatus.stdout, /无法快进（本地领先 1 \/ 远端领先 1）/);
    assert.doesNotMatch(linkedStatus.stdout, /cli doc publish/);
  } finally {
    f.cleanup();
  }
});

test("accept and archive require clean, published worktrees including checked-out nested submodules", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);
    const id = "workspace-gate";
    const branch = "change/" + id;
    assert.equal(f.cli(["change", "create", "--id", id, "--title", "Workspace gate"]).status, 0);
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes", id, "requirement.md"), "# Gate\n");
    assert.equal(f.cli(["doc", "publish", "--scope", branch, "-m", "create gate"]).status, 0);
    const handoff = f.cli(["change", "handoff", "--id", id, "--json"]);
    const cwd = resolve(f.codeRepo, JSON.parse(handoff.stdout).worktree);
    const state = join(cwd, ".spectrail/docs/changes", id, "change.json");
    const accept = ["change", "stage", "--to", "accept"];
    const archive = ["change", "archive"];
    const run = (args) => {
      const result = f.cli(args, { cwd });
      assert.equal(result.status, 0, result.stderr);
    };
    const blocked = (args, message) => {
      const before = readFileSync(state, "utf8");
      const result = f.cli([...args, "--json"], { cwd });
      assert.equal(result.status, 1, result.stdout);
      const { error } = JSON.parse(result.stdout);
      assert.equal(error.code, "GATE_FAILED");
      assert.match(error.message, message);
      assert.equal(readFileSync(state, "utf8"), before);
    };
    run(["change", "stage", "--to", "execute", "--substage", "agent"]);
    assert.equal(f.cli(["status"]).status, 0);
    const wrong = f.cli([...accept, "--id", id]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /对应工作区/);
    writeFileSync(join(cwd, "pending"), "local");
    blocked(accept, /未提交.*pending/);
    git(cwd, ["add", "pending"]);
    blocked(accept, /未提交.*pending/);

    const local = ["-c", "protocol.file.allow=always", "submodule"];
    for (const name of ["leaf", "parent"]) {
      git(f.baseDir, ["init", "-b", "main", name]);
      git(join(f.baseDir, name), ["commit", "--allow-empty", "-m", "initial"]);
    }
    const parent = join(f.baseDir, "parent");
    const leaf = join(f.baseDir, "leaf");
    git(parent, [...local, "add", leaf, "nested"]);
    git(parent, ["commit", "-m", "add nested module"]);
    git(cwd, [...local, "add", parent, "my lib"]);
    git(cwd, ["commit", "-m", "add dependency"]);
    git(cwd, ["push", "origin", branch]);
    const lib = join(cwd, "my lib");
    const nested = join(lib, "nested");

    // An uninitialized submodule must remain untouched, even if its remote is unavailable.
    git(lib, ["config", "submodule.nested.url", join(f.baseDir, "unavailable")]);
    run(accept);
    assert.equal(existsSync(join(nested, ".git")), false);
    run(["change", "stage", "--to", "execute", "--substage", "agent"]);
    git(lib, ["config", "--unset", "submodule.nested.url"]);
    git(lib, [...local, "update", "--init"]);
    git(cwd, ["config", "submodule.my lib.ignore", "all"]);
    git(lib, ["config", "submodule.nested.ignore", "all"]);
    writeFileSync(join(nested, "file.txt"), "local");
    assert.equal(git(cwd, ["status", "--porcelain"]), "");
    blocked(accept, /my lib\/nested.*未提交.*file.txt/);
    git(nested, ["add", "file.txt"]);
    blocked(accept, /my lib\/nested.*未提交/);
    git(nested, ["commit", "-m", "unpublished detached HEAD"]);
    blocked(accept, /nested/);
    git(lib, ["add", "nested"]);
    blocked(accept, /未提交/);
    git(lib, ["commit", "-m", "record local child"]);
    git(cwd, ["add", "my lib"]);
    git(cwd, ["commit", "-m", "record local parent"]);
    git(cwd, ["push", "origin", branch]);
    blocked(accept, /my lib\/nested.*未推送/);
    git(nested, ["push", "origin", "HEAD:refs/heads/feature"]);
    blocked(accept, /my lib.*未推送/);
    git(lib, ["push", "origin", "HEAD:refs/heads/feature"]);
    // The pinned commit is published even when the remote advances independently.
    git(nested, ["remote", "set-url", "origin", join(f.baseDir, "missing-remote")]);
    blocked(accept, /nested.*无法核对远端/);
    git(nested, ["remote", "set-url", "origin", leaf]);
    git(leaf, ["checkout", "feature"]);
    git(leaf, ["commit", "--allow-empty", "-m", "newer remote tip"]);
    run(accept);
    const pr = "https://github.com/org/repo/pull/303";
    f.setPr(pr, "OPEN", true, { headBranch: branch, baseBranch: "develop" });
    run(["change", "register-pr", "--url", pr]);
    run(["doc", "publish", "-m", "ready"]);
    writeFileSync(join(nested, "file.txt"), "edited");
    run(["change", "stage", "--substage", "agent"]);
    run(["change", "stage", "--substage", "none"]);
    blocked(archive, /my lib\/nested.*未提交/);
    git(nested, ["restore", "file.txt"]);
    git(leaf, ["checkout", "main"]);
    git(leaf, ["branch", "-D", "feature"]);
    blocked(archive, /nested.*未推送/);
    assert.equal(f.getPr(pr).isDraft, true);
    git(nested, ["push", "origin", "HEAD:refs/tags/published"]);
    run(archive);
    assert.equal(f.getPr(pr).isDraft, false);
  } finally {
    f.cleanup();
  }
});

test("full Change lifecycle, dependsOn at archive, unarchive rework, and status auto-merge", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    // Create prerequisite Change `dep-base` and dependent Change `feat-main`
    const c1 = f.cli(["change", "create", "--id", "dep-base", "--title", "基础依赖"]);
    assert.equal(c1.status, 0);
    const c2 = f.cli([
      "change",
      "create",
      "--id",
      "feat-main",
      "--title",
      "主功能开发",
      "--depends-on",
      "dep-base",
    ]);
    assert.equal(c2.status, 0);

    // Duplicate active ID across types rejected
    const dupTopic = f.cli(["topic", "create", "--id", "dep-base", "--title", "重名", "--milestone", "M"]);
    assert.equal(dupTopic.status, 1);

    // P1-1: handoff blocked while doc repo has unpublished changes
    const blockedHandoff = f.cli(["change", "handoff", "--id", "feat-main"]);
    assert.equal(blockedHandoff.status, 1);
    assert.match(blockedHandoff.stderr, /doc publish/);

    // Publish both Changes
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/dep-base,change/feat-main", "-m", "create changes"]).status,
      0,
    );

    // Handoff creates ../my-app-worktrees/change-feat-main (P1-10)
    const ho = f.cli(["change", "handoff", "--id", "feat-main"]);
    assert.equal(ho.status, 0);
    assert.match(ho.stdout, /my-app-worktrees\/change-feat-main/);
    const featWt = join(f.baseDir, "my-app-worktrees/change-feat-main");
    assert.ok(existsSync(join(featWt, ".spectrail/docs/changes/feat-main/change.json")));

    // Stage discuss -> execute fails without non-JSON Trail file
    const stFail = f.cli(["change", "stage", "--to", "execute"], { cwd: featWt });
    assert.equal(stFail.status, 1);
    assert.match(stFail.stderr, /至少需要一份非空的过程资料/);

    // Add requirement.md -> stage discuss -> execute succeeds EVEN THOUGH dep-base is NOT merged yet (P1-7 user call!)
    writeFileSync(join(featWt, ".spectrail/docs/changes/feat-main/requirement.md"), "# Req\n", "utf8");
    const stExec = f.cli(["change", "stage", "--to", "execute"], { cwd: featWt });
    assert.equal(stExec.status, 0);

    // P2-2: status in execute with 0 commits does NOT remind Draft PR yet
    const sNoDiff = f.cli(["status", "--json"], { cwd: featWt });
    assert.equal(sNoDiff.status, 0);
    assert.ok(!JSON.parse(sNoDiff.stdout).actions.some((a) => a.includes("register-pr")));

    // Make code commit -> status reminds doc publish BEFORE git push AND reminds Draft PR
    writeFileSync(join(featWt, "feat.txt"), "hello\n", "utf8");
    git(featWt, ["add", "feat.txt"]);
    git(featWt, ["commit", "-m", "implement feat"]);
    const sWithDiff = f.cli(["status", "--json"], { cwd: featWt });
    const actions = JSON.parse(sWithDiff.stdout).actions;
    const docIdx = actions.findIndex((a) => a.includes("doc publish"));
    const codeIdx = actions.findIndex((a) => a.includes("git push"));
    assert.ok(docIdx >= 0 && codeIdx > docIdx, "doc publish must precede git push");
    assert.ok(actions.some((a) => a.includes("register-pr")));

    // P1-11: register-pr & replace keeps old URL in previousPrs
    const prOld = "https://github.com/org/repo/pull/100";
    const prNew = "https://github.com/org/repo/pull/101";
    assert.equal(f.cli(["change", "register-pr", "--url", prOld], { cwd: featWt }).status, 0);
    // Idempotent same URL
    assert.equal(f.cli(["change", "register-pr", "--url", prOld], { cwd: featWt }).status, 0);
    // Replace with new URL
    assert.equal(f.cli(["change", "register-pr", "--url", prNew], { cwd: featWt }).status, 0);
    const chJson = JSON.parse(readFileSync(join(featWt, ".spectrail/docs/changes/feat-main/change.json"), "utf8"));
    assert.equal(chJson.pr, prNew);
    assert.deepEqual(chJson.previousPrs, [prOld]);

    // Entering accept must fail before any state change until code is pushed.
    const unpushed = f.cli(["change", "stage", "--to", "accept", "--substage", "agent"], { cwd: featWt });
    assert.equal(unpushed.status, 1);
    assert.match(unpushed.stderr, /未与远端同步/);
    assert.deepEqual(JSON.parse(readFileSync(join(featWt, ".spectrail/docs/changes/feat-main/change.json"), "utf8")), chJson);
    assert.equal(f.cli(["doc", "publish", "-m", "feat ready for review"], { cwd: featWt }).status, 0);
    git(featWt, ["push", "origin", "change/feat-main"]);
    assert.equal(f.cli(["change", "stage", "--to", "accept"], { cwd: featWt }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "feat ready for accept"], { cwd: featWt }).status, 0);

    // P1-7: Archive MUST be blocked because dependsOn `dep-base` is not merged yet!
    const archBlocked = f.cli(["change", "archive"], { cwd: featWt });
    assert.equal(archBlocked.status, 1);
    assert.match(archBlocked.stderr, /前置依赖尚未全部合入/);

    // Complete & merge `dep-base` first
    assert.equal(f.cli(["change", "handoff", "--id", "dep-base"]).status, 0);
    const depWt = join(f.baseDir, "my-app-worktrees/change-dep-base");
    writeFileSync(join(depWt, ".spectrail/docs/changes/dep-base/requirement.md"), "# Dep\n", "utf8");
    assert.equal(f.cli(["change", "stage", "--to", "execute"], { cwd: depWt }).status, 0);
    writeFileSync(join(depWt, "dep.txt"), "dep\n", "utf8");
    git(depWt, ["add", "dep.txt"]);
    git(depWt, ["commit", "-m", "dep impl"]);
    const depPr = "https://github.com/org/repo/pull/90";
    f.setPr(depPr, "OPEN", true);
    assert.equal(f.cli(["change", "register-pr", "--url", depPr], { cwd: depWt }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "dep ready for review"], { cwd: depWt }).status, 0);
    git(depWt, ["push", "origin", "change/dep-base"]);
    assert.equal(f.cli(["change", "stage", "--to", "accept"], { cwd: depWt }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "dep accept"], { cwd: depWt }).status, 0);

    // Archive dep-base -> auto-publishes & marks PR non-draft (P0-5)
    const depArch = f.cli(["change", "archive"], { cwd: depWt });
    assert.equal(depArch.status, 0);
    assert.equal(f.getPr(depPr).isDraft, false);

    // Status shows dep-base under pendingMerge while OPEN and does NOT prompt worktree cleanup yet
    const sPending = f.cli(["status", "--json"]);
    const sPendingJson = JSON.parse(sPending.stdout);
    assert.equal(sPendingJson.pendingMerge[0].id, "dep-base");
    assert.deepEqual(sPendingJson.cleanupWorktrees, []);

    // Flip depPr to MERGED -> `cli status` auto-flips change.json to merged, pushes, and surfaces stale depWt!
    f.setPr(depPr, "MERGED", false);
    const sMerged = f.cli(["status", "--json"]);
    const sMergedJson = JSON.parse(sMerged.stdout);
    assert.deepEqual(sMergedJson.autoMerged, ["dep-base"]);
    assert.equal(sMergedJson.pendingMerge.length, 0);
    assert.deepEqual(sMergedJson.cleanupWorktrees, [
      {
        kind: "change",
        id: "dep-base",
        status: "merged",
        branch: "change/dep-base",
        worktree: "../my-app-worktrees/change-dep-base",
        current: false,
      },
    ]);
    assert.ok(sMergedJson.actions.some((a) => a.includes("dep-base") && a.includes("待清理本地 worktree")));

    // Running `cli status` INSIDE the stale worktree itself reports current: true, worktree: "." and unbind guidance
    const sMergedInWt = JSON.parse(f.cli(["status", "--json"], { cwd: depWt }).stdout);
    assert.deepEqual(sMergedInWt.cleanupWorktrees, [
      {
        kind: "change",
        id: "dep-base",
        status: "merged",
        branch: "change/dep-base",
        worktree: ".",
        current: true,
      },
    ]);
    assert.ok(sMergedInWt.actions.some((a) => a.includes("先解绑/切回主工作区")));

    // Once the worktree is removed, cleanup reminder disappears cleanly
    git(f.codeRepo, ["worktree", "remove", "--force", depWt]);
    const sAfterCleanup = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.deepEqual(sAfterCleanup.cleanupWorktrees, []);

    // Now archive feat-main succeeds!
    f.setPr(prNew, "OPEN", true);
    const featArch = f.cli(["change", "archive"], { cwd: featWt });
    assert.equal(featArch.status, 0);
    assert.equal(f.getPr(prNew).isDraft, false);

    // P0-5: Unarchive rework (`change stage --to execute` on archived Change) marks PR Draft FIRST then restores to changes/
    const unarch = f.cli(["change", "stage", "--to", "execute"], { cwd: featWt });
    assert.equal(unarch.status, 0);
    assert.equal(f.getPr(prNew).isDraft, true);
    assert.ok(existsSync(join(featWt, ".spectrail/docs/changes/feat-main/change.json")));
  } finally {
    f.cleanup();
  }
});

test("Topic soft model (optional --branch), archived Change back-linking, and status --recent filtering", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    // Default Topic without --branch: no remote branch created, register-pr rejected
    const tSoft = f.cli([
      "topic",
      "create",
      "--id",
      "login-stability",
      "--title",
      "登录稳定性治理",
      "--milestone",
      "两周零故障",
    ]);
    assert.equal(tSoft.status, 0);
    assert.match(tSoft.stdout, /沿用集成分支 `develop`/);
    const tJson = JSON.parse(readFileSync(join(f.codeRepo, ".spectrail/docs/topics/login-stability/topic.json"), "utf8"));
    assert.equal(tJson.branch, undefined);
    assert.equal(f.cli(["topic", "register-pr", "--id", "login-stability", "--url", "https://github.com/org/repo/pull/1"]).status, 1);

    // Topic WITH --branch creates remote topic/auth-v2
    const tBranch = f.cli([
      "topic",
      "create",
      "--id",
      "auth-v2",
      "--title",
      "Auth v2",
      "--milestone",
      "切流完成",
      "--branch",
    ]);
    assert.equal(tBranch.status, 0);
    assert.match(tBranch.stdout, /origin\/topic\/auth-v2/);

    // Seed archived merged Changes: one top-level (`fix-auth-1`) and one unrelated parent's child (`sub-unrelated`)
    const docDir = join(f.codeRepo, ".spectrail/docs");
    mkdirSync(join(docDir, "archive/changes/2026-12-10-fix-auth-1"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-12-10-fix-auth-1/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "fix-auth-1",
        title: "修复登录跳转",
        branch: "change/fix-auth-1",
        stage: "archive",
        status: "merged",
        pr: "https://github.com/org/repo/pull/10",
      }),
    );
    mkdirSync(join(docDir, "archive/changes/2026-12-12-sub-unrelated"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-12-12-sub-unrelated/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "sub-unrelated",
        title: "无关父项的子项",
        parent: "other-parent",
        branch: "change/sub-unrelated",
        stage: "archive",
        status: "merged",
        pr: "https://github.com/org/repo/pull/11",
      }),
    );
    git(docDir, ["add", "-A"]);
    git(docDir, ["commit", "-m", "seed archived changes and topics"]);
    git(docDir, ["push", "origin", "main"]);

    // Default `cli status` does NOT include recentMerged
    const sDefault = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sDefault.recentMerged, undefined);

    // `cli status --recent` includes top-level `fix-auth-1` and HIDES unrelated child `sub-unrelated`!
    const sRecentText = f.cli(["status", "--recent"]).stdout;
    assert.match(sRecentText, /2026-12-10-fix-auth-1/);
    assert.ok(!sRecentText.includes("sub-unrelated"));
    assert.match(sRecentText, /\.spectrail\/docs\/archive\/changes/);

    // Back-link archived Change `fix-auth-1` to branchless Topic `login-stability`
    const linkBad = f.cli(["change", "update", "--id", "2026-12-10-fix-auth-1", "--title", "不可改标题"]);
    assert.equal(linkBad.status, 1);

    const linkOk = f.cli(["change", "update", "--id", "2026-12-10-fix-auth-1", "--topic", "login-stability"]);
    assert.equal(linkOk.status, 0);
    const updatedArch = JSON.parse(
      readFileSync(join(docDir, "archive/changes/2026-12-10-fix-auth-1/change.json"), "utf8"),
    );
    assert.equal(updatedArch.topic, "login-stability");
  } finally {
    f.cleanup();
  }
});

test("Spike start auto-publishes, multi-scope doc publish rejects partial related scopes, and concurrent publish auto-rebases", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    // Create parent & child Changes -> publishing only child must be rejected due to dirty parent.children! (P0-6)
    assert.equal(f.cli(["change", "create", "--id", "parent-a", "--title", "父项"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/parent-a", "-m", "create parent"]).status, 0);

    assert.equal(f.cli(["change", "create", "--id", "child-a", "--title", "子项", "--parent", "parent-a"]).status, 0);
    const partialPub = f.cli(["doc", "publish", "--scope", "change/child-a", "-m", "partial"]);
    assert.equal(partialPub.status, 1);
    assert.match(partialPub.stderr, /change\/parent-a/);

    // Combined multi-scope publish succeeds!
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/child-a,change/parent-a", "-m", "create child"]).status,
      0,
    );

    // Spike start auto-publishes spike.json + updated change.json.spikes and creates spike-<id> worktree (P1-1)
    const sp = f.cli(["spike", "start", "--id", "ui-mock", "--title", "原型探索", "--change", "child-a"]);
    assert.equal(sp.status, 0);
    const spikeWt = join(f.baseDir, "my-app-worktrees/spike-ui-mock");
    assert.ok(existsSync(join(spikeWt, ".spectrail/docs/spikes/ui-mock/spike.json")));
    const childAfterSpike = JSON.parse(
      readFileSync(join(spikeWt, ".spectrail/docs/changes/child-a/change.json"), "utf8"),
    );
    assert.deepEqual(childAfterSpike.spikes, ["ui-mock"]);

    // P1-3: Concurrent non-overlapping publish auto-rebases cleanly!
    assert.equal(f.cli(["change", "handoff", "--id", "child-a"]).status, 0);
    const childWt = join(f.baseDir, "my-app-worktrees/change-child-a");
    writeFileSync(join(childWt, ".spectrail/docs/changes/child-a/requirement.md"), "# Child\n", "utf8");
    writeFileSync(join(spikeWt, ".spectrail/docs/spikes/ui-mock/notes.md"), "# Spike\n", "utf8");

    // Pre-commit locally in spikeWt so it diverges once childWt pushes
    const spikeDoc = join(spikeWt, ".spectrail/docs");
    git(spikeDoc, ["add", "spikes/ui-mock/notes.md"]);
    git(spikeDoc, ["commit", "-m", "local spike note"]);

    // childWt publishes first -> remote advances
    assert.equal(f.cli(["doc", "publish", "-m", "child req"], { cwd: childWt }).status, 0);

    // spikeWt runs `cli doc publish` -> hits diverged non-ff -> auto fetch + rebase -> succeeds!
    const rebasePub = f.cli(["doc", "publish"], { cwd: spikeWt });
    assert.equal(rebasePub.status, 0, rebasePub.stderr);

    // Sync primary workspace first so both start from the same commit, then create a real conflict on requirement.md
    assert.equal(f.cli(["status"]).status, 0);

    // Real file conflict during rebase -> rebase --abort restores clean state and exits 1 with DOC_CONFLICT!
    writeFileSync(join(childWt, ".spectrail/docs/changes/child-a/requirement.md"), "# Version A\n", "utf8");
    const childDoc = join(childWt, ".spectrail/docs");
    git(childDoc, ["add", "changes/child-a/requirement.md"]);
    git(childDoc, ["commit", "-m", "local conflict A"]);

    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/child-a/requirement.md"), "# Version B\n", "utf8");
    const pubB = f.cli(["doc", "publish", "--scope", "change/child-a", "-m", "remote conflict B"]);
    assert.equal(pubB.status, 0, pubB.stderr);

    const conflictPub = f.cli(["doc", "publish", "--json"], { cwd: childWt });
    assert.equal(conflictPub.status, 1);
    assert.equal(JSON.parse(conflictPub.stdout).error.code, "DOC_CONFLICT");
    // Ensure rebase was cleanly aborted (no rebase-merge directory left behind)
    assert.ok(!existsSync(join(childDoc, ".git/rebase-merge")));

    // Reset childDoc to origin/main to test remote Trail edit blocking next
    git(childDoc, ["reset", "--hard", "origin/main"]);

    // P1-4: Remote Trail edit blocks write command in another worktree
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/child-a/requirement.md"), "# Updated remotely\n", "utf8");
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/child-a", "-m", "remote edit"]).status,
      0,
    );
    const blockedWrite = f.cli(["change", "stage", "--to", "execute"], { cwd: childWt });
    assert.equal(blockedWrite.status, 1);
    const blockedWriteJson = JSON.parse(
      f.cli(["change", "stage", "--to", "execute", "--json"], { cwd: childWt }).stdout || "{}",
    );
    // Re-running after inspecting succeeds (first call already fast-forwarded!)
    assert.equal(blockedWriteJson.changed, true);
  } finally {
    f.cleanup();
  }
});

test("pre-push direct-push [skip-spectrail] gate, cross-workspace guard, GIT_* isolation, and offline ci check-pr", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    // Create normal commit on develop WITHOUT [skip-spectrail] -> pre-push MUST block! (P1-13)
    const oldSha = git(f.codeRepo, ["rev-parse", "HEAD"]);
    writeFileSync(join(f.codeRepo, "typo.txt"), "fix\n", "utf8");
    git(f.codeRepo, ["add", "typo.txt"]);
    git(f.codeRepo, ["commit", "-m", "fix typo directly"]);
    const badSha = git(f.codeRepo, ["rev-parse", "HEAD"]);

    const blockDirect = f.cli(["hook", "pre-push"], {
      stdin: `refs/heads/develop ${badSha} refs/heads/develop ${oldSha}\n`,
    });
    assert.equal(blockDirect.status, 1);
    assert.match(blockDirect.stderr, /\[skip-spectrail\]/);

    // Amend commit WITH [skip-spectrail] -> pre-push passes!
    git(f.codeRepo, ["commit", "--amend", "-m", "fix typo directly [skip-spectrail]"]);
    const goodSha = git(f.codeRepo, ["rev-parse", "HEAD"]);
    const passDirect = f.cli(["hook", "pre-push"], {
      stdin: `refs/heads/develop ${goodSha} refs/heads/develop ${oldSha}\n`,
    });
    assert.equal(passDirect.status, 0);
    git(f.codeRepo, ["push", "--no-verify", "origin", "develop"]);

    // P1-5: delete-only & spike/* skip doc sync even with dirty `.spectrail/docs` and inherited GIT_DIR!
    writeFileSync(join(f.codeRepo, ".spectrail/docs/dirty.tmp"), "x", "utf8");
    const passSpike = f.cli(["hook", "pre-push"], {
      stdin: `refs/heads/spike/test ${goodSha} refs/heads/spike/test 0000000000000000000000000000000000000000\n`,
      env: { GIT_DIR: join(f.codeRepo, ".git"), GIT_WORK_TREE: f.codeRepo },
    });
    assert.equal(passSpike.status, 0);

    const passDelete = f.cli(["hook", "pre-push"], {
      stdin: `(delete) 0000000000000000000000000000000000000000 refs/heads/change/old ${goodSha}\n`,
    });
    assert.equal(passDelete.status, 0);

    // Cross-workspace formal branch push rejected (on develop, trying to push change/other)
    const crossPush = f.cli(["hook", "pre-push"], {
      stdin: `refs/heads/change/other ${goodSha} refs/heads/change/other 0000000000000000000000000000000000000000\n`,
    });
    assert.equal(crossPush.status, 1);
    assert.match(crossPush.stderr, /跨工作区/);

    // `hook pre-commit`: validates staged workflow.json & blocks invalid config
    const preCommitOk = f.cli(["hook", "pre-commit"]);
    assert.equal(preCommitOk.status, 0);
    const savedWf = readFileSync(join(f.codeRepo, ".spectrail/workflow.json"), "utf8");
    writeFileSync(join(f.codeRepo, ".spectrail/workflow.json"), '{"schemaVersion": 1}\n', "utf8");
    git(f.codeRepo, ["add", ".spectrail/workflow.json"]);
    const preCommitBad = f.cli(["hook", "pre-commit"]);
    assert.equal(preCommitBad.status, 1);
    assert.match(preCommitBad.stderr, /schemaVersion/);
    writeFileSync(join(f.codeRepo, ".spectrail/workflow.json"), savedWf, "utf8");
    git(f.codeRepo, ["reset", "HEAD", "--", ".spectrail/workflow.json"]);

    // Offline `ci check-pr`:
    // 1) Spike blocked
    assert.equal(
      f.cli([
        "ci",
        "check-pr",
        "--pr-url",
        "https://github.com/org/repo/pull/5",
        "--head-branch",
        "spike/foo",
        "--base-branch",
        "develop",
      ]).status,
      1,
    );

    // 2) Release PR passes
    assert.equal(
      f.cli([
        "ci",
        "check-pr",
        "--pr-url",
        "https://github.com/org/repo/pull/6",
        "--head-branch",
        "develop",
        "--base-branch",
        "master",
      ]).status,
      0,
    );

    // 3) Pure `<specsPath>/` PR passes
    git(f.codeRepo, ["checkout", "-b", "docs/fix-spec"]);
    writeFileSync(join(f.codeRepo, "docs/project/specs/README.md"), "# Specs updated\n", "utf8");
    git(f.codeRepo, ["add", "docs/project/specs/README.md"]);
    git(f.codeRepo, ["commit", "-m", "fix spec wording"]);
    const specPr = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      "https://github.com/org/repo/pull/7",
      "--head-branch",
      "docs/fix-spec",
      "--base-branch",
      "develop",
    ]);
    assert.equal(specPr.status, 0);
    assert.match(specPr.stdout, /免建修正 PR/);

    // 4) Archived Change PR passes
    const docDir = join(f.codeRepo, ".spectrail/docs");
    mkdirSync(join(docDir, "archive/changes/2026-12-15-ship-it"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-12-15-ship-it/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "ship-it",
        title: "Ship it",
        branch: "change/ship-it",
        stage: "archive",
        status: "archived",
        pr: "https://github.com/org/repo/pull/88",
      }),
    );
    const chPrOk = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      "https://github.com/org/repo/pull/88",
      "--head-branch",
      "change/ship-it",
      "--base-branch",
      "develop",
    ]);
    assert.equal(chPrOk.status, 0);

    // Wrong PR URL fails
    const chPrWrongUrl = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      "https://github.com/org/repo/pull/99",
      "--head-branch",
      "change/ship-it",
      "--base-branch",
      "develop",
    ]);
    assert.equal(chPrWrongUrl.status, 1);
  } finally {
    f.cleanup();
  }
});

test("reparenting guard (--force), wait-graph cycle block, and cancel --mode delete|keep", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    assert.equal(f.cli(["change", "create", "--id", "p1", "--title", "Parent 1"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/p1", "-m", "p1"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "c1", "--title", "Child 1", "--parent", "p1"]).status, 0);

    // P1-7: c1 dependsOn p1 forms wait-graph deadlock -> rejected!
    const cycleRes = f.cli(["change", "update", "--id", "c1", "--depends-on", "p1", "--json"]);
    assert.equal(cycleRes.status, 1);
    assert.equal(JSON.parse(cycleRes.stdout).error.code, "CYCLE_DETECTED");

    // P1-8: reparenting with registered PR fails without --force, succeeds with --force
    const pr = "https://github.com/org/repo/pull/50";
    assert.equal(f.cli(["change", "register-pr", "--id", "c1", "--url", pr]).status, 0);
    const reparentBlocked = f.cli(["change", "update", "--id", "c1", "--parent", ""]);
    assert.equal(reparentBlocked.status, 1);
    assert.match(reparentBlocked.stderr, /--force/);

    const reparentForced = f.cli(["change", "update", "--id", "c1", "--parent", "", "--force"]);
    assert.equal(reparentForced.status, 0);

    // P1-9: cancel --mode delete blocked when PR is OPEN, succeeds once PR is CLOSED!
    f.setPr(pr, "OPEN", true);
    const delOpen = f.cli(["change", "cancel", "--id", "c1", "--mode", "delete"]);
    assert.equal(delOpen.status, 1);

    f.setPr(pr, "CLOSED", true);
    const delClosed = f.cli(["change", "cancel", "--id", "c1", "--mode", "delete"]);
    assert.equal(delClosed.status, 0);
    assert.ok(!existsSync(join(f.codeRepo, ".spectrail/docs/changes/c1")));

    // Cancel p1 with --mode keep --reason
    const keepP1 = f.cli(["change", "cancel", "--id", "p1", "--mode", "keep", "--reason", "不再需要"]);
    assert.equal(keepP1.status, 0);
    assert.match(keepP1.stdout, /保留归档/);
  } finally {
    f.cleanup();
  }
});

test("regression: real installed hooks, P0-8 rename bypass, P0-10 missing remoteSha, P0-11/12/13/14/15/16, P1-5/11/14/15", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);

    // P0-1: With real `.agents/skills/spec-trail/cli.mjs` + installed hooks, `change create` & `topic create --branch` MUST work from develop!
    assert.equal(
      f.cli(["topic", "create", "--id", "t-real", "--title", "Real Hook Topic", "--milestone", "M", "--branch"]).status,
      0,
    );
    assert.equal(f.cli(["change", "create", "--id", "p-real", "--title", "Parent Real"]).status, 0);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "topic/t-real,change/p-real", "-m", "publish real"]).status,
      0,
    );

    // P1-8: clean no-op `doc publish` reports no pending changes instead of claiming pushed
    const noopPub = f.cli(["doc", "publish", "--json"]);
    assert.equal(noopPub.status, 0);
    assert.equal(JSON.parse(noopPub.stdout).pushed, false);

    // P1-5: 0-byte empty requirement.md fails `discuss -> execute`
    assert.equal(f.cli(["change", "handoff", "--id", "p-real"]).status, 0);
    const pWt = join(f.baseDir, "my-app-worktrees/change-p-real");
    writeFileSync(join(pWt, ".spectrail/docs/changes/p-real/requirement.md"), "", "utf8");
    assert.equal(f.cli(["change", "stage", "--to", "execute"], { cwd: pWt }).status, 1);

    // Non-empty requirement.md passes `discuss -> execute`
    writeFileSync(join(pWt, ".spectrail/docs/changes/p-real/requirement.md"), "# Real Req\n", "utf8");
    assert.equal(f.cli(["change", "stage", "--to", "execute"], { cwd: pWt }).status, 0);
    assert.equal(f.cli(["change", "stage", "--to", "accept"], { cwd: pWt }).status, 0);
    const pPr = "https://github.com/org/repo/pull/301";
    f.setPr(pPr, "OPEN", true, { headBranch: "change/p-real", baseBranch: "develop" });
    assert.equal(f.cli(["change", "register-pr", "--url", pPr], { cwd: pWt }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "p-real accept"], { cwd: pWt }).status, 0);

    // Sync primary workspace first (inspect remote updates to p-real), then test P0-15!
    assert.equal(f.cli(["status"]).status, 0);
    // P0-15: Add a child AFTER parent reached `accept` -> `change archive` on parent MUST be blocked!
    const cLate = f.cli(["change", "create", "--id", "c-late", "--title", "Late Child", "--parent", "p-real"]);
    assert.equal(cLate.status, 0, cLate.stderr);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/c-late,change/p-real", "-m", "add late child"]).status,
      0,
    );
    assert.equal(f.cli(["status"], { cwd: pWt }).status, 0);
    const parentArchBlocked = f.cli(["change", "archive"], { cwd: pWt });
    assert.equal(parentArchBlocked.status, 1);
    assert.match(parentArchBlocked.stderr, /未闭环子项/);

    // P0-16: `change cancel --mode delete` checks previousPrs too (old MERGED + new CLOSED => MUST block!)
    const prMergedOld = "https://github.com/org/repo/pull/400";
    const prClosedNew = "https://github.com/org/repo/pull/401";
    f.setPr(prMergedOld, "MERGED", false);
    f.setPr(prClosedNew, "CLOSED", true);
    assert.equal(f.cli(["change", "register-pr", "--id", "c-late", "--url", prMergedOld]).status, 0);
    assert.equal(f.cli(["change", "register-pr", "--id", "c-late", "--url", prClosedNew]).status, 0);
    assert.equal(f.cli(["change", "cancel", "--id", "c-late", "--mode", "delete"]).status, 1);

    // Cancel c-late with keep so parent can proceed
    assert.equal(f.cli(["change", "cancel", "--id", "c-late", "--mode", "keep", "--reason", "dropped"]).status, 0);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/c-late,change/p-real", "-m", "cancel c-late"]).status,
      0,
    );

    // P0-14: `change archive` fails BEFORE moving dir when related dirty scope exists (remains cleanly retryable!)
    assert.equal(f.cli(["status"], { cwd: pWt }).status, 0);
    writeFileSync(join(pWt, "work.txt"), "ok\n", "utf8");
    git(pWt, ["add", "work.txt"]);
    git(pWt, ["commit", "-m", "work"]);
    git(pWt, ["push", "origin", "change/p-real"]);

    // P1-11: When PR Ready fails during `change archive`, exit code is 2 AND `--json` emits structured `{ ok: false, error }`!
    f.setPr(pPr, "OPEN", true, { headBranch: "change/p-real", failReady: true });
    const archReadyFail = f.cli(["change", "archive", "--json"], { cwd: pWt });
    assert.equal(archReadyFail.status, 2);
    const readyFailJson = JSON.parse(archReadyFail.stdout);
    assert.equal(readyFailJson.ok, false);
    assert.equal(readyFailJson.error.code, "PLATFORM_ERROR");
    assert.ok(Array.isArray(readyFailJson.error.completedSteps) && readyFailJson.error.completedSteps.length >= 2);

    // P1-15: PR headBranch mismatch prevents `cli status` from falsely marking `p-real` merged!
    f.setPr(pPr, "MERGED", false, { headBranch: "change/someone-else" });
    const sMismatch = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.deepEqual(sMismatch.autoMerged, []);
    assert.ok(sMismatch.actions.some((a) => a.includes("源分支")));

    // P0-13: Old `2025-01-01-dup-dep` (merged) + newer `2026-01-01-dup-dep` (archived) MUST block dependsOn archive!
    const docDir = join(f.codeRepo, ".spectrail/docs");
    mkdirSync(join(docDir, "archive/changes/2025-01-01-dup-dep"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2025-01-01-dup-dep/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "dup-dep",
        title: "Old merged",
        branch: "change/dup-dep",
        stage: "archive",
        status: "merged",
        pr: "https://github.com/org/repo/pull/10",
      }),
    );
    mkdirSync(join(docDir, "archive/changes/2026-01-01-dup-dep"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-01-01-dup-dep/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "dup-dep",
        title: "New pending",
        branch: "change/dup-dep",
        stage: "archive",
        status: "archived",
        pr: "https://github.com/org/repo/pull/20",
      }),
    );
    f.setPr("https://github.com/org/repo/pull/20", "OPEN", false, { headBranch: "change/dup-dep" });
    git(docDir, ["add", "-A"]);
    git(docDir, ["commit", "-m", "seed dup-dep"]);
    git(docDir, ["push", "origin", "main"]);

    assert.equal(f.cli(["change", "create", "--id", "uses-dup", "--title", "Uses Dup", "--depends-on", "dup-dep"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/uses-dup", "-m", "uses-dup"]).status, 0);
    assert.equal(f.cli(["change", "handoff", "--id", "uses-dup"]).status, 0);
    const dupWt = join(f.baseDir, "my-app-worktrees/change-uses-dup");
    writeFileSync(join(dupWt, ".spectrail/docs/changes/uses-dup/requirement.md"), "# R\n", "utf8");
    assert.equal(f.cli(["change", "stage", "--to", "execute"], { cwd: dupWt }).status, 0);
    assert.equal(f.cli(["change", "stage", "--to", "accept"], { cwd: dupWt }).status, 0);
    const uPr = "https://github.com/org/repo/pull/302";
    f.setPr(uPr, "OPEN", true, { headBranch: "change/uses-dup" });
    assert.equal(f.cli(["change", "register-pr", "--url", uPr], { cwd: dupWt }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "uses-dup accept"], { cwd: dupWt }).status, 0);
    const dupArchFail = f.cli(["change", "archive"], { cwd: dupWt });
    assert.equal(dupArchFail.status, 1);
    assert.match(dupArchFail.stderr, /dup-dep/);

    // P0-10: `pre-push` rejects when remoteSha cannot be enumerated by git log!
    const headSha = git(f.codeRepo, ["rev-parse", "HEAD"]);
    const badRange = f.cli(["hook", "pre-push"], {
      stdin: `refs/heads/develop ${headSha} refs/heads/develop 1111111111111111111111111111111111111111\n`,
    });
    assert.equal(badRange.status, 1);

    // P1-10: `pre-commit` rejects staged deletion of `.spectrail/workflow.json`!
    git(f.codeRepo, ["rm", "--cached", ".spectrail/workflow.json"]);
    const delWf = f.cli(["hook", "pre-commit"]);
    assert.equal(delWf.status, 1);
    assert.match(delWf.stderr, /禁止删除/);
    git(f.codeRepo, ["reset", "HEAD", "--", ".spectrail/workflow.json"]);

    // P0-8: `git mv` a code file into `<specsPath>/` MUST NOT pass `ci check-pr` as `exempt-specs`!
    git(f.codeRepo, ["checkout", "-b", "sneaky/move-code"]);
    git(f.codeRepo, ["mv", "app.txt", "docs/project/specs/moved.txt"]);
    git(f.codeRepo, ["commit", "-m", "move app.txt into specs"]);
    const sneakyPr = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      "https://github.com/org/repo/pull/500",
      "--head-branch",
      "sneaky/move-code",
      "--base-branch",
      "develop",
    ]);
    assert.equal(sneakyPr.status, 1);

    // P0-11: Missing head-branch ref in `ci check-pr` MUST NOT fall back to HEAD!
    git(f.codeRepo, ["checkout", "develop"]);
    git(f.codeRepo, ["checkout", "-b", "docs/only-spec"]);
    writeFileSync(join(f.codeRepo, "docs/project/specs/README.md"), "# Only spec\n", "utf8");
    git(f.codeRepo, ["add", "docs/project/specs/README.md"]);
    git(f.codeRepo, ["commit", "-m", "only spec"]);
    const missingHeadPr = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      "https://github.com/org/repo/pull/501",
      "--head-branch",
      "nonexistent/branch",
      "--base-branch",
      "develop",
    ]);
    assert.equal(missingHeadPr.status, 1);

    // P0-12: Corrupted active Spike JSON causes `ci check-pr` to FAIL!
    mkdirSync(join(docDir, "spikes/broken-spike"), { recursive: true });
    writeFileSync(join(docDir, "spikes/broken-spike/spike.json"), "{ invalid json", "utf8");
    const brokenCi = f.cli([
      "ci",
      "check-pr",
      "--pr-url",
      pPr,
      "--head-branch",
      "change/p-real",
      "--base-branch",
      "develop",
    ]);
    assert.equal(brokenCi.status, 1);
    assert.match(brokenCi.stderr, /损坏或状态不一致/);
    rmSync(join(docDir, "spikes/broken-spike"), { recursive: true, force: true });

    // P2 github.ts: `Could not resolve to a PullRequest` maps to NOT_FOUND (retryable: false), NOT NETWORK_ERROR!
    const notFoundDel = f.cli(["change", "register-pr", "--id", "uses-dup", "--url", "https://github.com/org/repo/pull/999999"], { cwd: dupWt });
    assert.equal(notFoundDel.status, 0);
    const nfRes = f.cli(["change", "cancel", "--id", "uses-dup", "--mode", "delete", "--json"], { cwd: dupWt });
    assert.equal(nfRes.status, 1);
    const nfJson = JSON.parse(nfRes.stdout);
    assert.equal(nfJson.error.code, "NOT_FOUND");
    assert.equal(nfJson.error.retryable, false);
  } finally {
    f.cleanup();
  }
});

test("scoped handoff & spike start ignore unrelated/sibling dirty docs while blocking target/ancestor/coupled dirty & unpushed commits", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);
    const docDir = join(f.codeRepo, ".spectrail/docs");

    // Set up clean Topic + clean Parent + clean Sibling A + clean Sibling B
    assert.equal(f.cli(["topic", "create", "--id", "t-shared", "--title", "Shared", "--milestone", "M"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "topic/t-shared", "-m", "topic"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "parent-s", "--title", "Parent", "--topic", "t-shared"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/parent-s", "-m", "parent"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "sib-a", "--title", "Sib A", "--parent", "parent-s"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "sib-b", "--title", "Sib B", "--parent", "parent-s"]).status, 0);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/parent-s,change/sib-a,change/sib-b", "-m", "siblings"]).status,
      0,
    );

    // Parallel sessions leave dirty uncommitted docs in Sibling B (same Parent/Topic) and an unrelated Change
    assert.equal(f.cli(["change", "create", "--id", "unrelated-wip", "--title", "Unrelated"]).status, 0);
    writeFileSync(join(docDir, "changes/sib-b/requirement.md"), "# Sib B draft\n", "utf8");

    // 1. Clean Sibling A handoff succeeds despite dirty Sibling B (no Topic/Parent hub explosion) and dirty unrelated-wip!
    const hoA = f.cli(["change", "handoff", "--id", "sib-a"]);
    assert.equal(hoA.status, 0, hoA.stderr);

    // 2. Spike on clean Sibling A & Spike on clean Topic both succeed without committing unrelated dirty docs!
    const spA = f.cli(["spike", "start", "--id", "sp-a", "--title", "Spike A", "--change", "sib-a"]);
    assert.equal(spA.status, 0, spA.stderr);
    const spTopic = f.cli(["spike", "start", "--id", "sp-topic", "--title", "Spike Topic", "--topic", "t-shared"]);
    assert.equal(spTopic.status, 0, spTopic.stderr);
    // Unrelated dirty files must still be uncommitted in primary doc repo
    const dirtyAfterSpikes = git(docDir, ["status", "--porcelain"]);
    assert.match(dirtyAfterSpikes, /unrelated-wip/);
    assert.match(dirtyAfterSpikes, /sib-b\/requirement\.md/);

    // 3. Spike on clean Parent with dirty direct child `sib-b` MUST fail fast BEFORE creating remote branch/worktree!
    const spParentBlocked = f.cli(["spike", "start", "--id", "sp-blocked", "--title", "Blocked", "--change", "parent-s", "--json"]);
    assert.equal(spParentBlocked.status, 1);
    const spParentErr = JSON.parse(spParentBlocked.stdout);
    assert.equal(spParentErr.error.code, "DOC_DIRTY");
    assert.match(spParentErr.error.message, /change\/sib-b/);
    assert.equal(existsSync(join(f.baseDir, "my-app-worktrees/spike-sp-blocked")), false);
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "spike/sp-blocked"]), "");

    // 4. Dirty ancestor Topic blocks handoff of Sibling A
    writeFileSync(join(docDir, "topics/t-shared/overview.md"), "# Draft\n", "utf8");
    const hoBlockedTopic = f.cli(["change", "handoff", "--id", "sib-a", "--json"]);
    assert.equal(hoBlockedTopic.status, 1);
    assert.equal(JSON.parse(hoBlockedTopic.stdout).error.code, "DOC_DIRTY");
    assert.match(JSON.parse(hoBlockedTopic.stdout).error.message, /topic\/t-shared/);
    rmSync(join(docDir, "topics/t-shared/overview.md"));

    // 5. Unpushed local commit on Sibling B does NOT block handoff of Sibling A, but DOES block `spike start` (ahead > 0)!
    git(docDir, ["add", "changes/sib-b/requirement.md"]);
    git(docDir, ["commit", "-m", "local unpushed sib-b"]);
    const hoAWithUnrelatedAhead = f.cli(["change", "handoff", "--id", "sib-a"]);
    assert.equal(hoAWithUnrelatedAhead.status, 0, hoAWithUnrelatedAhead.stderr);

    const spBlockedAhead = f.cli(["spike", "start", "--id", "sp-ahead", "--title", "Ahead", "--json"]);
    assert.equal(spBlockedAhead.status, 1);
    const spAheadErr = JSON.parse(spBlockedAhead.stdout);
    assert.equal(spAheadErr.error.code, "DOC_DIRTY");
    assert.match(spAheadErr.error.nextCommand, /cli doc publish --scope change\/sib-b/);

    // 6. Unpushed local commit on Sibling A itself blocks handoff AND emits an executable nextCommand even with dirty unrelated-wip!
    writeFileSync(join(docDir, "changes/sib-a/requirement.md"), "# Sib A req\n", "utf8");
    git(docDir, ["add", "changes/sib-a/requirement.md"]);
    git(docDir, ["commit", "-m", "local unpushed sib-a"]);
    const hoBlockedAhead = f.cli(["change", "handoff", "--id", "sib-a", "--json"]);
    assert.equal(hoBlockedAhead.status, 1);
    const hoAheadErr = JSON.parse(hoBlockedAhead.stdout);
    assert.equal(hoAheadErr.error.code, "DOC_DIRTY");
    assert.equal(hoAheadErr.error.nextCommand, "cli doc publish --scope change/sib-a");

    // Running the emitted nextCommand pushes cleanly without committing dirty unrelated-wip, unblocking handoff!
    const execNext = f.cli(["doc", "publish", "--scope", "change/sib-a"]);
    assert.equal(execNext.status, 0, execNext.stderr);
    assert.match(git(docDir, ["status", "--porcelain"]), /unrelated-wip/);
    assert.equal(f.cli(["change", "handoff", "--id", "sib-a"]).status, 0);
  } finally {
    f.cleanup();
  }
});

test("cli status cleanupWorktrees covers cancelled Change, archived Spike, and guards against reused IDs, pendingMerge, and corrupted JSON", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);
    const docDir = join(f.codeRepo, ".spectrail/docs");

    // 1. Cancelled (--mode keep) Change with lingering worktree -> surfaced in cleanupWorktrees
    assert.equal(f.cli(["change", "create", "--id", "drop-me", "--title", "Drop Me"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/drop-me", "-m", "drop-me"]).status, 0);
    assert.equal(f.cli(["change", "handoff", "--id", "drop-me"]).status, 0);
    assert.equal(
      f.cli(["change", "cancel", "--id", "drop-me", "--mode", "keep", "--reason", "superseded"]).status,
      0,
    );
    assert.equal(f.cli(["doc", "publish", "--scope", "change/drop-me", "-m", "cancel drop-me"]).status, 0);

    // 2. Archived Spike with lingering worktree -> surfaced in cleanupWorktrees
    assert.equal(f.cli(["spike", "start", "--id", "sp-old", "--title", "Old Spike"]).status, 0);
    const spWt = join(f.baseDir, "my-app-worktrees/spike-sp-old");
    assert.equal(
      f.cli(["spike", "archive", "--status", "settled", "--summary", "done"], { cwd: spWt }).status,
      0,
    );
    assert.equal(f.cli(["doc", "publish", "-m", "archive sp-old"], { cwd: spWt }).status, 0);

    const sClean = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.deepEqual(
      sClean.cleanupWorktrees.map((item) => ({ kind: item.kind, id: item.id, status: item.status })),
      [
        { kind: "change", id: "drop-me", status: "cancelled" },
        { kind: "spike", id: "sp-old", status: "settled" },
      ],
    );
    assert.ok(sClean.actions.some((a) => a.includes("Change `drop-me` 已取消")));
    assert.ok(sClean.actions.some((a) => a.includes("Spike `sp-old` 已归档")));

    // 3. Guard: if an archived ID is reused by a newer active Change (or raw active dir / corrupted JSON), NEVER prompt cleanup!
    mkdirSync(join(docDir, "archive/changes/2026-11-01-reuse-id"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-11-01-reuse-id/change.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          id: "reuse-id",
          title: "Old Merged",
          branch: "change/reuse-id",
          stage: "archive",
          status: "merged",
          pr: "https://github.com/org/repo/pull/10",
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    assert.equal(f.cli(["doc", "publish", "--scope", "change/2026-11-01-reuse-id", "-m", "old merged"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "reuse-id", "--title", "New Active"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/reuse-id", "-m", "new active"]).status, 0);
    assert.equal(f.cli(["change", "handoff", "--id", "reuse-id"]).status, 0);

    const sReused = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sReused.cleanupWorktrees.some((item) => item.id === "reuse-id"), false);

    // Corrupt the active reuse-id change.json -> store.errors + active dir guard still MUST prevent false-positive cleanup!
    writeFileSync(join(docDir, "changes/reuse-id/change.json"), "{ invalid json", "utf8");
    const sCorruptActive = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sCorruptActive.cleanupWorktrees.some((item) => item.id === "reuse-id"), false);
    // Also test corrupted newer archive JSON when active dir is absent
    rmSync(join(docDir, "changes/reuse-id"), { recursive: true, force: true });
    mkdirSync(join(docDir, "archive/changes/2026-12-16-reuse-id"), { recursive: true });
    writeFileSync(join(docDir, "archive/changes/2026-12-16-reuse-id/change.json"), "{ invalid json", "utf8");
    const sCorruptArchive = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sCorruptArchive.cleanupWorktrees.some((item) => item.id === "reuse-id"), false);
    rmSync(join(docDir, "archive/changes/2026-12-16-reuse-id"), { recursive: true, force: true });

    // 4. Guard: when a Change has BOTH an older merged archive AND a newer `status: "archived"` (pending merge), NEVER prompt cleanup!
    const pendingPr = "https://github.com/org/repo/pull/11";
    f.setPr(pendingPr, "OPEN", false);
    mkdirSync(join(docDir, "archive/changes/2026-12-17-reuse-id"), { recursive: true });
    writeFileSync(
      join(docDir, "archive/changes/2026-12-17-reuse-id/change.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          id: "reuse-id",
          title: "Pending Merge",
          branch: "change/reuse-id",
          stage: "archive",
          status: "archived",
          pr: pendingPr,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    git(docDir, ["add", "-A", "--", "changes/reuse-id", "archive/changes/2026-12-17-reuse-id"]);
    git(docDir, ["commit", "-m", "archive reuse-id pending merge"]);
    git(docDir, ["push", "origin", "main"]);
    const sPendingReuse = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sPendingReuse.pendingMerge.some((p) => p.id === "reuse-id"), true);
    assert.equal(sPendingReuse.cleanupWorktrees.some((item) => item.id === "reuse-id"), false);

    // 5. Guard: MERGED_LOCAL (push fails after local merge commit) stays in pendingMerge and MUST NOT appear in cleanupWorktrees!
    const savedDocUrl = git(docDir, ["remote", "get-url", "origin"]);
    git(docDir, ["remote", "set-url", "--push", "origin", "/nonexistent/push-target.git"]);
    f.setPr(pendingPr, "MERGED", false);
    const sMergedLocal = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(
      sMergedLocal.pendingMerge.some((p) => p.id === "reuse-id" && p.prState === "MERGED_LOCAL"),
      true,
    );
    assert.equal(sMergedLocal.cleanupWorktrees.some((item) => item.id === "reuse-id"), false);
    git(docDir, ["remote", "set-url", "--push", "origin", savedDocUrl]);
  } finally {
    f.cleanup();
  }
});

test("bundled skill plugin distribution, cli plugin commands, and cli status update/ignore state machine", async () => {
  const { resolveDistributionMeta } = await import("../../../scripts/lib/build-plugin-bundle.mjs");
  // Downstream fork MUST explicitly declare upstreamBaseVersion
  assert.throws(
    () => resolveDistributionMeta({ version: "1.2.0", spectrail: { origin: "internal" } }),
    /upstreamBaseVersion/,
  );
  const dsMeta = resolveDistributionMeta({
    version: "1.2.0",
    spectrail: { origin: "internal", upstreamBaseVersion: "1.1.0" },
  });
  assert.equal(dsMeta.origin, "internal");
  assert.equal(dsMeta.upstreamBaseVersion, "1.1.0");

  // Verify `.agents/skills/spec-trail/plugin/` built cleanly with zero zod/ajv and compact unminified size
  const builtPluginDir = join(ROOT, ".agents/skills/spec-trail/plugin");
  assert.equal(existsSync(join(builtPluginDir, "meta.json")), true);
  const serverCode = readFileSync(join(builtPluginDir, "server.mjs"), "utf8");
  const uiCode = readFileSync(join(builtPluginDir, "ui.html"), "utf8");
  assert.equal(serverCode.includes("zod"), false);
  assert.equal(uiCode.includes("zod"), false);
  const totalBytes =
    statSync(join(builtPluginDir, "server.mjs")).size +
    statSync(join(builtPluginDir, "ui.html")).size +
    statSync(join(builtPluginDir, "hook.mjs")).size;
  assert.ok(totalBytes < 200 * 1024, `expected unified plugin < 200KB, got ${(totalBytes / 1024).toFixed(1)}KB`);

  const f = createFixture();
  try {
    // Copy real built plugin bundle into fixture repo BEFORE workflow/init to verify all 3 status return paths!
    const repoPluginDir = join(f.codeRepo, ".agents/skills/spec-trail/plugin");
    cpSync(builtPluginDir, repoPluginDir, { recursive: true });
    const setRepoPluginMeta = (overrides) => {
      const base = JSON.parse(readFileSync(join(repoPluginDir, "meta.json"), "utf8"));
      writeFileSync(join(repoPluginDir, "meta.json"), JSON.stringify({ ...base, ...overrides }, null, 2) + "\n", "utf8");
    };
    setRepoPluginMeta({ origin: "internal", version: "1.0.0", upstreamBaseVersion: "1.1.0" });

    // Early return path 1: missing workflow.json still runs local plugin check, unless --skip-plugin-check is passed
    const sMissingWfSkip = JSON.parse(f.cli(["status", "--json", "--skip-plugin-check"]).stdout);
    assert.equal(sMissingWfSkip.workflow.valid, false);
    assert.equal(sMissingWfSkip.plugin, null);
    const sMissingWf = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sMissingWf.workflow.valid, false);
    assert.equal(sMissingWf.plugin.state, "unconfigured");

    // Early return path 2: missing .spectrail/docs still runs local plugin check, unless --skip-plugin-check is passed
    f.writeWorkflow();
    const sMissingDocSkip = JSON.parse(f.cli(["status", "--json", "--skip-plugin-check"]).stdout);
    assert.equal(sMissingDocSkip.doc.state, "missing");
    assert.equal(sMissingDocSkip.plugin, null);
    const sMissingDoc = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sMissingDoc.doc.state, "missing");
    assert.equal(sMissingDoc.plugin.state, "unconfigured");

    assert.equal(f.cli(["init"]).status, 0);

    // 1. First cli status -> unconfigured prompt (no auto-probing, does not touch user config)
    const s0 = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(s0.plugin.state, "unconfigured");
    assert.equal(existsSync(f.userConfigPath), false);
    assert.ok(s0.actions.some((a) => a.includes("不会自动探测宿主")));

    // --skip-plugin-check completely bypasses plugin check; legacy SPECTRAIL_SKIP_PLUGIN_CHECK env var no longer skips
    const sSkip = JSON.parse(f.cli(["status", "--json", "--skip-plugin-check"]).stdout);
    assert.equal(sSkip.plugin, null);
    assert.equal(sSkip.actions.some((a) => a.includes("不会自动探测宿主")), false);
    const sEnvIgnored = JSON.parse(f.cli(["status", "--json"], { env: { SPECTRAIL_SKIP_PLUGIN_CHECK: "1" } }).stdout);
    assert.equal(sEnvIgnored.plugin.state, "unconfigured");

    // 2. cli plugin disable -> silent on subsequent cli status
    const disableRes = f.cli(["plugin", "disable", "--json"]);
    assert.equal(disableRes.status, 0);
    const sDisabled = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sDisabled.plugin.state, "disabled");

    // 3. cli plugin install requires explicit --hosts on first install and rejects empty --hosts ""
    const noHosts = f.cli(["plugin", "install", "--json"]);
    assert.equal(noHosts.status, 1);
    assert.equal(JSON.parse(noHosts.stdout).error.code, "INVALID_ARGS");
    const emptyHosts = f.cli(["plugin", "install", "--hosts", "", "--json"]);
    assert.equal(emptyHosts.status, 1);
    assert.equal(JSON.parse(emptyHosts.stdout).error.code, "INVALID_ARGS");

    // Install to antigravity
    const instRes = f.cli([
      "plugin",
      "install",
      "--hosts",
      "antigravity",
      "--cli-priority",
      ".agents/skills/spec-trail-internal/cli.mjs,.agents/skills/spec-trail/cli.mjs",
      "--json",
    ]);
    assert.equal(instRes.status, 0, instRes.stderr || instRes.stdout);
    const agMcp = JSON.parse(readFileSync(join(f.homeDir, ".gemini/config/plugins/spectrail-trails/mcp_config.json"), "utf8"));
    assert.deepEqual(agMcp.mcpServers.trails.args, ["${PLUGIN_ROOT}/dist/server.mjs", "--host", "antigravity"]);

    // 4. Preferred origin newer version -> --skip-plugin-check does not trigger update; normal cli status auto-updates and emits reload action!
    setRepoPluginMeta({ origin: "internal", version: "1.1.0", upstreamBaseVersion: "1.1.0" });
    const sAutoSkipped = JSON.parse(f.cli(["status", "--json", "--skip-plugin-check"]).stdout);
    assert.equal(sAutoSkipped.plugin, null);
    const sAutoText = f.cli(["status"]);
    assert.equal(sAutoText.status, 0);
    assert.match(sAutoText.stdout, /- 插件：已自动更新 internal@1\.1\.0/);
    assert.match(sAutoText.stdout, /- 待办：SpecTrail 插件已自动更新至 `internal@1\.1\.0`.*重载或重启插件.*\[SpecTrail\]\(customization:\/\/spectrail-trails\)/);

    setRepoPluginMeta({ origin: "internal", version: "1.1.1", upstreamBaseVersion: "1.1.0" });
    const sAuto = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sAuto.plugin.state, "auto-updated");
    assert.equal(sAuto.plugin.installed.version, "1.1.1");
    assert.ok(
      sAuto.actions.some(
        (a) =>
          a.includes("internal@1.1.1") &&
          a.includes("重载或重启插件") &&
          a.includes("[SpecTrail](customization://spectrail-trails)"),
      ),
    );

    // 5. Upstream repo ahead of installed upstreamBaseVersion -> reminder
    setRepoPluginMeta({ origin: "upstream", version: "1.2.0", upstreamBaseVersion: "1.2.0" });
    const sAhead = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sAhead.plugin.state, "upstream-ahead");
    assert.ok(sAhead.actions.some((a) => a.includes("ignore-upstream 1.2.0")));

    // 6. cli plugin ignore-upstream 1.2.0 -> silent; newer 1.3.0 -> reminds again
    assert.equal(f.cli(["plugin", "ignore-upstream", "1.2.0", "--json"]).status, 0);
    const sIgnored = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sIgnored.plugin.state, "upstream-ignored");

    setRepoPluginMeta({ origin: "upstream", version: "1.3.0", upstreamBaseVersion: "1.3.0" });
    const sAhead13 = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sAhead13.plugin.state, "upstream-ahead");

    // 7. Preferred origin auto-updates to 1.2.0 -> clears ignoredUpstreamVersion
    setRepoPluginMeta({ origin: "internal", version: "1.2.0", upstreamBaseVersion: "1.2.0" });
    const sCleared = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sCleared.plugin.state, "auto-updated");
    const stPlugin = JSON.parse(f.cli(["plugin", "status", "--json"]).stdout);
    assert.equal(stPlugin.config.ignoredUpstreamVersion, undefined);
    assert.equal(stPlugin.config.installed.version, "1.2.0");

    // 8. Corrupted user config reports config-error in cli status without overwriting
    writeFileSync(f.userConfigPath, "{ corrupted", "utf8");
    const sCorrupt = JSON.parse(f.cli(["status", "--json"]).stdout);
    assert.equal(sCorrupt.plugin.state, "config-error");
    assert.equal(readFileSync(f.userConfigPath, "utf8"), "{ corrupted");
  } finally {
    f.cleanup();
  }
});

test("prototypes.json publish, size gate, archive/unarchive/spike rewrite, and cancel delete guard", () => {
  const f = createFixture();
  try {
    // 1. Write workflow, init, create change `proto-flow` + publish + handoff + add prototype HTML & publish with --scope change/proto-flow,prototypes
    f.writeWorkflow();
    assert.equal(f.cli(["init", "--json"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "proto-flow", "--title", "Prototype Flow", "--json"]).status, 0);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/proto-flow", "-m", "create proto-flow", "--json"]).status,
      0,
    );
    const ho = JSON.parse(f.cli(["change", "handoff", "--id", "proto-flow", "--json"]).stdout);
    const wtDir = resolve(f.codeRepo, ho.worktree);
    const wtDoc = join(wtDir, ".spectrail/docs");

    mkdirSync(join(wtDoc, "changes/proto-flow/proto"), { recursive: true });
    writeFileSync(join(wtDoc, "changes/proto-flow/requirement.md"), "# Prototype Flow\n", "utf8");
    writeFileSync(join(wtDoc, "changes/proto-flow/proto/index.html"), "<h1>Prototype</h1>", "utf8");

    const protoJsonPath = join(wtDoc, "prototypes.json");
    // Missing target file must fail publish
    writeFileSync(
      protoJsonPath,
      JSON.stringify({
        schemaVersion: 2,
        nodes: [
          {
            id: "flow-home",
            title: "首页",
            type: "html",
            source: { kind: "change", id: "proto-flow" },
            viewports: { pc: "proto/missing.html" },
          },
        ],
      }),
      "utf8",
    );
    const badPub = f.cli(["doc", "publish", "--scope", "change/proto-flow,prototypes", "-m", "bad proto", "--json"], { cwd: wtDir });
    assert.equal(badPub.status, 1);
    assert.equal(JSON.parse(badPub.stdout).error.code, "GATE_FAILED");

    // Fix target path -> publish succeeds
    writeFileSync(
      protoJsonPath,
      JSON.stringify(
        {
          schemaVersion: 2,
          nodes: [
            {
              id: "flow-group",
              title: "流程分组",
              children: [
                {
                  id: "flow-home",
                  title: "首页",
                  type: "html",
                  source: { kind: "change", id: "proto-flow" },
                  viewports: { pc: "proto/index.html" },
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    const okPub = f.cli(["doc", "publish", "--scope", "change/proto-flow,prototypes", "-m", "add proto", "--json"], { cwd: wtDir });
    assert.equal(okPub.status, 0, okPub.stderr || okPub.stdout);

    // 2. Unrelated WIP edit in prototypes.json & unrelated WIP prototype deletion must NOT block another independent change
    assert.equal(f.cli(["change", "create", "--id", "other-ch", "--title", "Other Change", "--json"]).status, 0);
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/other-ch/requirement.md"), "# Other\n", "utf8");
    writeFileSync(join(f.codeRepo, ".spectrail/docs/prototypes.json"), "{ invalid wip json", "utf8");
    rmSync(join(f.codeRepo, ".spectrail/docs/changes/proto-flow/proto/index.html"));
    const otherPub = f.cli(["doc", "publish", "--scope", "change/other-ch", "-m", "other change doc", "--json"]);
    assert.equal(otherPub.status, 0, otherPub.stderr || otherPub.stdout);
    // Restore clean prototypes.json and proto-flow file in primary repo
    git(join(f.codeRepo, ".spectrail/docs"), ["checkout", "--", "prototypes.json", "changes/proto-flow/proto/index.html"]);

    // 3. Trail size limit in workflow.json blocks oversized Trail publish
    const wfPath = join(wtDir, ".spectrail/workflow.json");
    const wfRaw = readFileSync(wfPath, "utf8");
    const wf = JSON.parse(wfRaw);
    writeFileSync(wfPath, JSON.stringify({ ...wf, maxTrailSizeMb: 0.1 }, null, 2) + "\n", "utf8");
    writeFileSync(join(wtDoc, "changes/proto-flow/huge.bin"), Buffer.alloc(150_000, 1));
    const overPub = f.cli(["doc", "publish", "--scope", "change/proto-flow", "-m", "oversize", "--json"], { cwd: wtDir });
    assert.equal(overPub.status, 1);
    assert.ok(JSON.parse(overPub.stdout).error.message.includes("huge.bin"));
    rmSync(join(wtDoc, "changes/proto-flow/huge.bin"));
    writeFileSync(wfPath, wfRaw, "utf8");

    // 4. change cancel --mode delete is blocked while referenced in prototypes.json
    const delBlocked = f.cli(["change", "cancel", "--id", "proto-flow", "--mode", "delete", "--json"], { cwd: wtDir });
    assert.equal(delBlocked.status, 1);
    assert.ok(JSON.parse(delBlocked.stdout).error.message.includes("flow-home"));

    // 5. Advance to accept, register PR, push code, archive -> auto-rewrites prototypes.json to YYYY-MM-DD-proto-flow
    assert.equal(f.cli(["change", "stage", "--to", "execute", "--json"], { cwd: wtDir }).status, 0);
    assert.equal(f.cli(["change", "stage", "--to", "accept", "--json"], { cwd: wtDir }).status, 0);
    const prUrl = "https://github.com/org/my-app/pull/501";
    f.setPr(prUrl, "OPEN", true, { headBranch: "change/proto-flow", baseBranch: "develop" });
    assert.equal(f.cli(["change", "register-pr", "--url", prUrl, "--json"], { cwd: wtDir }).status, 0);
    assert.equal(f.cli(["doc", "publish", "-m", "accept + pr", "--json"], { cwd: wtDir }).status, 0);
    writeFileSync(join(wtDir, "feature.txt"), "ok\n", "utf8");
    git(wtDir, ["add", "feature.txt"]);
    git(wtDir, ["commit", "-m", "feat: proto"]);
    git(wtDir, ["push", "-u", "origin", "change/proto-flow"]);

    const archRes = f.cli(["change", "archive", "--json"], { cwd: wtDir });
    assert.equal(archRes.status, 0, archRes.stderr || archRes.stdout);
    const archPayload = JSON.parse(archRes.stdout);
    assert.equal(archPayload.prototypesRewritten, 1);
    const afterArchProto = JSON.parse(readFileSync(protoJsonPath, "utf8"));
    const archivedSourceId = afterArchProto.nodes[0].children[0].source.id;
    assert.match(archivedSourceId, /^\d{4}-\d{2}-\d{2}-proto-flow$/);

    // 6. Unarchive back to execute -> symmetrically rewrites YYYY-MM-DD-proto-flow back to proto-flow
    const unarchRes = f.cli(["change", "stage", "--id", "proto-flow", "--to", "execute", "--json"], { cwd: wtDir });
    assert.equal(unarchRes.status, 0, unarchRes.stderr || unarchRes.stdout);
    assert.equal(JSON.parse(unarchRes.stdout).prototypesRewritten, 1);
    const afterUnarchProto = JSON.parse(readFileSync(protoJsonPath, "utf8"));
    assert.equal(afterUnarchProto.nodes[0].children[0].source.id, "proto-flow");

    // 7. Spike archive rewrites spike ref locally, and omitting prototypes scope is caught by related dirty check
    const spStart = JSON.parse(f.cli(["spike", "start", "--id", "ui-exp", "--title", "UI Exp", "--json"]).stdout);
    const spWt = resolve(f.codeRepo, spStart.worktree);
    const spDoc = join(spWt, ".spectrail/docs");
    mkdirSync(join(spDoc, "spikes/ui-exp/assets"), { recursive: true });
    writeFileSync(join(spDoc, "spikes/ui-exp/assets/shot.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const spProto = JSON.parse(readFileSync(join(spDoc, "prototypes.json"), "utf8"));
    spProto.nodes.push({
      id: "ui-shot",
      title: "探索截图",
      type: "image",
      source: { kind: "spike", id: "ui-exp" },
      viewports: { pc: "assets/shot.png" },
    });
    writeFileSync(join(spDoc, "prototypes.json"), JSON.stringify(spProto, null, 2), "utf8");
    assert.equal(
      f.cli(["doc", "publish", "--scope", "spike/ui-exp,prototypes", "-m", "add spike proto", "--json"], { cwd: spWt }).status,
      0,
    );

    const spArchText = f.cli(["spike", "archive", "--status", "settled", "--summary", "done"], { cwd: spWt });
    assert.equal(spArchText.status, 0, spArchText.stderr || spArchText.stdout);
    assert.ok(spArchText.stdout.includes("--scope spike/ui-exp,prototypes"), spArchText.stdout);
    // Publishing spike alone without prototypes must be blocked by diff-based relation edge
    const halfPub = f.cli(["doc", "publish", "--scope", "spike/ui-exp", "-m", "half", "--json"], { cwd: spWt });
    assert.equal(halfPub.status, 1);
    assert.ok(JSON.parse(halfPub.stdout).error.message.includes("prototypes"));
    // Publishing both together with the printed scope succeeds and leaves zero dirty files
    const bothPub = f.cli(["doc", "publish", "--scope", "spike/ui-exp,prototypes", "-m", "archive spike + proto", "--json"], {
      cwd: spWt,
    });
    assert.equal(bothPub.status, 0, bothPub.stderr || bothPub.stdout);
    assert.equal(git(spDoc, ["status", "--porcelain"]), "");
  } finally {
    f.cleanup();
  }
});

test("cli link defaults to workbench short/long links, supports --share/--offline, and replaces cli share link", async () => {
  const f = createFixture();
  const shortWorkbenchId = "Wb12345678901234567890";
  const shortShareId = "Sh12345678901234567890";
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "Content-Type": "application/json" });
    if (body.mode === "share") {
      res.end(
        JSON.stringify({
          mode: "share",
          shortId: shortShareId,
          web: `/s/${shortShareId}`,
          agent: `/s/${shortShareId}/agent`,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        mode: "workbench",
        shortId: shortWorkbenchId,
        web: `/w/${shortWorkbenchId}`,
      }),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const stubOrigin = `http://127.0.0.1:${server.address().port}`;

  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init", "--json"]).status, 0);

    // Legacy `cli share link` is removed and returns INVALID_ARGS
    const legacyShare = f.cli(["share", "link", "--json"]);
    assert.equal(legacyShare.status, 1);
    assert.equal(JSON.parse(legacyShare.stdout).error.code, "INVALID_ARGS");

    // Seed a change while origin is still local bare remote
    const chLocal = f.cli(["change", "create", "--id", "share-demo", "--title", "Share Demo", "--json"]);
    assert.equal(chLocal.status, 0, chLocal.stderr || chLocal.stdout);
    // Local file remote gracefully omits link instead of failing
    assert.equal(JSON.parse(chLocal.stdout).link, undefined);

    // Explicitly running `cli link` on a local bare remote returns CONFIG_ERROR
    const localLinkErr = f.cli(["link", "--id", "share-demo", "--kind", "change", "--json"]);
    assert.equal(localLinkErr.status, 1);
    assert.equal(JSON.parse(localLinkErr.stdout).error.code, "CONFIG_ERROR");

    // Handoff to change/share-demo worktree so we can verify branch-based inference
    assert.equal(f.cli(["doc", "publish", "--scope", "change/share-demo", "-m", "seed", "--json"]).status, 0);
    const handoffRes = f.cli(["change", "handoff", "--id", "share-demo", "--json"]);
    assert.equal(handoffRes.status, 0, handoffRes.stderr || handoffRes.stdout);
    const handoff = JSON.parse(handoffRes.stdout);
    const wtDir = resolve(f.codeRepo, handoff.worktree);

    // Switch origin to a GitHub SSH remote (worktree shares repo config with primary repo)
    git(f.codeRepo, ["remote", "set-url", "origin", "git@github.com:org/my-app.git"]);

    const runCliAsync = (args, opts = {}) =>
      new Promise((resolveExec) => {
        execFile(
          process.execPath,
          [CLI_BIN, ...args],
          {
            cwd: opts.cwd ?? f.codeRepo,
            env: {
              ...process.env,
              PATH: `${f.binDir}:${process.env.PATH ?? ""}`,
              HOME: f.homeDir,
              XDG_CONFIG_HOME: join(f.homeDir, ".config"),
              ...opts.env,
            },
            encoding: "utf8",
          },
          (err, stdout, stderr) => {
            resolveExec({
              status: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
              stdout: stdout ?? "",
              stderr: stderr ?? "",
            });
          },
        );
      });

    // 1. Online `cli link` (default workbench mode) returns /w/<shortId> and omits agentUrl
    const onlineWorkbench = await runCliAsync(["link", "--doc", "requirement.md", "--json"], {
      cwd: wtDir,
      env: { OPENFOLIO_URL: stubOrigin },
    });
    assert.equal(onlineWorkbench.status, 0, onlineWorkbench.stderr || onlineWorkbench.stdout);
    const onlineWJson = JSON.parse(onlineWorkbench.stdout);
    assert.equal(onlineWJson.mode, "workbench");
    assert.equal(onlineWJson.shortened, true);
    assert.equal(onlineWJson.webUrl, `${stubOrigin}/w/${shortWorkbenchId}`);
    assert.equal(onlineWJson.agentUrl, undefined);
    assert.equal(onlineWJson.document, "requirement.md");

    // Online `cli link --share` returns /s/<shortId> + /s/<shortId>/agent
    const onlineShare = await runCliAsync(["link", "--share", "--doc", "requirement.md", "--json"], {
      cwd: wtDir,
      env: { OPENFOLIO_URL: stubOrigin },
    });
    assert.equal(onlineShare.status, 0, onlineShare.stderr || onlineShare.stdout);
    const onlineSJson = JSON.parse(onlineShare.stdout);
    assert.equal(onlineSJson.mode, "share");
    assert.equal(onlineSJson.shortened, true);
    assert.equal(onlineSJson.webUrl, `${stubOrigin}/s/${shortShareId}`);
    assert.equal(onlineSJson.agentUrl, `${stubOrigin}/s/${shortShareId}/agent`);

    // 2. Offline `cli link` (and example.com default) falls back cleanly to /open?...
    const inferredOffline = f.cli(["link", "--doc", "requirement.md", "--json"], { cwd: wtDir });
    assert.equal(inferredOffline.status, 0, inferredOffline.stderr || inferredOffline.stdout);
    const inferredJson = JSON.parse(inferredOffline.stdout);
    assert.equal(inferredJson.mode, "workbench");
    assert.equal(inferredJson.shortened, false);
    assert.equal(inferredJson.kind, "change");
    assert.equal(inferredJson.trail, "share-demo");
    assert.equal(inferredJson.repository, "https://github.com/org/my-app");
    assert.equal(
      inferredJson.webUrl,
      "https://folio.example.com/open?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=change&trail=share-demo&integrationBranch=develop&tdoc=requirement.md",
    );
    assert.equal(inferredJson.agentUrl, undefined);

    // Explicit --offline skips stub server even when reachable
    const forcedOffline = JSON.parse(
      f.cli(["link", "--offline", "--json"], {
        cwd: wtDir,
        env: { OPENFOLIO_URL: stubOrigin },
      }).stdout,
    );
    assert.equal(forcedOffline.shortened, false);
    assert.ok(forcedOffline.webUrl.startsWith(`${stubOrigin}/open?`));

    // Offline `cli link --share` outputs /share?... and /share/agent?...
    const plainShare = f.cli(["link", "--share", "--id", "share-demo"], { cwd: f.codeRepo });
    assert.equal(plainShare.status, 0, plainShare.stderr || plainShare.stdout);
    assert.ok(plainShare.stdout.includes("网页链接：https://folio.example.com/share?"));
    assert.ok(plainShare.stdout.includes("Agent 文本：https://folio.example.com/share/agent?"));

    // Plain-text default `cli link` outputs 工作台链接
    const plainWorkbench = f.cli(["link", "--id", "share-demo"], { cwd: f.codeRepo });
    assert.equal(plainWorkbench.status, 0, plainWorkbench.stderr || plainWorkbench.stdout);
    assert.ok(plainWorkbench.stdout.includes("工作台链接：https://folio.example.com/open?"));
    assert.ok(!plainWorkbench.stdout.includes("Agent 文本："));

    // Rejects invalid --doc containing slashes, traversal, or __ sentinel prefix
    const badDoc = f.cli(["link", "--id", "share-demo", "--doc", "../secret.md", "--json"]);
    assert.equal(badDoc.status, 1);
    assert.equal(JSON.parse(badDoc.stdout).error.code, "INVALID_ARGS");

    const sentinelDoc = f.cli(["link", "--id", "share-demo", "--doc", "__overview__", "--json"]);
    assert.equal(sentinelDoc.status, 1);
    assert.equal(JSON.parse(sentinelDoc.stdout).error.code, "INVALID_ARGS");

    // On develop without --id fails with INVALID_ARGS
    const missingId = f.cli(["link", "--json"]);
    assert.equal(missingId.status, 1);
    assert.equal(JSON.parse(missingId.stdout).error.code, "INVALID_ARGS");

    // 3. `topic create` (default no-branch) prints default workbench link in both text and JSON
    const topicRes = f.cli([
      "topic",
      "create",
      "--id",
      "share-topic",
      "--title",
      "Share Topic",
      "--milestone",
      "Done",
    ]);
    assert.equal(topicRes.status, 0, topicRes.stderr || topicRes.stdout);
    assert.ok(topicRes.stdout.includes("工作台链接：https://folio.example.com/open?"));
    assert.ok(topicRes.stdout.includes("kind=topic&trail=share-topic"));

    // 4. `status <id>` outputs workbench link in both text and JSON (shortened when server online)
    const stText = f.cli(["status", "share-demo"]);
    assert.equal(stText.status, 0, stText.stderr || stText.stdout);
    assert.ok(stText.stdout.includes("工作台链接：https://folio.example.com/open?"));
    assert.ok(stText.stdout.includes("kind=change&trail=share-demo"));

    const stOnlineRes = await runCliAsync(["status", "share-topic", "--json"], {
      env: { OPENFOLIO_URL: stubOrigin },
    });
    assert.equal(stOnlineRes.status, 0, stOnlineRes.stderr || stOnlineRes.stdout);
    const stJsonOnline = JSON.parse(stOnlineRes.stdout);
    assert.equal(stJsonOnline.focus.link.mode, "workbench");
    assert.equal(stJsonOnline.focus.link.shortened, true);
    assert.equal(stJsonOnline.focus.link.webUrl, `${stubOrigin}/w/${shortWorkbenchId}`);

    const stJson = JSON.parse(f.cli(["status", "share-topic", "--json"]).stdout);
    assert.equal(
      stJson.focus.link.webUrl,
      "https://folio.example.com/open?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=topic&trail=share-topic&integrationBranch=develop",
    );

    // 5. OPENFOLIO_URL .env/.env.local override: primary fallback, .env.local precedence, blank non-clobber, worktree override, process.env wins
    writeFileSync(join(f.codeRepo, ".env"), "OPENFOLIO_URL=https://primary.folio.example.com/portal\n", "utf8");
    const wtFromPrimary = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.equal(
      wtFromPrimary.webUrl,
      "https://primary.folio.example.com/portal/open?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=change&trail=share-demo&integrationBranch=develop",
    );
    // `status <id>` link hint also honors primary .env override
    const stOverride = JSON.parse(f.cli(["status", "share-demo", "--json"], { cwd: wtDir }).stdout);
    assert.ok(stOverride.focus.link.webUrl.startsWith("https://primary.folio.example.com/portal/open?"));

    // Blank OPENFOLIO_URL= placeholder in primary .env.local does not clobber primary .env
    writeFileSync(join(f.codeRepo, ".env.local"), "OPENFOLIO_URL=\n", "utf8");
    const primaryLocalBlank = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.ok(primaryLocalBlank.webUrl.startsWith("https://primary.folio.example.com/portal/open?"));

    // Non-empty primary .env.local overrides primary .env
    writeFileSync(join(f.codeRepo, ".env.local"), "OPENFOLIO_URL=https://primary-local.folio.example.com\n", "utf8");
    const primaryLocalOverride = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.ok(primaryLocalOverride.webUrl.startsWith("https://primary-local.folio.example.com/open?"));

    // Blank OPENFOLIO_URL= placeholder in worktree .env does not clobber primary .env.local
    writeFileSync(join(wtDir, ".env"), "OPENFOLIO_URL=\n", "utf8");
    const wtBlankFallback = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.ok(wtBlankFallback.webUrl.startsWith("https://primary-local.folio.example.com/open?"));

    // Non-empty worktree .env overrides primary .env.local, and worktree .env.local overrides worktree .env
    writeFileSync(join(wtDir, ".env"), "OPENFOLIO_URL=https://worktree.folio.example.com\n", "utf8");
    const wtOverride = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.ok(wtOverride.webUrl.startsWith("https://worktree.folio.example.com/open?"));

    writeFileSync(join(wtDir, ".env.local"), "OPENFOLIO_URL=https://worktree-local.folio.example.com\n", "utf8");
    const wtLocalOverride = JSON.parse(f.cli(["link", "--json"], { cwd: wtDir }).stdout);
    assert.ok(wtLocalOverride.webUrl.startsWith("https://worktree-local.folio.example.com/open?"));

    // process.env overrides all .env files
    const envOverride = JSON.parse(
      f.cli(["link", "--json"], {
        cwd: wtDir,
        env: { OPENFOLIO_URL: "https://env.folio.example.com" },
      }).stdout,
    );
    assert.ok(envOverride.webUrl.startsWith("https://env.folio.example.com/open?"));

    // Invalid OPENFOLIO_URL fails fast with CONFIG_ERROR mentioning OPENFOLIO_URL without leaking embedded credentials,
    // while `status <id>` degrades cleanly instead of aborting
    const badEnvRes = f.cli(["link", "--json"], {
      cwd: wtDir,
      env: { OPENFOLIO_URL: "https://user:top-secret-pass@bad.example.com" },
    });
    assert.equal(badEnvRes.status, 1);
    const badEnvJson = JSON.parse(badEnvRes.stdout);
    assert.equal(badEnvJson.error.code, "CONFIG_ERROR");
    assert.match(badEnvJson.error.message, /OPENFOLIO_URL/);
    assert.doesNotMatch(badEnvJson.error.message, /top-secret-pass/);

    const stBadEnv = f.cli(["status", "share-demo", "--json"], {
      cwd: wtDir,
      env: { OPENFOLIO_URL: "https://user:top-secret-pass@bad.example.com" },
    });
    assert.equal(stBadEnv.status, 0, stBadEnv.stderr || stBadEnv.stdout);
    assert.equal(JSON.parse(stBadEnv.stdout).focus.link, undefined);
  } finally {
    await new Promise((r) => server.close(r));
    f.cleanup();
  }
});

test("change substage lifecycle: set, clear, auto-clear on stage/archive/cancel, and status output", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init", "--json"]).status, 0);

    assert.equal(f.cli(["change", "create", "--id", "agent-flow", "--title", "Agent Flow"]).status, 0);
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/agent-flow/requirement.md"), "# Req\n", "utf8");

    // Toggle substage on in discuss -> auto-publishes ONLY change.json without committing untracked requirement.md
    const setRes = f.cli(["change", "stage", "--id", "agent-flow", "--substage", "agent", "--json"]);
    assert.equal(setRes.status, 0, setRes.stderr || setRes.stdout);
    const setJson = JSON.parse(setRes.stdout);
    assert.equal(setJson.changed, true);
    assert.equal(setJson.published, true);
    assert.equal(setJson.substage, "agent");
    assert.equal(setJson.change.substage, "agent");
    const docStatusAfterSet = git(join(f.codeRepo, ".spectrail/docs"), ["status", "--porcelain"]);
    assert.ok(docStatusAfterSet.includes("changes/agent-flow/requirement.md"), docStatusAfterSet);
    assert.ok(!docStatusAfterSet.includes("changes/agent-flow/change.json"), docStatusAfterSet);

    // Idempotent repeat
    const noopRes = f.cli(["change", "stage", "--id", "agent-flow", "--substage", "agent", "--json"]);
    assert.equal(noopRes.status, 0);
    assert.equal(JSON.parse(noopRes.stdout).changed, false);

    // Status reflects Agent 主理中 in both text and JSON
    const stText = f.cli(["status", "agent-flow"]);
    assert.equal(stText.status, 0);
    assert.ok(stText.stdout.includes("discuss · Agent 主理中"), stText.stdout);
    assert.ok(stText.stdout.includes("子状态：`Agent 主理中`"), stText.stdout);
    const stJson = JSON.parse(f.cli(["status", "agent-flow", "--json"]).stdout);
    assert.equal(stJson.focus.substage, "agent");
    assert.equal(stJson.active.changes.find((c) => c.id === "agent-flow").substage, "agent");

    // Publish, handoff, then transition to execute WITHOUT --substage -> auto-clears substage
    assert.equal(f.cli(["doc", "publish", "--scope", "change/agent-flow", "-m", "publish"]).status, 0);
    const handoff = JSON.parse(f.cli(["change", "handoff", "--id", "agent-flow", "--json"]).stdout);
    const wtDir = resolve(f.codeRepo, handoff.worktree);

    const execRes = f.cli(["change", "stage", "--to", "execute", "--json"], { cwd: wtDir });
    assert.equal(execRes.status, 0, execRes.stderr || execRes.stdout);
    const execJson = JSON.parse(execRes.stdout);
    assert.equal(execJson.substage, null);
    assert.equal(execJson.published, true);
    assert.equal(execJson.change.substage, undefined);

    // Transition to accept WITH --substage agent, then clear with --substage none (both auto-push)
    const accAgent = f.cli(["change", "stage", "--to", "accept", "--substage", "agent", "--json"], { cwd: wtDir });
    assert.equal(accAgent.status, 0, accAgent.stderr || accAgent.stdout);
    assert.equal(JSON.parse(accAgent.stdout).change.substage, "agent");
    assert.equal(JSON.parse(accAgent.stdout).published, true);

    const cleared = f.cli(["change", "stage", "--substage", "none", "--json"], { cwd: wtDir });
    assert.equal(cleared.status, 0, cleared.stderr || cleared.stdout);
    assert.equal(JSON.parse(cleared.stdout).change.substage, undefined);
    assert.equal(JSON.parse(cleared.stdout).published, true);

    // Re-set agent before archive -> archive MUST strip substage so archive JSON stays schema-valid
    assert.equal(f.cli(["change", "stage", "--substage", "agent", "--json"], { cwd: wtDir }).status, 0);
    const pr = "https://github.com/org/repo/pull/201";
    f.setPr(pr, "OPEN", true);
    assert.equal(f.cli(["change", "register-pr", "--url", pr], { cwd: wtDir }).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/agent-flow", "-m", "ready"], { cwd: wtDir }).status, 0);
    writeFileSync(join(wtDir, "feature.txt"), "ok\n", "utf8");
    git(wtDir, ["add", "feature.txt"]);
    git(wtDir, ["commit", "-m", "feat"]);
    git(wtDir, ["push", "-u", "origin", "change/agent-flow"]);

    const archRes = f.cli(["change", "archive", "--json"], { cwd: wtDir });
    assert.equal(archRes.status, 0, archRes.stderr || archRes.stdout);
    assert.equal(JSON.parse(archRes.stdout).change.substage, undefined);

    // Setting substage alone on archived Change fails with GATE_FAILED; nonexistent fails with NOT_FOUND
    const archSubErr = f.cli(["change", "stage", "--id", "agent-flow", "--substage", "agent", "--json"], { cwd: wtDir });
    assert.equal(archSubErr.status, 1);
    assert.equal(JSON.parse(archSubErr.stdout).error.code, "GATE_FAILED");

    const missingSubErr = f.cli(["change", "stage", "--id", "no-such-change", "--substage", "agent", "--json"]);
    assert.equal(missingSubErr.status, 1);
    assert.equal(JSON.parse(missingSubErr.stdout).error.code, "NOT_FOUND");

    // Cancel --mode keep strips substage so archived cancelled change.json remains schema-valid
    assert.equal(f.cli(["change", "create", "--id", "cancel-sub", "--title", "Cancel Sub"]).status, 0);
    assert.equal(f.cli(["change", "stage", "--id", "cancel-sub", "--substage", "agent"]).status, 0);
    const keepRes = f.cli(["change", "cancel", "--id", "cancel-sub", "--mode", "keep", "--reason", "dropped", "--json"]);
    assert.equal(keepRes.status, 0, keepRes.stderr || keepRes.stdout);
    const keepJson = JSON.parse(keepRes.stdout);
    assert.equal(keepJson.change.substage, undefined);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/cancel-sub", "-m", "cancel sub"]).status, 0);
  } finally {
    f.cleanup();
  }
});

test("change rename and untouched cancel --mode delete handle parent children, branch cleanup, and all safety gates", () => {
  const f = createFixture();
  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init", "--json"]).status, 0);

    // 1. Published standalone Change rename -> migrates Trail, updates remote branch, cleans old branch
    assert.equal(f.cli(["change", "create", "--id", "draft-old", "--title", "Old Title"]).status, 0);
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/draft-old/requirement.md"), "# Initial Outline\n", "utf8");
    assert.equal(f.cli(["doc", "publish", "--scope", "change/draft-old", "-m", "outline"]).status, 0);

    const renameOk = f.cli(["change", "rename", "--id", "draft-old", "--to", "draft-new", "--title", "New Title", "--json"]);
    assert.equal(renameOk.status, 0, renameOk.stderr || renameOk.stdout);
    const renameJson = JSON.parse(renameOk.stdout);
    assert.equal(renameJson.newId, "draft-new");
    assert.equal(renameJson.change.branch, "change/draft-new");
    assert.equal(renameJson.change.title, "New Title");
    assert.ok(!existsSync(join(f.codeRepo, ".spectrail/docs/changes/draft-old")));
    assert.ok(existsSync(join(f.codeRepo, ".spectrail/docs/changes/draft-new/requirement.md")));
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/draft-old"]), "");
    assert.ok(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/draft-new"]).length > 0);
    assert.equal(git(join(f.codeRepo, ".spectrail/docs"), ["status", "--porcelain"]), "");

    // 2. Immediate rename & delete of a brand-new unpublished child Change (parent dirty ONLY from child add)
    assert.equal(f.cli(["change", "create", "--id", "parent-p", "--title", "Parent"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/parent-p", "-m", "parent"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "child-a", "--title", "Child A", "--parent", "parent-p"]).status, 0);

    // Parent has uncommitted children add; immediate rename must succeed without deadlocking
    const childRename = f.cli(["change", "rename", "--id", "child-a", "--to", "child-b", "--json"]);
    assert.equal(childRename.status, 0, childRename.stderr || childRename.stdout);
    assert.equal(JSON.parse(childRename.stdout).parentUpdated, "parent-p");
    const parentAfterRename = JSON.parse(
      readFileSync(join(f.codeRepo, ".spectrail/docs/changes/parent-p/change.json"), "utf8"),
    );
    assert.deepEqual(parentAfterRename.children, ["child-b"]);
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/child-a"]), "");
    assert.ok(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/child-b"]).length > 0);

    // 3. Untouched published Change cancel --mode delete -> deletes Trail, updates parent, publishes, & deletes remote branch
    const delChild = f.cli(["change", "cancel", "--id", "child-b", "--mode", "delete", "--json"]);
    assert.equal(delChild.status, 0, delChild.stderr || delChild.stdout);
    const delChildJson = JSON.parse(delChild.stdout);
    assert.equal(delChildJson.branchDeleted, true);
    assert.equal(delChildJson.published, true);
    assert.ok(!existsSync(join(f.codeRepo, ".spectrail/docs/changes/child-b")));
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/child-b"]), "");
    const parentAfterDel = JSON.parse(
      readFileSync(join(f.codeRepo, ".spectrail/docs/changes/parent-p/change.json"), "utf8"),
    );
    assert.equal(parentAfterDel.children, undefined);

    // 4. Brand-new unpublished local draft cancel --mode delete -> cleans local Trail & remote branch without unnecessary push
    assert.equal(f.cli(["change", "create", "--id", "ephemeral-draft", "--title", "Ephemeral", "--parent", "parent-p"]).status, 0);
    const delEphemeral = f.cli(["change", "cancel", "--id", "ephemeral-draft", "--mode", "delete", "--json"]);
    assert.equal(delEphemeral.status, 0, delEphemeral.stderr || delEphemeral.stdout);
    const delEphJson = JSON.parse(delEphemeral.stdout);
    assert.equal(delEphJson.branchDeleted, true);
    assert.equal(delEphJson.published, false);
    assert.ok(!existsSync(join(f.codeRepo, ".spectrail/docs/changes/ephemeral-draft")));
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/ephemeral-draft"]), "");
    assert.equal(git(join(f.codeRepo, ".spectrail/docs"), ["status", "--porcelain"]), "");

    // 5. Rename safety gates: blocked when referenced by dependsOn, Spike, worktree, or unique commits
    assert.equal(f.cli(["change", "create", "--id", "dep-holder", "--title", "Dep", "--depends-on", "draft-new"]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/dep-holder", "-m", "dep"]).status, 0);
    const refBlocked = f.cli(["change", "rename", "--id", "draft-new", "--to", "draft-renamed", "--json"]);
    assert.equal(refBlocked.status, 1);
    assert.equal(JSON.parse(refBlocked.stdout).error.code, "GATE_FAILED");
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/draft-renamed"]), "");

    // Clear dependency, then handoff (creates worktree) -> rename blocked & cancel --mode delete must NOT delete branch
    assert.equal(f.cli(["change", "update", "--id", "dep-holder", "--depends-on", ""]).status, 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/dep-holder", "-m", "clear dep"]).status, 0);
    const ho = JSON.parse(f.cli(["change", "handoff", "--id", "draft-new", "--json"]).stdout);
    const wtDir = resolve(f.codeRepo, ho.worktree);

    const wtBlocked = f.cli(["change", "rename", "--id", "draft-new", "--to", "draft-renamed", "--json"]);
    assert.equal(wtBlocked.status, 1);
    assert.match(JSON.parse(wtBlocked.stdout).error.message, /工作区/);

    // Commit code on branch -> cancel --mode delete keeps Path B (does NOT auto-delete branch)
    writeFileSync(join(wtDir, "work.txt"), "dirty\n", "utf8");
    git(wtDir, ["add", "work.txt"]);
    git(wtDir, ["commit", "-m", "wip"]);
    git(wtDir, ["push", "-u", "origin", "change/draft-new"]);

    const delTouched = f.cli(["change", "cancel", "--id", "draft-new", "--mode", "delete", "--json"]);
    assert.equal(delTouched.status, 0, delTouched.stderr || delTouched.stdout);
    assert.equal(JSON.parse(delTouched.stdout).branchDeleted, false);
    assert.ok(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/draft-new"]).length > 0);
    assert.equal(f.cli(["doc", "publish", "--scope", "change/draft-new", "-m", "drop draft-new"]).status, 0);

    // 6. Clean-parent hub isolation (CR-001): sibling dirty doc does NOT block child rename or delete
    assert.equal(f.cli(["change", "create", "--id", "sib-a", "--title", "Sib A", "--parent", "parent-p"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "sib-b", "--title", "Sib B", "--parent", "parent-p"]).status, 0);
    assert.equal(
      f.cli(["doc", "publish", "--scope", "change/parent-p,change/sib-a,change/sib-b", "-m", "siblings"]).status,
      0,
    );
    writeFileSync(join(f.codeRepo, ".spectrail/docs/changes/sib-b/requirement.md"), "# Uncommitted sibling\n", "utf8");

    const sibRename = f.cli(["change", "rename", "--id", "sib-a", "--to", "sib-a2", "--json"]);
    assert.equal(sibRename.status, 0, sibRename.stderr || sibRename.stdout);
    assert.ok(existsSync(join(f.codeRepo, ".spectrail/docs/changes/sib-b/requirement.md")));

    const sibDel = f.cli(["change", "cancel", "--id", "sib-a2", "--mode", "delete", "--json"]);
    assert.equal(sibDel.status, 0, sibDel.stderr || sibDel.stdout);
    assert.equal(JSON.parse(sibDel.stdout).branchDeleted, true);
    assert.equal(JSON.parse(sibDel.stdout).published, true);
    assert.ok(existsSync(join(f.codeRepo, ".spectrail/docs/changes/sib-b/requirement.md")));

    // 7. Purely local unpublished child under unpublished / multi-child parent can be deleted cleanly (CR-003)
    assert.equal(f.cli(["change", "create", "--id", "unpub-p", "--title", "Unpub Parent"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "unpub-c1", "--title", "C1", "--parent", "unpub-p"]).status, 0);
    assert.equal(f.cli(["change", "create", "--id", "unpub-c2", "--title", "C2", "--parent", "unpub-p"]).status, 0);
    const delUnpubC1 = f.cli(["change", "cancel", "--id", "unpub-c1", "--mode", "delete", "--json"]);
    assert.equal(delUnpubC1.status, 0, delUnpubC1.stderr || delUnpubC1.stdout);
    assert.equal(JSON.parse(delUnpubC1.stdout).branchDeleted, true);
    assert.equal(JSON.parse(delUnpubC1.stdout).published, false);
    assert.equal(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/unpub-c1"]), "");
    const unpubParentJson = JSON.parse(
      readFileSync(join(f.codeRepo, ".spectrail/docs/changes/unpub-p/change.json"), "utf8"),
    );
    assert.deepEqual(unpubParentJson.children, ["unpub-c2"]);

    // 8. cancel --mode delete falls back safely to Path B when upstream target branch is absent (CR-002)
    git(f.codeRepo, ["push", "--no-verify", "origin", ":refs/heads/change/unpub-p"]);
    const delMissingTarget = f.cli(["change", "cancel", "--id", "unpub-c2", "--mode", "delete", "--json"]);
    assert.equal(delMissingTarget.status, 0, delMissingTarget.stderr || delMissingTarget.stdout);
    assert.equal(JSON.parse(delMissingTarget.stdout).branchDeleted, false);
    assert.ok(!existsSync(join(f.codeRepo, ".spectrail/docs/changes/unpub-c2")));
    assert.ok(git(f.codeRepo, ["ls-remote", "--heads", "origin", "refs/heads/change/unpub-c2"]).length > 0);
  } finally {
    f.cleanup();
  }
});

test("submodule collaboration E2E covers handoff, pre-push guard, archive, already-merged passthrough, unarchive, squash sync-submodules, offline ci, and status", () => {
  const baseDir = mkdtempSync(join(tmpdir(), "spectrail-sub-e2e-"));
  const homeDir = join(baseDir, "home");
  const binDir = join(baseDir, "bin");
  const prStateFile = join(baseDir, "gh-prs.json");
  const docRemote = join(baseDir, "doc-remote.git");
  const mainRemote = join(baseDir, "org-main.git");
  const subARemote = join(baseDir, "org-sub-a.git");
  const subBRemote = join(baseDir, "org-sub-b.git");
  const credsRemote = join(baseDir, "org-creds.git");
  const mainRepo = join(baseDir, "my-app");

  mkdirSync(homeDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(prStateFile, JSON.stringify({}), "utf8");

  // Configure global gitconfig with url.<bare>.insteadOf https://github.com/org/<repo>.git and allow local file protocol.
  const gitconfig = [
    "[user]",
    "  name = SpecTrail Test",
    "  email = test@example.com",
    "[protocol \"file\"]",
    "  allow = always",
    `[url "${mainRemote}"]`,
    "  insteadOf = https://github.com/org/main.git",
    `[url "${subARemote}"]`,
    "  insteadOf = https://github.com/org/sub-a.git",
    `[url "${subBRemote}"]`,
    "  insteadOf = https://github.com/org/sub-b.git",
    `[url "${credsRemote}"]`,
    "  insteadOf = https://github.com/org/creds.git",
    "",
  ].join("\n");
  writeFileSync(join(homeDir, ".gitconfig"), gitconfig, "utf8");

  const ghShim = `#!/usr/bin/env node
const fs = require("node:fs");
const stateFile = process.env.FAKE_GH_STATE;
const args = process.argv.slice(2);
const store = JSON.parse(fs.readFileSync(stateFile, "utf8"));
if (args[0] === "pr" && args[1] === "view") {
  const pr = store[args[2]];
  if (!pr) { console.error("HTTP 404: not found"); process.exit(1); }
  console.log(JSON.stringify({
    state: pr.state,
    isDraft: Boolean(pr.isDraft),
    headRefName: pr.headBranch,
    baseRefName: pr.baseBranch,
    mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null,
  }));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "ready") {
  const undo = args.includes("--undo");
  const pr = store[args[args.length - 1]];
  if (!pr) { console.error("HTTP 404: not found"); process.exit(1); }
  pr.isDraft = undo;
  fs.writeFileSync(stateFile, JSON.stringify(store, null, 2));
  process.exit(0);
}
console.error("Unsupported gh args: " + args.join(" "));
process.exit(1);
`;
  writeFileSync(join(binDir, "gh"), ghShim, "utf8");
  chmodSync(join(binDir, "gh"), 0o755);

  const env = {
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    PATH: `${binDir}:${process.env.PATH}`,
    FAKE_GH_STATE: prStateFile,
    GIT_ALLOW_PROTOCOL: "file",
  };

  const g = (cwd, args) => git(cwd, args, env);
  const setPr = (url, state, isDraft = true, extra = {}) => {
    const store = JSON.parse(readFileSync(prStateFile, "utf8"));
    store[url] = { state, isDraft, ...extra };
    writeFileSync(prStateFile, JSON.stringify(store, null, 2), "utf8");
  };
  const getPr = (url) => JSON.parse(readFileSync(prStateFile, "utf8"))[url];
  const cli = (args, cwd = mainRepo) => {
    try {
      const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
        cwd,
        env: { ...process.env, ...env },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { status: 0, stdout, stderr: "" };
    } catch (err) {
      return { status: err.status ?? 1, stdout: err.stdout?.toString() ?? "", stderr: err.stderr?.toString() ?? "" };
    }
  };

  try {
    // Init bare remotes.
    for (const [r, branch] of [
      [docRemote, "main"],
      [mainRemote, "develop"],
      [subARemote, "develop"],
      [subBRemote, "develop"],
      [credsRemote, "develop"],
    ]) {
      mkdirSync(r, { recursive: true });
      g(r, ["init", "--bare", `--initial-branch=${branch}`]);
    }

    // Seed doc remote.
    const docSeed = join(baseDir, "doc-seed");
    g(baseDir, ["clone", docRemote, docSeed]);
    g(docSeed, ["checkout", "-b", "main"]);
    writeFileSync(join(docSeed, ".gitkeep"), "", "utf8");
    g(docSeed, ["add", ".gitkeep"]);
    g(docSeed, ["commit", "-m", "init doc"]);
    g(docSeed, ["push", "-u", "origin", "main"]);
    rmSync(docSeed, { recursive: true, force: true });

    // Seed each submodule bare remote.
    const seedSub = (remoteUrl, name) => {
      const dir = join(baseDir, `seed-${name}`);
      g(baseDir, ["clone", remoteUrl, dir]);
      g(dir, ["checkout", "-b", "develop"]);
      writeFileSync(join(dir, `${name}.txt`), "v0\n", "utf8");
      g(dir, ["add", "."]);
      g(dir, ["commit", "-m", `init ${name}`]);
      g(dir, ["push", "-u", "origin", "develop"]);
      const sha = g(dir, ["rev-parse", "HEAD"]);
      rmSync(dir, { recursive: true, force: true });
      return sha;
    };
    seedSub(subARemote, "sub-a");
    seedSub(subBRemote, "sub-b");
    seedSub(credsRemote, "creds");

    // Seed main repo with 2 managed submodules + 1 ignored creds submodule.
    g(baseDir, ["clone", "https://github.com/org/main.git", mainRepo]);
    g(mainRepo, ["checkout", "-b", "develop"]);
    writeFileSync(join(mainRepo, ".gitignore"), ".spectrail/docs/\n", "utf8");
    mkdirSync(join(mainRepo, "docs/project/specs"), { recursive: true });
    writeFileSync(join(mainRepo, "docs/project/specs/README.md"), "# Specs\n", "utf8");
    mkdirSync(join(mainRepo, ".agents/skills/spec-trail"), { recursive: true });
    copyFileSync(CLI_BIN, join(mainRepo, ".agents/skills/spec-trail/cli.mjs"));
    mkdirSync(join(mainRepo, ".spectrail"), { recursive: true });
    writeFileSync(
      join(mainRepo, ".spectrail/workflow.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          integrationBranch: "develop",
          releaseBranch: "master",
          openfolioUrl: "https://folio.example.com",
          specsPath: "docs/project/specs",
          submodules: { enabled: true, ignore: ["third_party/creds"] },
          documentRepo: { repository: docRemote, branch: "main" },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    g(mainRepo, ["submodule", "add", "https://github.com/org/sub-a.git", "packages/sub-a"]);
    g(mainRepo, ["submodule", "add", "https://github.com/org/sub-b.git", "packages/sub-b"]);
    g(mainRepo, ["submodule", "add", "https://github.com/org/creds.git", "third_party/creds"]);
    g(mainRepo, ["add", "-A"]);
    g(mainRepo, ["commit", "-m", "init main with submodules"]);
    g(mainRepo, ["push", "-u", "origin", "develop"]);
    g(mainRepo, ["branch", "master"]);
    g(mainRepo, ["push", "-u", "origin", "master"]);

    // cli init installs pre-push guardrails only on initialized managed submodules (not ignored ones) and is idempotent.
    const initRes = cli(["init", "--json"]);
    assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);
    const initData = JSON.parse(initRes.stdout);
    assert.deepEqual(initData.hooks.submodulesInstalled, ["packages/sub-a", "packages/sub-b"]);
    const mainSubAGitCommon = g(join(mainRepo, "packages/sub-a"), ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    assert.ok(existsSync(join(mainSubAGitCommon, "hooks/pre-push")));
    const credsGitCommon = g(join(mainRepo, "third_party/creds"), ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    assert.ok(!existsSync(join(credsGitCommon, "hooks/pre-push")));

    const initAgain = cli(["init", "--json"]);
    assert.equal(initAgain.status, 0, initAgain.stderr || initAgain.stdout);
    assert.deepEqual(JSON.parse(initAgain.stdout).hooks.submodulesInstalled, []);

    // Primary workspace (on develop) submodule push guards: block direct develop push and cross-workspace change/* push.
    const mainSubA = join(mainRepo, "packages/sub-a");
    const mainSubABaseSha = g(mainSubA, ["rev-parse", "HEAD"]);
    writeFileSync(join(mainSubA, "direct.tmp"), "blocked\n", "utf8");
    g(mainSubA, ["add", "direct.tmp"]);
    g(mainSubA, ["commit", "-m", "chore: direct push attempt"]);
    const tryPushSubA = (ref) => {
      try {
        g(mainSubA, ["push", "origin", ref]);
        return { status: 0, stderr: "" };
      } catch (e) {
        return { status: e.status ?? 1, stderr: e.stderr?.toString() ?? "" };
      }
    };
    const mainDirectPush = tryPushSubA("HEAD:refs/heads/develop");
    assert.equal(mainDirectPush.status, 1, "primary workspace submodule must block direct push to develop");
    assert.match(mainDirectPush.stderr, /禁止直接向子模块/);
    const mainCrossPush = tryPushSubA("HEAD:refs/heads/change/other-feat");
    assert.equal(mainCrossPush.status, 1, "primary workspace submodule must block change/* push while superproject is on develop");
    assert.match(mainCrossPush.stderr, /禁止跨工作区推送正式分支/);
    assert.doesNotMatch(mainCrossPush.stderr, /请推送同名分支/);
    g(mainRepo, ["checkout", "--detach", "HEAD"]);
    const detachedCrossPush = tryPushSubA("HEAD:refs/heads/change/other-feat");
    assert.equal(detachedCrossPush.status, 1, "detached superproject submodule must block change/* push");
    assert.match(detachedCrossPush.stderr, /禁止跨工作区推送正式分支/);
    assert.doesNotMatch(detachedCrossPush.stderr, /请推送同名分支/);
    g(mainRepo, ["checkout", "develop"]);
    g(mainSubA, ["reset", "--hard", mainSubABaseSha]);

    // Uninitialized managed submodules are skipped and never auto-initialized by cli init.
    const noSubClone = join(baseDir, "main-no-sub");
    g(baseDir, ["clone", "-b", "develop", "https://github.com/org/main.git", noSubClone]);
    const noSubInit = cli(["init", "--json"], noSubClone);
    assert.equal(noSubInit.status, 0, noSubInit.stderr || noSubInit.stdout);
    assert.deepEqual(JSON.parse(noSubInit.stdout).hooks.submodulesInstalled, []);
    assert.ok(!existsSync(join(noSubClone, "packages/sub-a/.git")));
    assert.ok(!existsSync(join(noSubClone, "packages/sub-b/.git")));

    // Dirty the ignored creds submodule in primary workspace; guards must skip its unstaged dirtiness.
    writeFileSync(join(mainRepo, "third_party/creds/secret.tmp"), "local-only\n", "utf8");

    // 1. Create Change and handoff -> initializes only managed submodules, creates local change/<id>, installs hook.
    const cr = cli(["change", "create", "--id", "sub-feat", "--title", "Sub Feature"]);
    assert.equal(cr.status, 0, cr.stderr || cr.stdout);
    writeFileSync(join(mainRepo, ".spectrail/docs/changes/sub-feat/requirement.md"), "# Req\n", "utf8");
    const pub = cli(["doc", "publish", "--scope", "change/sub-feat", "-m", "req"]);
    assert.equal(pub.status, 0, pub.stderr || pub.stdout);

    const ho = cli(["change", "handoff", "--id", "sub-feat", "--json"]);
    assert.equal(ho.status, 0, ho.stderr || ho.stdout);
    const hoData = JSON.parse(ho.stdout);
    const wt = join(mainRepo, hoData.worktree);
    assert.ok(existsSync(join(wt, "packages/sub-a/.git")));
    assert.ok(existsSync(join(wt, "packages/sub-b/.git")));
    assert.ok(!existsSync(join(wt, "third_party/creds/.git")));
    assert.equal(g(join(wt, "packages/sub-a"), ["symbolic-ref", "--short", "HEAD"]), "change/sub-feat");
    assert.equal(g(join(wt, "packages/sub-b"), ["symbolic-ref", "--short", "HEAD"]), "change/sub-feat");
    assert.equal(g(wt, ["ls-remote", "--heads", subARemote, "refs/heads/change/sub-feat"]), "");

    assert.equal(cli(["change", "stage", "--to", "execute"], wt).status, 0);
    assert.equal(cli(["doc", "publish", "-m", "enter execute"], wt).status, 0);

    // 2. Edit only sub-a; REAL git push triggers installed shared pre-push hook and blocks direct push to develop without [skip-spectrail].
    const subADir = join(wt, "packages/sub-a");
    writeFileSync(join(subADir, "sub-a.txt"), "v1\n", "utf8");
    g(subADir, ["add", "sub-a.txt"]);
    g(subADir, ["commit", "-m", "feat: sub-a v1"]);
    let hookStatus = 0;
    let hookStderr = "";
    try {
      g(subADir, ["push", "origin", "HEAD:refs/heads/develop"]);
    } catch (e) {
      hookStatus = e.status ?? 1;
      hookStderr = e.stderr?.toString() ?? "";
    }
    assert.equal(hookStatus, 1, "real git push must be blocked by installed shared submodule pre-push hook");
    assert.match(hookStderr, /禁止直接向子模块/);

    let crossStatus = 0;
    let crossStderr = "";
    try {
      g(subADir, ["push", "origin", "HEAD:refs/heads/change/other-feat"]);
    } catch (e) {
      crossStatus = e.status ?? 1;
      crossStderr = e.stderr?.toString() ?? "";
    }
    assert.equal(crossStatus, 1, "formal worktree submodule must block mismatched change/* push");
    assert.match(crossStderr, /禁止跨工作区推送正式分支/);
    assert.match(crossStderr, /请推送同名分支 `change\/sub-feat`/);

    g(subADir, ["push", "-u", "origin", "change/sub-feat"]);
    g(wt, ["add", "packages/sub-a"]);
    g(wt, ["commit", "-m", "chore: bump sub-a"]);
    g(wt, ["push", "-u", "origin", "change/sub-feat"]);

    // 3. register-pr main-PR-first gate + anti-misregistration + submodule registration.
    const mainPrUrl = "https://github.com/org/main/pull/10";
    const subAPrUrl = "https://github.com/org/sub-a/pull/42";
    const subBPrUrl = "https://github.com/org/sub-b/pull/99";
    const subBeforeMain = cli(["change", "register-pr", "--submodule", "packages/sub-a", "--url", subAPrUrl], wt);
    assert.notEqual(subBeforeMain.status, 0);
    assert.match(subBeforeMain.stderr + subBeforeMain.stdout, /主仓 PR/);
    assert.notEqual(cli(["change", "register-pr", "--url", subAPrUrl], wt).status, 0);
    assert.equal(cli(["change", "register-pr", "--url", mainPrUrl], wt).status, 0);
    assert.notEqual(cli(["change", "register-pr", "--submodule", "packages/sub-a", "--url", subBPrUrl], wt).status, 0);
    assert.equal(cli(["change", "register-pr", "--submodule", "packages/sub-a", "--url", subAPrUrl], wt).status, 0);
    assert.equal(cli(["doc", "publish", "-m", "register prs"], wt).status, 0);

    // 4. accept & archive marks both sub-a PR and main PR Ready.
    setPr(mainPrUrl, "OPEN", true, { headBranch: "change/sub-feat", baseBranch: "develop" });
    setPr(subAPrUrl, "OPEN", true, { headBranch: "change/sub-feat", baseBranch: "develop" });
    const toAccept = cli(["change", "stage", "--to", "accept"], wt);
    assert.equal(toAccept.status, 0, toAccept.stderr || toAccept.stdout);

    const arch = cli(["change", "archive", "--json"], wt);
    assert.equal(arch.status, 0, arch.stderr || arch.stdout);
    assert.equal(getPr(mainPrUrl).isDraft, false);
    assert.equal(getPr(subAPrUrl).isDraft, false);

    // 5. Offline ci check-pr passes with valid submodulePrs.
    const ciPass = cli(["ci", "check-pr", "--pr-url", mainPrUrl, "--head-branch", "change/sub-feat", "--base-branch", "develop", "--json"], wt);
    assert.equal(ciPass.status, 0, ciPass.stderr || ciPass.stdout);
    assert.deepEqual(JSON.parse(ciPass.stdout).checkedSubmodules, ["packages/sub-a"]);

    // 5b. Offline ci check-pr fails when submodulePrs entry is missing or mismatched.
    const archivedChangeJsonPath = readdirSync(join(wt, ".spectrail/docs/archive/changes")).find((d) =>
      d.endsWith("-sub-feat"),
    );
    const fullArchivedJsonPath = join(wt, ".spectrail/docs/archive/changes", archivedChangeJsonPath, "change.json");
    const savedArchived = readFileSync(fullArchivedJsonPath, "utf8");
    const noSub = JSON.parse(savedArchived);
    delete noSub.submodulePrs;
    writeFileSync(fullArchivedJsonPath, JSON.stringify(noSub, null, 2) + "\n", "utf8");
    assert.notEqual(
      cli(["ci", "check-pr", "--pr-url", mainPrUrl, "--head-branch", "change/sub-feat", "--base-branch", "develop"], wt).status,
      0,
    );
    const badSub = JSON.parse(savedArchived);
    badSub.submodulePrs["packages/sub-a"].pr = subBPrUrl;
    writeFileSync(fullArchivedJsonPath, JSON.stringify(badSub, null, 2) + "\n", "utf8");
    assert.notEqual(
      cli(["ci", "check-pr", "--pr-url", mainPrUrl, "--head-branch", "change/sub-feat", "--base-branch", "develop"], wt).status,
      0,
    );
    writeFileSync(fullArchivedJsonPath, savedArchived, "utf8");

    // 6. Unarchive when sub-a PR is still OPEN reverts both PRs back to Draft.
    const unarch = cli(["change", "stage", "--to", "execute", "--json"], wt);
    assert.equal(unarch.status, 0, unarch.stderr || unarch.stdout);
    assert.equal(getPr(mainPrUrl).isDraft, true);
    assert.equal(getPr(subAPrUrl).isDraft, true);

    // Re-accept & re-archive.
    assert.equal(cli(["change", "stage", "--to", "accept"], wt).status, 0);
    assert.equal(cli(["change", "archive"], wt).status, 0);
    assert.equal(getPr(mainPrUrl).isDraft, false);
    assert.equal(getPr(subAPrUrl).isDraft, false);

    // 7. Simulate SQUASH merge on sub-a remote (mergeCommit !== change/sub-feat HEAD).
    const squashClone = join(baseDir, "squash-sub-a");
    g(baseDir, ["clone", "https://github.com/org/sub-a.git", squashClone]);
    g(squashClone, ["checkout", "develop"]);
    writeFileSync(join(squashClone, "sub-a.txt"), "v1-squashed\n", "utf8");
    g(squashClone, ["add", "."]);
    g(squashClone, ["commit", "-m", "feat: sub-a v1 (#42)"]);
    g(squashClone, ["push", "origin", "develop"]);
    const squashSha = g(squashClone, ["rev-parse", "HEAD"]);
    rmSync(squashClone, { recursive: true, force: true });
    setPr(subAPrUrl, "MERGED", false, { headBranch: "change/sub-feat", baseBranch: "develop", mergeCommit: squashSha });

    // Unarchive must now be hard-blocked because sub-a PR is MERGED.
    const blockedUnarch = cli(["change", "stage", "--to", "execute"], wt);
    assert.notEqual(blockedUnarch.status, 0);
    assert.match(blockedUnarch.stderr, /禁止无感解归档/);

    // status reports intermediate sync-submodules reminder and does NOT flip merged.
    const stMid = cli(["status", "--skip-plugin-check", "--json"], wt);
    assert.equal(stMid.status, 0, stMid.stderr || stMid.stdout);
    const stMidJson = JSON.parse(stMid.stdout);
    assert.ok(stMidJson.actions.some((a) => a.includes("sync-submodules")));

    // sync-submodules updates gitlink to squashSha and commits cleanly.
    const syncRes = cli(["change", "sync-submodules", "--push", "--json"], wt);
    assert.equal(syncRes.status, 0, syncRes.stderr || syncRes.stdout);
    assert.equal(JSON.parse(syncRes.stdout).pushed, true);
    assert.equal(g(wt, ["rev-parse", "HEAD:packages/sub-a"]), squashSha);

    // Idempotent second run.
    const syncAgain = cli(["change", "sync-submodules", "--json"], wt);
    assert.equal(syncAgain.status, 0);
    assert.equal(JSON.parse(syncAgain.stdout).committed, false);

    // 8. Simulate main merged BEFORE sub-a checked? Reset sub-a OPEN temporarily to verify anomaly warning.
    setPr(mainPrUrl, "MERGED", false, { headBranch: "change/sub-feat", baseBranch: "develop" });
    setPr(subAPrUrl, "OPEN", false, { headBranch: "change/sub-feat", baseBranch: "develop" });
    const stAnomaly = cli(["status", "--skip-plugin-check", "--json"], wt);
    assert.equal(stAnomaly.status, 0);
    assert.equal(JSON.parse(stAnomaly.stdout).autoMerged.length, 0);
    assert.ok(JSON.parse(stAnomaly.stdout).actions.some((a) => a.includes("异常")));

    // 9. Both MERGED -> status flips Change to merged & cleanup mentions sub-a branch.
    setPr(subAPrUrl, "MERGED", false, { headBranch: "change/sub-feat", baseBranch: "develop", mergeCommit: squashSha });
    const stDone = cli(["status", "--skip-plugin-check", "--json"], wt);
    assert.equal(stDone.status, 0);
    const stDoneJson = JSON.parse(stDone.stdout);
    assert.deepEqual(stDoneJson.autoMerged, ["sub-feat"]);
    assert.ok(stDoneJson.cleanupWorktrees.some((c) => c.id === "sub-feat" && c.submoduleBranches?.includes("packages/sub-a")));

    // 10. Early-merged squash PR flow (CR-001/CR-002/CR-004): execute -> accept -> archive skips submodule Ready toggle.
    assert.equal(cli(["change", "create", "--id", "early-merged", "--title", "Early Merged Sub"]).status, 0);
    writeFileSync(join(mainRepo, ".spectrail/docs/changes/early-merged/requirement.md"), "# Req\n", "utf8");
    assert.equal(cli(["doc", "publish", "--scope", "change/early-merged", "-m", "early req"]).status, 0);
    const ho2 = cli(["change", "handoff", "--id", "early-merged", "--json"]);
    assert.equal(ho2.status, 0, ho2.stderr || ho2.stdout);
    const wt2 = join(mainRepo, JSON.parse(ho2.stdout).worktree);
    assert.equal(cli(["change", "stage", "--to", "execute"], wt2).status, 0);
    assert.equal(cli(["doc", "publish", "-m", "early exec"], wt2).status, 0);

    const earlyMainPr = "https://github.com/org/main/pull/20";
    const earlySubPr = "https://github.com/org/sub-a/pull/55";
    const subA2 = join(wt2, "packages/sub-a");
    g(subA2, ["fetch", "origin", "develop"]);
    g(subA2, ["checkout", "--detach", "origin/develop"]);
    // Simulate a squash commit already merged on sub-a develop, while wt2 gitlink is initially still behind.
    const squash2Clone = join(baseDir, "squash-sub-a-2");
    g(baseDir, ["clone", "https://github.com/org/sub-a.git", squash2Clone]);
    g(squash2Clone, ["checkout", "develop"]);
    writeFileSync(join(squash2Clone, "sub-a.txt"), "v2-squashed\n", "utf8");
    g(squash2Clone, ["add", "."]);
    g(squash2Clone, ["commit", "-m", "feat: sub-a v2 (#55)"]);
    g(squash2Clone, ["push", "origin", "develop"]);
    const squash2Sha = g(squash2Clone, ["rev-parse", "HEAD"]);
    rmSync(squash2Clone, { recursive: true, force: true });

    setPr(earlyMainPr, "OPEN", true, { headBranch: "change/early-merged", baseBranch: "develop" });
    setPr(earlySubPr, "MERGED", false, { headBranch: "change/early-merged", baseBranch: "develop", mergeCommit: squash2Sha });
    assert.equal(cli(["change", "register-pr", "--url", earlyMainPr], wt2).status, 0);
    assert.equal(cli(["change", "register-pr", "--submodule", "packages/sub-a", "--url", earlySubPr], wt2).status, 0);
    assert.equal(cli(["doc", "publish", "-m", "early prs"], wt2).status, 0);

    // Align main repo gitlink to squash2Sha (detached HEAD in submodule) -> accept & archive succeed and skip submodule Ready.
    g(subA2, ["fetch", "origin", "develop"]);
    g(subA2, ["checkout", "--detach", squash2Sha]);
    g(wt2, ["add", "packages/sub-a"]);
    g(wt2, ["commit", "-m", "chore: align early merged sub-a"]);
    g(wt2, ["push", "-u", "origin", "change/early-merged"]);
    const earlyAccept = cli(["change", "stage", "--to", "accept"], wt2);
    assert.equal(earlyAccept.status, 0, earlyAccept.stderr || earlyAccept.stdout);
    const earlyArch = cli(["change", "archive", "--json"], wt2);
    assert.equal(earlyArch.status, 0, earlyArch.stderr || earlyArch.stdout);
    const earlyArchJson = JSON.parse(earlyArch.stdout);
    assert.equal(earlyArchJson.alreadyMergedSubmodulePrs?.length, 1);
    assert.equal(getPr(earlyMainPr).isDraft, false);
    // Also verify status does not emit spurious sync-submodules reminder when already aligned.
    const stEarly = cli(["status", "--skip-plugin-check", "--json"], wt2);
    assert.equal(stEarly.status, 0);
    assert.ok(!JSON.parse(stEarly.stdout).actions.some((a) => a.includes("early-merged") && a.includes("sync-submodules")));

    // 9. register-pr non-blocking branch mismatch & platform lookup warnings (parent Change, submodule, Topic, idempotent, 404).
    assert.equal(cli(["change", "create", "--id", "parent-warn", "--title", "Parent Warn"]).status, 0);
    assert.equal(cli(["change", "create", "--id", "child-warn", "--title", "Child Warn", "--parent", "parent-warn"]).status, 0);
    assert.equal(cli(["doc", "publish", "--scope", "change/parent-warn,change/child-warn", "-m", "parent+child"]).status, 0);

    const childMainPr = "https://github.com/org/main/pull/301";
    const childSubPr = "https://github.com/org/sub-a/pull/302";
    const childSub404Pr = "https://github.com/org/sub-a/pull/404";

    // Main PR targeting develop instead of change/parent-warn -> exit 0 + warning
    setPr(childMainPr, "OPEN", true, { headBranch: "change/wrong-head", baseBranch: "develop" });
    const warnMainText = cli(["change", "register-pr", "--id", "child-warn", "--url", childMainPr]);
    assert.equal(warnMainText.status, 0, warnMainText.stderr || warnMainText.stdout);
    assert.match(warnMainText.stdout, /- 警告：主仓 PR 源分支为 `change\/wrong-head`，与预期源分支 `change\/child-warn` 不一致/);
    assert.match(warnMainText.stdout, /- 警告：主仓 PR 目标分支为 `develop`，与推导目标分支 `change\/parent-warn` 不一致/);

    // Idempotent re-register after fixing head/base -> exit 0 + no warnings
    setPr(childMainPr, "OPEN", true, { headBranch: "change/child-warn", baseBranch: "change/parent-warn" });
    const okMainJson = cli(["change", "register-pr", "--id", "child-warn", "--url", childMainPr, "--json"]);
    assert.equal(okMainJson.status, 0, okMainJson.stderr || okMainJson.stdout);
    assert.equal(JSON.parse(okMainJson.stdout).warnings, undefined);

    // Submodule PR targeting develop instead of change/parent-warn -> exit 0 + warning (and persists to change.json)
    setPr(childSubPr, "OPEN", true, { headBranch: "change/child-warn", baseBranch: "develop" });
    const warnSubJson = cli(["change", "register-pr", "--id", "child-warn", "--submodule", "packages/sub-a", "--url", childSubPr, "--json"]);
    assert.equal(warnSubJson.status, 0, warnSubJson.stderr || warnSubJson.stdout);
    const warnSubParsed = JSON.parse(warnSubJson.stdout);
    assert.equal(warnSubParsed.warnings?.length, 1);
    assert.match(warnSubParsed.warnings[0], /子模块 `packages\/sub-a` PR 目标分支为 `develop`，与推导目标分支 `change\/parent-warn` 不一致/);

    // Idempotent re-register of submodule PR still warns while mismatched, then clears once aligned
    const warnSubIdem = cli(["change", "register-pr", "--id", "child-warn", "--submodule", "packages/sub-a", "--url", childSubPr, "--json"]);
    assert.equal(warnSubIdem.status, 0);
    assert.equal(JSON.parse(warnSubIdem.stdout).warnings?.length, 1);

    setPr(childSubPr, "OPEN", true, { headBranch: "change/child-warn", baseBranch: "change/parent-warn" });
    const okSubIdem = cli(["change", "register-pr", "--id", "child-warn", "--submodule", "packages/sub-a", "--url", childSubPr, "--json"]);
    assert.equal(okSubIdem.status, 0);
    assert.equal(JSON.parse(okSubIdem.stdout).warnings, undefined);

    // Platform lookup error (404) degrades to non-blocking warning and still saves PR URL on disk
    const err404Json = cli(["change", "register-pr", "--id", "child-warn", "--submodule", "packages/sub-a", "--url", childSub404Pr, "--json"]);
    assert.equal(err404Json.status, 0, err404Json.stderr || err404Json.stdout);
    const err404Parsed = JSON.parse(err404Json.stdout);
    assert.equal(err404Parsed.pr, childSub404Pr);
    assert.equal(err404Parsed.warnings?.length, 1);
    assert.match(err404Parsed.warnings[0], /无法核对 子模块 `packages\/sub-a` PR 的分支信息/);
    assert.ok(!err404Parsed.warnings[0].includes("\n"));
    const childJsonOnDisk = JSON.parse(readFileSync(join(mainRepo, ".spectrail/docs/changes/child-warn/change.json"), "utf8"));
    assert.equal(childJsonOnDisk.submodulePrs?.["packages/sub-a"]?.pr, childSub404Pr);

    // Topic register-pr (main + submodule) and dedicated-branch Topic child Change non-blocking branch mismatch warnings
    assert.equal(cli(["topic", "create", "--id", "topic-warn", "--title", "Topic Warn", "--milestone", "done", "--branch"]).status, 0);
    assert.equal(cli(["change", "create", "--id", "topic-child-warn", "--title", "Topic Child Warn", "--topic", "topic-warn"]).status, 0);
    assert.equal(cli(["doc", "publish", "--scope", "topic/topic-warn,change/topic-child-warn", "-m", "topic-warn"]).status, 0);
    const topicChildPr = "https://github.com/org/main/pull/305";
    setPr(topicChildPr, "OPEN", true, { headBranch: "change/topic-child-warn", baseBranch: "develop" });
    const topicChildWarn = cli(["change", "register-pr", "--id", "topic-child-warn", "--url", topicChildPr, "--json"]);
    assert.equal(topicChildWarn.status, 0, topicChildWarn.stderr || topicChildWarn.stdout);
    const topicChildParsed = JSON.parse(topicChildWarn.stdout);
    assert.equal(topicChildParsed.warnings?.length, 1);
    assert.match(topicChildParsed.warnings[0], /主仓 PR 目标分支为 `develop`，与推导目标分支 `topic\/topic-warn` 不一致/);
    const topicMainPr = "https://github.com/org/main/pull/303";
    const topicSubPr = "https://github.com/org/sub-a/pull/304";
    setPr(topicMainPr, "OPEN", true, { headBranch: "topic/other", baseBranch: "main" });
    const topicMainWarn = cli(["topic", "register-pr", "--id", "topic-warn", "--url", topicMainPr, "--json"]);
    assert.equal(topicMainWarn.status, 0, topicMainWarn.stderr || topicMainWarn.stdout);
    const topicMainParsed = JSON.parse(topicMainWarn.stdout);
    assert.equal(topicMainParsed.warnings?.length, 2);
    assert.match(topicMainParsed.warnings[0], /Topic 批次 PR 源分支为 `topic\/other`，与预期源分支 `topic\/topic-warn` 不一致/);
    assert.match(topicMainParsed.warnings[1], /Topic 批次 PR 目标分支为 `main`，与推导目标分支 `develop` 不一致/);

    setPr(topicSubPr, "OPEN", true, { headBranch: "topic/topic-warn", baseBranch: "main" });
    const topicSubWarn = cli(["topic", "register-pr", "--id", "topic-warn", "--submodule", "packages/sub-a", "--url", topicSubPr, "--json"]);
    assert.equal(topicSubWarn.status, 0, topicSubWarn.stderr || topicSubWarn.stdout);
    const topicSubParsed = JSON.parse(topicSubWarn.stdout);
    assert.equal(topicSubParsed.warnings?.length, 1);
    assert.match(topicSubParsed.warnings[0], /Topic 子模块 `packages\/sub-a` 批次 PR 目标分支为 `main`，与推导目标分支 `develop` 不一致/);

    setPr(topicSubPr, "OPEN", true, { headBranch: "topic/topic-warn", baseBranch: "develop" });
    const topicSubOk = cli(["topic", "register-pr", "--id", "topic-warn", "--submodule", "packages/sub-a", "--url", topicSubPr, "--json"]);
    assert.equal(topicSubOk.status, 0);
    assert.equal(JSON.parse(topicSubOk.stdout).warnings, undefined);

    // 10. handoff reads `.spectrail/workflow.json` from the handed-off target worktree (after fast-forward), not caller's develop.
    const wfPath = join(mainRepo, ".spectrail/workflow.json");
    const savedWf = readFileSync(wfPath, "utf8");
    const wfDisabled = JSON.parse(savedWf);
    wfDisabled.submodules = { enabled: false };
    writeFileSync(wfPath, JSON.stringify(wfDisabled, null, 2) + "\n", "utf8");
    g(mainRepo, ["add", ".spectrail/workflow.json"]);
    g(mainRepo, ["commit", "-m", "chore: disable submodules on develop [skip-spectrail]"]);
    g(mainRepo, ["push", "origin", "develop"]);

    // Parent Change starts from develop (submodules disabled), child Change is created before parent enables submodules.
    assert.equal(cli(["change", "create", "--id", "parent-wf", "--title", "Parent WF"]).status, 0);
    assert.equal(cli(["change", "create", "--id", "child-wf", "--title", "Child WF", "--parent", "parent-wf"]).status, 0);
    assert.equal(cli(["doc", "publish", "--scope", "change/parent-wf,change/child-wf", "-m", "parent+child wf"]).status, 0);

    // Parent enables submodules (ignoring packages/sub-b) and pushes to origin/change/parent-wf.
    const parentHo = cli(["change", "handoff", "--id", "parent-wf", "--json"]);
    assert.equal(parentHo.status, 0, parentHo.stderr || parentHo.stdout);
    const parentWt = join(baseDir, "my-app-worktrees/change-parent-wf");
    const wfEnabled = JSON.parse(savedWf);
    wfEnabled.submodules = { enabled: true, ignore: ["packages/sub-b", "third_party/creds"] };
    writeFileSync(join(parentWt, ".spectrail/workflow.json"), JSON.stringify(wfEnabled, null, 2) + "\n", "utf8");
    g(parentWt, ["add", ".spectrail/workflow.json"]);
    g(parentWt, ["commit", "-m", "chore: enable submodules on parent Change"]);
    g(parentWt, ["push", "origin", "change/parent-wf"]);

    // Invoking handoff for child-wf from develop (where submodules.enabled === false) MUST fast-forward to parent-wf,
    // read child-wf worktree's workflow.json, initialize packages/sub-a, and skip ignored packages/sub-b.
    const childHo = cli(["change", "handoff", "--id", "child-wf", "--json"], mainRepo);
    assert.equal(childHo.status, 0, childHo.stderr || childHo.stdout);
    const childHoJson = JSON.parse(childHo.stdout);
    assert.equal(childHoJson.fastForwardedToTarget, true);
    assert.deepEqual(childHoJson.submodules?.initialized, ["packages/sub-a"]);
    assert.deepEqual(childHoJson.submodules?.branchesCreated, ["packages/sub-a"]);
    const childWt = join(baseDir, "my-app-worktrees/change-child-wf");
    assert.equal(g(join(childWt, "packages/sub-a"), ["symbolic-ref", "--short", "HEAD"]), "change/child-wf");

    // Corrupted target worktree workflow.json fails honestly with WORKFLOW_INVALID mentioning target worktree (no fallback to develop).
    writeFileSync(join(childWt, ".spectrail/workflow.json"), "{ invalid json", "utf8");
    const badWfHo = cli(["change", "handoff", "--id", "child-wf", "--json"], mainRepo);
    assert.equal(badWfHo.status, 1);
    const badWfParsed = JSON.parse(badWfHo.stdout);
    assert.equal(badWfParsed.error?.code, "WORKFLOW_INVALID");
    assert.match(badWfParsed.error?.message ?? "", /目标工作区.*change-child-wf/);
    assert.equal(badWfParsed.error?.nextCommand, undefined);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test("cli status reports newer SpecTrail version concisely, caches 3h, honors skip flags, and degrades silently", async () => {
  const f = createFixture();
  let mode = "new";
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (mode === "new") {
      res.writeHead(302, { Location: "https://github.com/iTgo-lyq/open-folio/releases/tag/v9.9.9" });
      res.end();
      return;
    }
    res.writeHead(500);
    res.end("boom");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const runCliAsync = (args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [join(f.codeRepo, ".agents/skills/spec-trail/cli.mjs"), ...args],
        {
          cwd: f.codeRepo,
          env: {
            ...process.env,
            HOME: f.homeDir,
            SPECTRAIL_CONFIG: f.userConfigPath,
          },
          encoding: "utf8",
        },
        (err, stdout, stderr) => {
          resolve({ status: err ? err.code ?? 1 : 0, stdout: stdout ?? "", stderr: stderr ?? "" });
        },
      );
    });

  try {
    f.writeWorkflow();
    assert.equal(f.cli(["init"]).status, 0);
    // Keep plugin disabled so `actions` stays free of plugin onboarding noise.
    writeFileSync(f.userConfigPath, JSON.stringify({ schemaVersion: 1, plugin: { enabled: false, hosts: [] } }), "utf8");
    const versionFile = join(f.codeRepo, ".agents/skills/spec-trail/version.json");
    writeFileSync(
      versionFile,
      JSON.stringify({
        version: "1.12.0",
        origin: "upstream",
        upstreamBaseVersion: "1.12.0",
        updateCheckUrl: `http://127.0.0.1:${port}/releases/latest`,
      }),
      "utf8",
    );
    git(f.codeRepo, ["add", ".agents/skills/spec-trail/version.json"]);
    git(f.codeRepo, ["commit", "-m", "chore: add version.json [skip-spectrail]"]);
    git(f.codeRepo, ["push", "origin", "develop"]);

    // 1. --skip-update-check & --skip-plugin-check skip remote request completely
    const skipUpdate = await runCliAsync(["status", "--json", "--skip-update-check"]);
    assert.equal(skipUpdate.status, 0, skipUpdate.stderr);
    assert.equal(JSON.parse(skipUpdate.stdout).update, null);
    assert.equal(hits, 0);

    const skipPlugin = await runCliAsync(["status", "--json", "--skip-plugin-check"]);
    assert.equal(skipPlugin.status, 0, skipPlugin.stderr);
    assert.equal(JSON.parse(skipPlugin.stdout).update, null);
    assert.equal(hits, 0);

    // 2. Normal status prints concise version notice only (no upgrade command, no actions todo) and does not mutate repo
    const textRes = await runCliAsync(["status"]);
    assert.equal(textRes.status, 0, textRes.stderr);
    assert.match(textRes.stdout, /- 更新：发现 SpecTrail 新版本 `9\.9\.9`（当前 `1\.12\.0`）/);
    assert.doesNotMatch(textRes.stdout, /npx skills add/);
    assert.doesNotMatch(textRes.stdout, /- 待办：/);
    assert.equal(hits, 1);
    assert.equal(git(f.codeRepo, ["status", "--porcelain"]), "");

    // 3. Repeat status within 3h TTL reuses cache without hitting server again
    const jsonRes = await runCliAsync(["status", "--json"]);
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.update.state, "update-available");
    assert.equal(parsed.update.latestVersion, "9.9.9");
    assert.equal(parsed.update.cached, true);
    assert.deepEqual(parsed.actions, []);
    assert.equal(hits, 1);

    // 4. Remote error degrades silently after clearing cache
    mode = "error";
    rmSync(join(dirname(f.userConfigPath), "update-check.json"), { force: true });
    const errRes = await runCliAsync(["status", "--json"]);
    assert.equal(errRes.status, 0, errRes.stderr);
    const errParsed = JSON.parse(errRes.stdout);
    assert.equal(errParsed.update.state, "check-failed");
    assert.deepEqual(errParsed.actions, []);
    assert.equal(hits, 2);
  } finally {
    await new Promise((done) => server.close(() => done()));
    f.cleanup();
  }
});
