import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { withStateLock } from "./lock.mjs";
import { changeLocation } from "./routing.mjs";
import { codeRepositoryPlatform, originUrls, platformRepository, samePlatformInstance, samePlatformRepository } from "./git-platforms.mjs";
import { validateChange } from "./state-schema.mjs";

export const documentMount = "docs/project/specs/.changes";

function invoke(cwd, args, env, input, encoding = "utf8") {
  const output = execFileSync("git", ["-C", cwd, ...args], {
    encoding,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input,
    maxBuffer: 32 * 1024 * 1024,
    ...(env ? { env, timeout: 60000 } : {}),
  });
  return encoding ? output.trimEnd() : output;
}

export function documentGit(root) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of invoke(root, ["rev-parse", "--local-env-vars"]).split("\n"))
    delete env[name];
  return (args, cwd = root, input, encoding) => invoke(cwd, args, env, input, encoding);
}

export function sameDocumentSource(a, b) {
  if (!a || !b) return !a && !b;
  return a.branch === b.branch &&
    samePlatformRepository(platformRepository(a.repository), platformRepository(b.repository));
}

function documentSource(git, config) {
  const documents = platformRepository(config.repository);
  if (!documents) throw Error("No registered Git platform accepts the document repository.");
  const code = codeRepositoryPlatform({ git });
  if (!samePlatformInstance(code, documents))
    throw Error("Use code and document repositories on the same registered Git platform instance.");
  if (samePlatformRepository(code, documents))
    throw Error("Choose a different repository for the documents.");
  return documents;
}

function mount(repo) {
  let location = repo.root;
  for (const part of documentMount.split("/")) {
    location = join(location, part);
    const info = lstatSync(location, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw Error("Document checkout path is occupied: " + location);
  }
  return location;
}

export function openDocuments(repo, config = repo.config.changeStorage) {
  if (!config) throw Error("This project does not use an independent document repository.");
  return openDocumentCheckout(repo.root, mount(repo), config);
}

export function openDocumentCheckout(codeRoot, root, config) {
  if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory())
    throw Error("Initialize an independent document checkout with setup init: " + root);
  const call = documentGit(codeRoot);
  const git = (args, input) => call(args, root, input);
  if (git(["rev-parse", "--show-toplevel"]) !== realpathSync(root))
    throw Error("Expected an independent checkout: " + root);
  const expected = documentSource(call, config);
  const urls = originUrls(git, "url");
  const [origin] = urls;
  if (urls.length !== 1 || !samePlatformRepository(platformRepository(origin), expected))
    throw Error("Document checkout origin does not match workflow.json: " + root);
  for (const url of originUrls(git, "pushurl"))
    if (!samePlatformRepository(platformRepository(url), expected))
      throw Error("Document checkout push URL does not match workflow.json: " + root);
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch !== config.branch) throw Error("Check out document branch " + config.branch + " in " + root);
  return {
    root, git, branch, origin, external: true,
    readBlob: (oid) => call(["cat-file", "blob", oid], root, undefined, null),
    ref: "refs/remotes/origin/" + branch,
    common: git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  };
}

export function verifyDocumentTree(documents, ref) {
  const entries = documents.git(["ls-tree", "-z", ref]).split("\0").filter(Boolean);
  if (entries.some((row) => !/^040000 tree [a-f0-9]+\t(?:changes|archive)$/.test(row)))
    throw Error("Document repository root must contain only changes/ and archive/.");
}

export function initializeDocuments(repo) {
  const config = repo.config.changeStorage;
  if (!config) throw Error("Configure changeStorage in docs/project/workflow.json first.");
  const git = documentGit(repo.root);
  const source = documentSource(git, config);
  const root = mount(repo);
  const gitDir = repo.git(["rev-parse", "--absolute-git-dir"]);
  return withStateLock(gitDir, repo.root, () => {
    if (existsSync(root)) return openDocuments(repo, config);
    const parent = dirname(root);
    mkdirSync(parent, { recursive: true });
    const temporary = mkdtempSync(join(parent, ".changes-clone-"));
    try {
      git(["clone", "--single-branch", "--no-tags", "--no-recurse-submodules",
        "--branch", config.branch, "--", source.cloneUrl, temporary]);
      verifyDocumentTree({ git: (args) => git(args, temporary) }, "HEAD");
      if (existsSync(root)) throw Error("Document checkout appeared during initialization: " + root);
      renameSync(temporary, root);
      return openDocuments(repo, config);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

export function documentAncestor(documents, before, after) {
  try {
    documents.git(["merge-base", "--is-ancestor", before, after]);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

export function fetchDocuments(documents) {
  const source = "refs/heads/" + documents.branch + ":" + documents.ref;
  documents.git(["fetch", "--no-tags", "--no-recurse-submodules", "origin", "+" + source]);
  const tip = documents.git(["rev-parse", documents.ref]);
  verifyDocumentTree(documents, tip);
  return tip;
}

/** Called under the document lock. Preserve dirty or diverged local work. */
export function advanceDocuments(documents, tip = fetchDocuments(documents)) {
  const head = documents.git(["rev-parse", "HEAD"]);
  if (head === tip) return "current";
  if (!documentAncestor(documents, head, tip)) return "local-commits";
  if (documents.git(["status", "--porcelain", "--untracked-files=all"])) return "local-edits";
  documents.git(["merge", "--ff-only", tip]);
  return "updated";
}

export function validateDocumentIndex(documents, paths = []) {
  const changes = documents.git(["diff", "--cached", "--name-only", "--no-renames", "-z", "--", ...paths])
    .split("\0").filter(Boolean);
  const indexed = new Map(documents.git(["ls-files", "--stage", "-z"]).split("\0")
    .filter(Boolean).map((row) => {
      const tab = row.indexOf("\t");
      return [row.slice(tab + 1), row.slice(0, tab).split(" ")[0]];
    }));
  for (const file of changes) {
    if (!indexed.has(file)) continue;
    if (!/^(?:changes|archive)\//.test(file) || !["100644", "100755"].includes(indexed.get(file)))
      throw Error("Expected a regular document inside changes/ or archive/: " + file);
    if (!file.endsWith("/change.json")) continue;
    const location = changeLocation(file, true);
    const state = JSON.parse(documents.git(["show", ":" + file]));
    const errors = validateChange(state);
    if (!location || location.id !== state.id) errors.push("The file path must match the Change ID.");
    if (location?.archived && state.status === "completed" &&
        (!state.closure?.archive?.codeCommit || state.closure.archive.path !== location.directory))
      errors.push("The archive must pin its code commit and use a document-relative path.");
    if (errors.length) throw Error(file + ": " + errors.join("; "));
  }
  return changes.length;
}
