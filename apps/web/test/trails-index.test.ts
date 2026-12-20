import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LIMITS, type PullRequestInfo, type Snapshot } from "../src/lib/model.ts";
import {
  buildArchiveList,
  buildGroupedActiveTrails,
  buildKanbanBoard,
  findTrail,
  readTrailsFilter,
  resolveLatestById,
} from "../src/lib/trails-view.ts";
import {
  changeStateSchema,
  parseWorkflowV2,
  spikeStateSchema,
  topicStateSchema,
} from "../src/server/schema.ts";
import { GitReader, parseGitAuthor } from "../src/server/git.ts";
import {
  DEFAULT_TRAIL_DOC_RULES,
  orderTrailDocuments,
  resolveTrailDocRules,
  trailDocLabel,
  validateTrailDocRules,
} from "../src/lib/trail-doc-rules.ts";
import {
  collectRegisteredPrUrls,
  indexTrails,
} from "../src/server/trails.ts";
import { SnapshotStore, sanitizeEmbedUrl } from "../src/server/store.ts";

const exec = promisify(execFile);

async function git(
  cwd: string,
  args: string[],
  env: Record<string, string | undefined> = {},
) {
  await exec("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alice Dev",
      GIT_AUTHOR_EMAIL: "424242+alice@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Alice Dev",
      GIT_COMMITTER_EMAIL: "424242+alice@users.noreply.github.com",
      ...env,
    },
  });
}

describe("SpecTrail v2 workflow schema", () => {
  it("accepts valid schemaVersion 2 workflow with optional mediaStorage and normalizes specsPath", () => {
    const parsed = parseWorkflowV2({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "/docs/project/specs/",
      mediaStorage: {
        provider: "r2",
        bucket: "open-folio-prototypes",
        publicBaseUrl: "https://pub-example.r2.dev",
      },
      documentRepo: {
        repository: "https://github.com/org/app-docs.git",
        branch: "main",
      },
    });
    assert.ok(parsed);
    assert.equal(parsed.specsPath, "docs/project/specs");
    assert.equal(parsed.mediaStorage?.provider, "r2");

    // Downstream custom provider fields pass through as long as provider is non-empty
    const custom = parseWorkflowV2({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "docs/specs",
      mediaStorage: {
        provider: "internal-tos",
        region: "cn-beijing",
        bucket: "team-media",
      },
      documentRepo: {
        repository: "https://github.com/org/app-docs.git",
        branch: "main",
      },
    });
    assert.ok(custom);
    assert.equal(custom.mediaStorage?.provider, "internal-tos");

    // Empty provider is rejected
    assert.equal(
      parseWorkflowV2({
        schemaVersion: 2,
        integrationBranch: "develop",
        releaseBranch: "master",
        openfolioUrl: "https://folio.example.com",
        specsPath: "docs/specs",
        mediaStorage: { provider: "   " },
        documentRepo: {
          repository: "https://github.com/org/app-docs.git",
          branch: "main",
        },
      }),
      null,
    );
  });

  it("rejects v1 schemaVersion 3 and same integration/release branch", () => {
    assert.equal(
      parseWorkflowV2({
        schemaVersion: 3,
        integrationBranch: "develop",
        releaseBranch: "master",
      }),
      null,
    );
    assert.equal(
      parseWorkflowV2({
        schemaVersion: 2,
        integrationBranch: "main",
        releaseBranch: "main",
        openfolioUrl: "https://folio.example.com",
        specsPath: "docs/specs",
        documentRepo: { repository: "https://github.com/org/docs.git", branch: "main" },
      }),
      null,
    );
  });
});

describe("parseGitAuthor", () => {
  it("extracts GitHub noreply subjectId and login", () => {
    assert.deepEqual(
      parseGitAuthor("Alice", "123456+alice-gh@users.noreply.github.com"),
      { name: "Alice", subjectId: "123456", login: "alice-gh" },
    );
    assert.deepEqual(parseGitAuthor("Bob", "bob@example.com"), { name: "Bob" });
  });
});

