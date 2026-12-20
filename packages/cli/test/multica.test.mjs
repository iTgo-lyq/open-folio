import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

if (args[0] !== "issue") {
  save();
  console.error("unsupported command: " + args.join(" "));
  process.exit(1);
}

const sub = args[1];

if (sub === "list") {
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
    iss.description = fs.readFileSync(descFile, "utf8");
    iss.description_revision += 1;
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
  if (!iss.description || !iss.description.includes(oldText)) {
    save();
    console.error("old text not found in description");
    process.exit(1);
  }
  iss.description = iss.description.replace(oldText, newText);
  iss.description_revision += 1;
  save();
  console.log(JSON.stringify(iss));
  process.exit(0);
}

if (sub === "property" && args[2] === "set") {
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

    // 3. Corrupted multica.json warns without blocking unrelated Trail publish
    fx.runCli(["change", "create", "--id", "other-change", "--title", "Other Change"]);
    writeFileSync(join(fx.docDir, "changes/other-change/requirement.md"), "# Other\n", "utf8");
    const okRes = fx.runCli(["doc", "publish", "--scope", "change/other-change", "-m", "unrelated trail"]);
    assert.match(okRes.stdout, /Multica 配置异常/);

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

    // 9. Multica error degrades non-blockingly (exit 0 + warning)
    fx.fake.mutateState((s) => {
      s.failMode = "error";
    });
    writeFileSync(join(fx.docDir, "changes/child-change/summary.md"), "Updated during outage.\n", "utf8");
    const degraded = fx.runCli(["doc", "publish", "--scope", "change/child-change", "-m", "publish during outage"]);
    assert.match(degraded.stdout, /Multica 同步警告/);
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

    // 6. Failure rollback: get-error fails closed without touching local JSON; update-error rolls back child AND parent children!
    fx.fake.mutateState((s) => {
      s.failMode = "get-error";
    });
    const getFail = fx.runCli(["change", "update", "--id", "sync-ch", "--urgency", "urgent"], { expectFail: true });
    assert.match(getFail.stderr + getFail.stdout, /PLATFORM_ERROR|核对 Multica 优先级/);
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8")).urgency, "high");

    fx.fake.mutateState((s) => {
      s.failMode = "update-error";
    });
    const updFail = fx.runCli(
      ["change", "update", "--id", "sync-ch", "--parent", "", "--urgency", "urgent"],
      { expectFail: true },
    );
    assert.match(updFail.stderr + updFail.stdout, /PLATFORM_ERROR|更新 Multica 优先级/);
    const rolledChild = JSON.parse(readFileSync(join(fx.docDir, "changes/sync-ch/change.json"), "utf8"));
    const rolledParent = JSON.parse(readFileSync(join(fx.docDir, "changes/parent-ch/change.json"), "utf8"));
    assert.equal(rolledChild.urgency, "high");
    assert.equal(rolledChild.parent, "parent-ch");
    assert.deepEqual(rolledParent.children, ["sync-ch"]);
    assert.equal(git(fx.docDir, ["status", "--porcelain", "--", "changes/sync-ch", "changes/parent-ch"]), "");

    // 6b. Reparent with target-branch reset + update-error rolls back remote branch CAS and preserves remote priority
    fx.fake.mutateState((s) => {
      s.failMode = null;
    });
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
    const remoteBranchAfter = git(fx.workDir, ["ls-remote", "origin", "refs/heads/change/reparent-ch"]).split(/\s+/)[0];
    assert.equal(remoteBranchAfter, remoteBranchBefore, "Remote branch CAS must roll back when priority update fails");
    assert.equal(fx.fake.readState().issues[reparentJson0.multica.id].priority, "medium");
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/reparent-ch/change.json"), "utf8")).urgency, "normal");
    assert.equal(JSON.parse(readFileSync(join(fx.docDir, "changes/reparent-ch/change.json"), "utf8")).parent, undefined);

    // 7. Property-fallback binding (no change.json.multica): detects conflict, persists boundRef on --force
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
    fx.runCli(["change", "create", "--id", "prop-fallback", "--title", "Fallback Prop"]);
    const fbConflict = fx.runCli(["change", "update", "--id", "prop-fallback", "--urgency", "low"], { expectFail: true });
    assert.match(fbConflict.stderr + fbConflict.stdout, /MUL-901/);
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

    // 1. When main PR link fails, submodule PR must NOT be linked.
    fx.runCli(["doc", "publish", "--scope", "change/sub-mul", "-m", "publish sub-mul fail main link"], {
      extraEnv: { FAKE_MULTICA_FAIL_LINK_URL: mainPrUrl },
    });
    const afterFail = JSON.parse(readFileSync(chJsonPath, "utf8"));
    assert.ok(afterFail.multica?.id);
    const issue = fx.fake.readState().issues[afterFail.multica.id];
    assert.equal(issue.pr_auto_complete, "on");
    assert.match(issue.description, /packages\/sub-a/);
    assert.match(issue.description, /https:\/\/github\.com\/org\/sub-a\/pull\/12/);
    assert.deepEqual(fx.fake.readState().prs[afterFail.multica.id] ?? [], []);

    // 2. Once main PR link succeeds on retry, both PRs are linked with main PR first.
    writeFileSync(join(fx.docDir, "changes/sub-mul/requirement.md"), "# Sub req v2\n", "utf8");
    fx.runCli(["doc", "publish", "--scope", "change/sub-mul", "-m", "retry sub-mul link"]);
    const linked = fx.fake.readState().prs[afterFail.multica.id] ?? [];
    assert.deepEqual(linked, [mainPrUrl, subPrUrl]);
  } finally {
    fx.cleanup();
  }
});
