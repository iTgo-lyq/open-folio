import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import {
  repository,
  collaborationCatalog,
  routedRecord,
  recordsAt,
  revision,
  remoteBranch,
  fetchBranch,
  deliveryTarget,
} from "./core/repository.mjs";
import { closedRecord, validBranchName, planningRecord } from "./core/routing.mjs";
import { validateChange } from "./core/state-schema.mjs";
import { withStateLock } from "./core/lock.mjs";
import { advanceDocuments, documentMount, fetchDocuments, initializeDocuments } from "./core/document-storage.mjs";
import { define } from "./define.mjs";

const assert = (value, message) => {
  if (!value) throw Error(message);
};
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const at = (path, args) =>
  execFileSync("git", ["-C", path, "--literal-pathspecs", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
function worktrees(repo) {
  return repo
    .git(["worktree", "list", "--porcelain", "-z"])
    .split("\0\0")
    .filter(Boolean)
    .map((block) => {
      const fields = block.split("\0");
      const value = (name) =>
        fields
          .find((field) => field.startsWith(name + " "))
          ?.slice(name.length + 1);
      return {
        path: value("worktree"),
        branch: value("branch")?.replace(/^refs\/heads\//, ""),
        commit: value("HEAD"),
        detached: fields.includes("detached"),
        prunable: fields.some((field) => field.startsWith("prunable")),
      };
    });
}
function defaultPath(repo, id) {
  const primary = worktrees(repo)[0]?.path ?? repo.root;
  return join(dirname(primary), `${basename(primary)}-worktrees`, id);
}
function clean(path) {
  return !at(path, ["status", "--porcelain", "--untracked-files=all"]);
}
function ownedWorktree(repo, branch) {
  const matches = worktrees(repo).filter((tree) => tree.branch === branch);
  assert(
    matches.length <= 1,
    "Multiple worktrees claim this branch; inspect Git worktree registration",
  );
  const tree = matches[0];
  if (tree) {
    assert(
      !tree.prunable && existsSync(tree.path),
      `The registered worktree is unavailable: ${tree.path}; inspect it without pruning`,
    );
    assert(
      at(tree.path, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]) === repo.common &&
        at(tree.path, ["symbolic-ref", "--short", "HEAD"]) === branch,
      "The worktree does not match the repository and branch",
    );
  }
  return tree;
}
function textAt(repo, commit, path) {
  const row = repo.git(["ls-tree", commit, "--", path]);
  assert(
    /^(100644|100755) blob [a-f0-9]+\t/.test(row),
    `Missing regular file: ${path}`,
  );
  return repo.git(["show", `${commit}:${path}`]);
}
function ready(repo, catalog, record, note, refresh) {
  const state = record.state;
  assert(!validateChange(state).length, "The planning record is invalid");
  assert(
    state.status === "active" &&
      (["requirement", "technical", "plan"].includes(state.stage) ||
        (state.size === "xlarge" && ["execution", "close"].includes(state.stage))),
    "Handoff requires planning or an xlarge parent ready to close",
  );
  assert(state.waitingFor?.kind !== "pause", "Resolve the pause before handoff");
  textAt(catalog.documents ?? repo, record.commit, record.directory + "/requirement.md");
  if (state.stage !== "requirement" && state.size !== "small")
    assert(state.confirmations.requirement, "Missing requirement confirmation");
  if (!["execution", "close"].includes(state.stage)) return;

  // Legacy xlarge parents may still need a closing branch.
  assert(
    !state.waitingFor,
    "Resolve the actual waiting condition before handoff",
  );
  for (const name of ["technical", "plan"]) {
    textAt(repo, record.commit, `${record.directory}/${name}.md`);
    assert(state.confirmations[name], `Missing ${name} confirmation`);
  }
  if (state.size === "xlarge") {
    assert(state.children?.length, "Define children before parent closing handoff");
    for (const id of state.children) {
      const child = routedRecord(repo,catalog,id,{refresh});
      assert(!child.errors.length && child.state.parent === state.id &&
        (child.state.status === "cancelled" ||
          (child.archived && child.branch === catalog.branch && closedRecord(child.state,child.directory))),
        `Child ${id} must be cancelled or centrally archived before parent closing handoff`);
    }
  }
  for (const id of state.dependsOn ?? []) {
    const source = routedRecord(repo, catalog, id, { refresh });
    assert(
      !source.errors.length &&
        source.archived &&
        closedRecord(source.state, source.directory),
      `Dependency ${id} is not closed`,
    );
    try {
      const target = state.parent ? deliveryTarget(repo,catalog,state,{refresh}) : catalog;
      repo.git(["merge-base", "--is-ancestor", source.commit, target.commit]);
    } catch {
      assert(
        note?.trim(),
        `Dependency ${id} has not been integrated; verify delivery and provide --availability-note when ancestry cannot prove it`,
      );
    }
  }
}
function prepared(repo, catalog, id, branch, commit) {
  const entries = recordsAt(repo, commit, id),
    original = catalog.entries.find((entry) => entry.id === id);
  assert(
    entries.length === 1 && original,
    "Prepared target must contain one planning record",
  );
  const target = entries[0];
  const registered = isDeepStrictEqual(target.state, {
    ...original.state,
    branch,
  });
  assert(
    !target.archived &&
      (registered || isDeepStrictEqual(target.state, original.state)),
    "Prepared target differs from the current planning input; inspect the changes before retrying",
  );
  const base = repo.git(["merge-base", catalog.commit, commit]);
  assert(
    !repo.git([
      "diff",
      "--name-only",
      base,
      catalog.commit,
      "--",
      original.directory,
    ]),
    "Planning directory changed since preparation; inspect the prose and assets before retrying",
  );
  const paths = repo
    .git(["diff", "--name-only", base, commit])
    .split("\n")
    .filter(Boolean);
  assert(
    registered
      ? (paths.length === 1 && paths[0] === original.path) ||
        (original.state.branch === branch && paths.length === 0)
      : paths.length === 0,
    "Unregistered target contains changes beyond branch registration; inspect it instead of overwriting",
  );
  return registered;
}
function prepareWorktree(repo, branch, path, start) {
  const existing = ownedWorktree(repo, branch);
  if (existing) return { path: existing.path, reused: true };
  assert(!existsSync(path), `Worktree path already exists: ${path}`);
  mkdirSync(dirname(path), { recursive: true });
  if (revision(repo, `refs/heads/${branch}`))
    repo.git(["worktree", "add", path, branch]);
  else repo.git(["worktree", "add", "-b", branch, path, start]);
  return { path, reused: false };
}
function syncPlanningWorktree(repo, branch, commit) {
  const tree = ownedWorktree(repo, branch);
  if (!tree) return "No local collaboration worktree";
  if (!clean(tree.path))
    return "Collaboration worktree has local changes; left untouched";
  try {
    at(tree.path, ["merge", "--ff-only", commit]);
    return "Collaboration worktree fast-forwarded";
  } catch {
    return "Collaboration worktree has diverged; left untouched";
  }
}

function handoffChild(repo, catalog, record, branch, path, options, remote) {
  const target = deliveryTarget(repo, catalog, record.state, {refresh: !options['dry-run']});
  assert(target.parent.status === 'active', 'The parent must be active before child handoff');
  assert(branch !== target.branch, 'A child needs its own work branch');
  if (options['dry-run']) {
    assert(remoteBranch(repo, target.branch) === target.commit, 'Fetch the parent branch before dry-run');
    return {command:'handoff', dryRun:true, id:record.id, branch, worktree:path,
      sourceCommit:target.commit, targetBranch:target.branch,
      publishOrder:[branch, catalog.branch], note:'Only the planning registration is published to the integration branch'};
  }
  const candidate = revision(repo, `refs/heads/${branch}`) ?? (remote && revision(repo, `refs/remotes/origin/${branch}`));
  const existing = ownedWorktree(repo, branch);
  assert(!existing || clean(existing.path), 'Child worktree has unsaved changes; inspect before retrying');
  let registration;
  if (candidate) {
    // A failed publication leaves the two-parent preparation merge as its recovery record.
    const parents = repo.git(['show','-s','--format=%P',candidate]).split(' ');
    assert(parents.length === 2, 'Prepared child contains unexpected commits; inspect before retrying');
    registration = parents[1];
    assert(prepared(repo, catalog, record.id, branch, registration), 'Invalid child registration');
    assert(parents[0] === target.commit, 'Parent baseline changed during child handoff; inspect the prepared child before retrying');
    const expected = repo.git(['merge-tree','--write-tree',...parents]).split('\n')[0];
    assert(repo.git(['rev-parse',`${candidate}^{tree}`]) === expected, 'Prepared child has additional changes; inspect before retrying');
  } else {
    const temporary = mkdtempSync(join(tmpdir(), 'spec-trail-registration-'));
    const checkout = join(temporary, 'checkout');
    try {
      repo.git(['worktree','add','--detach',checkout,catalog.commit]);
      if (record.state.branch !== branch) {
        writeFileSync(join(checkout, record.path), json({...record.state, branch}));
        at(checkout,['commit','--only','-m',`${record.id}: register child work branch`,'--',record.path]);
      }
      registration = at(checkout,['rev-parse','HEAD']);
    } finally {
      if (existsSync(checkout)) repo.git(['worktree','remove',checkout]);
      rmSync(temporary, {recursive:true,force:true});
    }
  }
  // Registration is an independent commit on the central baseline, never the child tip.
  const tree = prepareWorktree(repo, branch, path, candidate ?? target.commit);
  if (!candidate) at(tree.path,['merge','--no-ff','--no-edit',registration]);
  const commit = at(tree.path,['rev-parse','HEAD']);
  at(tree.path,['push','origin',`HEAD:refs/heads/${branch}`]);
  assert(remoteBranch(repo, branch) === commit, 'Published child changed before central registration');
  repo.git(['push','origin',`${registration}:refs/heads/${catalog.branch}`]);
  const verified = collaborationCatalog(repo, {refresh:true});
  assert(verified.routes.find(row => row.id === record.id)?.branch === branch, 'Central child registration changed');
  return {command:'handoff', phase:'registered', id:record.id, branch, commit,
    targetBranch:target.branch, entryCommit:verified.commit, worktree:tree.path, reused:tree.reused,
    planningWorkspace:syncPlanningWorktree(repo,catalog.branch,verified.commit)};
}

function externalHandoff(repo, catalog, id, options) {
  const record = routedRecord(repo, catalog, id);
  assert(!record.errors.length && !record.archived && record.state.status === "active",
    "Only an active live Change can be handed off");
  const registered = record.state.branch !== catalog.branch;
  const branch = options.branch ?? (registered ? record.state.branch : "change/" + id);
  assert(validBranchName(branch) && ![catalog.branch, catalog.config.releaseBranch].includes(branch),
    "Choose an independent, non-protected code branch");
  assert(!registered || branch === record.state.branch, "This Change already owns a different work branch");
  assert(!catalog.entries.some(row => row.id !== id && row.state?.branch === branch),
    "Another Change owns this work branch");
  const target = deliveryTarget(repo, catalog, record.state, { refresh: !options["dry-run"] });
  if (target.parent) assert(target.parent.status === "active", "The parent must be active before child handoff");
  const path = resolve(options.path ?? defaultPath(repo, id));
  if (!registered) ready(repo, catalog, record, options["availability-note"], !options["dry-run"]);
  const remote = remoteBranch(repo, branch);
  const local = revision(repo, "refs/heads/" + branch);
  assert(registered || [local, remote].every(tip => !tip || tip === target.commit),
    "The unregistered code branch has additional work; inspect the branch before retrying");
  assert(!registered || remote, "The registered code branch is missing on origin");
  if (options["dry-run"]) return { command: "handoff", dryRun: true, id, branch,
    worktree: ownedWorktree(repo, branch)?.path ?? path, sourceCommit: target.commit, documentCommit: record.commit };
  if (remote) fetchBranch(repo, branch);
  const tree = prepareWorktree(repo, branch, path, remote ?? target.commit);
  const code = repository(tree.path);
  const documents = initializeDocuments(code);
  const commit = code.git(["rev-parse", "HEAD"]);
  if (!registered) {
    assert(commit === target.commit, "Code baseline changed during handoff");
    if (!remote) code.git(["push", "origin", "HEAD:refs/heads/" + branch]);
    assert(remoteBranch(repo, branch) === commit, "Code branch changed before document registration");
    const file = join(documents.root, record.path);
    const state = { ...record.state, branch };
    withStateLock(documents.common, documents.root, () => {
      const tip = fetchDocuments(documents);
      const sync = advanceDocuments(documents, tip);
      const published = JSON.parse(documents.git(["show", tip + ":" + record.path]));
      const current = JSON.parse(readFileSync(file, "utf8"));
      assert(isDeepStrictEqual(published, record.state), "Published Change changed during handoff; retry");
      if (sync === "local-commits") {
        assert(documents.git(["show", "-s", "--format=%P", "HEAD"]) === tip &&
          documents.git(["diff", "--name-only", tip, "HEAD"]) === record.path &&
          isDeepStrictEqual(JSON.parse(documents.git(["show", "HEAD:" + record.path])), state) &&
          isDeepStrictEqual(current, state),
          "The document branch has other unpublished commits; inspect before retrying handoff");
      } else {
        assert(isDeepStrictEqual(current, record.state) || isDeepStrictEqual(current, state),
          "The local Change changed during handoff; inspect before retrying");
      }
      if (!isDeepStrictEqual(current, state)) {
        const temporary = file + "." + randomUUID() + ".tmp";
        try {
          writeFileSync(temporary, json(state), { flag: "wx" });
          renameSync(temporary, file);
        } finally {
          rmSync(temporary, { force: true });
        }
      }
      if (sync !== "local-commits")
        documents.git(["commit", "--only", "-m", id + ": register code work branch", "--", record.path]);
      documents.git(["push", "origin", "HEAD:refs/heads/" + documents.branch]);
    });
  }
  return { command: "handoff", phase: "registered", id, branch, commit, worktree: tree.path, reused: tree.reused,
    documentRoot: documents.root, documentCommit: documents.git(["rev-parse", documents.ref]) };
}

function handoff(repo, id, options) {
  let catalog = collaborationCatalog(repo, { refresh: !options["dry-run"] });
  if (catalog.documents) return externalHandoff(repo, catalog, id, options);
  if (options["dry-run"])
    assert(
      remoteBranch(repo, catalog.branch) === catalog.commit,
      "Fetch the collaboration branch before dry-run",
    );
  const central = catalog.entries.find(entry => entry.id === id);
  // Explicit handoff can recover a predeclared, unpublished target. prepared()
  // still checks its entire planning tree before any publication or reuse.
  let record = central && planningRecord(central.state) && central.state.branch !== catalog.branch &&
    !remoteBranch(repo, central.state.branch)
    ? {...central, branch: catalog.branch, commit: catalog.commit, errors: validateChange(central.state)}
    : routedRecord(repo, catalog, id, {refresh: !options['dry-run']});
  assert(
    !record.errors.length &&
      !record.archived &&
      record.state.status === "active",
    "Only an active live Change can be handed off",
  );
  const branch = options.branch ?? (record.state.branch !== catalog.branch ? record.state.branch : `change/${id}`),
    path = resolve(options.path ?? defaultPath(repo, id));
  assert(
    validBranchName(branch) &&
      branch !== catalog.branch &&
      catalog.config.releaseBranch !== branch,
    "Choose an independent, non-protected work branch",
  );
  const cancelled = (entries) => entries.some(row =>
    row.state?.branch === branch && row.state.status === "cancelled");
  assert(!cancelled(catalog.entries), `Work branch ${branch} belongs to a cancelled Change`);
  const refs = [revision(repo, `refs/heads/${branch}`),
    revision(repo, `refs/remotes/origin/${branch}`)];
  const remote = remoteBranch(repo, branch);
  if (remote && !options["dry-run"]) refs.push(fetchBranch(repo, branch));
  if (remote && options["dry-run"])
    assert(refs.includes(remote), "Fetch the work branch before dry-run");
  assert(!refs.some(ref => ref && cancelled(recordsAt(repo, ref))),
    `Work branch ${branch} belongs to a cancelled Change`);
  if (record.branch !== catalog.branch) {
    assert(
      !options.branch || options.branch === record.branch,
      `This Change is already registered on ${record.branch}`,
    );
    const existing = ownedWorktree(repo, record.branch);
    if (options["dry-run"])
      return {
        command: "handoff",
        dryRun: true,
        phase: "registered",
        id,
        branch: record.branch,
        commit: record.commit,
        worktree: existing?.path ?? path,
      };
    const local = revision(repo, `refs/heads/${record.branch}`);
    const tree = prepareWorktree(
      repo,
      record.branch,
      path,
      `refs/remotes/origin/${record.branch}`,
    );
    return {
      command: "handoff",
      phase: "registered",
      id,
      branch: record.branch,
      commit: record.commit,
      worktree: tree.path,
      reused: tree.reused,
      note:
        local && local !== record.commit
          ? "Local commits preserved; inspect ahead/behind and working changes before continuing"
          : "Existing registration reused; verify the worktree branch and state before writing",
    };
  }
  ready(
    repo,
    catalog,
    record,
    options["availability-note"],
    !options["dry-run"],
  );
  if (record.state.parent) return handoffChild(repo, catalog, record, branch, path, options, remote);
  const local = revision(repo, `refs/heads/${branch}`);
  const candidate =
    local ?? (remote ? revision(repo, `refs/remotes/origin/${branch}`) : null);
  if (remote && options["dry-run"])
    assert(candidate === remote, "Fetch the work branch before dry-run");
  const registered =
    candidate && prepared(repo, catalog, id, branch, candidate);
  const existing = ownedWorktree(repo, branch);
  if (existing && !clean(existing.path)) {
    const pending = at(existing.path, [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    assert(
      !registered &&
        pending.split("\n").length === 1 &&
        pending.slice(3) === record.path &&
        isDeepStrictEqual(
          JSON.parse(readFileSync(join(existing.path, record.path), "utf8")),
          { ...record.state, branch },
        ),
      "Prepared worktree has unrelated local changes; leave them intact and inspect before retrying",
    );
  }
  if (options["dry-run"])
    return {
      command: "handoff",
      dryRun: true,
      phase: candidate ? "prepared" : "planning",
      id,
      branch,
      worktree: existing?.path ?? path,
      sourceCommit: catalog.commit,
      changes: [`${record.path}: branch = ${branch}`],
      publishOrder: [branch, catalog.branch],
    };

  const tree = prepareWorktree(repo, branch, path, candidate ?? catalog.commit);
  if (!registered && record.state.branch !== branch) {
    const file = join(tree.path, record.path),
      original = readFileSync(file, "utf8");
    assert(
      isDeepStrictEqual(JSON.parse(original), record.state) ||
        isDeepStrictEqual(JSON.parse(original), { ...record.state, branch }),
      "Planning input changed before registration",
    );
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, json({ ...record.state, branch }), { flag: "wx" });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    at(tree.path, [
      "commit",
      "--only",
      "-m",
      `${id}: register work branch`,
      "--",
      record.path,
    ]);
  }
  // A shared registration commit is the recovery record. No mirror state or journal.
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = collaborationCatalog(repo, { refresh: true });
    const current = latest.routes.find((entry) => entry.id === id);
    assert(
      current && !current.errors.length,
      "The collaboration entry disappeared or became invalid",
    );
    if (current.branch !== latest.branch &&
        !(record.state.branch === branch && current.branch === branch && !remoteBranch(repo, branch))) {
      assert(
        current.branch === branch,
        `Another handoff registered ${current.branch}; the prepared branch was left untouched`,
      );
      const published = routedRecord(repo, latest, id, { refresh: true });
      return {
        command: "handoff",
        phase: "registered",
        id,
        branch,
        commit: published.commit,
        worktree: tree.path,
        reused: true,
      };
    }
    assert(
      isDeepStrictEqual(
        latest.entries.find((entry) => entry.id === id)?.state,
        record.state,
      ),
      "Planning changed during handoff; inspect both inputs before retrying",
    );
    prepared(repo, latest, id, branch, at(tree.path, ["rev-parse", "HEAD"]));
    at(tree.path, ["merge", "--no-edit", latest.commit]);
    catalog = latest;
    const commit = at(tree.path, ["rev-parse", "HEAD"]);
    at(tree.path, ["push", "origin", `HEAD:refs/heads/${branch}`]);
    assert(
      remoteBranch(repo, branch) === commit,
      "Published target changed; verify it before registering the entry",
    );
    try {
      at(tree.path, [
        "push",
        "origin",
        `${commit}:refs/heads/${catalog.branch}`,
      ]);
    } catch (error) {
      if (attempt < 2) continue;
      throw Error(
        `Could not publish collaboration entry; target retained for retry: ${error.message}`,
      );
    }
    const verified = collaborationCatalog(repo, { refresh: true });
    assert(
      verified.routes.find((entry) => entry.id === id)?.branch === branch,
      "The published entry changed; inspect it before execution",
    );
    return {
      command: "handoff",
      phase: "registered",
      id,
      branch,
      commit,
      entryCommit: verified.commit,
      worktree: tree.path,
      reused: tree.reused,
      planningWorkspace: syncPlanningWorktree(
        repo,
        catalog.branch,
        verified.commit,
      ),
      next: "Continue in this worktree: verify its branch and state, then run node .agents/skills/spec-trail/cli.mjs stage execute once the required confirmations are recorded",
    };
  }
}

function locate(repo, id, refresh = false) {
  const catalog = collaborationCatalog(repo, { refresh });
  const record = routedRecord(repo, catalog, id, { refresh });
  const planning = catalog.routes.find(route => route.id === id)?.kind === 'planning';
  const tree = !planning && worktrees(repo).find((item) => item.branch === record.branch);
  const diagnostics = [...record.errors];
  let localCommit = revision(repo, `refs/heads/${record.branch}`),
    dirty = null,
    ahead = null,
    behind = null;
  const sourceCommit = catalog.documents
    ? refresh && !planning
      ? (remoteBranch(repo, record.branch) ? fetchBranch(repo, record.branch) : null)
      : revision(repo, "refs/remotes/origin/" + record.branch)
    : record.commit;
  if (catalog.documents && refresh && !planning && !record.archived && !sourceCommit)
    diagnostics.push("Registered code branch is missing on origin.");
  if (localCommit && sourceCommit) {
    [ahead, behind] = repo
      .git([
        "rev-list",
        "--left-right",
        "--count",
        localCommit + "..." + sourceCommit,
      ])
      .split(/\s+/)
      .map(Number);
  }
  if (tree) {
    if (tree.prunable || !existsSync(tree.path))
      diagnostics.push(
        "Registered worktree is unavailable; inspect before repairing Git registration",
      );
    else {
      ownedWorktree(repo, record.branch);
      dirty = !clean(tree.path);
    }
  }
  const writable =
    !record.archived && record.state.status === "active" && !diagnostics.length;
  return {
    command: "locate",
    id,
    branch: record.branch,
    sourceCommit,
    ...(catalog.documents ? {
      documentCommit: record.commit,
      documentRoot: tree ? join(tree.path, documentMount) : catalog.documents.root,
    } : {}),
    entryCommit: catalog.commit,
    entryPath: record.entryPath,
    recordPath: record.path,
    freshness: record.freshness,
    worktree: tree?.path ?? null,
    ...(planning ? {planningWorkspace: worktrees(repo).find(item => item.branch === catalog.branch)?.path ?? null} : {}),
    localCommit,
    ahead,
    behind,
    diverged: ahead !== null && ahead > 0 && behind > 0,
    dirty,
    diagnostics,
    writable,
    current: {
      path: repo.root,
      branch: repo.branch,
      detached: repo.branch === null,
    },
    next: record.state.status === "cancelled" ? {
      action: "read-only",
      prompt: `在 ${record.branch} 的 ${record.path} 阅读取消记录。`,
    } : {
      action: planning ? 'continue-planning' : tree ? "continue" : "prepare-worktree",
      prompt: planning ? `继续在 ${catalog.branch} 澄清 Change ${id}；当前尚未实际移交，保留暂缓意图。明确启动后使用 handoff，不自动创建执行工作区。` : `继续 Change ${id}：在 ${tree?.path ?? defaultPath(repo, id)} 中核对分支 ${record.branch}，从 ${catalog.branch} 的 ${record.entryPath} 重新定位，再读取 ${record.path} 及相关正文；比较本地与 ${record.commit} 的差异后按未完成任务继续。`,
    },
  };
}
function prepare(repo, id, options) {
  const result = locate(repo, id, !options["dry-run"]);
  assert(
    result.writable,
    "This Change is not writable; inspect locate diagnostics",
  );
  assert(
    result.branch !== repo.config.integrationBranch,
    "Use handoff for a planning Change",
  );
  const path = resolve(options.path ?? defaultPath(repo, id));
  if (options["dry-run"])
    return {
      ...result,
      command: "prepare",
      dryRun: true,
      proposedWorktree: result.worktree ?? path,
    };
  const tree = prepareWorktree(
    repo,
    result.branch,
    path,
    result.sourceCommit ?? `refs/remotes/origin/${result.branch}`,
  );
  if (repo.config.changeStorage) initializeDocuments(repository(tree.path));
  return { ...locate(repo, id), command: "prepare", reused: tree.reused };
}

function run(operation, { lock = true } = {}) {
  return (values) => {
    assert(
      typeof values.change === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(values.change),
      "--change requires a valid Change id",
    );
    const repo = repository(values.repo);
    if (!lock || values["dry-run"]) return { output: operation(repo, values.change, values) };
    return { output: withStateLock(repo.common, repo.root, () => operation(repo, values.change, values)) };
  };
}
const workspace = (operation, summary, { optional = [], booleans = [], help, notes, lock } = {}) =>
  define(run(operation, { lock }), { summary, required: ["change"], optional: [...optional, "repo"], booleans, help, notes, example: "--change example" });

export const commands = {
  locate: workspace((repo, id) => locate(repo, id), "Report the registered branch, source commit, freshness and local worktree from local refs (read-only, no fetch)", { lock: false }),
  prepare: workspace(prepare, "Fetch the integration and registered work branches, then reuse or create the Change worktree", {
    optional: ["path"],
    booleans: ["dry-run"],
    help: { path: { value: "dir", text: "Worktree path (default: <project>-worktrees/<id> beside the primary worktree)" } },
  }),
  handoff: workspace(handoff, "Register the work branch and its worktree after the Requirement is published, including during the requirement stage", {
    optional: ["branch", "path", "availability-note"],
    booleans: ["dry-run"],
    help: {
      branch: { value: "name", text: "Work branch (default: the branch pre-filled in change.json, else change/<id>)" },
      path: { value: "dir", text: "Worktree path (default: <project>-worktrees/<id> beside the primary worktree)" },
    },
    notes: ["Pushes the target branch and the registration; safe to rerun after a failure."],
  }),
};