describe("GitReader + SnapshotStore + Trails unified views (end-to-end local Git)", () => {
  it("indexes code Specs and doc repo Topics/Changes/Spikes including archive duplicate IDs and assets", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "openfolio-v2-test-"));
    try {
      const codeRemote = join(tmp, "code-remote.git");
      const docRemote = join(tmp, "doc-remote.git");
      const codeWork = join(tmp, "code-work");
      const docWork = join(tmp, "doc-work");
      const cacheRoot = join(tmp, "cache");

      await mkdir(codeRemote);
      await mkdir(docRemote);
      await mkdir(codeWork);
      await mkdir(docWork);
      await git(codeRemote, ["init", "--bare"]);
      await git(docRemote, ["init", "--bare"]);

      // Setup code repo on develop branch with .spectrail/workflow.json & custom specsPath
      await git(codeWork, ["init", "-b", "develop"]);
      await mkdir(join(codeWork, ".spectrail"), { recursive: true });
      await writeFile(
        join(codeWork, ".spectrail/workflow.json"),
        JSON.stringify({
          schemaVersion: 2,
          integrationBranch: "develop",
          releaseBranch: "master",
          openfolioUrl: "https://folio.example.com",
          specsPath: "specs",
          documentRepo: {
            repository: `file://${docRemote}`,
            branch: "main",
          },
        }),
      );
      await mkdir(join(codeWork, "specs/auth/login"), { recursive: true });
      await writeFile(
        join(codeWork, "specs/auth/login/spec.md"),
        "# 登录能力\n\n## 会话规则\n\n支持账号密码与多 Token。\n",
      );
      await git(codeWork, ["add", "."]);
      await git(codeWork, ["commit", "-m", "init code"]);
      await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
      await git(codeWork, ["push", "-u", "origin", "develop"]);

      // Setup doc repo on main branch with Topic, parent+child Changes, pending-merge Change, duplicate archived ID, and Spike with SVG screenshot
      await git(docWork, ["init", "-b", "main"]);
      await mkdir(join(docWork, "topics/auth-v2"), { recursive: true });
      await writeFile(
        join(docWork, "topics/auth-v2/topic.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "auth-v2",
          title: "认证体系升级",
          branch: "topic/auth-v2",
          milestone: "全量切流稳定一周",
          status: "active",
          prs: ["https://github.com/org/app/pull/200"],
        }),
      );
      await writeFile(
        join(docWork, "topics/auth-v2/overview.md"),
        "# 认证升级总览\n\n参考 `specs/auth/login/spec.md`。\n",
      );

      await mkdir(join(docWork, "changes/token-core"), { recursive: true });
      await writeFile(
        join(docWork, "changes/token-core/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "token-core",
          title: "Token 核心重构",
          topic: "auth-v2",
          children: ["token-rotate"],
          spikes: ["ui-mock"],
          branch: "change/token-core",
          stage: "execute",
          status: "active",
          pr: "https://github.com/org/app/pull/101",
          types: ["新功能", "安全"],
          urgency: "high",
        }),
      );
      await writeFile(
        join(docWork, "changes/token-core/requirement.md"),
        "# Token 核心重构\n\n覆盖 `specs/auth/login/spec.md`。\n",
      );

      await mkdir(join(docWork, "changes/token-rotate"), { recursive: true });
      await writeFile(
        join(docWork, "changes/token-rotate/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "token-rotate",
          title: "Refresh Token 轮换",
          topic: "auth-v2",
          parent: "token-core",
          branch: "change/token-rotate",
          stage: "accept",
          status: "active",
        }),
      );

      // Pending merge archived change (still shows in 进行中!)
      await mkdir(join(docWork, "archive/changes/2026-12-15-pending-fix"), {
        recursive: true,
      });
      await writeFile(
        join(docWork, "archive/changes/2026-12-15-pending-fix/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "pending-fix",
          title: "紧急会话修复",
          branch: "change/pending-fix",
          stage: "archive",
          status: "archived",
          pr: "https://github.com/org/app/pull/102",
          urgency: "urgent",
        }),
      );

      // Merged historical change reusing the same ID as active `token-core`
      await mkdir(join(docWork, "archive/changes/2026-11-01-token-core"), {
        recursive: true,
      });
      await writeFile(
        join(docWork, "archive/changes/2026-11-01-token-core/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "token-core",
          title: "Token 初版设计",
          topic: "auth-v2",
          branch: "change/token-core",
          stage: "archive",
          status: "merged",
          pr: "https://github.com/org/app/pull/55",
        }),
      );

      // Active spike attached to change with SVG asset
      await mkdir(join(docWork, "spikes/ui-mock/assets"), { recursive: true });
      await writeFile(
        join(docWork, "spikes/ui-mock/spike.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "ui-mock",
          title: "登录页新版原型",
          topic: "auth-v2",
          change: "token-core",
          branch: "spike/ui-mock",
          status: "active",
        }),
      );
      await writeFile(
        join(docWork, "spikes/ui-mock/notes.md"),
        "# 探索笔记\n\n单栏卡片布局更清爽。\n",
      );
      await writeFile(
        join(docWork, "spikes/ui-mock/assets/login.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>',
      );

      // Standalone active spike
      await mkdir(join(docWork, "spikes/perf-probe"), { recursive: true });
      await writeFile(
        join(docWork, "spikes/perf-probe/spike.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "perf-probe",
          title: "缓存性能探针",
          branch: "spike/perf-probe",
          status: "active",
        }),
      );

      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "init docs"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      // Run SnapshotStore refresh
      const store = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async (_cfg, signal) => ({
            reader: new GitReader(join(dir, "..", "docs.git"), `file://${docRemote}`, signal),
            repositoryKey: "doc-repo-key",
          });
          return reader;
        },
        "test-workspace",
      );

      const prFixtures = new Map<string, PullRequestInfo>([
        [
          "https://github.com/org/app/pull/101",
          {
            url: "https://github.com/org/app/pull/101",
            diffUrl: "https://github.com/org/app/pull/101/files",
            number: 101,
            title: "feat: token core",
            state: "draft",
            baseBranch: "topic/auth-v2",
            headBranch: "change/token-core",
          },
        ],
        [
          "https://github.com/org/app/pull/102",
          {
            url: "https://github.com/org/app/pull/102",
            diffUrl: "https://github.com/org/app/pull/102/files",
            number: 102,
            title: "fix: session",
            state: "open",
            embedUrl: "https://internal-git.example.com/embed/pr/102",
          },
        ],
      ]);

      const outcome = await store.refresh(
        {
          id: "repo-1",
          name: "org/app",
          repositoryUrl: "https://github.com/org/app",
          integrationBranch: "develop",
        },
        DEFAULT_LIMITS,
        {
          signal: new AbortController().signal,
          beforePublish: async () => {},
          resolvePullRequests: async () => prFixtures,
        },
      );
      const snap: Snapshot = outcome.snapshot;
      assert.equal(outcome.docStatus, "refreshed");

      // Verify Specs
      assert.equal(snap.specs.length, 1);
      assert.equal(snap.specs[0].id, "auth/login");
      assert.equal(snap.specs[0].title, "登录能力");
      assert.ok((snap.specRelatedTrails["auth/login"] ?? []).length >= 2);

      // Verify duplicate ID disambiguation (active token-core + archived 2026-11-01-token-core)
      assert.equal(snap.changes.length, 4);
      const activeTokenCore = findTrail(snap, "token-core");
      assert.equal(activeTokenCore?.key, "change:active:token-core");
      const archivedTokenCore = findTrail(snap, "change:archive:2026-11-01-token-core");
      assert.equal(archivedTokenCore?.title, "Token 初版设计");

      // Verify PR resolution including optional embedUrl extension point
      const pendingFix = snap.changes.find((c) => c.id === "pending-fix")!;
      assert.equal(pendingFix.pr?.embedUrl, "https://internal-git.example.com/embed/pr/102");
      assert.equal(pendingFix.pr?.state, "open");

      // Verify Spike assets
      const uiMock = snap.spikes.find((s) => s.id === "ui-mock")!;
      assert.equal(uiMock.assets.length, 1);
      assert.equal(uiMock.assets[0].relPath, "assets/login.svg");
      assert.equal(uiMock.assets[0].mime, "image/svg+xml");

      // Verify Git author attribution
      assert.equal(uiMock.creator?.subjectId, "424242");
      assert.equal(uiMock.creator?.login, "alice");

      // Verify Unified Trails Grouped Active View
      const defaultFilter = readTrailsFilter({});
      const grouped = buildGroupedActiveTrails(snap, defaultFilter, {
        subjectId: "424242",
        login: "alice",
      });
      assert.equal(grouped.topicGroups.length, 1);
      const authGroup = grouped.topicGroups[0];
      assert.equal(authGroup.topic.id, "auth-v2");
      assert.equal(authGroup.changeForest.length, 1); // token-core is root, token-rotate nested under it!
      assert.equal(authGroup.changeForest[0].change.id, "token-core");
      assert.equal(authGroup.changeForest[0].children.length, 1);
      assert.equal(authGroup.changeForest[0].children[0].change.id, "token-rotate");
      assert.equal(authGroup.changeForest[0].attachedSpikes.length, 1);
      assert.equal(authGroup.changeForest[0].attachedSpikes[0].id, "ui-mock");
      assert.equal(authGroup.counts.mergedChanges, 1);
      assert.equal(authGroup.archivedChanges.length, 1);

      // Standalone pending-merge change and standalone spike
      assert.equal(grouped.standaloneChanges.length, 1);
      assert.equal(grouped.standaloneChanges[0].change.id, "pending-fix");
      assert.equal(grouped.standaloneSpikes.length, 1);
      assert.equal(grouped.standaloneSpikes[0].id, "perf-probe");

      // Verify 4-stage Kanban board
      const board = buildKanbanBoard(snap, { ...defaultFilter, view: "board" });
      assert.deepEqual(
        board.columns.map((c) => [c.stage, c.changes.map((x) => x.change.id)]),
        [
          ["discuss", []],
          ["execute", ["token-core"]],
          ["accept", ["token-rotate"]],
          ["archive", ["pending-fix"]],
        ],
      );
      assert.equal(board.activeTopics.length, 1);
      assert.equal(board.unattachedSpikes.length, 1);

      // Verify Archive list contains only merged/finished items (not pending-fix!)
      const archived = buildArchiveList(snap, readTrailsFilter({ tab: "archive" }));
      assert.equal(archived.length, 1);
      assert.equal(archived[0].key, "change:archive:2026-11-01-token-core");

      // Verify Mine filter
      const mineYes = buildGroupedActiveTrails(
        snap,
        readTrailsFilter({ mine: "1" }),
        { subjectId: "424242" },
      );
      assert.ok(mineYes.totalMatched > 0);
      const mineNo = buildGroupedActiveTrails(
        snap,
        readTrailsFilter({ mine: "1" }),
        { subjectId: "999999", login: "nobody" },
      );
      assert.equal(mineNo.totalMatched, 0);

      // Verify resolveLatestById prefers active over historical merged with same ID
      assert.equal(
        resolveLatestById(snap.changes, "token-core")?.key,
        "change:active:token-core",
      );

      // Verify sanitizeEmbedUrl rejects javascript: / non-https remote URLs
      assert.equal(sanitizeEmbedUrl("javascript:alert(1)"), undefined);
      assert.equal(sanitizeEmbedUrl("http://evil.example/pr/1"), undefined);
      assert.equal(
        sanitizeEmbedUrl("https://internal-git.example.com/embed/pr/102"),
        "https://internal-git.example.com/embed/pr/102",
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("changeStateSchema accepts substage='agent' only on active changes", () => {
    const valid = changeStateSchema.safeParse({
      schemaVersion: 2,
      id: "agent-active",
      title: "Agent Active",
      branch: "change/agent-active",
      stage: "discuss",
      substage: "agent",
      status: "active",
    });
    assert.equal(valid.success, true);
    if (valid.success) assert.equal(valid.data.substage, "agent");

    const invalidArchived = changeStateSchema.safeParse({
      schemaVersion: 2,
      id: "agent-archived",
      title: "Agent Archived",
      branch: "change/agent-archived",
      stage: "archive",
      substage: "agent",
      status: "archived",
    });
    assert.equal(invalidArchived.success, false);
  });

  it("orders Trail documents with the 3-item built-in default and pure filename sort for remaining files", () => {
    assert.deepEqual(
      DEFAULT_TRAIL_DOC_RULES.map((r) => [r.file, r.label]),
      [
        ["summary.md", "决策摘要"],
        ["acceptance.html", "验收报告"],
        ["acceptance.md", "验收结论"],
      ],
    );

    const sample = [
      { relPath: "technical.md", kind: "markdown" as const },
      { relPath: "a-notes.json", kind: "json" as const },
      { relPath: "acceptance.md", kind: "markdown" as const },
      { relPath: "plan.md", kind: "markdown" as const },
      { relPath: "b-shot.png", kind: "image" as const },
      { relPath: "summary.md", kind: "markdown" as const },
      { relPath: "requirement.md", kind: "markdown" as const },
      { relPath: "acceptance.html", kind: "html" as const },
    ];

    const orderedDefault = orderTrailDocuments(sample, DEFAULT_TRAIL_DOC_RULES);
    assert.deepEqual(
      orderedDefault.map((d) => d.relPath),
      [
        "summary.md",
        "acceptance.html",
        "acceptance.md",
        "a-notes.json",
        "b-shot.png",
        "plan.md",
        "requirement.md",
        "technical.md",
      ],
    );

    assert.deepEqual(trailDocLabel("summary.md", DEFAULT_TRAIL_DOC_RULES), {
      label: "决策摘要",
      isMapped: true,
    });
    assert.deepEqual(trailDocLabel("requirement.md", DEFAULT_TRAIL_DOC_RULES), {
      label: "requirement.md",
      isMapped: false,
    });

    // Explicit empty custom override must NOT fall back to built-in defaults
    const repoA = "a".repeat(64);
    const repoB = "b".repeat(64);
    const emptyOverride = resolveTrailDocRules({ [repoA]: [] }, repoA);
    assert.equal(emptyOverride.isCustom, true);
    assert.deepEqual(emptyOverride.rules, []);
    assert.deepEqual(
      orderTrailDocuments(sample, emptyOverride.rules).map((d) => d.relPath),
      [
        "a-notes.json",
        "acceptance.html",
        "acceptance.md",
        "b-shot.png",
        "plan.md",
        "requirement.md",
        "summary.md",
        "technical.md",
      ],
    );

    const fallbackRepoB = resolveTrailDocRules({ [repoA]: [] }, repoB);
    assert.equal(fallbackRepoB.isCustom, false);
    assert.equal(fallbackRepoB.rules, DEFAULT_TRAIL_DOC_RULES);

    // Validation catches path traversal, empty names, duplicates, and trims labels
    assert.equal(validateTrailDocRules([{ file: "  " }]).ok, false);
    assert.equal(validateTrailDocRules([{ file: "../evil.md" }]).ok, false);
    assert.equal(validateTrailDocRules([{ file: "sub/doc.md" }]).ok, false);
    assert.equal(
      validateTrailDocRules([{ file: "summary.md" }, { file: " summary.md " }]).ok,
      false,
    );
    const valid = validateTrailDocRules([
      { file: " technical.md ", label: " 技术方案 " },
      { file: "plan.md", label: "   " },
    ]);
    assert.deepEqual(valid, {
      ok: true,
      rules: [{ file: "technical.md", label: "技术方案" }, { file: "plan.md" }],
    });
  });

  it("accepts optional multica issue references on topic, change, and spike schemas and rejects credentialed URLs", () => {
    const validRef = {
      id: "11111111-2222-3333-4444-555555555555",
      identifier: "MUL-42",
      url: "https://multica.example.com/demo/issues/11111111-2222-3333-4444-555555555555",
    };

    const parsedTopic = topicStateSchema.safeParse({
      schemaVersion: 2,
      id: "demo-topic",
      title: "Demo Topic",
      milestone: "v1",
      status: "active",
      multica: validRef,
    });
    assert.equal(parsedTopic.success, true);

    const parsedChange = changeStateSchema.safeParse({
      schemaVersion: 2,
      id: "demo-change",
      title: "Demo Change",
      branch: "change/demo-change",
      stage: "execute",
      substage: "agent",
      status: "active",
      multica: validRef,
    });
    assert.equal(parsedChange.success, true);

    const parsedSpike = spikeStateSchema.safeParse({
      schemaVersion: 2,
      id: "demo-spike",
      title: "Demo Spike",
      branch: "spike/demo-spike",
      status: "active",
      multica: validRef,
    });
    assert.equal(parsedSpike.success, true);

    const badCreds = changeStateSchema.safeParse({
      schemaVersion: 2,
      id: "demo-change",
      title: "Demo Change",
      branch: "change/demo-change",
      stage: "discuss",
      status: "active",
      multica: {
        ...validRef,
        url: "https://user:pass@multica.example.com/demo/issues/123",
      },
    });
    assert.equal(badCreds.success, false);
  });
});

