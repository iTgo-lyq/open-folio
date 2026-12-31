import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

/**
 * Installs system-level fake `multica` and `gh` executables in a temp bin dir prepended to PATH.
 * Records every invocation and simulates real multica-cli 0.1.44 JSON contracts in a state file.
 */
function createFakeBinaries(baseDir) {
  const binDir = join(baseDir, "fake-bin");
  mkdirSync(binDir, { recursive: true });
  const statePath = join(baseDir, "multica-state.json");
  const ghStatePath = join(baseDir, "gh-state.json");

  writeFileSync(
    statePath,
    JSON.stringify({
      seq: 0,
      attachmentSeq: 0,
      failMode: null,
      projects: ["proj-topic", "proj-change", "proj-spike"],
      issues: {},
      prs: {},
      calls: [],
    }),
    "utf8",
  );
  writeFileSync(ghStatePath, JSON.stringify({ prs: {} }), "utf8");

  const fakeMultica = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const statePath = process.env.FAKE_MULTICA_STATE;
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const rawArgs = process.argv.slice(2);
state.calls.push(rawArgs);

function save() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
}

// Strip global flags
const args = [];
for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === "--server-url" || a === "--workspace-id" || a === "--profile") {
    i++;
    continue;
  }
  args.push(a);
}

if (state.failMode === "error") {
  save();
  console.error("simulated multica API error: unknown status key");
  process.exit(1);
}

function parseFlags(tokens) {
  const pos = [];
  const flags = {};
  const valueFlags = new Set([
    "--project", "--title", "--status", "--priority", "--property", "--description", "--description-file",
    "--parent", "--blocked-by", "--remove-blocked-by", "--pr-auto-complete", "--attachment",
    "--output", "--limit", "--name", "--value", "--key", "--type", "--old-file", "--new-file",
    "--description-base-revision",
  ]);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (valueFlags.has(t)) {
      const v = tokens[++i];
      if (!flags[t]) flags[t] = [];
      flags[t].push(v);
    } else if (t.startsWith("--")) {
      flags[t] = [true];
    } else {
      pos.push(t);
    }
  }
  return { pos, flags };
}

function first(flags, k) {
  return flags[k] ? flags[k][0] : undefined;
}

if (args[0] === "project" && args[1] === "get") {
  if (state.failMode === "project-error") {
    save();
    console.error("simulated multica project get error");
    process.exit(1);
  }
  const { pos } = parseFlags(args.slice(2));
  const projectId = pos[0];
  const known = Array.isArray(state.projects) ? state.projects : [];
  save();
  if (!known.includes(projectId)) {
    console.error("project not found (404): " + projectId);
    process.exit(1);
  }
  console.log(JSON.stringify({ id: projectId, name: projectId }));
  process.exit(0);
}

if (args[0] !== "issue") {
  save();
  console.error("unsupported command: " + args.join(" "));
  process.exit(1);
}

const sub = args[1];

if (sub === "list") {
  if (state.failMode === "list-error") {
    save();
    console.error("simulated multica issue list error");
    process.exit(1);
  }
  const { flags } = parseFlags(args.slice(2));
  const projectId = first(flags, "--project");
  const propRaw = first(flags, "--property");
  const includeClosed = Boolean(flags["--include-closed"]);
  let propName = null, propVal = null;
  if (propRaw) {
    const idx = propRaw.indexOf("=");
    propName = propRaw.slice(0, idx);
    propVal = propRaw.slice(idx + 1);
  }
  const issues = Object.values(state.issues).filter((iss) => {
    if (projectId && iss.project_id !== projectId) return false;
    // Mirror real multica 0.1.44: without --include-closed, both backlog (e.g. discuss) and closed (cancelled) are excluded.
    if (!includeClosed && (iss.status === "cancelled" || iss.status === "discuss" || iss.status_category === "backlog" || iss.status_category === "closed")) {
      return false;
    }
    if (propName && iss.properties[propName] !== propVal) return false;
    return true;
  });
  save();
  console.log(JSON.stringify({ issues, total: issues.length, limit: 50, offset: 0, has_more: false }));
  process.exit(0);
}

