import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { checkPullRequest } from "../scripts/setup/check-pr.mjs";

const skill = fileURLToPath(new URL("..", import.meta.url));
const project = fileURLToPath(new URL("../../../..", import.meta.url));
const envOverrides = { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const mount = "docs/project/specs/.changes";

test("an external PR cannot choose a legacy branch to bypass trusted archive validation", async () => {
  const head = "a".repeat(40), base = "b".repeat(40), legacy = "c".repeat(40);
  const legacyWorkflow = { schemaVersion: 3, integrationBranch: "old-develop", releaseBranch: "old-main" };
  const configurations = new Map([[head, legacyWorkflow], [legacy, legacyWorkflow], [base, {
    schemaVersion: 3, integrationBranch: "develop", releaseBranch: "main",
    changeStorage: { repository: "https://github.com/example/my-docs", branch: "main" },
  }]]);
  const git = ([command, ...args]) => {
    if (command === "rev-parse") return args[0] === "HEAD" ? head : legacy;
    if (command === "ls-tree") return "100644 blob " + head + "\tdocs/project/workflow.json";
    if (command === "show") return JSON.stringify(configurations.get(args[0].split(":")[0]));
    throw Error("Unexpected Git command: " + command);
  };
  const event = { repository: { id: 123 }, pull_request: {
    head: { sha: head, ref: "change/attack", repo: { id: 123 } },
    base: { sha: base, ref: "develop", repo: { id: 123 } },
  } };
  await assert.rejects(checkPullRequest(git, event), /changed the trusted document source/);
});

test("each checked-out code worktree owns documents; code push checks the source worktree", (t) => {
  documentWorkflow(t, "https://github.com/example");
});

test("registered sample platform uses the same document, hook, PR and release commands", (t) => {
  documentWorkflow(t, "https://sample.test/team/workspace", true);
});

function documentWorkflow(t, namespace, sample = false) {
  const directory = mkdtempSync(join(tmpdir(), "spec-trail-documents-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = join(directory, "gitconfig");
  writeFileSync(config, "");
  const env = { ...process.env, ...envOverrides, GIT_CONFIG_GLOBAL: config };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
  const run = (cwd, cmd, args, expected = 0) => {
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, expected, cmd + " " + args.join(" ") + "\n" + result.stderr + result.stdout);
    return result.stdout.trim() + (expected === 0 ? "" : result.stderr.trim());
  };
  const git = (cwd, args, expected) => run(cwd, "git", args, expected);
  const write = (root, path, content) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  };
  const cliPath = join(directory, "bin");
  const response = join(directory, "pulls.json");
  const gh = join(cliPath, "gh");
  write(directory, "bin/gh", "#!/usr/bin/env node\n" +
    'const fs = require("node:fs");\n' +
    'if (process.env.FIXTURE_IDENTITY_UNAVAILABLE) process.exit(1);\n' +
    'console.log(process.argv.at(-1).includes("/pulls?") ? fs.readFileSync(process.env.FIXTURE_PULLS,"utf8") : JSON.stringify({id:123,full_name:"example/my-code"}));\n');
  chmodSync(gh, 0o755);
  env.PATH = cliPath + ":" + process.env.PATH;
  env.FIXTURE_PULLS = response;
  if (sample) writeFileSync(gh, "#!/bin/sh\nexit 99\n");
  const repo = join(directory, "code");
  const docOrigin = join(directory, "doc.git");
  const codeOrigin = join(directory, "code.git");
  const author = join(directory, "author");
  const remote = sample ? "https://sample.test/my-docs" : namespace + "/my-docs";
  const codeRemote = namespace + "/my-code";
  git(directory, ["config", "--file", config, "user.name", "SpecTrail Fixture"]);
  git(directory, ["config", "--file", config, "user.email", "fixture@example.invalid"]);
  git(directory, ["config", "--file", config, "url." + docOrigin + ".insteadOf", remote]);
  git(directory, ["config", "--file", config, "url." + codeOrigin + ".insteadOf", codeRemote]);
  git(directory, ["init", "--bare", "--initial-branch=main", docOrigin]);
  git(directory, ["init", "--bare", "--initial-branch=develop", codeOrigin]);
  git(directory, ["clone", docOrigin, author]);
  git(author, ["commit", "--allow-empty", "-m", "Initialize"]);
  git(author, ["push", "origin", "main"]);
  git(directory, ["init", "--initial-branch=develop", repo]);
  const installed = join(repo, ".agents/skills/spec-trail");
  cpSync(skill, installed, { recursive: true });
  if (sample) {
    cpSync(join(skill, "tests/fixtures/sample-platform.mjs"), join(installed, "scripts/platforms/sample.mjs"));
    const registry = "scripts/core/git-platforms.mjs";
    write(installed, registry, readFileSync(join(installed, registry), "utf8")
      .replace("const platforms = [github];", 'import * as sample from "../platforms/sample.mjs";\nconst platforms = [github, sample];'));
  }
  cpSync(join(project, ".githooks"), join(repo, ".githooks"), { recursive: true });
  write(repo, ".gitignore", "/" + mount + "/\n/prototype/dist/\n");
  write(repo, "docs/project/workflow.json", {
    schemaVersion: 3, integrationBranch: "develop", releaseBranch: "main",
    openfolioUrl: "https://folio.example.test/install",
    changeStorage: { repository: remote, branch: "main" },
    prototype: { status: "enabled", packagePath: "prototype", hosting: { provider: "custom" } },
  });
  write(repo, "prototype/prototype.json", { schemaVersion: 1, entries: ["hosted", "local"].map(id => ({
    id, title: id, sourcePath: `prototype/${id}.js`, kind: "page", devices: ["pc-web"],
  })) });
  write(repo, "prototype/local.js", "// Git fixture");
  write(repo, "prototype/hosted.js", "// Hosted fixture");
  write(repo, "prototype/preview/local/index.html", "<!doctype html><p>Fixed Git prototype</p>");
  git(repo, ["remote", "add", "origin", codeRemote]);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "Configure document storage"]);
  git(repo, ["config", "core.hooksPath", ".githooks"]);
  if (!sample) {
    const commit = ["commit", "--allow-empty", "-m", "Fixture commit"];
    const rejection = /请切换到对应 Change 的 worktree.*必须先得到用户对本次提交的明确确认/;
    assert.match(git(repo, commit, 1), rejection);
    assert.match(git(repo, [...commit, "-m", "Force-Commit: yes\n\nMessage body"], 1), rejection);
    git(repo, ["switch", "-c", "main"]);
    assert.match(git(repo, commit, 1), rejection);
    git(repo, [...commit, "--trailer", "Force-Commit: yes"]);
    git(repo, ["switch", "develop"]);
  }
  const cli = (cwd, args, expected) => run(cwd, process.execPath,
    [".agents/skills/spec-trail/cli.mjs", ...args], expected);
  if (sample) {
    git(repo, ["remote", "set-url", "origin", codeRemote.replace("sample.test", "other.sample.test")]);
    assert.match(cli(repo, ["setup", "init"], 1), /same registered Git platform instance/);
    git(repo, ["remote", "set-url", "origin", codeRemote]);
  }
  cli(repo, ["setup", "init"]);
  const documents = join(repo, mount);
  git(documents, ["config", "remote.origin.pushurl", codeRemote]);
  assert.match(cli(repo, ["documents", "push"], 1), /push URL does not match/);
  git(documents, ["config", "--unset", "remote.origin.pushurl"]);
  if (!sample) {
    git(documents, ["config", "remote.origin.pushurl", "git@github.com:Example/My-Docs.git"]);
    assert.equal(JSON.parse(cli(repo, ["documents", "status"])).published, true);
    git(documents, ["config", "--unset", "remote.origin.pushurl"]);
  }
  git(repo, ["push", "-u", "origin", "develop"]);
  cli(repo, ["change", "create", "--change", "hello", "--title", "Hello", "--size", "medium"]);
  cli(repo, ["task", "add", "--change", "hello", "--title", "Verify"]);
  const requirement = "changes/hello/requirement.md";
  write(join(repo, mount), requirement, "Published\n");
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Plan"]);
  const published = JSON.parse(cli(repo, ["documents", "push"]));
  assert.equal(published.published, true);
  assert.equal(published.links.length, 1);
  const [material] = published.links;
  assert.deepEqual([material.change, material.document], ["hello", "requirement.md"]);
  const link = new URL(material.url);
  assert.equal(link.pathname, "/install/");
  assert.equal(link.searchParams.get("provider"), sample ? "sample" : "github");
  assert.equal(link.searchParams.get("repositoryId"), sample ? "sample-repository" : "123");
  assert.equal(link.searchParams.get("integrationBranch"), "develop");
  assert.equal(link.searchParams.get("document"), "requirement.md");
  assert.equal(link.searchParams.get("c"), "hello");
  assert.equal(link.searchParams.get("documentRevision"), published.head);
  assert.equal(link.username || link.password, "");
  assert.equal(JSON.parse(cli(repo, ["documents", "push"])).links, undefined);
  assert.equal(JSON.parse(cli(repo, [
    "documents", "push", "--change", "hello", "--document", "requirement.md",
  ])).links[0].url, material.url);
  link.searchParams.delete("documentRevision");
  assert.equal(JSON.parse(cli(repo, [
    "share", "link", "--change", "hello", "--document", "requirement.md",
  ])).url, link.href);
  assert.equal(JSON.parse(cli(repo, [
    "documents", "push", "--change", "hello", "--document", "missing.md",
  ])).links, undefined);
  assert.deepEqual(JSON.parse(cli(repo, ["change", "show", "--change", "hello"])).state.tasks,
    { T1: { title: "Verify", status: "todo" } });
  assert.equal(JSON.parse(cli(repo, ["setup", "check"])).readiness, "ready");
  write(join(repo, mount), "changes/hello/technical.md", "# Technical");
  write(join(repo, mount), "changes/hello/plan.md", "# Plan");
  write(join(repo, mount), "changes/hello/book.md/chapter.md", "# Chapter");
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Details"]);
  assert.deepEqual(
    JSON.parse(cli(repo, ["documents", "push"])).links.map(link => link.document).sort(),
    ["book.md/chapter.md", "plan.md", "technical.md"],
  );
  assert.equal(JSON.parse(cli(repo, [
    "documents", "push", "--change", "hello", "--document", "book.md",
  ])).links, undefined);
  write(join(repo, mount), "changes/hello/research.md", "# Notes");
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Research"]);
  env.FIXTURE_IDENTITY_UNAVAILABLE = "1";
  const noLink = JSON.parse(cli(repo, ["documents", "push"]));
  delete env.FIXTURE_IDENTITY_UNAVAILABLE;
  assert.equal(noLink.published, true);
  assert.equal(noLink.links, undefined);
  assert.equal(git(docOrigin, ["rev-parse", "main"]), noLink.head);
  write(join(repo, mount), "changes/orphan/requirement.md", "# Orphan");
  cli(repo, ["documents", "commit", "--change", "orphan", "--message", "Orphan"]);
  assert.equal(JSON.parse(cli(repo, ["documents", "push"])).links, undefined);
  rmSync(join(repo, mount, "changes/hello/research.md"));
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Remove notes"]);
  const removed = JSON.parse(cli(repo, ["documents", "push"]));
  assert.equal(removed.links.length, 1);
  assert.equal(removed.links[0].document, undefined);
  assert.equal(new URL(removed.links[0].url).searchParams.get("ct"), "overview");

  const work = join(directory, "work");
  const handoff = ["workspace", "handoff", "--change", "hello", "--path", work];
  cli(repo, ["stage", "wait", "--change", "hello", "--kind", "pause", "--summary", "Wait for feedback"]);
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Pause discussion"]);
  cli(repo, ["documents", "push"]);
  assert.match(cli(repo, [...handoff, "--dry-run"], 1), /Resolve the pause before handoff/);
  cli(repo, ["stage", "resume", "--change", "hello"]);
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Resume discussion"]);
  cli(repo, ["documents", "push"]);
  cli(repo, handoff);
  const docWork = join(work, mount);
  assert(existsSync(join(docWork, ".git")));
  assert.equal(readFileSync(join(docWork, requirement), "utf8"), "Published\n");
  const early = JSON.parse(cli(work, ["change", "show", "--change", "hello"])).state;
  assert.equal(early.branch, "change/hello");
  assert.equal(early.stage, "requirement");
  assert.deepEqual(early.confirmations, {});
  assert.match(cli(work, ["stage", "execute", "--change", "hello"], 1), /Missing requirement confirmation/);
  cli(work, ["stage", "confirm", "--change", "hello", "--phase", "requirement",
    "--summary", "Review fixture requirement", "--source", "Fixture confirmation"]);
  write(docWork, requirement, "Local draft\n");
  assert.equal(readFileSync(join(repo, mount, requirement), "utf8"), "Published\n");
  cli(work, ["documents", "commit", "--change", "hello", "--message", "Worktree checkpoint"]);
  git(work, ["commit", "--allow-empty", "-m", "Code checkpoint"]);
  assert.match(git(repo, ["push", "origin", "change/hello"], 1), /Publish the document commits/);
  cli(work, ["documents", "push"]);
  git(repo, ["push", "origin", "change/hello"]);
  git(repo, ["add", "-A"]);
  assert.equal(git(repo, ["diff", "--cached", "--name-only"]), "");

  cli(repo, ["change", "create", "--change", "delivery", "--title", "Delivery", "--size", "small"]);
  cli(repo, ["task", "add", "--change", "delivery", "--title", "Implement"]);
  write(join(repo, mount), "changes/delivery/requirement.md", "Deliver a code file.\n");
  const publish = (cwd, message) => {
    cli(cwd, ["documents", "commit", "--change", "delivery", "--message", message]);
    cli(cwd, ["documents", "push"]);
  };
  publish(repo, "Delivery plan");
  const delivery = join(directory, "delivery");
  git(repo, ["worktree", "add", "-b", "change/delivery", delivery]);
  git(delivery, ["push", "origin", "change/delivery"]);
  const deliveryRequirement = "changes/delivery/requirement.md";
  const deliveryDocs = join(delivery, mount);
  const plan = git(deliveryDocs, ["rev-parse", "HEAD"]);
  write(deliveryDocs, deliveryRequirement, "Unreviewed local history\n");
  git(deliveryDocs, ["commit", "-m", "Local draft", "--", deliveryRequirement]);
  git(deliveryDocs, ["revert", "--no-edit", "HEAD"]);
  const registration = "changes/delivery/change.json";
  const state = JSON.parse(readFileSync(join(deliveryDocs, registration), "utf8"));
  write(deliveryDocs, registration, { ...state, branch: "change/delivery" });
  git(deliveryDocs, ["commit", "-m", "Attempted registration", "--", registration]);
  assert.match(cli(repo, ["workspace", "handoff", "--change", "delivery", "--path", delivery], 1), /other unpublished commits/);
  assert.equal(git(docOrigin, ["rev-parse", "main"]), plan);
  git(deliveryDocs, ["reset", "--hard", plan]);
  write(deliveryDocs, deliveryRequirement, "Unreviewed local draft\n");
  cli(repo, ["workspace", "handoff", "--change", "delivery", "--path", delivery]);
  assert.equal(readFileSync(join(delivery, mount, deliveryRequirement), "utf8"), "Unreviewed local draft\n");
  assert.equal(git(docOrigin, ["show", "main:" + deliveryRequirement]), "Deliver a code file.");
  write(join(delivery, mount), deliveryRequirement, "Deliver a code file.\n");
  assert.equal(JSON.parse(cli(delivery, ["change", "show", "--change", "delivery"])).state.branch, "change/delivery");
  git(codeOrigin, ["update-ref", "-d", "refs/heads/change/delivery"]);
  assert.match(cli(repo, ["workspace", "prepare", "--change", "delivery", "--path", delivery], 1), /not writable/);
  git(delivery, ["push", "origin", "change/delivery"]);
  cli(delivery, ["stage", "execute", "--change", "delivery"]);
  cli(delivery, ["task", "start", "--change", "delivery", "--task", "T1"]);
  publish(delivery, "Start work");
  const entriesFile = join(directory, "entries.json");
  const requestFile = join(directory, "request.json");
  const resultFile = join(directory, "result.json");
  write(delivery, "prototype/dist/hosted/index.html", "<!doctype html><p>Fixed hosted prototype</p>");
  writeFileSync(entriesFile, JSON.stringify([{ id: "hosted", entryPath: "hosted/index.html" }]));
  cli(delivery, ["prototype", "prepare", "--directory", "prototype/dist", "--entries", entriesFile,
    "--repository", codeRemote, "--out", requestFile]);
  const request = JSON.parse(readFileSync(requestFile, "utf8"));
  const hostedUrl = "https://assets.example.test/version/hosted/index.html";
  writeFileSync(resultFile, JSON.stringify({
    schemaVersion: 1, status: "published", requestId: request.requestId,
    sourceCommit: request.sourceCommit, digest: request.digest, version: "version",
    entries: [{ id: "hosted", url: hostedUrl }],
  }));
  cli(delivery, ["prototype", "register", "--request", requestFile, "--result", resultFile, "--change", "delivery"]);
  const gitRegistration = ["prototype", "register", "--git-entry", "local", "--change", "delivery"];
  cli(delivery, gitRegistration);
  cli(delivery, gitRegistration);
  const liveState = () => JSON.parse(readFileSync(join(deliveryDocs, registration), "utf8"));
  assert.deepEqual(liveState().previews.map(p => [p.id, p.artifact.url ?? p.artifact.path]),
    [["hosted", hostedUrl], ["local", "changes/delivery/previews/local"]]);
  const snapshotFile = join(deliveryDocs, "changes/delivery/previews/local/index.html");
  const snapshotBytes = readFileSync(snapshotFile);
  writeFileSync(snapshotFile, Buffer.concat([snapshotBytes, Buffer.from([0xff])]));
  const previewFile = join(directory, "previews.json");
  writeFileSync(previewFile, JSON.stringify(liveState().previews));
  assert.match(cli(delivery, ["prototype", "previews", "--change", "delivery",
    "--file", previewFile], 1), /not valid UTF-8: local/);
  writeFileSync(snapshotFile, snapshotBytes);
  publish(delivery, "Record fixed prototype bindings");
  rmSync(join(delivery, "prototype/dist"), { recursive: true });
  write(delivery, "implementation.txt", "Delivered\n");
  git(delivery, ["add", "implementation.txt", "prototype/prototype.json"]);
  git(delivery, ["commit", "-m", "Implement delivery"]);
  assert.match(cli(delivery, ["task", "complete", "--change", "delivery", "--task", "T1",
    "--verification", "Fixture"], 1), /push verified code/);
  git(delivery, ["push", "origin", "change/delivery"]);
  const head = git(delivery, ["rev-parse", "HEAD"]);
  const base = git(repo, ["rev-parse", "HEAD"]);
  cli(delivery, ["task", "complete", "--change", "delivery", "--task", "T1", "--verification", "Fixture"]);

  const pull = { number: 1, state: "open", body: null, merged_at: null, merge_commit_sha: null, draft: false,
    auto_merge: null, head: { ref: "change/delivery", sha: head, repo: { id: 123 } },
    base: { ref: "develop", sha: base, repo: { id: 123 } } };
  const sampleRef = (ref) => ({ repository: "sample-repository", branch: ref.ref, revision: ref.sha });
  const sampleRequest = (pr) => ({ source: sampleRef(pr.head), target: sampleRef(pr.base), number: pr.number,
    status: pr.merged_at ? "merged" : pr.state, merge: pr.merge_commit_sha, draft: pr.draft, autoMerge: false });
  const eventPayload = (pr) => sample
    ? { repository: "sample-repository", request: sampleRequest(pr) }
    : { repository: { id: 123 }, pull_request: pr };
  const writePulls = () => writeFileSync(response, JSON.stringify([sample ? sampleRequest(pull) : pull]));
  writePulls();
  const close = () => {
    cli(delivery, ["close", "verify", "--change", "delivery", "--result", "passed", "--summary", "Verified"]);
    cli(delivery, ["close", "accept", "--change", "delivery", "--mode", "agent", "--summary", "Accepted", "--source", "Fixture"]);
    cli(delivery, ["close", "specs", "--change", "delivery", "--result", "not_needed", "--summary", "No change"]);
    const archive = ["close", "archive", "--change", "delivery", "--date", "2026-11-30", "--summary", "Archived"];
    git(delivery, ["commit", "--allow-empty", "-m", "Unpushed"]);
    assert.match(cli(delivery, archive, 1), /Push the verified code HEAD/);
    git(delivery, ["reset", "-q", "--hard", head]);
    cli(delivery, archive);
    const snapshot = "archive/2026-11-30-delivery/previews/local";
    const archived = JSON.parse(readFileSync(join(deliveryDocs, "archive/2026-11-30-delivery/change.json"), "utf8"));
    assert.equal(archived.previews.find(p => p.id === "local").artifact.path, snapshot);
    assert.match(readFileSync(join(deliveryDocs, snapshot, "index.html"), "utf8"), /Fixed Git prototype/);
    publish(delivery, "Archive delivery");
  };
  close();
  assert.equal(JSON.parse(cli(delivery, ["integration", "preflight", "--change", "delivery"])).source.commit, head);
  const event = join(directory, "event.json");
  writeFileSync(event, JSON.stringify(eventPayload(pull)));
  const documentRevision = git(join(delivery, mount), ["rev-parse", "HEAD"]);
  const checkArgs = ["setup", "check-pr", "--event", event, "--integration-branch", "develop",
    "--documents-repo", join(delivery, mount), "--documents-revision", documentRevision];
  assert.equal(JSON.parse(cli(delivery, checkArgs)).kind, "change");
  if (sample) {
    const wrong = eventPayload(pull);
    wrong.request.source.repository = "another-repository";
    writeFileSync(event, JSON.stringify(wrong));
    assert.match(cli(delivery, checkArgs, 1), /requires a same-repository PR/);
    writeFileSync(event, JSON.stringify(eventPayload(pull)));
    writeFileSync(response, "{}");
    assert.match(cli(delivery, ["integration", "preflight", "--change", "delivery"], 1), /collection is incomplete/);
    writePulls();
  }
  assert.match(cli(delivery, ["setup", "check-pr", "--event", event, "--documents-repo", join(delivery, mount),
    "--documents-revision", documentRevision], 1), /trusted configuration/);
  const restore = ["stage", "rework", "--change", "delivery", "--stage", "execution", "--reason", "Document correction",
    "--approach", "Repeat verification"];
  assert.match(cli(delivery, restore, 1), /convert the open code PR to Draft/);
  pull.draft = true;
  writePulls();
  cli(delivery, restore);
  assert.equal(liveState().previews.find(p => p.id === "local").artifact.path, "changes/delivery/previews/local");
  publish(delivery, "Restore for document correction");
  close();
  git(repo, ["fetch", "origin", "change/delivery"]);
  git(repo, ["merge", "--no-ff", "-m", "Merge delivery\n\nForce-Commit: yes", "origin/change/delivery"]);
  git(repo, ["push", "origin", "develop"]);
  pull.state = "closed";
  pull.merged_at = "2026-11-30T18:00:00Z";
  pull.merge_commit_sha = git(repo, ["rev-parse", "HEAD"]);
  writePulls();
  assert.equal(JSON.parse(cli(repo, ["integration", "verify", "--change", "delivery"])).integration.commit,
    pull.merge_commit_sha);
  const cleanupArgs = ["integration", "cleanup", "--change", "delivery", "--verified-commit", pull.merge_commit_sha,
    "--idle-worktree", delivery];
  const draft = "archive/2026-11-30-delivery/draft.md";
  write(join(delivery, mount), draft, "Local draft\n");
  assert.match(cli(repo, cleanupArgs, 2), /unsaved files/);
  rmSync(join(delivery, mount, draft));
  cli(repo, cleanupArgs);
  assert(!existsSync(delivery));

  cli(repo, ["documents", "sync"]);
  const checkout = join(repo, mount);
  const delivered = JSON.parse(readFileSync(join(checkout, "archive/2026-11-30-delivery/change.json"), "utf8"));
  const historicalPath = "archive/2026-11-30-historical";
  write(checkout, historicalPath + "/change.json", {
    ...delivered, id: "historical", branch: "change/historical", deliveryOverride: "releaseMerged",
    previews: [{ id: "page", title: "Historical", kind: "page", devices: ["pc-web"],
      artifact: { type: "git", path: "docs/project/" + historicalPath + "/previews/page", sourceCommit: base } }],
    closure: { ...delivered.closure, archive: { ...delivered.closure.archive, path: historicalPath, codeCommit: base } },
  });
  cli(repo, ["documents", "commit", "--change", "historical", "--message", "Import already released history"]);
  cli(repo, ["documents", "push"]);
  const revision = git(checkout, ["rev-parse", "HEAD"]);
  const release = (target) => {
    writeFileSync(event, JSON.stringify(eventPayload({
      head: { ref: "develop", sha: pull.merge_commit_sha, repo: { id: 123 } },
      base: { ref: "main", sha: target, repo: { id: 123 } },
    })));
    return JSON.parse(cli(repo, ["setup", "check-pr", "--event", event, "--integration-branch", "develop",
      "--documents-repo", checkout, "--documents-revision", revision])).changes;
  };
  assert.deepEqual(release(base), ["delivery"]);
  assert.deepEqual(release(head), ["delivery"]);
  assert.deepEqual(release(pull.merge_commit_sha), []);
}
