import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  PlatformRegistry,
  detectWaitGraphCycle,
  formatBeijingDate,
  stripGitEnv,
  validateChange,
  validateSpike,
  validateTopic,
  validateWorkflow,
  withDocLock,
} from "../src/index.ts";

test("schema validators enforce schemaVersion 2 and reject legacy/invalid fields", () => {
  assert.deepEqual(
    validateWorkflow({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "docs/project/specs",
      documentRepo: { repository: "git@github.com:org/docs.git", branch: "main" },
    }),
    [],
  );

  // Rejects same integration/release branch and removed checkoutPath
  const badWf = validateWorkflow({
    schemaVersion: 2,
    integrationBranch: "main",
    releaseBranch: "main",
    openfolioUrl: "not-a-url",
    specsPath: "../escape",
    documentRepo: { repository: "", branch: "main", checkoutPath: ".spectrail/docs" },
  });
  assert.ok(badWf.length >= 4);

  // Topic without dedicated branch (default lightweight aggregation)
  assert.deepEqual(
    validateTopic({
      schemaVersion: 2,
      id: "login-stability",
      title: "登录稳定性治理",
      milestone: "故障连续两周归零",
      status: "active",
    }),
    [],
  );

  // Topic with dedicated branch
  assert.deepEqual(
    validateTopic({
      schemaVersion: 2,
      id: "auth-v2",
      title: "Auth v2",
      branch: "topic/auth-v2",
      milestone: "全量切流",
      status: "active",
      prs: ["https://github.com/org/repo/pull/200"],
    }),
    [],
  );

  // Change with previousPrs and 4-state status
  assert.deepEqual(
    validateChange({
      schemaVersion: 2,
      id: "token-rotate",
      title: "Token Rotate",
      branch: "change/token-rotate",
      stage: "archive",
      status: "merged",
      pr: "https://github.com/org/repo/pull/108",
      previousPrs: ["https://github.com/org/repo/pull/101"],
    }),
    [],
  );

  // Change rejects removed archive/tasks/timestamp fields
  const badCh = validateChange({
    schemaVersion: 2,
    id: "token-rotate",
    title: "Token Rotate",
    branch: "change/token-rotate",
    stage: "discuss",
    status: "active",
    archive: { path: "old" },
    createdAt: "2026-01-01",
  });
  assert.ok(badCh.some((e) => e.includes("archive")));
  assert.ok(badCh.some((e) => e.includes("createdAt")));

  // Spike: active forbids summary; settled/dropped requires summary
  assert.deepEqual(
    validateSpike({
      schemaVersion: 2,
      id: "ui-mock",
      title: "UI Prototype",
      branch: "spike/ui-mock",
      status: "active",
    }),
    [],
  );
  assert.ok(
    validateSpike({
      schemaVersion: 2,
      id: "ui-mock",
      title: "UI Prototype",
      branch: "spike/ui-mock",
      status: "active",
      summary: "should not exist",
    }).length > 0,
  );
  assert.ok(
    validateSpike({
      schemaVersion: 2,
      id: "ui-mock",
      title: "UI Prototype",
      branch: "spike/ui-mock",
      status: "settled",
    }).length > 0,
  );
});

test("formatBeijingDate always uses UTC+8 regardless of host timezone", () => {
  // 2026-12-15 15:59:59 UTC => 2026-12-15 23:59:59 UTC+8
  assert.equal(formatBeijingDate(new Date("2026-12-15T15:59:59Z")), "2026-12-15");
  // 2026-12-15 16:00:00 UTC => 2026-12-16 00:00:00 UTC+8
  assert.equal(formatBeijingDate(new Date("2026-12-15T16:00:00Z")), "2026-12-16");
});