describe("submodule collaboration schema & indexing", () => {
  it("validates workflow.submodules, change.submodulePrs, and topic.submodulePrs", () => {
    const wf = parseWorkflowV2({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "docs/project/specs",
      submodules: {
        enabled: true,
        ignore: ["third_party/creds"],
        branches: { "packages/core": "main" },
      },
      documentRepo: {
        repository: "https://github.com/org/app-docs.git",
        branch: "main",
      },
    });
    assert.ok(wf);
    assert.equal(wf.submodules?.enabled, true);

    assert.equal(
      changeStateSchema.safeParse({
        schemaVersion: 2,
        id: "sub-feat",
        title: "Sub Feat",
        branch: "change/sub-feat",
        stage: "execute",
        status: "active",
        pr: "https://github.com/org/main/pull/1",
        submodulePrs: {
          "packages/core": {
            pr: "https://github.com/org/core/pull/2",
            previousPrs: ["https://github.com/org/core/pull/1"],
          },
        },
      }).success,
      true,
    );
    assert.equal(
      changeStateSchema.safeParse({
        schemaVersion: 2,
        id: "sub-feat",
        title: "Sub Feat",
        branch: "change/sub-feat",
        stage: "execute",
        status: "active",
        submodulePrs: {
          "../bad": { pr: "https://github.com/org/core/pull/2" },
        },
      }).success,
      false,
    );
    assert.equal(
      topicStateSchema.safeParse({
        schemaVersion: 2,
        id: "sub-topic",
        title: "Sub Topic",
        branch: "topic/sub-topic",
        milestone: "done",
        status: "active",
        submodulePrs: {
          "packages/core": ["https://github.com/org/core/pull/9"],
        },
      }).success,
      true,
    );
  });

  it("collects and indexes submodulePrs for Changes and Topics", () => {
    const chJson = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        id: "sub-feat",
        title: "Sub Feat",
        branch: "change/sub-feat",
        stage: "execute",
        status: "active",
        pr: "https://github.com/org/main/pull/10",
        submodulePrs: {
          "packages/core": {
            pr: "https://github.com/org/core/pull/42",
            previousPrs: ["https://github.com/org/core/pull/40"],
          },
        },
      }),
      "utf8",
    );
    const docs = [
      {
        id: "d1",
        branch: "main",
        commit: "abc",
        path: "changes/sub-feat/change.json",
        blob: "b1",
        bytes: chJson.length,
        kind: "json" as const,
        title: "change.json",
        headings: [],
        readable: true,
        diagnostics: [],
        source: "documents" as const,
      },
    ];
    const blobs = new Map([["b1", chJson]]);
    const urls = collectRegisteredPrUrls(docs, blobs);
    assert.deepEqual(
      new Set(urls),
      new Set([
        "https://github.com/org/main/pull/10",
        "https://github.com/org/core/pull/42",
        "https://github.com/org/core/pull/40",
      ]),
    );

    const indexed = indexTrails({
      documents: docs,
      blobs,
      specs: [],
      specsPath: "docs/project/specs",
      trailHistory: new Map(),
      pullRequests: new Map<string, PullRequestInfo>([
        [
          "https://github.com/org/core/pull/42",
          {
            url: "https://github.com/org/core/pull/42",
            diffUrl: "https://github.com/org/core/pull/42/files",
            number: 42,
            state: "open",
            additions: 10,
            deletions: 2,
            changedFiles: 1,
          },
        ],
      ]),
    });
    assert.equal(indexed.changes[0]?.submodulePrs?.["packages/core"]?.pr.state, "open");
    assert.equal(indexed.changes[0]?.submodulePrs?.["packages/core"]?.pr.number, 42);
    assert.equal(indexed.changes[0]?.submodulePrs?.["packages/core"]?.previousPrs.length, 1);
  });
});
