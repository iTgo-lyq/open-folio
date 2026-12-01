// One-time export of same-repository Change records, with their Git history,
// into an independent document checkout. Commits locally and never pushes.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gitCheckout, recordsAt, revision, workflowAt } from "../core/repository.mjs";
import { documentGit, validateDocumentIndex, verifyDocumentTree } from "../core/document-storage.mjs";
import { withStateLock } from "../core/lock.mjs";
import { routeCatalog } from "../core/routing.mjs";

const assert = (value, message) => { if (!value) throw Error(message); };
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const imported = "refs/spec-trail/migration";
const prefix = "docs/project/";

// Raw bytes with repository-local variables cleared, so a hook's GIT_DIR cannot redirect the target.
function stream(cwd, args, input) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).split("\n"))
    delete env[name];
  return execFileSync("git", ["-C", cwd, ...args], {
    input, env, maxBuffer: 1 << 30, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

/** Strip docs/project/ from a fast-export stream and retarget its refs; data blocks pass through. */
export function rewriteExport(source, ref = imported) {
  const out = [];
  for (let i = 0; i < source.length;) {
    const end = source.indexOf(10, i);
    const line = source.subarray(i, end).toString("utf8");
    i = end + 1;
    const data = /^data (\d+)$/.exec(line);
    if (data) {
      out.push(Buffer.from(line + "\n"), source.subarray(i, i + Number(data[1])));
      i += Number(data[1]);
      continue;
    }
    let next = line;
    if (/^(?:commit|reset) /.test(line)) next = line.split(" ")[0] + " " + ref;
    else if (/^(?:M \d+ \S+ |D |[RC] )/.test(line)) {
      const path = /^(M \d+ \S+ |D )("?)docs\/project\/((?:changes|archive)\/.+)$/.exec(line);
      assert(path, "Unexpected path in the exported history: " + line);
      next = path[1] + path[2] + path[3];
    }
    out.push(Buffer.from(next + "\n"));
  }
  return Buffer.concat(out);
}

/** The newest first-parent commit on the integration branch that added each archive. */
function archiveIntroductions(repo, tip) {
  const found = new Map();
  let commit;
  for (const line of repo.git(["log", "--first-parent", "--diff-merges=first-parent", "--no-renames", "--diff-filter=A", "--name-only",
    "--format=>%H %P", tip, "--", prefix + "archive/"]).split("\n")) {
    if (line.startsWith(">")) commit = line.slice(1).split(" ");
    const directory = /^docs\/project\/(archive\/[^/]+)\/change\.json$/.exec(line)?.[1];
    if (directory && !found.has(directory)) found.set(directory, commit);
  }
  return found;
}

function plan(repo, rows, config, owner, source) {
  const integration = revision(repo, "refs/remotes/origin/" + config.integrationBranch);
  assert(integration, "Fetch origin/" + config.integrationBranch + " before migrating");
  try { repo.git(["merge-base", "--is-ancestor", integration, source]); }
  catch { throw Error("Merge origin/" + config.integrationBranch + " into the exported branch first"); }
  const introductions = archiveIntroductions(repo, integration);
  assert(rows.every((row) => !row.error && row.state), "Resolve invalid Change records before migrating");
  const writes = [], removals = [], summary = { merge: 0, direct: 0, cancelledMarks: 0, live: 0 };
  for (const row of rows) {
    const directory = row.directory.slice(prefix.length);
    const state = row.state;
    if (!row.archived && state.status === "cancelled" && state.branch !== config.integrationBranch) {
      const ref = "refs/remotes/origin/" + state.branch;
      const marked = recordsAt(repo, ref, row.id).filter((entry) => entry.archived && entry.state?.status === "cancelled");
      assert(marked.length === 1, "Cancelled Change " + row.id + " needs its archive on origin/" + state.branch);
      for (const file of repo.git(["ls-tree", "-r", "-z", "--name-only", ref, "--", marked[0].directory]).split("\0").filter(Boolean))
        writes.push([file.slice(prefix.length), stream(repo.root, ["cat-file", "blob", ref + ":" + file])]);
      removals.push(directory);
      summary.cancelledMarks++;
    } else if (!row.archived) {
      assert(state.status !== "active" || [config.integrationBranch, owner].includes(state.branch),
        "Change " + row.id + " is owned by " + state.branch + "; migrate from that branch or finish it first");
      summary.live++;
    } else if (state.status === "completed") {
      const commit = introductions.get(directory);
      assert(commit, "Archive " + directory + " is not on origin/" + config.integrationBranch);
      const merged = commit.length === 3 && !state.parent;
      // Without a two-parent merge there is no PR to verify; only a historical override stands in.
      assert(merged || state.deliveryOverride === "releaseMerged",
        "Archive " + directory + " has no verifiable merge; record deliveryOverride or migrate it manually");
      const codeCommit = merged ? commit[2] : commit[0];
      summary[merged ? "merge" : "direct"]++;
      state.closure.archive = { ...state.closure.archive, path: directory, codeCommit };
      writes.push([directory + "/change.json", json(state)]);
    }
  }
  return { writes, removals, summary, archives: rows.filter((row) => row.archived).length };
}

export function runMigrate(values) {
  const repo = gitCheckout(values.repo);
  const owner = values.ref ? values.ref.replace(/^origin\//, "") : repo.branch;
  assert(owner, "Check out a branch or pass --ref <branch>");
  const source = repo.git(["rev-parse", "--verify", (values.ref ?? "HEAD") + "^{commit}"]);
  const config = workflowAt(repo, source);
  assert(config && !config.changeStorage, "Migrate from a same-repository workflow");
  const target = realpathSync(resolve(values.to));
  const git = documentGit(target);
  assert(git(["rev-parse", "--show-toplevel"]) === target, "--to must be the root of a document checkout");
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return withStateLock(common, target, () => migrateTo(repo, target, git, config, owner, source));
}

function migrateTo(repo, target, git, config, owner, source) {
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const status = ["status", "--porcelain", "--untracked-files=all", "--ignored=matching"];
  assert(!git(status), "Use a clean document checkout without untracked or ignored files: " + target);
  const original = git(["rev-parse", "HEAD"]);
  const documents = { git, root: target };
  verifyDocumentTree(documents, "HEAD");
  const rows = recordsAt(repo, source);
  const migration = plan(repo, rows, config, owner, source);
  const existing = new Set(recordsAt({ git, external: true }, "HEAD").map((row) => row.id));
  const conflicts = rows.filter((row) => existing.has(row.id)).map((row) => row.id);
  assert(!conflicts.length, "The document repository already has: " + [...new Set(conflicts)].join(", "));
  const temporary = mkdtempSync(join(tmpdir(), "spec-trail-migration-"));
  const importRef = imported + "/" + randomUUID();
  const isolated = (args, cwd) => git(["-c", "core.hooksPath=/dev/null", ...args], cwd);
  const safePath = (path) => {
    let location = temporary;
    for (const part of path.split("/")) {
      location = join(location, part);
      assert(!lstatSync(location, { throwIfNoEntry: false })?.isSymbolicLink(), "Migration would follow a symbolic link: " + path);
    }
    return location;
  };
  try {
    const history = stream(repo.root, ["fast-export", "--signed-tags=strip", "--tag-of-filtered-object=drop",
      "--reencode=yes", source, "--", "--", prefix + "changes", prefix + "archive"]);
    stream(target, ["fast-import", "--quiet"], rewriteExport(history, importRef));
    isolated(["worktree", "add", "--detach", "--", temporary, original]);
    const edit = (args) => isolated(args, temporary);
    edit(["merge", "--allow-unrelated-histories", "--no-edit", "-m", "Import Change history from " + source, importRef]);
    for (const directory of migration.removals) rmSync(safePath(directory), { recursive: true, force: true });
    for (const [file, content] of migration.writes) {
      const path = safePath(file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    edit(["add", "-A"]);
    if (validateDocumentIndex({ git: edit }))
      edit(["commit", "-q", "-m", "Convert migrated Change records for independent storage"]);
    verifyDocumentTree({ git: edit }, "HEAD");
    const entries = recordsAt({ git: edit, external: true }, "HEAD");
    const invalid = routeCatalog(entries, config.integrationBranch, config.releaseBranch, true)
      .filter((route) => route.errors.length).map((route) => route.id + ": " + route.errors.join("; "));
    assert(!invalid.length, "Migrated records are invalid:\n" + invalid.join("\n"));
    assert(git(["symbolic-ref", "--quiet", "--short", "HEAD"]) === branch &&
      git(["rev-parse", "HEAD"]) === original && !git(status), "Document checkout changed during migration: " + target);
    git(["merge", "--ff-only", "--no-overwrite-ignore", edit(["rev-parse", "HEAD"])]);
  } finally {
    try {
      if (existsSync(join(temporary, ".git"))) git(["worktree", "remove", "--force", "--", temporary]);
      else rmSync(temporary, { recursive: true, force: true });
    } finally {
      git(["update-ref", "-d", importRef]);
    }
  }
  return { output: {
    source, target, branch, head: git(["rev-parse", "HEAD"]), previous: original,
    archives: migration.archives, codeCommits: { merge: migration.summary.merge, direct: migration.summary.direct },
    cancelledMarks: migration.summary.cancelledMarks, live: migration.summary.live,
    next: "Review the imported history and converted records, then push the document branch.",
  } };
}