test("detectWaitGraphCycle catches parent-child + dependsOn deadlocks", () => {
  const base = (id, extra = {}) => ({
    schemaVersion: 2,
    id,
    title: id,
    branch: `change/${id}`,
    stage: "discuss",
    status: "active",
    ...extra,
  });

  // Acyclic parent -> child + child2 dependsOn child1
  assert.equal(
    detectWaitGraphCycle([
      base("p", { children: ["c1", "c2"] }),
      base("c1", { parent: "p" }),
      base("c2", { parent: "p", dependsOn: ["c1"] }),
    ]),
    null,
  );

  // Deadlock: P waits for C, C dependsOn P
  const cycle1 = detectWaitGraphCycle([
    base("p", { children: ["c"] }),
    base("c", { parent: "p", dependsOn: ["p"] }),
  ]);
  assert.ok(cycle1 && cycle1[0] === cycle1[cycle1.length - 1] && cycle1.includes("p") && cycle1.includes("c"));

  // Multi-hop deadlock: P -> C -> G, G dependsOn P
  const cycle2 = detectWaitGraphCycle([
    base("p", { children: ["c"] }),
    base("c", { parent: "p", children: ["g"] }),
    base("g", { parent: "c", dependsOn: ["p"] }),
  ]);
  assert.ok(cycle2 && cycle2.includes("p") && cycle2.includes("c") && cycle2.includes("g"));

  // Mutual dependsOn cycle
  const cycle3 = detectWaitGraphCycle([
    base("a", { dependsOn: ["b"] }),
    base("b", { dependsOn: ["a"] }),
  ]);
  assert.ok(cycle3 && cycle3.includes("a") && cycle3.includes("b"));
});

test("PlatformRegistry allows downstream forks to plug in custom PR hosting adapters", async () => {
  const calls = [];
  const internalAdapter = {
    id: "internal-gitlab",
    matches: (url) => url.startsWith("https://git.internal.example/"),
    async getPrState(url) {
      calls.push(["get", url]);
      return { state: "MERGED", isDraft: false };
    },
    async setPrDraft(url, draft) {
      calls.push(["draft", url, draft]);
    },
  };

  const registry = new PlatformRegistry();
  registry.register(internalAdapter);

  const mrUrl = "https://git.internal.example/team/app/-/merge_requests/42";
  assert.equal(registry.resolve(mrUrl).id, "internal-gitlab");
  const st = await registry.getPrState(mrUrl, { cwd: process.cwd() });
  assert.equal(st.state, "MERGED");
  await registry.setPrDraft(mrUrl, true, { cwd: process.cwd() });
  assert.deepEqual(calls, [
    ["get", mrUrl],
    ["draft", mrUrl, true],
  ]);
});

test("stripGitEnv removes inherited code-repo Git variables", () => {
  const cleaned = stripGitEnv({
    PATH: "/usr/bin",
    GIT_DIR: "/code/.git",
    GIT_WORK_TREE: "/code",
    GIT_INDEX_FILE: "/code/.git/index",
    GIT_PREFIX: "src/",
    GIT_CONFIG_PARAMETERS: "'user.name=x'",
    GIT_CONFIG_COUNT: "1",
    GIT_SHALLOW_FILE: "/tmp/shallow",
  });
  assert.equal(cleaned.PATH, "/usr/bin");
  assert.equal(cleaned.GIT_DIR, undefined);
  assert.equal(cleaned.GIT_WORK_TREE, undefined);
  assert.equal(cleaned.GIT_INDEX_FILE, undefined);
  assert.equal(cleaned.GIT_PREFIX, undefined);
  assert.equal(cleaned.GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(cleaned.GIT_CONFIG_COUNT, undefined);
  assert.equal(cleaned.GIT_SHALLOW_FILE, undefined);
});

test("withDocLock supports re-entrancy and releases cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spectrail-lock-"));
  mkdirSync(join(dir, ".git"));
  try {
    const value = await withDocLock(dir, async () => {
      // Nested re-entrant call in same process must not deadlock.
      return withDocLock(dir, async () => 42);
    });
    assert.equal(value, 42);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
