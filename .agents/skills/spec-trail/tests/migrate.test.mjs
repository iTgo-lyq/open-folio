import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const skill = fileURLToPath(new URL("..", import.meta.url));
const at = "2026-10-18T00:00:00.000Z";
const step = (result) => ({ result, at, summary: "verified" });
const base = (id, branch, extra) => ({
  schemaVersion: 1, id, title: id, size: "small", branch, confirmations: {}, closure: {}, ...extra,
});
const completed = (id, branch) => base(id, branch, {
  status: "completed", stage: "close", tasks: { T1: { title: "Deliver", status: "done" } },
  closure: { verification: step("passed"), acceptance: step("accepted"), specs: step("synced"),
    archive: { ...step("done"), path: "docs/project/archive/2026-10-18-" + id } },
});
const cancelled = (id, branch) => base(id, branch, {
  status: "cancelled", stage: "requirement", tasks: {}, cancellation: { at, reason: "Stopped" },
});

test("migrate exports same-repository history and pins archived code commits", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "spec-trail-migrate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = join(directory, "gitconfig");
  writeFileSync(config, "[user]\n\tname = Fixture Author\n\temail = fixture@example.invalid\n");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const run = (cwd, cmd, args, expected = 0) => {
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, expected, cmd + " " + args.join(" ") + "\n" + result.stderr + result.stdout);
    return expected === 0 ? result.stdout.trim() : result.stderr.trim();
  };
  const git = (cwd, args, expected) => run(cwd, "git", args, expected);
  const write = (path, content) => {
    mkdirSync(dirname(join(code, path)), { recursive: true });
    writeFileSync(join(code, path), typeof content === "string" || Buffer.isBuffer(content)
      ? content : JSON.stringify(content, null, 2) + "\n");
  };
  const code = join(directory, "code"), documents = join(directory, "documents");
  git(directory, ["init", "--bare", "--initial-branch=develop", join(directory, "code.git")]);
  git(directory, ["init", "--initial-branch=main", documents]);
  git(documents, ["commit", "--allow-empty", "-m", "Initialize"]);
  git(directory, ["init", "--initial-branch=develop", code]);
  git(code, ["remote", "add", "origin", join(directory, "code.git")]);
  cpSync(skill, join(code, ".agents/skills/spec-trail"), { recursive: true });
  write("docs/project/workflow.json", { schemaVersion: 3, integrationBranch: "develop", releaseBranch: "main" });
  write("docs/project/changes/planned/change.json",
    base("planned", "develop", { status: "active", stage: "requirement", tasks: {} }));
  git(code, ["add", "."]);
  git(code, ["commit", "-m", "Plan work"]);
  const planning = git(code, ["rev-parse", "HEAD"]);

  git(code, ["checkout", "-b", "change/merged"]);
  write("src/merged.txt", "merged\n");
  write("docs/project/archive/2026-10-18-merged/change.json", completed("merged", "change/merged"));
  git(code, ["add", "."]);
  git(code, ["commit", "-m", "merged: deliver and archive"]);
  const mergedCandidate = git(code, ["rev-parse", "HEAD"]);
  git(code, ["checkout", "develop"]);
  git(code, ["merge", "--no-ff", "-m", "Merge merged", "change/merged"]);
  write("src/direct.txt", "direct\n");
  write("docs/project/archive/2026-10-18-direct/change.json", completed("direct", "change/direct"));
  git(code, ["add", "."]);
  git(code, ["commit", "-m", "direct: deliver and archive"]);
  const directCandidate = git(code, ["rev-parse", "HEAD"]);

  git(code, ["checkout", "-b", "change/stopped"]);
  write("docs/project/archive/2026-10-18-stopped/change.json", cancelled("stopped", "change/stopped"));
  write("docs/project/archive/2026-10-18-stopped/requirement.md", "Stopped work\n\n");
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0x80, 0x0a, 0x20]);
  write("docs/project/archive/2026-10-18-stopped/assets/flow.png", image);
  git(code, ["add", "."]);
  git(code, ["commit", "-m", "stopped: cancel and keep"]);
  git(code, ["checkout", "develop"]);
  write("docs/project/changes/stopped/change.json", cancelled("stopped", "change/stopped"));
  write("docs/project/changes/away/change.json",
    base("away", "change/away", { status: "active", stage: "execution", tasks: {} }));
  git(code, ["add", "."]);
  git(code, ["commit", "-m", "Mark stopped and register away"]);
  git(code, ["push", "origin", "develop", "change/stopped"]);
  git(code, ["fetch", "origin"]);

  const migrate = (expected, to = documents, ...extra) => run(code, process.execPath,
    [".agents/skills/spec-trail/cli.mjs", "setup", "migrate", "--to", to, ...extra], expected);
  const initial = git(documents, ["rev-parse", "HEAD"]);
  assert.match(migrate(1), /2026-10-18-direct has no verifiable merge/);
  assert.match(migrate(1, documents, "--ref", "change/stopped"), /Merge origin\/develop into the exported branch/);
  write("docs/project/archive/2026-10-18-direct/change.json",
    { ...completed("direct", "change/direct"), deliveryOverride: "releaseMerged" });
  git(code, ["commit", "-qam", "Record historical delivery"]);
  git(code, ["push", "-q", "origin", "develop"]);
  git(code, ["fetch", "-q", "origin"]);
  assert.match(migrate(1), /away is owned by change\/away/);
  assert.equal(git(documents, ["rev-parse", "HEAD"]), initial);

  git(code, ["rm", "-rq", "docs/project/changes/away"]);
  git(code, ["commit", "-m", "Finish away elsewhere"]);
  git(code, ["push", "origin", "develop"]);
  git(code, ["fetch", "origin"]);
  const result = JSON.parse(migrate());
  assert.deepEqual([result.archives, result.codeCommits, result.cancelledMarks, result.live],
    [2, { merge: 1, direct: 1 }, 1, 1]);
  assert.equal(git(documents, ["status", "--porcelain"]), "");
  assert.deepEqual(git(documents, ["ls-tree", "--name-only", "HEAD"]).split("\n"), ["archive", "changes"]);
  const state = (path) => JSON.parse(readFileSync(join(documents, path, "change.json"), "utf8"));
  assert.deepEqual(state("archive/2026-10-18-merged").closure.archive,
    { ...step("done"), path: "archive/2026-10-18-merged", codeCommit: mergedCandidate });
  assert.equal(state("archive/2026-10-18-direct").closure.archive.codeCommit, directCandidate);
  assert.equal(state("archive/2026-10-18-stopped").status, "cancelled");
  assert.equal(readFileSync(join(documents, "archive/2026-10-18-stopped/requirement.md"), "utf8"), "Stopped work\n\n");
  assert.deepEqual(readFileSync(join(documents, "archive/2026-10-18-stopped/assets/flow.png")), image);
  assert(!existsSync(join(documents, "changes/stopped")));
  assert.equal(state("changes/planned").branch, "develop");
  assert.equal(git(documents, ["log", "--reverse", "--format=%an|%s", "--",
    "archive/2026-10-18-direct/change.json"]).split("\n")[0], "Fixture Author|direct: deliver and archive");

  const head = git(documents, ["rev-parse", "HEAD"]);
  assert.match(migrate(1), /already has: direct, merged, planned, stopped/);
  assert.equal(git(documents, ["rev-parse", "HEAD"]), head);

  const empty = join(directory, "empty");
  git(directory, ["init", "-q", "--initial-branch=main", empty]);
  git(empty, ["commit", "-q", "--allow-empty", "-m", "Initialize"]);
  git(code, ["checkout", "-q", "-b", "finished"]);
  git(code, ["rm", "-rq", "docs/project/changes"]);
  git(code, ["commit", "-qm", "Finish every live Change"]);
  const finished = JSON.parse(migrate(0, empty));
  assert.deepEqual([finished.archives, finished.live, finished.cancelledMarks], [2, 0, 0]);

  const planningCode = join(directory, "planning-code");
  git(code, ["branch", "planning-only", planning]);
  git(directory, ["clone", "-q", "--branch", "planning-only", "--", code, planningCode]);
  git(planningCode, ["update-ref", "refs/remotes/origin/develop", planning]);
  const planningDocs = join(directory, "planning-docs");
  git(directory, ["init", "-q", "--initial-branch=main", planningDocs]);
  git(planningDocs, ["commit", "-q", "--allow-empty", "-m", "Initialize"]);
  const original = git(planningDocs, ["rev-parse", "HEAD"]);
  const ignored = join(planningDocs, "changes/planned/change.json");
  mkdirSync(dirname(ignored), { recursive: true });
  writeFileSync(ignored, "Ignored local draft\n");
  writeFileSync(join(planningDocs, ".git/info/exclude"), "/changes/planned/change.json\n");
  assert.equal(git(planningDocs, ["status", "--porcelain"]), "");
  assert.match(migrate(1, planningDocs, "--repo", planningCode), /clean document checkout.*ignored files/);
  assert.equal(readFileSync(ignored, "utf8"), "Ignored local draft\n");
  assert.equal(git(planningDocs, ["rev-parse", "HEAD"]), original);
  rmSync(ignored);
  const checkoutHook = join(planningDocs, ".git/hooks/post-checkout");
  writeFileSync(checkoutHook, "#!/bin/sh\nprintf 'Local checkout note' > local-note.md\n", { mode: 0o755 });

  const imported = JSON.parse(migrate(0, planningDocs, "--repo", planningCode));
  assert.deepEqual([imported.archives, imported.live], [0, 1]);
  assert.equal(git(planningDocs, ["rev-list", "--first-parent", "--count", original + "..HEAD"]), "1");
  assert.equal(JSON.parse(readFileSync(ignored, "utf8")).id, "planned");
  assert(!existsSync(join(planningDocs, "local-note.md")));
  assert.equal(git(planningDocs, ["for-each-ref", "refs/spec-trail/migration"]), "");
});
