import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { define } from "./define.mjs";
import {
  advanceDocuments, documentAncestor, fetchDocuments, initializeDocuments, openDocuments,
  validateDocumentIndex,
} from "./core/document-storage.mjs";
import { gitCheckout, repository, workflowAt } from "./core/repository.mjs";
import { withStateLock } from "./core/lock.mjs";
import { changeLocation } from "./core/routing.mjs";

const lock = (documents, operation) => withStateLock(documents.common, documents.root, operation);
const identity = (documents) => ({ path: documents.root, branch: documents.branch });

function sync(documents) {
  return lock(documents, () => ({ ...identity(documents), state: advanceDocuments(documents) }));
}

const hooks = {
  "post-checkout": 'setup post-checkout --commit "$2" --kind "$3"',
  "pre-push": "setup pre-push",
};

export function setupDocuments(options) {
  const repo = repository(options.repo);
  const documents = initializeDocuments(repo);
  const configured = readLocal(repo, "core.hooksPath");
  const entries = Object.entries(hooks).map(([name, command]) => {
    const path = repo.git(["rev-parse", "--path-format=absolute", "--git-path", "hooks/" + name]);
    if (!configured && !existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" ' +
        command + ' >/dev/null\n', { mode: 0o755, flag: "wx" });
    }
    return { name, path, present: existsSync(path) };
  });
  return { output: { ...identity(documents), hooks: entries } };
}

function readLocal(repo, key) {
  try {
    return repo.git(["config", "--get", key]);
  } catch (error) {
    if (error.status !== 1) throw error;
    return null;
  }
}

export function checkoutDocuments({ repo: path, commit, kind }) {
  if (kind === "0") return { output: { state: "file-checkout" } };
  if (kind !== "1" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
    throw Error("Use Git's post-checkout commit and checkout kind.");
  const repo = gitCheckout(path);
  const config = workflowAt(repo, commit);
  if (!config?.changeStorage) return { output: { state: "in-repository" } };
  const documents = initializeDocuments({ ...repo, config });
  const output = sync(documents);
  if (output.state.startsWith("local-"))
    console.error("SpecTrail: kept local document work in " + output.path + " (" + output.state + ").");
  return { output };
}

export function checkDocumentPush({ repo: path }) {
  const repo = gitCheckout(path);
  const references = readFileSync(0, "utf8").split("\n").filter(Boolean);
  const worktrees = new Map(repo.git(["worktree", "list", "--porcelain", "-z"])
    .split("\0\0").map((row) => {
      const fields = row.split("\0");
      return [fields.find((field) => field.startsWith("branch "))?.slice(7),
        fields.find((field) => field.startsWith("worktree "))?.slice(9)];
    }));
  const checked = new Map();
  for (const row of references) {
    const [ref, commit] = row.split(" ");
    if (ref === "(delete)" || /^0+$/.test(commit)) continue;
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw Error("Invalid pre-push reference.");
    const config = workflowAt(repo, commit);
    if (!config?.changeStorage) continue;
    const checkout = worktrees.get(ref) ?? repo.root;
    const documents = openDocuments({ root: checkout, config });
    const previous = checked.get(documents.root);
    if (previous === documents.ref) continue;
    lock(documents, () => {
      const tip = fetchDocuments(documents);
      if (!documentAncestor(documents, "HEAD", tip))
        throw Error("Publish the document commits before pushing code: " + documents.root);
    });
    checked.set(documents.root, documents.ref);
  }
  return { output: { checked: [...checked.keys()] } };
}

function status(documents) {
  const head = documents.git(["rev-parse", "HEAD"]);
  const tracking = documents.git(["rev-parse", documents.ref]);
  return {
    ...identity(documents), head, tracking,
    published: documentAncestor(documents, head, tracking),
    dirty: !!documents.git(["status", "--porcelain", "--untracked-files=all"]),
  };
}

export function commitDocuments(documents, id, message) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw Error("Invalid Change id.");
  if (!message.trim()) throw Error("Provide a non-empty commit message.");
  return lock(documents, () => {
    const git = documents.git;
    const files = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "changes/", "archive/"]) +
      git(["ls-tree", "-rz", "--name-only", "HEAD", "--", "changes/", "archive/"]);
    const paths = [...new Set(files.split("\0").filter(Boolean).flatMap((path) => {
      const directory = path.split("/", 2).join("/");
      const location = changeLocation(directory + "/change.json", true);
      return location?.id === id ? [directory] : [];
    }))];
    if (!paths.length) throw Error("Change directory not found: " + id);
    git(["add", "-A", "--", ...paths]);
    const changed = validateDocumentIndex(documents, paths);
    if (changed) git(["commit", "--only", "-m", message, "--", ...paths]);
    return { ...identity(documents), commit: git(["rev-parse", "HEAD"]), changed };
  });
}

export function pushDocuments(documents) {
  return lock(documents, () => {
    try {
      documents.git(["push", "origin", "HEAD:refs/heads/" + documents.branch]);
    } catch (error) {
      throw Error("Document push failed. Check documents status and sync, then reconcile any divergence. " +
        (error.stderr?.trim() || error.message));
    }
    return status(documents);
  });
}

function defineDocuments(summary, operation, spec = {}) {
  return define((options) => ({ output: operation(openDocuments(repository(options.repo)), options) }), {
    summary, optional: ["repo"], ...spec,
  });
}

export const commands = {
  status: defineDocuments("Report the current worktree's document checkout and cached publication state", status),
  sync: defineDocuments("Fetch and fast-forward the document branch while preserving local work", sync),
  commit: defineDocuments("Commit materials and state for one Change, including archive moves",
    (documents, { change, message }) => commitDocuments(documents, change, message), {
      required: ["change", "message"],
      help: { message: { value: "text", text: "Commit message describing this checkpoint" } },
      example: " --change example --message 'example: record T1 verification'",
    }),
  push: defineDocuments("Push the document branch normally; divergence requires reconciliation", pushDocuments),
};
