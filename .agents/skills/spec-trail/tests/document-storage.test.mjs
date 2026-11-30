import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const skill = fileURLToPath(new URL("..", import.meta.url));
const project = fileURLToPath(new URL("../../../..", import.meta.url));
const envOverrides = { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const mount = "docs/project/specs/.changes";

test("each checked-out code worktree owns documents; code push checks the source worktree", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "spec-trail-documents-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = join(directory, "gitconfig");
  writeFileSync(config, "");
  const env = { ...process.env, ...envOverrides, GIT_CONFIG_GLOBAL: config };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
  const run = (cwd, cmd, args, expected = 0) => {
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, expected, cmd + " " + args.join(" ") + "\n" + result.stderr + result.stdout);
    return result.stdout.trim() + result.stderr.trim();
  };
  const git = (cwd, args, expected) => run(cwd, "git", args, expected);
  const write = (root, path, content) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  };
  const repo = join(directory, "code");
  const docOrigin = join(directory, "doc.git");
  const codeOrigin = join(directory, "code.git");
  const author = join(directory, "author");
  const remote = "https://github.com/example/my-docs";
  git(directory, ["config", "--file", config, "user.name", "SpecTrail Fixture"]);
  git(directory, ["config", "--file", config, "user.email", "fixture@example.invalid"]);
  git(directory, ["config", "--file", config, "url." + docOrigin + ".insteadOf", remote]);
  git(directory, ["init", "--bare", "--initial-branch=main", docOrigin]);
  git(directory, ["init", "--bare", "--initial-branch=develop", codeOrigin]);
  git(directory, ["clone", docOrigin, author]);
  git(author, ["commit", "--allow-empty", "-m", "Initialize"]);
  git(author, ["push", "origin", "main"]);
  git(directory, ["init", "--initial-branch=develop", repo]);
  cpSync(skill, join(repo, ".agents/skills/spec-trail"), { recursive: true });
  cpSync(join(project, ".githooks"), join(repo, ".githooks"), { recursive: true });
  write(repo, ".gitignore", "/" + mount + "/\n");
  write(repo, "docs/project/workflow.json", {
    schemaVersion: 3, integrationBranch: "develop", releaseBranch: "main",
    changeStorage: { repository: remote, branch: "main" },
  });
  git(repo, ["remote", "add", "origin", codeOrigin]);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "Configure document storage"]);
  git(repo, ["config", "core.hooksPath", ".githooks"]);
  const cli = (cwd, args, expected) => run(cwd, process.execPath,
    [".agents/skills/spec-trail/cli.mjs", ...args], expected);
  cli(repo, ["setup", "init"]);
  git(repo, ["push", "-u", "origin", "develop"]);
  cli(repo, ["change", "create", "--change", "hello", "--title", "Hello", "--size", "small"]);
  cli(repo, ["task", "add", "--change", "hello", "--title", "Verify"]);
  const requirement = "changes/hello/requirement.md";
  write(join(repo, mount), requirement, "Published\n");
  cli(repo, ["documents", "commit", "--change", "hello", "--message", "Plan"]);
  cli(repo, ["documents", "push"]);
  assert.deepEqual(JSON.parse(cli(repo, ["change", "show", "--change", "hello"])).state.tasks,
    { T1: { title: "Verify", status: "todo" } });
  assert.equal(JSON.parse(cli(repo, ["setup", "check"])).readiness, "ready");

  const work = join(directory, "work");
  git(repo, ["worktree", "add", "-b", "change/hello", work]);
  const docWork = join(work, mount);
  assert(existsSync(join(docWork, ".git")));
  assert.equal(readFileSync(join(docWork, requirement), "utf8"), "Published\n");
  write(docWork, requirement, "Local draft\n");
  assert.equal(readFileSync(join(repo, mount, requirement), "utf8"), "Published\n");
  git(repo, ["push", "origin", "change/hello"]);
  cli(work, ["documents", "commit", "--change", "hello", "--message", "Worktree checkpoint"]);
  git(work, ["commit", "--allow-empty", "-m", "Code checkpoint"]);
  assert.match(git(repo, ["push", "origin", "change/hello"], 1), /Publish the document commits/);
  cli(work, ["documents", "push"]);
  git(repo, ["push", "origin", "change/hello"]);
  git(repo, ["add", "-A"]);
  assert.equal(git(repo, ["diff", "--cached", "--name-only"]), "");
});