if (sub === "get") {
  if (state.failMode === "get-error") {
    save();
    console.error("simulated multica get network error");
    process.exit(1);
  }
  const { pos } = parseFlags(args.slice(2));
  const id = pos[0];
  const iss = state.issues[id];
  save();
  if (!iss) {
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "create") {
  const { flags } = parseFlags(args.slice(2));
  state.seq += 1;
  const id = "iss-" + state.seq;
  const identifier = "MUL-" + state.seq;
  let description = first(flags, "--description") ?? "";
  const descFile = first(flags, "--description-file");
  if (descFile) description = fs.readFileSync(descFile, "utf8");

  const attachments = [];
  for (const att of flags["--attachment"] ?? []) {
    state.attachmentSeq += 1;
    const base = path.basename(att);
    // Mirror real multica 0.1.44 relative attachment download URL
    const url = "/api/attachments/att-" + state.attachmentSeq + "/download";
    attachments.push({ id: "att-" + state.attachmentSeq, filename: base, url });
    const cardToken = "!file[" + base + "](" + att + ")";
    const plainToken = "[" + base + "](" + att + ")";
    const card = "!file[" + base + "](" + url + ")";
    if (description.includes(cardToken)) {
      description = description.replace(cardToken, card);
    } else if (description.includes(plainToken)) {
      description = description.replace(plainToken, "[" + base + "](" + url + ")");
    } else {
      description = description + "\\n\\n" + card;
    }
  }

  const properties = {};
  for (const p of flags["--property"] ?? []) {
    const idx = p.indexOf("=");
    properties[p.slice(0, idx)] = p.slice(idx + 1);
  }

  const parentId = first(flags, "--parent") || null;
  const projectId = first(flags, "--project") || (parentId && state.issues[parentId] ? state.issues[parentId].project_id : null);
  const blockedBy = (flags["--blocked-by"] ?? []).map((bid) => ({ id: bid, via: "manual", closed: false }));

  const status = first(flags, "--status") ?? "todo";
  const statusCategory = status === "discuss" ? "backlog" : status === "cancelled" ? "closed" : status === "done" ? "done" : "started";
  const iss = {
    id,
    identifier,
    title: first(flags, "--title") ?? "",
    description,
    description_revision: 1,
    status,
    status_category: statusCategory,
    priority: first(flags, "--priority") ?? "none",
    parent_issue_id: parentId,
    project_id: projectId,
    blocked_by: blockedBy,
    labels: [],
    properties,
    metadata: {},
    attachments,
    pr_auto_complete: first(flags, "--pr-auto-complete") ?? "on",
  };
  state.issues[id] = iss;
  save();
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "status") {
  if (state.failMode === "status-error") {
    save();
    console.error("simulated multica status error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(2));
  const id = pos[0];
  const nextStatus = pos[1];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  if (!flags["--no-start"]) {
    save();
    console.error("expected --no-start on status update");
    process.exit(1);
  }
  iss.status = nextStatus;
  save();
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "update") {
  if (state.failMode === "update-error") {
    save();
    console.error("simulated multica update network error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(2));
  const id = pos[0];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  const hasDescription = first(flags, "--description-file") !== undefined;
  const hasFieldChange = [
    "--title", "--status", "--priority", "--project", "--parent", "--blocked-by", "--remove-blocked-by",
  ].some((flag) => flags[flag] !== undefined);
  if (hasDescription && !hasFieldChange) {
    // Description-only updates must omit --no-start so Multica keeps them on live-collab merge.
    if (flags["--no-start"]) {
      save();
      console.error("unexpected --no-start on description-only issue update");
      process.exit(1);
    }
  } else if (!flags["--no-start"]) {
    save();
    console.error("expected --no-start on issue update");
    process.exit(1);
  }
  if (first(flags, "--title") !== undefined) iss.title = first(flags, "--title");
  if (first(flags, "--status") !== undefined) iss.status = first(flags, "--status");
  if (first(flags, "--priority") !== undefined) iss.priority = first(flags, "--priority");
  if (first(flags, "--project") !== undefined) iss.project_id = first(flags, "--project");
  if (first(flags, "--parent") !== undefined) {
    const pv = first(flags, "--parent");
    iss.parent_issue_id = pv === "" ? null : pv;
  }
  for (const addId of flags["--blocked-by"] ?? []) {
    if (!iss.blocked_by.some((b) => b.id === addId)) {
      iss.blocked_by.push({ id: addId, via: "manual", closed: false });
    }
  }
  for (const rmId of flags["--remove-blocked-by"] ?? []) {
    iss.blocked_by = iss.blocked_by.filter((b) => b.id !== rmId);
  }
  const descFile = first(flags, "--description-file");
  if (descFile) {
    const baseRevRaw = first(flags, "--description-base-revision");
    if (baseRevRaw !== undefined) {
      iss.lastBaseRevision = Number(baseRevRaw);
    }
    iss.description = fs.readFileSync(descFile, "utf8");
    if (typeof iss.liveDescription === "string") {
      iss.liveDescription = iss.description;
    }
    iss.description_revision += 1;
    if (typeof iss.liveDescriptionRevision === "number") {
      iss.liveDescriptionRevision = iss.description_revision;
    }
  }
  for (const att of flags["--attachment"] ?? []) {
    state.attachmentSeq += 1;
    const base = path.basename(att);
    const url = "/api/attachments/att-" + state.attachmentSeq + "/download";
    iss.attachments.push({ id: "att-" + state.attachmentSeq, filename: base, url });
    const cardToken = "!file[" + base + "](" + att + ")";
    const plainToken = "[" + base + "](" + att + ")";
    const card = "!file[" + base + "](" + url + ")";
    if (iss.description.includes(cardToken)) {
      iss.description = iss.description.replace(cardToken, card);
    } else if (iss.description.includes(plainToken)) {
      iss.description = iss.description.replace(plainToken, "[" + base + "](" + url + ")");
    } else {
      iss.description = iss.description + "\\n\\n" + card;
    }
  }
  save();
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "edit-description") {
  if (state.failMode === "edit-description-error") {
    save();
    console.error("edit issue description: HTTP 500 internal server error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(2));
  const id = pos[0];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  const oldText = fs.readFileSync(first(flags, "--old-file"), "utf8");
  const newText = fs.readFileSync(first(flags, "--new-file"), "utf8");
  if (Array.isArray(iss.liveDriftQueue) && iss.liveDriftQueue.length > 0) {
    iss.liveDescription = iss.liveDriftQueue.shift();
    iss.liveDescriptionRevision = (iss.liveDescriptionRevision ?? iss.description_revision) + 1;
  }
  const targetDesc = typeof iss.liveDescription === "string" ? iss.liveDescription : (iss.description || "");
  let matchCount = 0;
  let searchFrom = 0;
  while (oldText.length > 0) {
    const idx = targetDesc.indexOf(oldText, searchFrom);
    if (idx === -1) break;
    matchCount += 1;
    searchFrom = idx + oldText.length;
  }
  if (matchCount !== 1 || iss.liveAlwaysReject) {
    save();
    if (typeof iss.liveDescription === "string") {
      const reason = matchCount === 0 ? "not_found" : (matchCount > 1 ? "ambiguous" : "not_found");
      const payload = {
        code: "issue_description_edit_failed",
        content: targetDesc,
        error: reason === "ambiguous" ? "old_text matched multiple times" : "old_text was not found in the description",
        failure: { reason, index: 0 },
      };
      if (!iss.liveOmitActualRevision) {
        payload.actual_revision = iss.liveDescriptionRevision ?? iss.description_revision;
      }
      const suffix = iss.liveStderrSuffix ? "\\n" + iss.liveStderrSuffix : "";
      console.error(
        "edit issue description: nothing was written because --old does not match the description exactly once. " +
        "Run \`multica issue get\`, quote the current text (with more context if it repeats), and retry (" +
        JSON.stringify(payload) + ")" + suffix
      );
    } else {
      console.error("old text not found in description");
    }
    process.exit(1);
  }
  const replaced = targetDesc.replace(oldText, newText);
  iss.description = replaced;
  if (typeof iss.liveDescription === "string") {
    iss.liveDescription = replaced;
  }
  iss.description_revision += 1;
  if (typeof iss.liveDescriptionRevision === "number") {
    iss.liveDescriptionRevision = iss.description_revision;
  }
  save();
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "property" && args[2] === "set") {
  if (state.failMode === "property-error") {
    save();
    console.error("simulated multica property set error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(3));
  const id = pos[0];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  iss.properties[first(flags, "--name")] = first(flags, "--value");
  save();
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
}

if (sub === "metadata" && args[2] === "set") {
  if (state.failMode === "metadata-error") {
    save();
    console.error("simulated multica metadata set error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(3));
  const id = pos[0];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  iss.metadata[first(flags, "--key")] = first(flags, "--value");
  save();
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
}

if (sub === "label" && (args[2] === "add" || args[2] === "remove")) {
  if (state.failMode === "label-error") {
    save();
    console.error("simulated multica label error");
    process.exit(1);
  }
  if (state.failMode === "label-404") {
    save();
    console.error("label not found (404): " + args[4]);
    process.exit(1);
  }
  const { pos } = parseFlags(args.slice(3));
  const id = pos[0];
  const labelId = pos[1];
  const iss = state.issues[id];
  if (!iss) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  if (!Array.isArray(iss.labels)) iss.labels = [];
  if (args[2] === "add") {
    if (!iss.labels.some((l) => l.id === labelId)) {
      iss.labels.push({ id: labelId });
    }
  } else {
    iss.labels = iss.labels.filter((l) => l.id !== labelId);
  }
  save();
  console.log(JSON.stringify({ ok: true, labels: iss.labels }));
  process.exit(0);
}

if (sub === "pull-requests") {
  if (args[2] === "link") {
    const { pos } = parseFlags(args.slice(3));
    const id = pos[0];
    const url = pos[1];
    if (process.env.FAKE_MULTICA_FAIL_LINK_URL && url === process.env.FAKE_MULTICA_FAIL_LINK_URL) {
      save();
      console.error("simulated link failure for " + url);
      process.exit(1);
    }
    if (!state.prs[id]) state.prs[id] = [];
    if (!state.prs[id].includes(url)) state.prs[id].push(url);
    save();
    console.log(JSON.stringify({ ok: true }));
    process.exit(0);
  }
  const { pos } = parseFlags(args.slice(2));
  const id = pos[0];
  const urls = state.prs[id] ?? [];
  save();
  console.log(JSON.stringify({ pull_requests: urls.map((u) => ({ html_url: u })) }));
  process.exit(0);
}

if (sub === "delete") {
  if (state.failMode === "delete-error") {
    save();
    console.error("simulated multica delete error");
    process.exit(1);
  }
  const { pos, flags } = parseFlags(args.slice(2));
  if (!flags["--yes"]) {
    save();
    console.error("refusing non-interactive delete without --yes");
    process.exit(1);
  }
  const id = pos[0];
  if (!state.issues[id]) {
    save();
    console.error("issue not found (404): " + id);
    process.exit(1);
  }
  delete state.issues[id];
  delete state.prs[id];
  save();
  console.log(JSON.stringify({ deleted: [id] }));
  process.exit(0);
}

save();
console.error("unhandled multica args: " + args.join(" "));
process.exit(1);
`;

  const fakeGh = `#!/usr/bin/env node
const fs = require("node:fs");
const ghState = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "pr" && args[1] === "view") {
  const url = args[2];
  const entry = ghState.prs[url] || { state: "OPEN", isDraft: true, headRefName: "" };
  console.log(JSON.stringify(entry));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "ready") {
  const url = args[2];
  const undo = args.includes("--undo");
  if (!ghState.prs[url]) ghState.prs[url] = { state: "OPEN", isDraft: undo };
  else ghState.prs[url].isDraft = undo;
  fs.writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(ghState, null, 2), "utf8");
  process.exit(0);
}
process.exit(0);
`;

  const multicaBin = join(binDir, "multica");
  const ghBin = join(binDir, "gh");
  writeFileSync(multicaBin, fakeMultica, "utf8");
  writeFileSync(ghBin, fakeGh, "utf8");
  chmodSync(multicaBin, 0o755);
  chmodSync(ghBin, 0o755);

  return {
    binDir,
    statePath,
    ghStatePath,
    readState: () => JSON.parse(readFileSync(statePath, "utf8")),
    mutateState: (fn) => {
      const s = JSON.parse(readFileSync(statePath, "utf8"));
      fn(s);
      writeFileSync(statePath, JSON.stringify(s, null, 2), "utf8");
    },
    setGhPr: (url, info) => {
      const s = JSON.parse(readFileSync(ghStatePath, "utf8"));
      s.prs[url] = info;
      writeFileSync(ghStatePath, JSON.stringify(s, null, 2), "utf8");
    },
  };
}

function setupFixture() {
  const base = mkdtempSync(join(tmpdir(), "spectrail-multica-test-"));
  const remoteCode = join(base, "code.git");
  const remoteDoc = join(base, "docs.git");
  const workDir = join(base, "repo");
  const fake = createFakeBinaries(base);

  mkdirSync(remoteCode);
  mkdirSync(remoteDoc);
  git(remoteCode, ["init", "--bare", "-b", "develop"]);
  git(remoteDoc, ["init", "--bare", "-b", "main"]);

  // Init doc repo with initial commit
  const tmpDoc = join(base, "tmp-doc");
  mkdirSync(tmpDoc);
  git(tmpDoc, ["init", "-b", "main"]);
  writeFileSync(join(tmpDoc, "README.md"), "# Docs\n", "utf8");
  git(tmpDoc, ["add", "."]);
  git(tmpDoc, ["commit", "-m", "init docs"]);
  git(tmpDoc, ["remote", "add", "origin", remoteDoc]);
  git(tmpDoc, ["push", "-u", "origin", "main"]);
  rmSync(tmpDoc, { recursive: true, force: true });

  // Init code repo
  mkdirSync(workDir);
  git(workDir, ["init", "-b", "develop"]);
  mkdirSync(join(workDir, ".spectrail"), { recursive: true });
  mkdirSync(join(workDir, "docs/project/specs"), { recursive: true });
  writeFileSync(
    join(workDir, ".spectrail/workflow.json"),
    JSON.stringify(
      {
        schemaVersion: 2,
        integrationBranch: "develop",
        releaseBranch: "master",
        openfolioUrl: "https://folio.example.com",
        specsPath: "docs/project/specs",
        documentRepo: { repository: remoteDoc, branch: "main" },
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  writeFileSync(join(workDir, ".gitignore"), ".spectrail/docs/\n", "utf8");
  git(workDir, ["add", "."]);
  git(workDir, ["commit", "-m", "init code"]);
  git(workDir, ["remote", "add", "origin", remoteCode]);
  git(workDir, ["push", "-u", "origin", "develop"]);

  const runCli = (args, { cwd = workDir, expectFail = false, extraEnv = {} } = {}) => {
    const env = {
      ...process.env,
      PATH: `${fake.binDir}:${process.env.PATH ?? ""}`,
      FAKE_MULTICA_STATE: fake.statePath,
      FAKE_GH_STATE: fake.ghStatePath,
      GIT_AUTHOR_NAME: "SpecTrail Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "SpecTrail Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...extraEnv,
    };
    try {
      const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
        cwd,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (expectFail) assert.fail(`Expected CLI to fail: ${args.join(" ")}`);
      return { ok: true, stdout };
    } catch (err) {
      if (!expectFail) {
        assert.fail(`CLI failed unexpectedly (${args.join(" ")}):\nstdout: ${err.stdout}\nstderr: ${err.stderr}`);
      }
      return { ok: false, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") };
    }
  };

  runCli(["init"]);

  return {
    base,
    workDir,
    docDir: join(workDir, ".spectrail/docs"),
    fake,
    runCli,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

test("Multica sync skips silently when multica.json is absent and validates duplicate projectIds fail-fast", () => {
  const fx = setupFixture();
  try {
    // 1. Without multica.json -> zero calls to multica CLI
    fx.runCli(["change", "create", "--id", "silent-change", "--title", "Silent Change"]);
    writeFileSync(join(fx.docDir, "changes/silent-change/requirement.md"), "# Req\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/silent-change", "-m", "publish without multica"]);
    assert.equal(fx.fake.readState().calls.length, 0);

    // 2. Duplicate projectIds across topic & change -> fail-fast on --scope multica
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-same" },
            change: { projectId: "proj-same" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    const badRes = fx.runCli(["doc", "publish", "--scope", "multica", "-m", "bad config"], { expectFail: true });
    assert.match(badRes.stderr + badRes.stdout, /重复|独立/);

    // 3. Corrupted multica.json fails closed, writes lock file, blocks unrelated publish & subsequent commands
    fx.runCli(["change", "create", "--id", "other-change", "--title", "Other Change"]);
    writeFileSync(join(fx.docDir, "changes/other-change/requirement.md"), "# Other\n", "utf8");
    const docHeadBeforeCorrupt = git(fx.docDir, ["rev-parse", "HEAD"]);
    const blockedRes = fx.runCli(["doc", "publish", "--scope", "change/other-change", "-m", "unrelated trail"], {
      expectFail: true,
    });
    assert.match(blockedRes.stderr + blockedRes.stdout, /Multica 配置异常/);
    assert.match(blockedRes.stderr + blockedRes.stdout, /严禁跳过/);
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), docHeadBeforeCorrupt, "Doc repo must not commit on Multica config error");
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");
    assert.ok(existsSync(lockPath), "Circuit-breaker lock file must be created in primary .spectrail/");

    // Subsequent CLI actions are blocked while lock file exists; multica verify refuses while config is still broken
    const statusBlocked = fx.runCli(["status", "--json"], { expectFail: true });
    assert.equal(JSON.parse(statusBlocked.stdout).error.code, "MULTICA_BLOCKED");
    const verifyStillBad = fx.runCli(["multica", "verify"], { expectFail: true });
    assert.match(verifyStillBad.stderr + verifyStillBad.stdout, /Multica 配置校验失败/);
    assert.ok(existsSync(lockPath), "Lock file must remain after failed verify");

    // Fix multica.json locally -> multica verify probes live projects and unlocks
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-topic" },
            change: { projectId: "proj-change" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    const verifyOk = fx.runCli(["multica", "verify", "--json"]);
    const verifyJson = JSON.parse(verifyOk.stdout);
    assert.equal(verifyJson.verified, true);
    assert.equal(verifyJson.unlocked, true);
    assert.deepEqual(verifyJson.removedLocks, [".spectrail/multica-sync-failed.json"]);
    assert.equal(existsSync(lockPath), false, "Lock file must be deleted once multica verify passes");

    // 4. Reject identical agentLabelId & blockedLabelId on change
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change", agentLabelId: "lbl-dup", blockedLabelId: "lbl-dup" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    const dupLabelRes = fx.runCli(["doc", "publish", "--scope", "multica", "-m", "dup labels"], { expectFail: true });
    assert.match(dupLabelRes.stderr + dupLabelRes.stdout, /agentLabelId.*blockedLabelId|不能相同/);

    // 5. Reject agentLabelId on non-change project (topic)
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-topic", agentLabelId: "lbl-agent" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    const topicLabelRes = fx.runCli(["doc", "publish", "--scope", "multica", "-m", "topic agent label"], { expectFail: true });
    assert.match(topicLabelRes.stderr + topicLabelRes.stdout, /未定义字段|agentLabelId/);
  } finally {
    fx.cleanup();
  }
});

test("Multica end-to-end lifecycle: cross-project hierarchy, atomic writeback, TipTap-safe description, substage fast path, acceptance.html, PRs, merge & delete", () => {
  const fx = setupFixture();
  try {
    // Configure valid multica.json with 3 distinct projects and Change labels
    const AGENT_LABEL_ID = "lbl-agent-working";
    const BLOCKED_LABEL_ID = "lbl-possibly-blocked";
    const MANUAL_LABEL_ID = "lbl-manual-keep";
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo-ws",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-topic", summaryDocs: ["overview.md"] },
            change: {
              projectId: "proj-change",
              summaryDocs: ["summary.md", "requirement.md"],
              agentLabelId: AGENT_LABEL_ID,
              blockedLabelId: BLOCKED_LABEL_ID,
            },
            spike: { projectId: "proj-spike", summaryDocs: ["notes.md"] },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);

    // 1. Topic (dedicated branch + 2 batch PRs + --pr-auto-complete off)
    fx.runCli(["topic", "create", "--id", "sync-topic", "--title", "Sync Topic", "--milestone", "v1 done", "--branch"]);
    writeFileSync(join(fx.docDir, "topics/sync-topic/overview.md"), "Topic overview content.\n", "utf8");
    fx.runCli(["topic", "register-pr", "--id", "sync-topic", "--url", "https://github.com/org/repo/pull/1"]);
    fx.runCli(["topic", "register-pr", "--id", "sync-topic", "--url", "https://github.com/org/repo/pull/2"]);
    fx.runCli(["doc", "publish", "--scope", "topic/sync-topic", "-m", "publish topic"]);

    const topicJson = JSON.parse(readFileSync(join(fx.docDir, "topics/sync-topic/topic.json"), "utf8"));
    assert.equal(topicJson.multica?.identifier, "MUL-1");
    assert.equal(topicJson.multica?.url, "https://multica.example.com/demo-ws/issues/iss-1");
    assert.equal(git(fx.docDir, ["status", "--porcelain"]), "");

    const st1 = fx.fake.readState();
    assert.equal(st1.issues["iss-1"].project_id, "proj-topic");
    assert.equal(st1.issues["iss-1"].status, "in_progress");
    assert.equal(st1.issues["iss-1"].pr_auto_complete, "off");
    assert.deepEqual(st1.prs["iss-1"], [
      "https://github.com/org/repo/pull/1",
      "https://github.com/org/repo/pull/2",
    ]);

    // 2. Parent Change (in Topic) + Dependency Change + Child Change (with dependsOn)
    fx.runCli(["change", "create", "--id", "dep-change", "--title", "Dep Change", "--topic", "sync-topic"]);
    writeFileSync(join(fx.docDir, "changes/dep-change/requirement.md"), "Dep req.\n", "utf8");
    fx.runCli(["change", "create", "--id", "parent-change", "--title", "Parent Change", "--topic", "sync-topic"]);
    writeFileSync(join(fx.docDir, "changes/parent-change/requirement.md"), "Parent req fallback.\n", "utf8");
    fx.runCli([
      "change",
      "create",
      "--id",
      "child-change",
      "--title",
      "Child Change",
      "--parent",
      "parent-change",
      "--depends-on",
      "dep-change",
    ]);
    writeFileSync(join(fx.docDir, "changes/child-change/requirement.md"), "Child req.\n", "utf8");
    fx.runCli([
      "doc",
      "publish",
      "--scope",
      "change/dep-change,change/parent-change,change/child-change",
      "-m",
      "publish changes",
    ]);

    const depJson = JSON.parse(readFileSync(join(fx.docDir, "changes/dep-change/change.json"), "utf8"));
    const parentJson = JSON.parse(readFileSync(join(fx.docDir, "changes/parent-change/change.json"), "utf8"));
    const childJson = JSON.parse(readFileSync(join(fx.docDir, "changes/child-change/change.json"), "utf8"));
    const st2 = fx.fake.readState();

    // Cross-project parent links preserved
    assert.equal(st2.issues[parentJson.multica.id].project_id, "proj-change");
    assert.equal(st2.issues[parentJson.multica.id].parent_issue_id, topicJson.multica.id);
    assert.equal(st2.issues[parentJson.multica.id].status, "discuss");
    assert.match(st2.issues[parentJson.multica.id].description, /Parent req fallback/);
    assert.match(st2.issues[parentJson.multica.id].description, /^## SpecTrail/m);
    assert.match(st2.issues[parentJson.multica.id].description, /\*Managed by SpecTrail\*/);

    assert.equal(st2.issues[childJson.multica.id].parent_issue_id, parentJson.multica.id);
    assert.deepEqual(
      st2.issues[childJson.multica.id].blocked_by.map((b) => b.id),
      [depJson.multica.id],
    );

    // 3. Human edits outside managed block + manual external blocker preserved when summary.md overrides requirement.md
    fx.fake.mutateState((s) => {
      const pIss = s.issues[parentJson.multica.id];
      pIss.description = "Human intro notes.\n\n" + pIss.description + "\n\nHuman trailing notes.";
      s.issues[childJson.multica.id].blocked_by.push({ id: "manual-ext-blocker", via: "manual", closed: false });
    });
    writeFileSync(join(fx.docDir, "changes/parent-change/summary.md"), "Concise summary body.\n", "utf8");
    fx.runCli(["change", "update", "--id", "child-change", "--depends-on", ""]);
    fx.runCli(["doc", "publish", "--scope", "change/parent-change,change/child-change", "-m", "update summary and deps"]);

    const st3 = fx.fake.readState();
    const updatedParentDesc = st3.issues[parentJson.multica.id].description;
    assert.match(updatedParentDesc, /^Human intro notes\./);
    assert.match(updatedParentDesc, /Concise summary body\./);
    assert.doesNotMatch(updatedParentDesc, /Parent req fallback/);
    assert.match(updatedParentDesc, /Human trailing notes\.$/);
    // Manual external blocker preserved while SpecTrail dep removed
    assert.deepEqual(
      st3.issues[childJson.multica.id].blocked_by.map((b) => b.id),
      ["manual-ext-blocker"],
    );

    // 4. Spike start auto-creates in proj-spike with cross-project parent pointing to parent-change
    fx.runCli(["spike", "start", "--id", "proto-spike", "--title", "Proto Spike", "--change", "parent-change"]);
    const spikeJson = JSON.parse(readFileSync(join(fx.docDir, "spikes/proto-spike/spike.json"), "utf8"));
    assert.ok(spikeJson.multica?.id);
    const st4 = fx.fake.readState();
    assert.equal(st4.issues[spikeJson.multica.id].project_id, "proj-spike");
    assert.equal(st4.issues[spikeJson.multica.id].parent_issue_id, parentJson.multica.id);
    assert.equal(st4.issues[spikeJson.multica.id].status, "in_progress");

    // 5. Substage fast path: checks issue + updates label without reading/leaking uncommitted working-tree summary edits
    // Pre-attach a manual human label to verify it is preserved across all transitions.
    fx.fake.mutateState((s) => {
      s.issues[depJson.multica.id].labels = [{ id: MANUAL_LABEL_ID }];
    });
    const labelIdsOf = (issueId) =>
      (fx.fake.readState().issues[issueId].labels ?? []).map((l) => l.id).sort();
    assert.deepEqual(labelIdsOf(depJson.multica.id), [MANUAL_LABEL_ID]);

    const callsBeforeStage = fx.fake.readState().calls.length;
    writeFileSync(join(fx.docDir, "changes/dep-change/summary.md"), "UNPUBLISHED DRAFT SECRET\n", "utf8");
    fx.runCli(["change", "stage", "--id", "dep-change", "--substage", "agent"]);
    const st5 = fx.fake.readState();
    // 1 get + 1 label add (no status change needed because status stays `discuss`)
    assert.equal(st5.calls.length - callsBeforeStage, 2);
    assert.equal(st5.issues[depJson.multica.id].status, "discuss");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [AGENT_LABEL_ID, MANUAL_LABEL_ID].sort());
    assert.doesNotMatch(st5.issues[depJson.multica.id].description, /UNPUBLISHED DRAFT SECRET/);
    // Publish the draft summary before handoff
    fx.runCli(["doc", "publish", "--scope", "change/dep-change", "-m", "publish dep summary"]);

    // 6. acceptance.html attachment upload, metadata SHA idempotency, relative asset warning, and re-verify replacement
    const handoffOut = JSON.parse(fx.runCli(["change", "handoff", "--id", "dep-change", "--json"]).stdout);
    const depWt = resolve(fx.workDir, handoffOut.worktree);
    fx.runCli(["change", "stage", "--to", "execute", "--substage", "agent"], { cwd: depWt });
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "execute");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [AGENT_LABEL_ID, MANUAL_LABEL_ID].sort());

    fx.runCli(["change", "stage", "--substage", "none"], { cwd: depWt });
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "execute");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [BLOCKED_LABEL_ID, MANUAL_LABEL_ID].sort());

    fx.runCli(["change", "stage", "--to", "accept", "--substage", "agent"], { cwd: depWt });
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "accept");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [AGENT_LABEL_ID, MANUAL_LABEL_ID].sort());

    fx.runCli(["change", "stage", "--substage", "none"], { cwd: depWt });
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "accept");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [MANUAL_LABEL_ID]);

    const depAccPath = join(depWt, ".spectrail/docs/changes/dep-change/acceptance.html");
    writeFileSync(depAccPath, '<html><body><img src="./assets/local.png" /></body></html>', "utf8");
    const pubAcc1 = fx.runCli(["doc", "publish", "-m", "add acceptance"], { cwd: depWt });
    assert.match(pubAcc1.stdout, /本地相对路径资源/);
    const stAcc1 = fx.fake.readState();
    assert.equal(stAcc1.issues[depJson.multica.id].attachments.length, 1);
    assert.match(stAcc1.issues[depJson.multica.id].description, /!file\[acceptance\.html\]\(\/api\/attachments\/att-1\/download\)/);
    assert.ok(stAcc1.issues[depJson.multica.id].metadata.spectrail_acceptance_sha);
    assert.equal(
      stAcc1.issues[depJson.multica.id].metadata.spectrail_acceptance_card,
      "!file[acceptance.html](/api/attachments/att-1/download)",
    );

    // Re-publish without changing acceptance.html -> zero re-uploads!
    writeFileSync(join(depWt, ".spectrail/docs/changes/dep-change/summary.md"), "Updated summary.\n", "utf8");
    fx.runCli(["doc", "publish", "-m", "update summary only"], { cwd: depWt });
    const stAcc2 = fx.fake.readState();
    assert.equal(stAcc2.issues[depJson.multica.id].attachments.length, 1);
    assert.match(stAcc2.issues[depJson.multica.id].description, /!file\[acceptance\.html\]\(\/api\/attachments\/att-1\/download\)/);

    // Modify acceptance.html -> uploads att-2 and replaces in place!
    writeFileSync(depAccPath, '<html><body><img src="https://r2.example.com/ok.png" /></body></html>', "utf8");
    fx.runCli(["doc", "publish", "-m", "re-verify acceptance"], { cwd: depWt });
    const stAcc3 = fx.fake.readState();
    assert.equal(stAcc3.issues[depJson.multica.id].attachments.length, 2);
    assert.match(stAcc3.issues[depJson.multica.id].description, /!file\[acceptance\.html\]\(\/api\/attachments\/att-2\/download\)/);

    // Delete acceptance.html only -> doc publish still triggers sync and removes stale attachment card (CR-002)
    rmSync(depAccPath);
    fx.runCli(["doc", "publish", "-m", "remove acceptance"], { cwd: depWt });
    const stAcc4 = fx.fake.readState();
    assert.doesNotMatch(stAcc4.issues[depJson.multica.id].description, /!file\[acceptance\.html\]/);
    assert.doesNotMatch(stAcc4.issues[depJson.multica.id].description, /### 验收报告/);

    // 7. Archive -> pending_merge, then PR merge -> status flips to done without dirtying doc repo
    const prUrl = "https://github.com/org/repo/pull/99";
    fx.fake.setGhPr(prUrl, { state: "OPEN", isDraft: true, headRefName: "change/dep-change" });
    fx.runCli(["change", "register-pr", "--url", prUrl], { cwd: depWt });
    fx.runCli(["doc", "publish", "-m", "register pr"], { cwd: depWt });
    fx.runCli(["change", "archive"], { cwd: depWt });
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "pending_merge");

    fx.fake.setGhPr(prUrl, { state: "MERGED", isDraft: false, headRefName: "change/dep-change" });
    fx.runCli(["status"]);
    assert.equal(fx.fake.readState().issues[depJson.multica.id].status, "done");
    assert.deepEqual(labelIdsOf(depJson.multica.id), [MANUAL_LABEL_ID]);
    assert.equal(git(fx.docDir, ["status", "--porcelain"]), "");

    // 8. Rename updates Custom Property; cancel --mode delete deletes issue with --yes
    fx.runCli(["change", "create", "--id", "temp-old", "--title", "Temp Old"]);
    writeFileSync(join(fx.docDir, "changes/temp-old/requirement.md"), "Temp.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/temp-old", "-m", "publish temp"]);
    const tempJson = JSON.parse(readFileSync(join(fx.docDir, "changes/temp-old/change.json"), "utf8"));
    fx.runCli(["change", "rename", "--id", "temp-old", "--to", "temp-new", "--title", "Temp New"]);
    const stRenamed = fx.fake.readState();
    assert.equal(stRenamed.issues[tempJson.multica.id].properties.SpecTrail, "change/temp-new");
    assert.equal(stRenamed.issues[tempJson.multica.id].title, "Temp New");

    fx.runCli(["change", "cancel", "--id", "temp-new", "--mode", "delete"]);
    assert.equal(fx.fake.readState().issues[tempJson.multica.id], undefined);

    // 8b. Regression CR-001: reusing archived ID `dep-change` as an unpublished draft and deleting it must NOT delete the archived merged Issue!
    git(fx.workDir, ["worktree", "remove", "--force", depWt]);
    git(fx.workDir, ["branch", "-D", "change/dep-change"]);
    git(fx.workDir, ["push", "origin", "--delete", "change/dep-change"]);
    fx.runCli(["change", "create", "--id", "dep-change", "--title", "Reused Draft Dep Change"]);
    fx.runCli(["change", "cancel", "--id", "dep-change", "--mode", "delete"]);
    assert.ok(fx.fake.readState().issues[depJson.multica.id], "Historical merged Issue must not be deleted on reused-ID draft cancel");

    // 8c. Regression AC-3: existing `discuss` (backlog category) Issue without local change.json.multica is matched & reused (no duplicate)
    fx.fake.mutateState((s) => {
      s.issues["iss-existing-backlog"] = {
        id: "iss-existing-backlog",
        identifier: "MUL-888",
        title: "Preexisting Backlog",
        description: "Preexisting notes.",
        description_revision: 1,
        status: "discuss",
        status_category: "backlog",
        parent_issue_id: null,
        project_id: "proj-change",
        blocked_by: [],
        properties: { SpecTrail: "change/dedup-backlog" },
        metadata: {},
        attachments: [],
        pr_auto_complete: "on",
      };
    });
    const issueCountBeforeDedup = Object.keys(fx.fake.readState().issues).length;
    fx.runCli(["change", "create", "--id", "dedup-backlog", "--title", "Dedup Backlog Change"]);
    writeFileSync(join(fx.docDir, "changes/dedup-backlog/requirement.md"), "Dedup req.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/dedup-backlog", "-m", "publish dedup backlog"]);
    const dedupJson = JSON.parse(readFileSync(join(fx.docDir, "changes/dedup-backlog/change.json"), "utf8"));
    assert.equal(dedupJson.multica?.id, "iss-existing-backlog");
    assert.equal(Object.keys(fx.fake.readState().issues).length, issueCountBeforeDedup);

    // 9. Multica outage fails closed (exit 1 + lock file + zero doc commit), blocks subsequent commands until `multica verify` passes
    fx.fake.mutateState((s) => {
      s.failMode = "error";
    });
    const docHeadBeforeOutage = git(fx.docDir, ["rev-parse", "HEAD"]);
    writeFileSync(join(fx.docDir, "changes/child-change/summary.md"), "Updated during outage.\n", "utf8");
    const failedOutage = fx.runCli(["doc", "publish", "--scope", "change/child-change", "-m", "publish during outage"], {
      expectFail: true,
    });
    assert.match(failedOutage.stderr + failedOutage.stdout, /Multica 同步失败/);
    assert.match(failedOutage.stderr + failedOutage.stdout, /严禁跳过/);
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), docHeadBeforeOutage, "Doc repo must not commit during Multica outage");
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");
    assert.ok(existsSync(lockPath), "Lock file must exist after outage");

    // Blocked while outage persists
    const blockedStatus = fx.runCli(["status"], { expectFail: true });
    assert.match(blockedStatus.stderr + blockedStatus.stdout, /锁文件/);
    const verifyFailOutage = fx.runCli(["multica", "verify"], { expectFail: true });
    assert.match(verifyFailOutage.stderr + verifyFailOutage.stdout, /Multica 实时探测失败/);
    assert.ok(existsSync(lockPath));

    // Recover outage -> verify unlocks -> retry publish succeeds
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    assert.equal(existsSync(lockPath), false);
    fx.runCli(["doc", "publish", "--scope", "change/child-change", "-m", "publish after recovery"]);
    assert.equal(git(fx.docDir, ["status", "--porcelain"]), "");
  } finally {
    fx.cleanup();
  }
});

test("Multica native priority: create passthrough, silent write-back, missing field, and terminal/status guards", () => {
  const fx = setupFixture();
  try {
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);

    // 1. Create passthrough: high -> high, normal -> medium, unset -> none (omitted flag)
    fx.runCli(["change", "create", "--id", "prio-high", "--title", "High", "--urgency", "high"]);
    writeFileSync(join(fx.docDir, "changes/prio-high/requirement.md"), "High.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-high", "-m", "publish high"]);

    fx.runCli(["change", "create", "--id", "prio-normal", "--title", "Normal", "--urgency", "normal"]);
    writeFileSync(join(fx.docDir, "changes/prio-normal/requirement.md"), "Normal.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-normal", "-m", "publish normal"]);

    fx.runCli(["change", "create", "--id", "prio-unset", "--title", "Unset"]);
    writeFileSync(join(fx.docDir, "changes/prio-unset/requirement.md"), "Unset.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-unset", "-m", "publish unset"]);

    const highJson = JSON.parse(readFileSync(join(fx.docDir, "changes/prio-high/change.json"), "utf8"));
    const normalJson = JSON.parse(readFileSync(join(fx.docDir, "changes/prio-normal/change.json"), "utf8"));
    const unsetJson = JSON.parse(readFileSync(join(fx.docDir, "changes/prio-unset/change.json"), "utf8"));
    const st1 = fx.fake.readState();
    assert.equal(st1.issues[highJson.multica.id].priority, "high");
    assert.equal(st1.issues[normalJson.multica.id].priority, "medium");
    assert.equal(st1.issues[unsetJson.multica.id].priority, "none");
    const unsetCreateCall = st1.calls.find(
      (args) => args.includes("create") && args.includes("SpecTrail=change/prio-unset"),
    );
    assert.ok(unsetCreateCall, "Expected issue create call for prio-unset");
    assert.equal(unsetCreateCall.includes("--priority"), false, "Unset urgency must omit --priority on create");

    // 2. Normal doc publish silently writes back remote priority change (medium -> urgent) without overwriting Multica
    fx.fake.mutateState((s) => {
      s.issues[normalJson.multica.id].priority = "urgent";
    });
    writeFileSync(join(fx.docDir, "changes/prio-normal/summary.md"), "Touch summary.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-normal", "-m", "trigger write-back"]);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/prio-normal/change.json"), "utf8")).urgency, "urgent");
    assert.equal(fx.fake.readState().issues[normalJson.multica.id].priority, "urgent");
    assert.equal(git(fx.docDir, ["status", "--porcelain"]), "");

    // 3. Fast path `change stage --substage agent` writes back remote clear (none -> delete urgency)
    fx.fake.mutateState((s) => {
      s.issues[normalJson.multica.id].priority = "none";
    });
    fx.runCli(["change", "stage", "--id", "prio-normal", "--substage", "agent"]);
    const afterClear = JSON.parse(readFileSync(join(fx.docDir, "changes/prio-normal/change.json"), "utf8"));
    assert.equal(Object.prototype.hasOwnProperty.call(afterClear, "urgency"), false);
    assert.equal(git(fx.docDir, ["status", "--porcelain"]), "");

    // 4. Missing `priority` field in remote response does NOT wipe local urgency
    fx.fake.mutateState((s) => {
      delete s.issues[highJson.multica.id].priority;
    });
    writeFileSync(join(fx.docDir, "changes/prio-high/summary.md"), "Missing prio.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-high", "-m", "missing remote prio"]);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/prio-high/change.json"), "utf8")).urgency, "high");

    // Restore high priority on remote and verify `cli status` does NOT call issue get or write back active Change urgency
    fx.fake.mutateState((s) => {
      s.issues[highJson.multica.id].priority = "low";
      s.calls = [];
    });
    fx.runCli(["status"]);
    assert.equal(fx.fake.readState().calls.length, 0);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/prio-high/change.json"), "utf8")).urgency, "high");

    // 5. `change archive` writes back remote priority change into archived change.json
    const wt = fx.runCli(["change", "handoff", "--id", "prio-high"]).stdout;
    assert.match(wt, /change-prio-high/);
    const wtPath = join(fx.base, "repo-worktrees/change-prio-high");
    fx.runCli(["change", "stage", "--to", "execute"], { cwd: wtPath });
    fx.runCli(["change", "stage", "--to", "accept"], { cwd: wtPath });
    const prUrl = "https://github.com/org/repo/pull/201";
    fx.fake.setGhPr(prUrl, { state: "OPEN", isDraft: true, headRefName: "change/prio-high" });
    fx.runCli(["change", "register-pr", "--url", prUrl], { cwd: wtPath });
    fx.fake.mutateState((s) => {
      s.issues[highJson.multica.id].priority = "urgent";
    });
    fx.runCli(["change", "archive"], { cwd: wtPath });
    const archivedDirs = execFileSync("ls", [join(wtPath, ".spectrail/docs/archive/changes")], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter((d) => d.endsWith("-prio-high"));
    assert.equal(archivedDirs.length, 1);
    const archivedJsonPath = join(wtPath, ".spectrail/docs/archive/changes", archivedDirs[0], "change.json");
    assert.equal(JSON.parse(readFileSync(archivedJsonPath, "utf8")).urgency, "urgent");

    // 6. Terminal archived Change (`merged`) is read-only and never overwritten by remote priority
    fx.fake.setGhPr(prUrl, { state: "MERGED", isDraft: false, headRefName: "change/prio-high" });
    fx.runCli(["status"], { cwd: wtPath });
    assert.equal(JSON.parse(readFileSync(archivedJsonPath, "utf8")).status, "merged");
    fx.fake.mutateState((s) => {
      s.issues[highJson.multica.id].priority = "low";
    });
    writeFileSync(join(wtPath, ".spectrail/docs/archive/changes", archivedDirs[0], "note.md"), "Post merge note.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", `change/${archivedDirs[0]}`, "-m", "note on merged"], { cwd: wtPath });
    assert.equal(JSON.parse(readFileSync(archivedJsonPath, "utf8")).urgency, "urgent");

    // 7. Terminal archived Change (`cancelled`) is read-only and never overwritten by remote priority
    fx.runCli(["change", "create", "--id", "prio-cancel", "--title", "Cancelled", "--urgency", "high"]);
    writeFileSync(join(fx.docDir, "changes/prio-cancel/requirement.md"), "Cancel.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/prio-cancel", "-m", "publish cancel"]);
    const cancelJson0 = JSON.parse(readFileSync(join(fx.docDir, "changes/prio-cancel/change.json"), "utf8"));
    fx.runCli(["change", "cancel", "--id", "prio-cancel", "--mode", "keep", "--reason", "not needed"]);
    const cancelArchiveDir = execFileSync("ls", [join(fx.docDir, "archive/changes")], { encoding: "utf8" })
      .trim()
      .split("\n")
      .find((d) => d.endsWith("-prio-cancel"));
    assert.ok(cancelArchiveDir);
    const cancelJsonPath = join(fx.docDir, "archive/changes", cancelArchiveDir, "change.json");
    fx.fake.mutateState((s) => {
      s.issues[cancelJson0.multica.id].priority = "low";
    });
    writeFileSync(join(fx.docDir, "archive/changes", cancelArchiveDir, "note.md"), "Post cancel note.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", `change/${cancelArchiveDir}`, "-m", "note on cancelled"]);
    assert.equal(JSON.parse(readFileSync(cancelJsonPath, "utf8")).urgency, "high");
  } finally {
    fx.cleanup();
  }
});

test("cli change update --urgency: instant push, conflict guard, --force override, mixed sync, failure rollback, and unbound fallback", () => {
  const fx = setupFixture();
  try {
    // 0. Without multica.json -> pure local update, zero multica calls
    fx.runCli(["change", "create", "--id", "local-only", "--title", "Local Only"]);
    fx.runCli(["change", "update", "--id", "local-only", "--urgency", "high"]);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/local-only/change.json"), "utf8")).urgency, "high");
    assert.equal(fx.fake.readState().calls.length, 0);
    assert.notEqual(git(fx.docDir, ["status", "--porcelain"]), "");
    fx.runCli(["doc", "publish", "--scope", "change/local-only", "-m", "publish local only"]);

    // Configure multica.json
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);

    // 1. Unbound change -> pure local update without auto-push
    fx.runCli(["change", "create", "--id", "unbound-ch", "--title", "Unbound"]);
    fx.runCli(["change", "update", "--id", "unbound-ch", "--urgency", "low"]);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/unbound-ch/change.json"), "utf8")).urgency, "low");
    assert.match(git(fx.docDir, ["status", "--porcelain"]), /unbound-ch/);

    // 2. Bound change in sync -> immediate update (with --no-start) + auto-commit & push
    fx.runCli(["change", "create", "--id", "sync-ch", "--title", "Sync Change", "--urgency", "normal"]);
    writeFileSync(join(fx.docDir, "changes/sync-ch/requirement.md"), "Sync req.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/sync-ch", "-m", "publish sync-ch"]);
    const syncJson0 = JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8"));
    const issueId = syncJson0.multica.id;
    assert.equal(fx.fake.readState().issues[issueId].priority, "medium");

    const updOk = fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "urgent"]);
    assert.match(updOk.stdout, /已同步推送/);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8")).urgency, "urgent");
    assert.equal(fx.fake.readState().issues[issueId].priority, "urgent");
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch"]), "");
    assert.match(git(fx.docDir, ["status", "--porcelain"]), /unbound-ch/);

    // Clear with --urgency "" -> Multica priority becomes "none"
    fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", ""]);
    const clearedLocal = JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8"));
    assert.equal(Object.prototype.hasOwnProperty.call(clearedLocal, "urgency"), false);
    assert.equal(fx.fake.readState().issues[issueId].priority, "none");
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch"]), "");

    // 3. Conflict without --force -> GATE_FAILED, quoted --urgency "" hints, zero local/remote mutation
    fx.fake.mutateState((s) => {
      s.issues[issueId].priority = "high";
    });
    const conflictClear = fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", ""], { expectFail: true });
    assert.match(conflictClear.stderr + conflictClear.stdout, /不一致|GATE_FAILED/);
    assert.match(conflictClear.stderr + conflictClear.stdout, /--urgency "" --force/);
    assert.equal(fx.fake.readState().issues[issueId].priority, "high");
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch"]), "");

    // Accept/overwrite with --force (local already unset, remote drifted to high -> force push "none", no empty commit)
    const headBeforeNoDiffForce = git(fx.docDir, ["rev-parse", "HEAD"]);
    fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "", "--force"]);
    assert.equal(fx.fake.readState().issues[issueId].priority, "none");
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), headBeforeNoDiffForce);

    // 4. Conflict with local diff + --force -> overwrites remote and pushes
    fx.fake.mutateState((s) => {
      s.issues[issueId].priority = "urgent";
    });
    fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "low", "--force"]);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8")).urgency, "low");
    assert.equal(fx.fake.readState().issues[issueId].priority, "low");
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch"]), "");

    // 5. Mixed update (--title + --parent + --urgency) syncs both priority AND title/parent via syncMulticaEntities
    fx.runCli(["change", "create", "--id", "parent-ch", "--title", "Parent Change"]);
    writeFileSync(join(fx.docDir, "changes/parent-ch/requirement.md"), "Parent.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/parent-ch", "-m", "publish parent"]);
    const parentJson = JSON.parse(readFileSync(join(fx.docDir, "changes/parent-ch/change.json"), "utf8"));

    fx.runCli([
      "change",
      "update",
      "--id",
      "sync-ch",
      "--title",
      "Sync Renamed",
      "--parent",
      "parent-ch",
      "--urgency",
      "high",
    ]);
    const stMixed = fx.fake.readState();
    assert.equal(stMixed.issues[issueId].priority, "high");
    assert.equal(stMixed.issues[issueId].title, "Sync Renamed");
    assert.equal(stMixed.issues[issueId].parent_issue_id, parentJson.multica.id);
    assert.deepEqual(JSON.parse(readFileSync(join(fx.docDir, "changes/parent-ch/change.json"), "utf8")).children, ["sync-ch"]);
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch", "changes/parent-ch"]), "");

    // 6. Failure rollback + lock: get-error fails closed and locks; unlock via verify -> update-error rolls back child AND parent children!
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");
    fx.fake.mutateState((s) => {
      s.failMode = "get-error";
    });
    const getFail = fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "urgent"], { expectFail: true });
    assert.match(getFail.stderr + getFail.stdout, /PLATFORM_ERROR|核对 Multica 优先级/);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8")).urgency, "high");
    assert.ok(existsSync(lockPath), "get-error must create Multica lock file");

    // Verify locked until multica verify passes
    const blockedAfterGet = fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "urgent", "--json"], { expectFail: true });
    assert.equal(JSON.parse(blockedAfterGet.stdout).error.code, "MULTICA_BLOCKED");
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    assert.equal(existsSync(lockPath), false);

    fx.fake.mutateState((s) => {
      s.failMode = "update-error";
    });
    const updFail = fx.runCli(
      ["change", "update", "--id", "sync-ch", "--parent", "", "--urgency", "urgent"],
      { expectFail: true },
    );
    assert.match(updFail.stderr + updFail.stdout, /PLATFORM_ERROR|更新 Multica 优先级/);
    assert.ok(existsSync(lockPath), "update-error must create Multica lock file");
    const rolledChild = JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8"));
    const rolledParent = JSON.parse(readFileSync(join(fx.docDir, "changes/parent-ch/change.json"), "utf8"));
    assert.equal(rolledChild.urgency, "high");
    assert.equal(rolledChild.parent, "parent-ch");
    assert.deepEqual(rolledParent.children, ["sync-ch"]);
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch", "changes/parent-ch"]), "");

    // 6b. Reparent with target-branch reset + update-error fails BEFORE touching remote branch and locks
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    git(fx.workDir, ["checkout", "-B", "tmp-parent-adv", "origin/change/parent-ch"]);
    writeFileSync(join(fx.workDir, "parent-adv.txt"), "adv\n", "utf8");
    git(fx.workDir, ["add", "parent-adv.txt"]);
    git(fx.workDir, ["commit", "-m", "advance parent branch"]);
    git(fx.workDir, ["push", "origin", "tmp-parent-adv:refs/heads/change/parent-ch"]);
    git(fx.workDir, ["checkout", "develop"]);
    git(fx.workDir, ["branch", "-D", "tmp-parent-adv"]);

    fx.runCli(["change", "create", "--id", "reparent-ch", "--title", "Reparent Ch", "--urgency", "normal"]);
    writeFileSync(join(fx.docDir, "changes/reparent-ch/requirement.md"), "Reparent.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/reparent-ch", "-m", "publish reparent-ch"]);
    const reparentJson0 = JSON.parse(readFileSync(join(fx.docDir, "changes/reparent-ch/change.json"), "utf8"));
    const remoteBranchBefore = git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/reparent-ch"]).split(/\s+/)[0];

    fx.fake.mutateState((s) => {
      s.failMode = "update-error";
    });
    const reparentFail = fx.runCli(
      ["change", "update", "--id", "reparent-ch", "--parent", "parent-ch", "--urgency", "urgent"],
      { expectFail: true },
    );
    assert.match(reparentFail.stderr + reparentFail.stdout, /PLATFORM_ERROR|更新 Multica 优先级/);
    assert.ok(existsSync(lockPath));
    const remoteBranchAfter = git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/reparent-ch"]).split(/\s+/)[0];
    assert.equal(remoteBranchAfter, remoteBranchBefore, "Remote branch must not be reset when priority update fails");
    assert.equal(fx.fake.readState().issues[reparentJson0.multica.id].priority, "medium");
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/reparent-ch/change.json"), "utf8")).urgency, "normal");
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/reparent-ch/change.json"), "utf8")).parent, undefined);

    // 7. Property-fallback binding (no change.json.multica): detects conflict (does NOT lock!), persists boundRef on --force
    fx.fake.mutateState((s) => {
      s.failMode = null;
      s.issues["iss-fallback-prop"] = {
        id: "iss-fallback-prop",
        identifier: "MUL-901",
        title: "Fallback Prop",
        description: "",
        description_revision: 1,
        status: "discuss",
        status_category: "backlog",
        priority: "urgent",
        parent_issue_id: null,
        project_id: "proj-change",
        blocked_by: [],
        labels: [],
        properties: { SpecTrail: "change/prop-fallback" },
        metadata: {},
        attachments: [],
        pr_auto_complete: "on",
      };
    });
    fx.runCli(["multica", "verify"]);
    fx.runCli(["change", "create", "--id", "prop-fallback", "--title", "Fallback Prop"]);
    const fbConflict = fx.runCli(["change", "update", "--id", "prop-fallback", "--urgency", "low"], { expectFail: true });
    assert.match(fbConflict.stderr + fbConflict.stdout, /MUL-901/);
    assert.equal(existsSync(lockPath), false, "Business priority conflict must NOT create a Multica failure lock file");
    fx.runCli(["change", "update", "--id", "prop-fallback", "--urgency", "low", "--force"]);
    const fbJson = JSON.parse(readFileSync(join(fx.docDir, "changes/prop-fallback/change.json"), "utf8"));
    assert.equal(fbJson.multica?.id, "iss-fallback-prop");
    assert.equal(fbJson.urgency, "low");
    assert.equal(fx.fake.readState().issues["iss-fallback-prop"].priority, "low");
  } finally {
    fx.cleanup();
  }
});

test("Multica sync links main PR before submodulePrs and keeps Change prAutoComplete on", () => {
  const fx = setupFixture();
  try {
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change", summaryDocs: ["requirement.md"] },
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "add multica config"]);

    // Enable submodules in workflow.json and record submodulePrs on a new Change.
    const wfPath = join(fx.workDir, ".spectrail/workflow.json");
    const wf = JSON.parse(readFileSync(wfPath, "utf8"));
    wf.submodules = { enabled: true };
    writeFileSync(wfPath, JSON.stringify(wf, null, 2) + "\n", "utf8");
    git(fx.workDir, ["add", ".spectrail/workflow.json"]);
    git(fx.workDir, ["commit", "-m", "enable submodules"]);
    git(fx.workDir, ["push", "origin", "develop"]);

    const mainPrUrl = "https://github.com/org/main/pull/50";
    const subPrUrl = "https://github.com/org/sub-a/pull/12";
    fx.runCli(["change", "create", "--id", "sub-mul", "--title", "Submodule Multica Test"]);
    const chJsonPath = join(fx.docDir, "changes/sub-mul/change.json");
    const ch = JSON.parse(readFileSync(chJsonPath, "utf8"));
    ch.pr = mainPrUrl;
    ch.submodulePrs = {
      "packages/sub-a": { pr: subPrUrl },
    };
    writeFileSync(chJsonPath, JSON.stringify(ch, null, 2) + "\n", "utf8");
    writeFileSync(join(fx.docDir, "changes/sub-mul/requirement.md"), "# Sub req\n", "utf8");

    // 1. When main PR link fails, doc publish fails closed, locks repo, does not commit, and does NOT link submodule PR.
    const docHeadBeforeLinkFail = git(fx.docDir, ["rev-parse", "HEAD"]);
    const linkFailRes = fx.runCli(["doc", "publish", "--scope", "change/sub-mul", "-m", "publish sub-mul fail main link"], {
      expectFail: true,
      extraEnv: { FAKE_MULTICA_FAIL_LINK_URL: mainPrUrl },
    });
    assert.match(linkFailRes.stderr + linkFailRes.stdout, /simulated link failure/);
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), docHeadBeforeLinkFail, "Doc repo must not commit on PR link failure");
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");
    assert.ok(existsSync(lockPath), "PR link failure must create Multica lock file");

    const afterFail = JSON.parse(readFileSync(chJsonPath, "utf8"));
    assert.ok(afterFail.multica?.id, "Created issue ref is retained locally for idempotent retry");
    const issue = fx.fake.readState().issues[afterFail.multica.id];
    assert.equal(issue.pr_auto_complete, "on");
    assert.match(issue.description, /packages\/sub-a/);
    assert.match(issue.description, /https:\/\/github\.com\/org\/sub-a\/pull\/12/);
    assert.deepEqual(fx.fake.readState().prs[afterFail.multica.id] ?? [], []);

    // 2. Unlock via multica verify, then retry doc publish -> both PRs are linked with main PR first (reusing issue without duplicate).
    const issueCountBeforeRetry = Object.keys(fx.fake.readState().issues).length;
    fx.runCli(["multica", "verify"]);
    assert.equal(existsSync(lockPath), false);
    fx.runCli(["doc", "publish", "--scope", "change/sub-mul", "-m", "retry sub-mul link"]);
    assert.equal(Object.keys(fx.fake.readState().issues).length, issueCountBeforeRetry, "Retry must reuse existing issue");
    const linked = fx.fake.readState().prs[afterFail.multica.id] ?? [];
    assert.deepEqual(linked, [mainPrUrl, subPrUrl]);
  } finally {
    fx.cleanup();
  }
});

test("Multica circuit-breaker lock: cross-worktree & hook blocking, strict multica verify, secondary API failures, and non-blocking hints", () => {
  const fx = setupFixture();
  try {
    const AGENT_LABEL_ID = "lbl-agent";
    const BLOCKED_LABEL_ID = "lbl-blocked";
    // 1. Non-error business hints (unsynced dependsOn + local relative asset in acceptance.html + submodulePr without main PR) do NOT lock
    fx.runCli(["change", "create", "--id", "unsynced-dep", "--title", "Unsynced Dep"]);
    writeFileSync(join(fx.docDir, "changes/unsynced-dep/requirement.md"), "# Dep\n", "utf8");
    // Publish unsynced-dep BEFORE configuring multica.json so it has no Multica issue yet
    fx.runCli(["doc", "publish", "--scope", "change/unsynced-dep", "-m", "publish dep before multica"]);

    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-topic" },
            change: {
              projectId: "proj-change",
              agentLabelId: AGENT_LABEL_ID,
              blockedLabelId: BLOCKED_LABEL_ID,
            },
            spike: { projectId: "proj-spike" },
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");

    fx.runCli(["change", "create", "--id", "hint-child", "--title", "Hint Child", "--depends-on", "unsynced-dep"]);
    writeFileSync(join(fx.docDir, "changes/hint-child/requirement.md"), "# Hint Child\n", "utf8");
    writeFileSync(
      join(fx.docDir, "changes/hint-child/acceptance.html"),
      '<html><body><img src="./assets/local.png" /></body></html>',
      "utf8",
    );
    const hintChJsonPath = join(fx.docDir, "changes/hint-child/change.json");
    const hintCh = JSON.parse(readFileSync(hintChJsonPath, "utf8"));
    hintCh.submodulePrs = { "packages/sub": { pr: "https://github.com/org/sub/pull/1" } };
    writeFileSync(hintChJsonPath, JSON.stringify(hintCh, null, 2) + "\n", "utf8");
    const hintPub = fx.runCli(["doc", "publish", "--scope", "change/hint-child", "-m", "publish with business hints"]);
    assert.match(hintPub.stdout, /尚未同步到 Multica/);
    assert.match(hintPub.stdout, /本地相对路径资源/);
    assert.match(hintPub.stdout, /主仓 PR 尚未登记/);
    assert.equal(existsSync(lockPath), false, "Non-error business hints must NOT create lock file");

    // 2. Sibling worktree failure writes lock file to PRIMARY .spectrail/ and blocks primary, worktree, and pre-push hook!
    fx.runCli(["change", "handoff", "--id", "hint-child"]);
    const childWt = join(dirname(fx.workDir), "repo-worktrees/change-hint-child");
    fx.fake.mutateState((s) => {
      s.failMode = "label-error";
    });
    const labelFail = fx.runCli(["change", "stage", "--substage", "agent"], { cwd: childWt, expectFail: true });
    assert.match(labelFail.stderr + labelFail.stdout, /simulated multica label error/);
    assert.ok(existsSync(lockPath), "Failure inside sibling worktree must write lock file to primary .spectrail/");
    assert.equal(existsSync(join(childWt, ".spectrail/multica-sync-failed.json")), false, "Must not pollute sibling worktree .spectrail/");

    // Primary workspace, sibling worktree, and hook pre-push are all blocked; --help and version stay exempt
    for (const [args, cwd] of [
      [["status", "--json"], fx.workDir],
      [["status", "--json"], childWt],
      [["doc", "publish", "--json"], childWt],
      [["hook", "pre-push", "--json"], childWt],
    ]) {
      const res = fx.runCli(args, { cwd, expectFail: true });
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.error.code, "MULTICA_BLOCKED", `Expected MULTICA_BLOCKED for ${args.join(" ")}`);
      assert.match(parsed.error.message, /严禁跳过/);
    }
    fx.runCli(["version"], { cwd: childWt });
    fx.runCli(["--help"], { cwd: childWt });

    // 3. `cli multica verify` strictness: rejects --force/--skip, fails on nonexistent projectId or missing multica.json without removing lock
    const forceVerify = fx.runCli(["multica", "verify", "--force"], { expectFail: true });
    assert.match(forceVerify.stderr + forceVerify.stdout, /未知选项|--force/);
    assert.ok(existsSync(lockPath));

    fx.fake.mutateState((s) => {
      s.failMode = null;
      s.projects = ["proj-topic", "proj-change"]; // remove proj-spike so project get fails!
    });
    const badProjVerify = fx.runCli(["multica", "verify"], { expectFail: true });
    assert.match(badProjVerify.stderr + badProjVerify.stdout, /proj-spike/);
    assert.ok(existsSync(lockPath), "Nonexistent projectId must fail verify and keep lock");

    // Removing multica.json must NOT trick verify into unlocking
    const savedMultica = readFileSync(join(fx.docDir, "multica.json"), "utf8");
    rmSync(join(fx.docDir, "multica.json"));
    const missingCfgVerify = fx.runCli(["multica", "verify"], { expectFail: true });
    assert.match(missingCfgVerify.stderr + missingCfgVerify.stdout, /未找到/);
    assert.ok(existsSync(lockPath), "Missing multica.json must NOT unlock");
    writeFileSync(join(fx.docDir, "multica.json"), savedMultica, "utf8");

    // Also verify project-error fails verify and keeps lock
    fx.fake.mutateState((s) => {
      s.projects = ["proj-topic", "proj-change", "proj-spike"];
      s.failMode = "project-error";
    });
    const projErrVerify = fx.runCli(["multica", "verify"], { expectFail: true });
    assert.match(projErrVerify.stderr + projErrVerify.stdout, /simulated multica project get error/);
    assert.ok(existsSync(lockPath), "project-error must keep lock");

    // Restore valid project -> verify from symlinked sibling worktree outputs clean relative path (CR-002)
    fx.fake.mutateState((s) => {
      s.failMode = null;
      s.projects = ["proj-topic", "proj-change", "proj-spike"];
    });
    const symlinkChildWt = join(dirname(fx.workDir), "symlink-child-wt");
    symlinkSync(childWt, symlinkChildWt);
    const wtVerify = fx.runCli(["multica", "verify", "--json"], { cwd: symlinkChildWt });
    const wtVerifyJson = JSON.parse(wtVerify.stdout);
    assert.equal(wtVerifyJson.verified, true);
    assert.equal(wtVerifyJson.unlocked, true);
    assert.equal(wtVerifyJson.removedLocks.length, 1);
    assert.ok(!wtVerifyJson.removedLocks[0].startsWith("/"), "removedLocks must be relative paths");
    assert.equal(wtVerifyJson.removedLocks[0], "../../repo/.spectrail/multica-sync-failed.json");
    assert.equal(existsSync(lockPath), false);

    // Regression CR-001: 404 on label add during fast-path `change stage --substage agent` fails closed immediately (no fallthrough to full sync)
    writeFileSync(join(childWt, ".spectrail/docs/changes/hint-child/change.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(join(childWt, ".spectrail/docs/changes/hint-child/change.json"), "utf8")), title: "Uncommitted Local Title" }, null, 2) + "\n",
      "utf8",
    );
    const callsBeforeLabel404 = fx.fake.readState().calls.length;
    fx.fake.mutateState((s) => {
      s.failMode = "label-404";
    });
    const label404Fail = fx.runCli(["change", "stage", "--substage", "agent"], { cwd: childWt, expectFail: true });
    assert.match(label404Fail.stderr + label404Fail.stdout, /label not found \(404\)/);
    assert.ok(existsSync(lockPath));
    const callsAfterLabel404 = fx.fake.readState().calls.slice(callsBeforeLabel404);
    assert.equal(
      callsAfterLabel404.some((c) => c.includes("update")),
      false,
      "Fast-path label 404 must NOT fall through to full syncMulticaEntities/update",
    );
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);

    // 4. Secondary API failures (property set on rename, metadata set on acceptance.html, list error on parent lookup) all lock & roll back!
    fx.runCli(["change", "create", "--id", "ren-a", "--title", "Ren A"]);
    writeFileSync(join(fx.docDir, "changes/ren-a/requirement.md"), "# Ren A\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/ren-a", "-m", "publish ren-a"]);
    fx.fake.mutateState((s) => {
      s.failMode = "property-error";
    });
    const renFail = fx.runCli(["change", "rename", "--id", "ren-a", "--to", "ren-b"], { expectFail: true });
    assert.match(renFail.stderr + renFail.stdout, /simulated multica property set error/);
    assert.ok(existsSync(lockPath));
    assert.ok(existsSync(join(fx.docDir, "changes/ren-a/change.json")), "Original Trail must be restored after rename failure");
    assert.equal(existsSync(join(fx.docDir, "changes/ren-b")), false);
    assert.equal(git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/ren-b"]), "", "New remote branch must be rolled back");

    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);

    // Metadata set failure on acceptance.html fails closed & locks
    writeFileSync(join(fx.docDir, "changes/ren-a/acceptance.html"), "<html><body>ok</body></html>", "utf8");
    const docHeadBeforeMeta = git(fx.docDir, ["rev-parse", "HEAD"]);
    fx.fake.mutateState((s) => {
      s.failMode = "metadata-error";
    });
    const metaFail = fx.runCli(["doc", "publish", "--scope", "change/ren-a", "-m", "publish acceptance meta fail"], { expectFail: true });
    assert.match(metaFail.stderr + metaFail.stdout, /simulated multica metadata set error/);
    assert.ok(existsSync(lockPath));
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), docHeadBeforeMeta);

    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);

    // Spike start failure rolls back branch + worktree + lock
    fx.fake.mutateState((s) => {
      s.failMode = "error";
    });
    const spikeFail = fx.runCli(["spike", "start", "--id", "sp-fail", "--title", "Spike Fail"], { expectFail: true });
    assert.match(spikeFail.stderr + spikeFail.stdout, /Multica 同步失败/);
    assert.ok(existsSync(lockPath));
    assert.equal(existsSync(join(fx.docDir, "spikes/sp-fail")), false);
    assert.equal(git(fx.workDir, ["ls-remote", "origin", "refs/heads/spike/sp-fail"]), "", "Spike remote branch must be rolled back");

    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);

    // Parent lookup list-error fails closed
    fx.fake.mutateState((s) => {
      s.failMode = "list-error";
    });
    writeFileSync(join(fx.docDir, "changes/hint-child/requirement.md"), "# Hint Child v2\n", "utf8");
    const listFail = fx.runCli(["doc", "publish", "--scope", "change/hint-child", "-m", "list error"], { expectFail: true });
    assert.match(listFail.stderr + listFail.stdout, /simulated multica issue list error/);
    assert.ok(existsSync(lockPath));
  } finally {
    fx.cleanup();
  }
});

test("Multica reordered flows: cancel --mode delete and status auto-merge sync Multica BEFORE mutating doc/branch", () => {
  const fx = setupFixture();
  try {
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            topic: { projectId: "proj-topic" },
            change: { projectId: "proj-change" },
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");

    // 1. change cancel --mode delete (Path A: untouched branch) fails Multica delete FIRST -> Trail, doc repo & remote branch intact!
    fx.runCli(["change", "create", "--id", "del-ch", "--title", "Delete Me"]);
    writeFileSync(join(fx.docDir, "changes/del-ch/requirement.md"), "# Delete Me\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/del-ch", "-m", "publish del-ch"]);
    const delChJson = JSON.parse(readFileSync(join(fx.docDir, "changes/del-ch/change.json"), "utf8"));
    const docHeadBeforeDel = git(fx.docDir, ["rev-parse", "HEAD"]);

    fx.fake.mutateState((s) => {
      s.failMode = "delete-error";
    });
    const delChFail = fx.runCli(["change", "cancel", "--id", "del-ch", "--mode", "delete"], { expectFail: true });
    assert.match(delChFail.stderr + delChFail.stdout, /simulated multica delete error/);
    assert.ok(existsSync(lockPath));
    assert.ok(existsSync(join(fx.docDir, "changes/del-ch/change.json")), "Change Trail must remain intact when Multica delete fails");
    assert.equal(git(fx.docDir, ["rev-parse", "HEAD"]), docHeadBeforeDel, "Doc repo must not commit deletion when Multica delete fails");
    assert.ok(git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/del-ch"]).length > 0, "Remote branch must remain intact");

    // Unlock and retry -> deletes cleanly
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    fx.runCli(["change", "cancel", "--id", "del-ch", "--mode", "delete"]);
    assert.equal(existsSync(join(fx.docDir, "changes/del-ch")), false);
    assert.equal(fx.fake.readState().issues[delChJson.multica.id], undefined);
    assert.equal(git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/del-ch"]), "");

    // 2. topic cancel --mode delete fails Multica delete FIRST -> local Topic Trail intact!
    fx.runCli(["topic", "create", "--id", "del-top", "--title", "Delete Topic", "--milestone", "m1"]);
    writeFileSync(join(fx.docDir, "topics/del-top/overview.md"), "# Topic\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "topic/del-top", "-m", "publish del-top"]);
    const delTopJson = JSON.parse(readFileSync(join(fx.docDir, "topics/del-top/topic.json"), "utf8"));

    fx.fake.mutateState((s) => {
      s.failMode = "delete-error";
    });
    const delTopFail = fx.runCli(["topic", "cancel", "--id", "del-top", "--mode", "delete"], { expectFail: true });
    assert.match(delTopFail.stderr + delTopFail.stdout, /simulated multica delete error/);
    assert.ok(existsSync(lockPath));
    assert.ok(existsSync(join(fx.docDir, "topics/del-top/topic.json")), "Topic Trail must remain intact when Multica delete fails");

    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    fx.runCli(["topic", "cancel", "--id", "del-top", "--mode", "delete"]);
    assert.equal(existsSync(join(fx.docDir, "topics/del-top")), false);
    assert.equal(fx.fake.readState().issues[delTopJson.multica.id], undefined);
    fx.runCli(["doc", "publish", "--scope", "topic/del-top", "-m", "publish topic deletion"]);

    // 3. cli status auto-merge syncs Multica BEFORE committing merged; on failure, exits 1, locks, and leaves change.json archived!
    fx.runCli(["change", "create", "--id", "merge-ch", "--title", "Merge Order Change"]);
    writeFileSync(join(fx.docDir, "changes/merge-ch/requirement.md"), "# Merge Order\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/merge-ch", "-m", "publish merge-ch"]);
    fx.runCli(["change", "handoff", "--id", "merge-ch"]);
    const mergeWt = join(dirname(fx.workDir), "repo-worktrees/change-merge-ch");
    fx.runCli(["change", "stage", "--to", "execute"], { cwd: mergeWt });
    fx.runCli(["doc", "publish", "-m", "to execute"], { cwd: mergeWt });
    writeFileSync(join(mergeWt, "feat.txt"), "hello\n", "utf8");
    git(mergeWt, ["add", "feat.txt"]);
    git(mergeWt, ["commit", "-m", "feat"]);
    git(mergeWt, ["push", "origin", "change/merge-ch"]);
    const prUrl = "https://github.com/org/repo/pull/777";
    fx.fake.setGhPr(prUrl, { state: "OPEN", isDraft: true, headRefName: "change/merge-ch" });
    fx.runCli(["change", "register-pr", "--url", prUrl], { cwd: mergeWt });
    fx.runCli(["change", "stage", "--to", "accept"], { cwd: mergeWt });
    fx.runCli(["doc", "publish", "-m", "ready to archive"], { cwd: mergeWt });

    // 3a. change archive Multica failure rolls back Trail move, keeps PR Draft, and writes lock!
    fx.fake.mutateState((s) => {
      s.failMode = "status-error";
    });
    const archiveFail = fx.runCli(["change", "archive"], { cwd: mergeWt, expectFail: true });
    assert.match(archiveFail.stderr + archiveFail.stdout, /simulated multica status error/);
    assert.ok(existsSync(lockPath), "archive Multica failure must create lock file");
    assert.ok(existsSync(join(mergeWt, ".spectrail/docs/changes/merge-ch/change.json")), "Active Trail must be restored on archive failure");
    const ghAfterArchiveFail = JSON.parse(readFileSync(join(dirname(fx.workDir), "gh-state.json"), "utf8"));
    assert.equal(ghAfterArchiveFail.prs[prUrl].isDraft, true, "PR must stay Draft when archive Multica sync fails");

    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    fx.runCli(["change", "archive"], { cwd: mergeWt });

    // 3b. Archive succeeded -> PR merged -> simulate Multica status-error during `cli status`
    fx.fake.setGhPr(prUrl, { state: "MERGED", isDraft: false, headRefName: "change/merge-ch" });
    fx.fake.mutateState((s) => {
      s.failMode = "status-error";
    });
    const statusFail = fx.runCli(["status"], { expectFail: true });
    assert.match(statusFail.stderr + statusFail.stdout, /simulated multica status error/);
    assert.ok(existsSync(lockPath), "status auto-merge failure must create lock file");

    // Verify archived change.json was NOT mutated to merged!
    const archivedDir = git(fx.docDir, ["ls-files", "archive/changes"])
      .split("\n")
      .find((p) => p.includes("merge-ch") && p.endsWith("/change.json"));
    assert.ok(archivedDir, "Expected archived change.json for merge-ch");
    const archivedJsonBefore = JSON.parse(readFileSync(join(fx.docDir, archivedDir), "utf8"));
    assert.equal(archivedJsonBefore.status, "archived", "change.json must stay archived when Multica done sync fails");

    // Recover & unlock -> `cli status` flips both Multica and doc repo cleanly!
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
    fx.runCli(["status"]);
    const archivedJsonAfter = JSON.parse(readFileSync(join(fx.docDir, archivedDir), "utf8"));
    assert.equal(archivedJsonAfter.status, "merged");
    assert.equal(fx.fake.readState().issues[archivedJsonAfter.multica.id].status, "done");

    // 4. Ambiguous >1 unclaimed property match on cancel --mode delete -> GATE_FAILED + lock + Trail intact
    fx.runCli(["change", "create", "--id", "ambig-del", "--title", "Ambiguous Delete"]);
    writeFileSync(join(fx.docDir, "changes/ambig-del/requirement.md"), "# Ambig\n", "utf8");
    // Commit ambig-del without multica ref directly in doc repo to simulate legacy/unbound tracked Trail
    git(fx.docDir, ["add", "changes/ambig-del"]);
    git(fx.docDir, ["commit", "-m", "add unbound ambig-del"]);
    git(fx.docDir, ["push", "origin", "main"]);
    fx.fake.mutateState((s) => {
      for (const id of ["iss-ambig-1", "iss-ambig-2"]) {
        s.issues[id] = {
          id,
          identifier: id.toUpperCase(),
          title: "Ambiguous Delete",
          description: "",
          description_revision: 1,
          status: "discuss",
          status_category: "backlog",
          parent_issue_id: null,
          project_id: "proj-change",
          blocked_by: [],
          labels: [],
          properties: { SpecTrail: "change/ambig-del" },
          metadata: {},
          attachments: [],
          pr_auto_complete: "on",
        };
      }
    });
    const ambigFail = fx.runCli(["change", "cancel", "--id", "ambig-del", "--mode", "delete", "--json"], { expectFail: true });
    assert.equal(JSON.parse(ambigFail.stdout).error.code, "GATE_FAILED");
    assert.ok(existsSync(lockPath), "Ambiguous multi-match delete must create lock file");
    assert.ok(existsSync(join(fx.docDir, "changes/ambig-del/change.json")), "Trail must remain intact on ambiguous delete failure");
  } finally {
    fx.cleanup();
  }
});

test("Multica sync uploads acceptance.html and acceptance.md independently with dual attachments, idempotency, and safe cleanup", () => {
  const fx = setupFixture();
  try {
    writeFileSync(
      join(fx.docDir, "multica.json"),
      JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change", summaryDocs: ["summary.md", "requirement.md"] },
          },
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);

    // 1. Change created with ONLY acceptance.md (and whitespace-only acceptance.html ignored)
    fx.runCli(["change", "create", "--id", "dual-acc", "--title", "Dual Acceptance Change"]);
    const trailDir = join(fx.docDir, "changes/dual-acc");
    writeFileSync(join(trailDir, "summary.md"), "Summary mentioning `!file[acceptance.md](/api/attachments/fake/download)`.\n", "utf8");
    writeFileSync(join(trailDir, "acceptance.html"), "   \n\t\n", "utf8");
    writeFileSync(
      join(trailDir, "acceptance.md"),
      "# 验收结论\n\n- 详见 [技术方案](./technical.md) 与 [报告](./acceptance.html)\n- 截图：![shot](./assets/shot.png)\n",
      "utf8",
    );

    const pub1 = fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "publish md-only acceptance"]);
    assert.match(pub1.stdout, /acceptance\.md.*本地相对路径资源.*shot\.png/);
    assert.doesNotMatch(pub1.stdout, /technical\.md|acceptance\.html.*本地相对路径/);

    const chJson = JSON.parse(readFileSync(join(trailDir, "change.json"), "utf8"));
    const issueId = chJson.multica.id;
    const st1 = fx.fake.readState();
    const iss1 = st1.issues[issueId];
    assert.equal(iss1.attachments.length, 1);
    assert.equal(iss1.attachments[0].filename, "acceptance.md");
    assert.match(iss1.description, /### 验收报告\n\n!file\[acceptance\.md\]\(\/api\/attachments\/att-1\/download\)/);
    assert.doesNotMatch(iss1.description, /### 验收报告\n\n\n/);
    assert.doesNotMatch(iss1.description, /!file\[acceptance\.html\]/);
    assert.ok(iss1.metadata.spectrail_acceptance_md_sha);
    assert.equal(iss1.metadata.spectrail_acceptance_md_card, "!file[acceptance.md](/api/attachments/att-1/download)");
    assert.equal(iss1.metadata.spectrail_acceptance_sha, undefined);

    // Verify metadata write order: card MUST be written BEFORE sha (commit marker)
    const metaCalls1 = st1.calls.filter((c) => c.includes("metadata") && c.includes("set") && c.includes(issueId));
    const cardIdx = metaCalls1.findIndex((c) => c.includes("spectrail_acceptance_md_card"));
    const shaIdx = metaCalls1.findIndex((c) => c.includes("spectrail_acceptance_md_sha"));
    assert.ok(cardIdx >= 0 && shaIdx > cardIdx, "card metadata must be written before sha metadata");

    // 2. No-op summary edit -> zero re-uploads of acceptance.md
    writeFileSync(join(trailDir, "summary.md"), "Updated summary.\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "update summary only"]);
    const st2 = fx.fake.readState();
    assert.equal(st2.issues[issueId].attachments.length, 1);
    assert.match(st2.issues[issueId].description, /!file\[acceptance\.md\]\(\/api\/attachments\/att-1\/download\)/);

    // 3. Substage fast path does NOT read/leak uncommitted local acceptance.md edits
    writeFileSync(join(trailDir, "acceptance.md"), "# UNPUBLISHED MD DRAFT\n", "utf8");
    const callsBeforeSubstage = fx.fake.readState().calls.length;
    fx.runCli(["change", "stage", "--id", "dual-acc", "--substage", "agent"]);
    const stSub = fx.fake.readState();
    assert.equal(stSub.issues[issueId].attachments.length, 1, "substage fast path must not upload uncommitted acceptance.md");
    assert.equal(
      stSub.calls.slice(callsBeforeSubstage).some((c) => c.includes("--attachment")),
      false,
    );
    fx.runCli(["change", "stage", "--id", "dual-acc", "--substage", "none"]);

    // 4. Add real acceptance.html AND update acceptance.md in the same publish -> single `issue update` with 2 `--attachment` flags
    writeFileSync(join(trailDir, "acceptance.html"), "<html><body><h1>HTML PASS</h1></body></html>\n", "utf8");
    writeFileSync(join(trailDir, "acceptance.md"), "# 验收结论 v2\n\n- 详见 [黑盒报告](./acceptance.html)\n", "utf8");
    const callsBeforeDual = fx.fake.readState().calls.length;
    const pubDual = fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "add html and update md"]);
    assert.doesNotMatch(pubDual.stdout, /本地相对路径资源/, "regular doc link ./acceptance.html must not trigger relative media warning");
    const stDual = fx.fake.readState();
    const issDual = stDual.issues[issueId];
    assert.equal(issDual.attachments.length, 3);
    const dualUpdateCalls = stDual.calls
      .slice(callsBeforeDual)
      .filter((c) => c.includes("issue") && c.includes("update") && c.includes("--attachment"));
    assert.equal(dualUpdateCalls.length, 1, "both changed files must upload in a single issue update call");
    assert.equal(
      dualUpdateCalls[0].filter((tok) => tok === "--attachment").length,
      2,
      "single issue update must pass two --attachment flags",
    );
    assert.match(issDual.description, /!file\[acceptance\.html\]\(\/api\/attachments\/att-2\/download\)/);
    assert.match(issDual.description, /!file\[acceptance\.md\]\(\/api\/attachments\/att-3\/download\)/);
    assert.ok(
      issDual.description.indexOf("!file[acceptance.html]") < issDual.description.indexOf("!file[acceptance.md]"),
      "acceptance.html must render before acceptance.md",
    );
    assert.equal(issDual.metadata.spectrail_acceptance_card, "!file[acceptance.html](/api/attachments/att-2/download)");
    assert.equal(issDual.metadata.spectrail_acceptance_md_card, "!file[acceptance.md](/api/attachments/att-3/download)");

    // 5. Modify ONLY acceptance.md -> uploads ONLY acceptance.md, keeping acceptance.html card untouched
    writeFileSync(join(trailDir, "acceptance.md"), "# 验收结论 v3\n", "utf8");
    const callsBeforeMdOnly = fx.fake.readState().calls.length;
    fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "update md only"]);
    const stMdOnly = fx.fake.readState();
    assert.equal(stMdOnly.issues[issueId].attachments.length, 4);
    const mdOnlyUpdateCalls = stMdOnly.calls
      .slice(callsBeforeMdOnly)
      .filter((c) => c.includes("issue") && c.includes("update") && c.includes("--attachment"));
    assert.equal(mdOnlyUpdateCalls.length, 1);
    assert.equal(mdOnlyUpdateCalls[0].filter((tok) => tok === "--attachment").length, 1);
    assert.match(stMdOnly.issues[issueId].description, /!file\[acceptance\.html\]\(\/api\/attachments\/att-2\/download\)/);
    assert.match(stMdOnly.issues[issueId].description, /!file\[acceptance\.md\]\(\/api\/attachments\/att-4\/download\)/);

    // 6. Delete acceptance.html only -> removes html link/card, preserves acceptance.md with zero re-uploads
    rmSync(join(trailDir, "acceptance.html"));
    fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "delete html only"]);
    const stAfterDelHtml = fx.fake.readState();
    assert.equal(stAfterDelHtml.issues[issueId].attachments.length, 4);
    assert.doesNotMatch(stAfterDelHtml.issues[issueId].description, /acceptance\.html/);
    assert.match(stAfterDelHtml.issues[issueId].description, /### 验收报告\n\n!file\[acceptance\.md\]\(\/api\/attachments\/att-4\/download\)/);

    // 7. Delete acceptance.md as well -> removes entire `### 验收报告` section
    rmSync(join(trailDir, "acceptance.md"));
    fx.runCli(["doc", "publish", "--scope", "change/dual-acc", "-m", "delete md too"]);
    const stAfterDelAll = fx.fake.readState();
    assert.doesNotMatch(stAfterDelAll.issues[issueId].description, /### 验收报告/);
    assert.doesNotMatch(stAfterDelAll.issues[issueId].description, /!file\[acceptance\./);

    // 8. Fresh create with BOTH acceptance.html and acceptance.md -> single `issue create` with 2 `--attachment` flags
    fx.runCli(["change", "create", "--id", "both-on-create", "--title", "Both On Create"]);
    const bothDir = join(fx.docDir, "changes/both-on-create");
    writeFileSync(join(bothDir, "acceptance.html"), "<html><body>OK</body></html>\n", "utf8");
    writeFileSync(join(bothDir, "acceptance.md"), "# OK\n", "utf8");
    const callsBeforeCreateBoth = fx.fake.readState().calls.length;
    fx.runCli(["doc", "publish", "--scope", "change/both-on-create", "-m", "create with both acceptance docs"]);
    const stBothCreate = fx.fake.readState();
    const bothId = JSON.parse(readFileSync(join(bothDir, "change.json"), "utf8")).multica.id;
    const createCall = stBothCreate.calls
      .slice(callsBeforeCreateBoth)
      .find((c) => c.includes("issue") && c.includes("create"));
    assert.ok(createCall);
    assert.equal(createCall.filter((tok) => tok === "--attachment").length, 2);
    assert.equal(stBothCreate.issues[bothId].attachments.length, 2);
    assert.ok(stBothCreate.issues[bothId].metadata.spectrail_acceptance_sha);
    assert.ok(stBothCreate.issues[bothId].metadata.spectrail_acceptance_md_sha);
  } finally {
    fx.cleanup();
  }
});

test("Multica edit-description recovers from TipTap live serialization drift and fails closed safely", () => {
  const fx = setupFixture();
  try {
    writeFileSync(
      join(fx.docDir, "multica.json"),
      `${JSON.stringify(
        {
          schemaVersion: 2,
          serverUrl: "https://multica.example.com",
          workspaceId: "ws-1",
          workspaceSlug: "demo",
          bindingProperty: "SpecTrail",
          projects: {
            change: { projectId: "proj-change", summaryDocs: ["summary.md", "requirement.md"] },
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    fx.runCli(["doc", "publish", "--scope", "multica", "-m", "configure multica"]);

    fx.runCli(["change", "create", "--id", "live-drift", "--title", "Live Drift Test"]);
    const trailDir = join(fx.docDir, "changes/live-drift");
    writeFileSync(join(trailDir, "summary.md"), "# 摘要 v1\n\n初始内容。\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "initial publish"]);

    const changeJson = JSON.parse(readFileSync(join(trailDir, "change.json"), "utf8"));
    const issueId = changeJson.multica.id;
    const lockPath = join(fx.workDir, ".spectrail/multica-sync-failed.json");

    // 1. Simulate real TipTap/Yjs drift: DB (`issue get`) holds legacy bare MR URL while live Yjs
    //    escaped underscores (`merge\_requests`) and wrapped it as an auto-link, with human notes
    //    both above and below `## SpecTrail` plus a trailing stderr warning line.
    const dbDesc = [
      "人类上方说明：不要改动。",
      "",
      "## SpecTrail",
      "",
      "- **分支**：`change/live-drift`",
      "- **PR**：https://git.example.com/org/repo/merge_requests/176",
      "",
      "### 摘要（summary.md）",
      "",
      "# 摘要 v1",
      "",
      "初始内容。",
      "",
      "*Managed by SpecTrail*",
      "",
      "人类下方补充：同样保留。",
    ].join("\n");
    const liveDesc = dbDesc.replace(
      "- **PR**：https://git.example.com/org/repo/merge_requests/176",
      "- **PR**：[https://git.example.com/org/repo/merge\\_requests/176](https://git.example.com/org/repo/merge_requests/176)",
    );
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveDescription = liveDesc;
      s.issues[issueId].liveDescriptionRevision = 3;
      s.issues[issueId].liveStderrSuffix = "CLI package version reporting failed; daemon remains running";
    });

    changeJson.pr = "https://git.example.com/org/repo/merge_requests/176";
    writeFileSync(join(trailDir, "change.json"), `${JSON.stringify(changeJson, null, 2)}\n`, "utf8");
    writeFileSync(join(trailDir, "summary.md"), "# 摘要 v2\n\n归档前更新。\n", "utf8");

    const callsBefore1 = fx.fake.readState().calls.length;
    fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "heal TipTap bare URL drift"]);
    const stAfter1 = fx.fake.readState();
    assert.equal(existsSync(lockPath), false, "live retry recovery must NOT write circuit-breaker lock");
    const editCalls1 = stAfter1.calls.slice(callsBefore1).filter((c) => c.includes("edit-description"));
    assert.equal(editCalls1.length, 2, "must fail once on stale DB text and succeed on 2nd call with live text");
    assert.ok(stAfter1.issues[issueId].description.includes("人类上方说明：不要改动。"));
    assert.ok(stAfter1.issues[issueId].description.includes("人类下方补充：同样保留。"));
    assert.ok(
      stAfter1.issues[issueId].description.includes("- **PR**：[!176](https://git.example.com/org/repo/merge_requests/176)"),
      "PR line must be rewritten to explicit Markdown link",
    );
    assert.ok(stAfter1.issues[issueId].description.includes("# 摘要 v2"));

    // 2. Live content ALREADY matches target managed block (stale DB vs already-synced live) -> 1 failed edit, 0 extra writes.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveStderrSuffix = undefined;
    });
    writeFileSync(join(trailDir, "notes.txt"), "touch trail to force publish\n", "utf8");
    const callsBefore2 = fx.fake.readState().calls.length;
    fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "no-op when live already matches"]);
    const stAfter2 = fx.fake.readState();
    assert.equal(existsSync(lockPath), false);
    const editCalls2 = stAfter2.calls.slice(callsBefore2).filter((c) => c.includes("edit-description"));
    const updateDescCalls2 = stAfter2.calls
      .slice(callsBefore2)
      .filter((c) => c.includes("update") && c.includes("--description-file"));
    assert.equal(editCalls2.length, 1, "must not retry when live managed block already matches");
    assert.equal(updateDescCalls2.length, 0);

    // 3. Managed block deleted in live Yjs (still present in DB) + server returns actual_revision ->
    //    falls back once to `issue update --description-file --description-base-revision <actual_revision>`.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveDescription = "用户在 live 页面清除了受管块，仅保留此正文。";
      s.issues[issueId].liveDescriptionRevision = 9;
    });
    writeFileSync(join(trailDir, "summary.md"), "# 摘要 v3\n\n重新附回受管块。\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "fallback when live block deleted"]);
    const stAfter3 = fx.fake.readState();
    assert.equal(existsSync(lockPath), false);
    assert.equal(stAfter3.issues[issueId].lastBaseRevision, 9, "must pass server actual_revision, not DB revision");
    assert.ok(stAfter3.issues[issueId].description.includes("用户在 live 页面清除了受管块，仅保留此正文。"));
    assert.ok(stAfter3.issues[issueId].description.includes("# 摘要 v3"));

    // 4. Duplicate identical managed blocks in live Yjs (`ambiguous`) + valid actual_revision ->
    //    falls back cleanly via `--description-base-revision <actual_revision>`.
    const dupBlock = [
      "## SpecTrail",
      "",
      "- **分支**：`change/live-drift`",
      "",
      "*Managed by SpecTrail*",
    ].join("\n");
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dupBlock;
      s.issues[issueId].liveDescription = `前文。\n\n${dupBlock}\n\n中间。\n\n${dupBlock}`;
      s.issues[issueId].liveDescriptionRevision = 12;
    });
    writeFileSync(join(trailDir, "summary.md"), "# 摘要 v4\n\n重复块回退。\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "fallback on ambiguous duplicate blocks"]);
    const stAfter4 = fx.fake.readState();
    assert.equal(existsSync(lockPath), false);
    assert.equal(stAfter4.issues[issueId].lastBaseRevision, 12);
    assert.ok(stAfter4.issues[issueId].description.includes("前文。"));
    assert.ok(stAfter4.issues[issueId].description.includes("# 摘要 v4"));

    // 5. Missing `actual_revision` when live managed block is deleted -> MUST refuse stale DB revision fallback & fail closed.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveDescription = "live 无受管块且服务端未返回 actual_revision";
      s.issues[issueId].liveOmitActualRevision = true;
    });
    writeFileSync(join(trailDir, "summary.md"), "# 摘要 v5\n\n无 revision 应阻断。\n", "utf8");
    const callsBefore5 = fx.fake.readState().calls.length;
    const failNoRev = fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "fail closed without actual_revision"], {
      expectFail: true,
    });
    assert.equal(failNoRev.ok, false);
    assert.equal(existsSync(lockPath), true, "missing actual_revision must fail closed and write lock");
    const updateCalls5 = fx.fake
      .readState()
      .calls.slice(callsBefore5)
      .filter((c) => c.includes("update") && c.includes("--description-file"));
    assert.equal(updateCalls5.length, 0, "must NEVER call issue update with stale DB revision");
    fx.runCli(["multica", "verify"]);

    // 6. Retry exhaustion (> 2 concurrent drifts) -> stops at 3 total edit-description calls & fails closed.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveOmitActualRevision = false;
      s.issues[issueId].liveDescription = dbDesc;
      s.issues[issueId].liveDriftQueue = [
        dbDesc.replace("初始内容。", "并发改动 1"),
        dbDesc.replace("初始内容。", "并发改动 2"),
        dbDesc.replace("初始内容。", "并发改动 3"),
      ];
    });
    const callsBefore6 = fx.fake.readState().calls.length;
    const failExhausted = fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "exhaust retries"], {
      expectFail: true,
    });
    assert.equal(failExhausted.ok, false);
    assert.equal(existsSync(lockPath), true);
    const editCalls6 = fx.fake.readState().calls.slice(callsBefore6).filter((c) => c.includes("edit-description"));
    assert.equal(editCalls6.length, 3, "initial attempt + max 2 retries = 3 edit-description calls");
    // Confirm the error was NOT misclassified as notFound (lock code stays PLATFORM_ERROR and error detail preserved)
    const lock6 = JSON.parse(readFileSync(lockPath, "utf8"));
    assert.equal(lock6.code, "PLATFORM_ERROR");
    assert.match(lock6.message, /issue_description_edit_failed/);
    fx.runCli(["multica", "verify"]);

    // 7. Identical live block guard: if server rejects and returns a unique live block identical to
    //    the `--old` text already sent, `attemptedOldTexts` halts after 1 attempt instead of burning retries.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveDriftQueue = [];
      s.issues[issueId].liveDescription = dbDesc;
      s.issues[issueId].liveOmitActualRevision = false;
      s.issues[issueId].liveAlwaysReject = true;
    });
    const callsBefore7 = fx.fake.readState().calls.length;
    const failSameBlock = fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "guard identical block"], {
      expectFail: true,
    });
    assert.equal(failSameBlock.ok, false);
    assert.equal(existsSync(lockPath), true);
    const editCalls7 = fx.fake.readState().calls.slice(callsBefore7).filter((c) => c.includes("edit-description"));
    assert.equal(editCalls7.length, 1);
    fx.runCli(["multica", "verify"]);

    // 8. Non-description-match failure (e.g. HTTP 500) -> 1 edit-description attempt, 0 retries/update fallbacks, fail closed with lock.
    fx.fake.mutateState((s) => {
      s.issues[issueId].description = dbDesc;
      s.issues[issueId].liveAlwaysReject = false;
      s.failMode = "edit-description-error";
    });
    const callsBefore8 = fx.fake.readState().calls.length;
    const fail500 = fx.runCli(["doc", "publish", "--scope", "change/live-drift", "-m", "non-retryable 500 error"], {
      expectFail: true,
    });
    assert.equal(fail500.ok, false);
    assert.equal(existsSync(lockPath), true);
    const editCalls8 = fx.fake.readState().calls.slice(callsBefore8).filter((c) => c.includes("edit-description"));
    const updateCalls8 = fx.fake
      .readState()
      .calls.slice(callsBefore8)
      .filter((c) => c.includes("update") && c.includes("--description-file"));
    assert.equal(editCalls8.length, 1, "HTTP 500 must fail immediately without retries");
    assert.equal(updateCalls8.length, 0, "HTTP 500 must never fall back to issue update");
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
    fx.runCli(["multica", "verify"]);
  } finally {
    fx.cleanup();
  }
});
