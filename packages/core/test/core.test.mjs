import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  MulticaCliError,
  PlatformRegistry,
  buildManagedDescriptionBlock,
  buildShareLinks,
  buildWorkbenchLongLink,
  checkTrailSizeLimit,
  collectPrototypeEntitySignatures,
  detectModifiedManagedSubmodules,
  detectWaitGraphCycle,
  doesPrUrlMatchRepo,
  editMulticaIssueDescription,
  extractPrRepoIdentity,
  extractUploadedAcceptanceCard,
  extractUrlFromAcceptanceCard,
  findBlockingDirtyEntry,
  findMarkdownLocalRelativeMediaRefs,
  formatBeijingDate,
  formatPrMarkdownLink,
  getManagedSubmodules,
  isSafeFirstLevelDocName,
  normalizeCodeRepoWebUrl,
  normalizeRepoIdentity,
  parseGitmodules,
  parseMulticaDescriptionEditFailure,
  resolveOpenfolioLink,
  resolveSubmoduleTargetBranch,
  runGit,
  stripGitEnv,
  validateChange,
  validatePrototypesConfig,
  validatePrototypesFiles,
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

test("prototypes.json schema, file validation, and workflow maxTrailSizeMb enforce invariants", () => {
  assert.deepEqual(
    validateWorkflow({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "docs/project/specs",
      maxTrailSizeMb: 30,
      documentRepo: { repository: "git@github.com:org/docs.git", branch: "main" },
    }),
    [],
  );
  assert.ok(
    validateWorkflow({
      schemaVersion: 2,
      integrationBranch: "develop",
      releaseBranch: "master",
      openfolioUrl: "https://folio.example.com",
      specsPath: "docs/project/specs",
      maxTrailSizeMb: 0,
      documentRepo: { repository: "git@github.com:org/docs.git", branch: "main" },
    }).some((e) => e.includes("maxTrailSizeMb")),
  );

  const validCfg = {
    schemaVersion: 2,
    nodes: [
      {
        id: "checkout",
        title: "结算模块",
        children: [
          {
            id: "checkout-default",
            title: "默认态",
            type: "html",
            source: { kind: "change", id: "pay-flow" },
            viewports: {
              pc: { light: "proto/index.html?theme=light", dark: "proto/index.html?theme=dark" },
              mobile: "proto/index.html#mobile",
            },
          },
          {
            id: "checkout-external",
            title: "外链参考",
            type: "image",
            source: { kind: "url" },
            viewports: {
              pc: {
                light: "https://example.com/mock-light.png",
                dark: "https://example.com/mock-dark.png",
              },
            },
          },
        ],
      },
    ],
  };
  assert.deepEqual(validatePrototypesConfig(validCfg), []);

  // Rejects incomplete theme objects, extra keys, and unsafe query targets
  const themeIssues = validatePrototypesConfig({
    schemaVersion: 2,
    nodes: [
      {
        id: "half-theme",
        title: "缺暗色",
        type: "html",
        source: { kind: "change", id: "pay-flow" },
        viewports: { pc: { light: "proto/index.html" } },
      },
      {
        id: "extra-theme",
        title: "多余键",
        type: "image",
        source: { kind: "url" },
        viewports: {
          pc: {
            light: "https://example.com/a.png",
            dark: "https://example.com/b.png",
            system: "https://example.com/c.png",
          },
        },
      },
      {
        id: "bad-query-target",
        title: "非法穿越带参数",
        type: "html",
        source: { kind: "change", id: "pay-flow" },
        viewports: { pc: { light: "../escape.html?theme=light", dark: "proto/index.html?theme=dark" } },
      },
    ],
  });
  assert.ok(themeIssues.some((e) => e.includes("viewports.pc.dark")));
  assert.ok(themeIssues.some((e) => e.includes('未定义字段 "system"')));
  assert.ok(themeIssues.some((e) => e.includes("viewports.pc.light")));

  // Dirty-edge signatures reflect single-theme light/dark edits
  const sigBefore = collectPrototypeEntitySignatures(validCfg).get("change/pay-flow");
  const sigAfter = collectPrototypeEntitySignatures({
    ...validCfg,
    nodes: [
      {
        ...validCfg.nodes[0],
        children: [
          {
            ...validCfg.nodes[0].children[0],
            viewports: {
              pc: { light: "proto/index.html?theme=light", dark: "proto/index.html?theme=dark-v2" },
              mobile: "proto/index.html#mobile",
            },
          },
          validCfg.nodes[0].children[1],
        ],
      },
    ],
  }).get("change/pay-flow");
  assert.notDeepEqual(sigBefore, sigAfter);

  // Rejects duplicate IDs, mixed group/leaf, traversal path, credentialed URL
  const invalidIssues = validatePrototypesConfig({
    schemaVersion: 2,
    nodes: [
      {
        id: "dup",
        title: "A",
        children: [
          {
            id: "dup",
            title: "B",
            type: "html",
            source: { kind: "change", id: "pay-flow" },
            viewports: { pc: "../escape.html" },
          },
          {
            id: "mixed",
            title: "Mixed",
            children: [],
            type: "image",
            source: { kind: "url" },
            viewports: { pc: "https://user:pass@example.com/a.png" },
          },
          {
            id: "cred-url",
            title: "Cred",
            type: "html",
            source: { kind: "url" },
            viewports: { pc: "https://user:pass@example.com/index.html" },
          },
        ],
      },
    ],
  });
  assert.ok(invalidIssues.some((e) => e.includes("重复")));
  assert.ok(invalidIssues.some((e) => e.includes("互斥")));
  assert.ok(invalidIssues.some((e) => e.includes("相对文件路径")));
  assert.ok(invalidIssues.some((e) => e.includes("凭据")));

  // Local file existence: accepts regular file, rejects dir & symlink, enforces Trail size limit
  const docDir = mkdtempSync(join(tmpdir(), "spectrail-proto-"));
  try {
    mkdirSync(join(docDir, "changes/pay-flow/proto"), { recursive: true });
    writeFileSync(join(docDir, "changes/pay-flow/proto/index.html"), "<h1>OK</h1>", "utf8");
    symlinkSync(join(docDir, "changes/pay-flow/proto/index.html"), join(docDir, "changes/pay-flow/proto/link.html"));

    assert.deepEqual(validatePrototypesFiles(docDir, validCfg), []);

    const dirAndLinkIssues = validatePrototypesFiles(docDir, {
      schemaVersion: 2,
      nodes: [
        {
          id: "bad-dir",
          title: "Dir",
          type: "html",
          source: { kind: "change", id: "pay-flow" },
          viewports: { pc: "proto" },
        },
        {
          id: "bad-link",
          title: "Link",
          type: "html",
          source: { kind: "change", id: "pay-flow" },
          viewports: { pc: "proto/link.html" },
        },
      ],
    });
    assert.ok(dirAndLinkIssues.some((e) => e.includes("禁止指向目录")));
    assert.ok(dirAndLinkIssues.some((e) => e.includes("符号链接")));

    writeFileSync(join(docDir, "changes/pay-flow/big.bin"), Buffer.alloc(600_000, 1));
    const over = checkTrailSizeLimit(docDir, "changes/pay-flow", 0.5);
    assert.equal(over.ok, false);
    assert.equal(over.topFiles[0].relPath, "big.bin");
  } finally {
    rmSync(docDir, { recursive: true, force: true });
  }
});

test("normalizeCodeRepoWebUrl and buildShareLinks support HTTPS/SSH, subpaths, and reject unsafe inputs", () => {
  assert.equal(normalizeCodeRepoWebUrl("git@github.com:Org/Repo.git"), "https://github.com/Org/Repo");
  assert.equal(normalizeCodeRepoWebUrl("ssh://git@github.com/org/repo.git"), "https://github.com/org/repo");
  assert.equal(normalizeCodeRepoWebUrl("https://GitHub.com/org/repo/"), "https://github.com/org/repo");
  assert.equal(normalizeCodeRepoWebUrl("/tmp/local-bare.git"), null);
  assert.equal(normalizeCodeRepoWebUrl("https://user:pass@github.com/org/repo.git"), null);
  assert.equal(normalizeCodeRepoWebUrl("https://github.com/org/repo/extra/path"), null);

  assert.equal(isSafeFirstLevelDocName("requirement.md"), true);
  assert.equal(isSafeFirstLevelDocName("acceptance.html"), true);
  assert.equal(isSafeFirstLevelDocName("sub/doc.md"), false);
  assert.equal(isSafeFirstLevelDocName("../secret.md"), false);
  assert.equal(isSafeFirstLevelDocName("doc.md?raw=1"), false);
  assert.equal(isSafeFirstLevelDocName("__overview__"), false);

  const workbenchLong = buildWorkbenchLongLink({
    openfolioUrl: "https://folio.example.com/openfolio/",
    repositoryUrl: "git@github.com:org/my-app.git",
    integrationBranch: "develop",
    kind: "change",
    trail: "token-rotate",
    document: "requirement.md",
  });
  assert.equal(
    workbenchLong.webUrl,
    "https://folio.example.com/openfolio/open?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=change&trail=token-rotate&integrationBranch=develop&tdoc=requirement.md",
  );

  const links = buildShareLinks({
    openfolioUrl: "https://folio.example.com/openfolio/",
    repositoryUrl: "git@github.com:org/my-app.git",
    integrationBranch: "develop",
    kind: "change",
    trail: "token-rotate",
    document: "requirement.md",
  });
  assert.equal(links.repository, "https://github.com/org/my-app");
  assert.equal(
    links.webUrl,
    "https://folio.example.com/openfolio/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=change&trail=token-rotate&integrationBranch=develop&tdoc=requirement.md",
  );
  assert.equal(
    links.agentUrl,
    "https://folio.example.com/openfolio/share/agent?repository=https%3A%2F%2Fgithub.com%2Forg%2Fmy-app&kind=change&trail=token-rotate&integrationBranch=develop&document=requirement.md",
  );

  // Non-text first-level docs (e.g. HTML) keep tdoc on webUrl but omit document on agentUrl
  const htmlDocLinks = buildShareLinks({
    openfolioUrl: "https://folio.example.com",
    repositoryUrl: "https://github.com/org/my-app.git",
    integrationBranch: "develop",
    kind: "change",
    trail: "token-rotate",
    document: "acceptance.html",
  });
  assert.ok(htmlDocLinks.webUrl.includes("tdoc=acceptance.html"));
  assert.ok(!htmlDocLinks.agentUrl.includes("document="));

  // Archived trail directory names are accepted
  const archived = buildShareLinks({
    openfolioUrl: "https://folio.example.com",
    repositoryUrl: "https://github.com/org/my-app.git",
    integrationBranch: "main",
    kind: "spike",
    trail: "2026-12-18-ui-mock",
  });
  assert.ok(archived.webUrl.includes("kind=spike&trail=2026-12-18-ui-mock"));
  assert.ok(!archived.webUrl.includes("tdoc="));

  assert.throws(
    () =>
      buildShareLinks({
        openfolioUrl: "https://folio.example.com?bad=1",
        repositoryUrl: "https://github.com/org/my-app.git",
        integrationBranch: "develop",
        kind: "change",
        trail: "token-rotate",
      }),
    /查询参数/,
  );

  assert.throws(
    () =>
      buildShareLinks({
        openfolioUrl: "https://folio.example.com",
        repositoryUrl: "https://github.com/org/my-app.git",
        integrationBranch: "develop",
        kind: "change",
        trail: "token-rotate",
        document: "nested/file.md",
      }),
    /第一层文件名/,
  );
});

test("resolveOpenfolioLink shortens workbench/share links online with subpath preservation and falls back cleanly", async () => {
  const shortWorkbenchId = "AbCdEfGhIjKlMnOpQrStUv";
  const shortShareId = "ZyXwVuTsRqPoNmLkJiHgFe";
  const received = [];
  let behavior = "ok";

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    received.push({ url: req.url, body });

    if (behavior === "not-found") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "REPOSITORY_NOT_TRACKED", message: "untracked" } }));
      return;
    }
    if (behavior === "timeout") {
      await new Promise((r) => setTimeout(r, 300));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (body.mode === "share") {
      res.end(
        JSON.stringify({
          mode: "share",
          shortId: shortShareId,
          web: `/s/${shortShareId}`,
          agent: `/s/${shortShareId}/agent`,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        mode: "workbench",
        shortId: shortWorkbenchId,
        web: `/w/${shortWorkbenchId}`,
      }),
    );
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/portal`;

  try {
    // 1. Default workbench short link preserves deployment subpath
    const wShort = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate",
      document: "requirement.md",
    });
    assert.equal(wShort.mode, "workbench");
    assert.equal(wShort.shortened, true);
    assert.equal(wShort.webUrl, `${baseUrl}/w/${shortWorkbenchId}`);
    assert.equal(wShort.agentUrl, undefined);
    assert.equal(received[0].url, "/portal/api/cli/links");
    assert.equal(received[0].body.mode, "workbench");
    assert.equal(received[0].body.tdoc, "requirement.md");

    // 2. Explicit share mode returns /s/<id> and /s/<id>/agent
    const sShort = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate",
      mode: "share",
    });
    assert.equal(sShort.mode, "share");
    assert.equal(sShort.shortened, true);
    assert.equal(sShort.webUrl, `${baseUrl}/s/${shortShareId}`);
    assert.equal(sShort.agentUrl, `${baseUrl}/s/${shortShareId}/agent`);

    // 3. Offline flag skips network completely and returns /open?...
    const countBeforeOffline = received.length;
    const offlineW = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate",
      offline: true,
    });
    assert.equal(received.length, countBeforeOffline);
    assert.equal(offlineW.shortened, false);
    assert.ok(offlineW.webUrl.startsWith(`${baseUrl}/open?`));

    // 4. 404 untracked falls back silently to offline /open?...
    behavior = "not-found";
    const fallback404 = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate",
    });
    assert.equal(fallback404.shortened, false);
    assert.ok(fallback404.webUrl.startsWith(`${baseUrl}/open?`));

    // 5. Timeout falls back and sets batchHint.serverUnreachable so subsequent calls skip waiting
    behavior = "timeout";
    const hint = {};
    const timedOut = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate",
      timeoutMs: 50,
      batchHint: hint,
    });
    assert.equal(timedOut.shortened, false);
    assert.equal(hint.serverUnreachable, true);
    const countAfterTimeout = received.length;
    const skipped = await resolveOpenfolioLink({
      openfolioUrl: baseUrl,
      repositoryUrl: "git@github.com:org/my-app.git",
      integrationBranch: "develop",
      kind: "change",
      trail: "token-rotate-2",
      batchHint: hint,
    });
    assert.equal(skipped.shortened, false);
    assert.equal(received.length, countAfterTimeout);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});

test("validateChange accepts substage='agent' on active changes and rejects invalid or non-active substage", () => {
  const base = {
    schemaVersion: 2,
    id: "substage-test",
    title: "Substage Test",
    branch: "change/substage-test",
    stage: "discuss",
    status: "active",
  };
  assert.deepEqual(validateChange(base), []);
  assert.deepEqual(validateChange({ ...base, substage: "agent" }), []);

  const badVal = validateChange({ ...base, substage: "design" });
  assert.ok(badVal.some((e) => e.includes('substage 必须为 "agent"')));

  const archivedWithSubstage = validateChange({
    ...base,
    stage: "archive",
    status: "archived",
    substage: "agent",
  });
  assert.ok(archivedWithSubstage.some((e) => e.includes("active")));

  const cancelledWithSubstage = validateChange({
    ...base,
    status: "cancelled",
    cancelReason: "drop",
    substage: "agent",
  });
  assert.ok(cancelledWithSubstage.some((e) => e.includes("active")));
});

test("submodule schema validates workflow.submodules, change.submodulePrs, and topic.submodulePrs strictly", () => {
  const wfBase = {
    schemaVersion: 2,
    integrationBranch: "develop",
    releaseBranch: "master",
    openfolioUrl: "https://folio.example.com",
    specsPath: "docs/project/specs",
    documentRepo: { repository: "git@github.com:org/docs.git", branch: "main" },
  };
  assert.deepEqual(
    validateWorkflow({
      ...wfBase,
      submodules: {
        enabled: true,
        ignore: ["third_party/creds"],
        branches: { "packages/special": "main" },
      },
    }),
    [],
  );
  assert.ok(
    validateWorkflow({
      ...wfBase,
      submodules: {
        enabled: "yes",
        ignore: ["../escape", "./leading"],
        branches: { "pkg/a/": "bad..branch" },
      },
    }).length >= 4,
  );

  const chBase = {
    schemaVersion: 2,
    id: "sub-change",
    title: "Sub Change",
    branch: "change/sub-change",
    stage: "execute",
    status: "active",
  };
  assert.deepEqual(
    validateChange({
      ...chBase,
      submodulePrs: {
        "packages/core": {
          pr: "https://github.com/org/core/pull/12",
          previousPrs: ["https://github.com/org/core/pull/9"],
        },
      },
    }),
    [],
  );
  assert.ok(
    validateChange({
      ...chBase,
      submodulePrs: {
        "packages/core/": { pr: "not-url", extra: true },
      },
    }).length >= 3,
  );

  const tpBase = {
    schemaVersion: 2,
    id: "sub-topic",
    title: "Sub Topic",
    branch: "topic/sub-topic",
    milestone: "v1",
    status: "active",
  };
  assert.deepEqual(
    validateTopic({
      ...tpBase,
      submodulePrs: {
        "packages/core": ["https://github.com/org/core/pull/20"],
      },
    }),
    [],
  );
  assert.ok(
    validateTopic({
      ...tpBase,
      submodulePrs: {
        "../bad": ["https://github.com/org/core/pull/20", "https://github.com/org/core/pull/20"],
      },
    }).length >= 2,
  );
});

test("submodule URL normalization and PR matching cover HTTPS, SSH, SCP, relative URLs, and GitLab MRs", () => {
  assert.equal(normalizeRepoIdentity("https://github.com/Org/Sub-Repo.git"), "github.com/org/sub-repo");
  assert.equal(normalizeRepoIdentity("git@github.com:Org/Sub-Repo.git"), "github.com/org/sub-repo");
  assert.equal(normalizeRepoIdentity("ssh://git@gitlab.example.com:2222/team/sub.git"), "gitlab.example.com/team/sub");
  assert.equal(
    normalizeRepoIdentity("../sub-repo.git", "git@github.com:Org/main-repo.git"),
    "github.com/org/sub-repo",
  );
  assert.equal(
    normalizeRepoIdentity("./nested-sub.git", "https://gitlab.example.com/group/main.git"),
    "gitlab.example.com/group/main/nested-sub",
  );
  assert.equal(normalizeRepoIdentity("../../../escape.git", "git@github.com:org/main.git"), null);

  assert.equal(extractPrRepoIdentity("https://github.com/Org/Sub-Repo/pull/42"), "github.com/org/sub-repo");
  assert.equal(
    extractPrRepoIdentity("https://gitlab.example.com/group/sub/-/merge_requests/99"),
    "gitlab.example.com/group/sub",
  );
  assert.equal(
    doesPrUrlMatchRepo("https://github.com/org/sub/pull/7", "../sub.git", "git@github.com:org/main.git"),
    true,
  );
  assert.equal(
    doesPrUrlMatchRepo("https://github.com/org/other/pull/7", "../sub.git", "git@github.com:org/main.git"),
    false,
  );
});

test("resolveSubmoduleTargetBranch mirrors change/topic branches 1:1 and uses override chain on integrationBranch", () => {
  const wf = {
    integrationBranch: "develop",
    submodules: {
      enabled: true,
      branches: { "packages/override": "release-next" },
    },
  };
  assert.equal(resolveSubmoduleTargetBranch({ path: "packages/a", branch: "main" }, "develop", wf), "main");
  assert.equal(resolveSubmoduleTargetBranch({ path: "packages/b" }, "develop", wf), "develop");
  assert.equal(
    resolveSubmoduleTargetBranch({ path: "packages/override", branch: "main" }, "develop", wf),
    "release-next",
  );
  assert.equal(resolveSubmoduleTargetBranch({ path: "packages/a", branch: "main" }, "change/parent", wf), "change/parent");
  assert.equal(resolveSubmoduleTargetBranch({ path: "packages/b" }, "topic/batch", wf), "topic/batch");
});

test("parseGitmodules, detectModifiedManagedSubmodules (3-dot diff), and findBlockingDirtyEntry handle real git state", () => {
  const root = mkdtempSync(join(tmpdir(), "spectrail-sub-core-"));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  const git = (args) => runGit(repo, args);
  try {
    git(["init", "-b", "develop"]);
    git(["config", "user.email", "t@example.com"]);
    git(["config", "user.name", "Test"]);

    const sha1 = "1111111111111111111111111111111111111111";
    const sha2 = "2222222222222222222222222222222222222222";
    const sha3 = "3333333333333333333333333333333333333333";

    writeFileSync(
      join(repo, ".gitmodules"),
      [
        '[submodule "packages/a"]',
        "  path = packages/a",
        "  url = https://github.com/org/a.git",
        "  branch = main",
        '[submodule "packages/b"]',
        "  path = packages/b",
        "  url = https://github.com/org/b.git",
        '[submodule "third_party/creds"]',
        "  path = third_party/creds",
        "  url = https://github.com/org/creds.git",
        "",
      ].join("\n"),
      "utf8",
    );
    git(["add", ".gitmodules"]);
    git(["update-index", "--add", "--cacheinfo", `160000,${sha1},packages/a`]);
    git(["update-index", "--add", "--cacheinfo", `160000,${sha1},packages/b`]);
    git(["update-index", "--add", "--cacheinfo", `160000,${sha1},third_party/creds`]);
    git(["commit", "-m", "init"]);

    const wf = { submodules: { enabled: true, ignore: ["third_party/creds"] } };
    assert.equal(parseGitmodules(repo).length, 3);
    assert.deepEqual(
      getManagedSubmodules(repo, wf).map((s) => s.path),
      ["packages/a", "packages/b"],
    );

    // Branch change/feat modifies only packages/a and ignored third_party/creds.
    git(["checkout", "-b", "change/feat"]);
    git(["update-index", "--cacheinfo", `160000,${sha2},packages/a`]);
    git(["update-index", "--cacheinfo", `160000,${sha2},third_party/creds`]);
    git(["commit", "-m", "feat: bump a"]);

    // Meanwhile develop advances packages/b (someone else's change) and merges into change/feat.
    git(["checkout", "develop"]);
    git(["update-index", "--cacheinfo", `160000,${sha3},packages/b`]);
    git(["commit", "-m", "other: bump b"]);
    git(["checkout", "change/feat"]);
    git(["merge", "--no-ff", "develop", "-m", "sync develop"]);

    // 3-dot diff must report ONLY packages/a (exclude packages/b from develop & ignored creds).
    const modified = detectModifiedManagedSubmodules(repo, "develop", "change/feat", wf, {
      offline: true,
      strict: true,
    });
    assert.deepEqual(
      modified.map((m) => m.entry.path),
      ["packages/a"],
    );

    // Staged gitlink change on ignored submodule MUST still be blocked by findBlockingDirtyEntry.
    git(["update-index", "--cacheinfo", `160000,${sha3},third_party/creds`]);
    assert.equal(findBlockingDirtyEntry(repo, new Set(["third_party/creds"])), "third_party/creds");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Multica acceptance helpers filter markdown media refs and isolate card extraction to acceptance section", () => {
  const md = [
    "# 验收结论",
    "",
    "- 详见 [黑盒报告](./acceptance.html) 与 [技术方案](./technical.md)",
    "- 外链图片 ![ok](HTTPS://cdn.example.com/ok.png) 与 ![inline](Data:image/png;base64,AAA)",
    "- 行内代码不误报：`![fake](./assets/in-inline.png)`；孤立反引号不吞后续 `![real](./assets/after-tick.png )",
    "- 真实相对图片：![shot](./assets/shot.png \"cap\") 与 ![space](<./assets/my shot.png>)",
    "- 内嵌 HTML：<img src='./assets/raw.jpg' /> <a href='./ignored.md'>doc</a>",
    "",
    "```markdown",
    "![in-fence](./assets/in-fence.png)",
    "<video src=\"./assets/in-fence.mp4\"></video>",
    "```",
    "",
    "~~~html",
    "<source src=\"./assets/in-tilde.mp4\" />",
    "~~~",
  ].join("\n");

  assert.deepEqual(findMarkdownLocalRelativeMediaRefs(md), [
    "./assets/after-tick.png",
    "./assets/shot.png",
    "./assets/my shot.png",
    "./assets/raw.jpg",
  ]);

  // extractUploadedAcceptanceCard must ignore matches in `### 摘要` (even with an embedded heading)
  // and must exclude the previous cached card URL when falling back to appended tail text.
  const descWithSummaryPoison = [
    "人类上方备注：!file[acceptance.md](/api/attachments/above/download)",
    "",
    "## SpecTrail",
    "",
    "### 摘要（summary.md）",
    "",
    "### 验收报告",
    "示例卡片：`!file[acceptance.md](/api/attachments/fake-in-summary/download)`",
    "",
    "### 验收报告",
    "",
    "- **OpenFolio 在线查看**：[acceptance.html](https://folio.example.com/share?tdoc=acceptance.html) · [acceptance.md](https://folio.example.com/share?tdoc=acceptance.md)",
    "",
    "!file[acceptance.html](/api/attachments/att-html/download)",
    "",
    "!file[acceptance.md](/api/attachments/att-md-new/download)",
    "",
    "*Managed by SpecTrail*",
    "",
    "!file[acceptance.md](/api/attachments/att-md-old/download)",
  ].join("\n");

  assert.equal(
    extractUploadedAcceptanceCard(descWithSummaryPoison, {
      filename: "acceptance.md",
      excludeUrls: [
        "https://folio.example.com/share?tdoc=acceptance.md",
        extractUrlFromAcceptanceCard("!file[acceptance.md](/api/attachments/att-md-old/download)"),
      ],
    }),
    "!file[acceptance.md](/api/attachments/att-md-new/download)",
  );

  // When the acceptance section has no rewritten card, do NOT pull from `### 摘要` or human notes above.
  const descWithoutRewrittenCard = [
    "上方旧卡片：!file[acceptance.md](/api/attachments/above/download)",
    "",
    "## SpecTrail",
    "",
    "### 摘要（summary.md）",
    "!file[acceptance.md](/api/attachments/fake-in-summary/download)",
    "",
    "### 验收报告",
    "",
    "!file[acceptance.md](/abs/local/acceptance.md)",
    "",
    "*Managed by SpecTrail*",
  ].join("\n");

  assert.equal(
    extractUploadedAcceptanceCard(descWithoutRewrittenCard, {
      filename: "acceptance.md",
      excludeUrls: ["/abs/local/acceptance.md"],
    }),
    null,
  );

  // Appended tail fallback prefers the LAST matching card after `*Managed by SpecTrail*`
  // (chronological appends: att-1, att-2, att-3) even when only the immediately preceding card URL is excluded.
  const descWithTailFallback = `${descWithoutRewrittenCard}\n\n!file[acceptance.md](/api/attachments/att-1/download)\n!file[acceptance.md](/api/attachments/att-2/download)\n!file[acceptance.md](/api/attachments/att-3/download)`;
  assert.equal(
    extractUploadedAcceptanceCard(descWithTailFallback, {
      filename: "acceptance.md",
      excludeUrls: [
        "/abs/local/acceptance.md",
        extractUrlFromAcceptanceCard("!file[acceptance.md](/api/attachments/att-2/download)"),
      ],
    }),
    "!file[acceptance.md](/api/attachments/att-3/download)",
  );

  // buildManagedDescriptionBlock avoids double blank lines when openfolioUrl is absent
  // and merges dual links with ` · ` when present.
  const trailDir = mkdtempSync(join(tmpdir(), "spectrail-desc-"));
  try {
    const chState = {
      schemaVersion: 2,
      id: "demo",
      title: "Demo",
      branch: "change/demo",
      stage: "accept",
      status: "active",
    };
    const noShareBlock = buildManagedDescriptionBlock({
      kind: "change",
      state: chState,
      trailAbsDir: trailDir,
      summaryDocs: [],
      acceptanceReports: [
        { filename: "acceptance.md", openfolioUrl: null, attachmentLine: "!file[acceptance.md](/api/attachments/1/download)" },
      ],
    });
    assert.ok(noShareBlock.includes("### 验收报告\n\n!file[acceptance.md](/api/attachments/1/download)"));
    assert.ok(!noShareBlock.includes("### 验收报告\n\n\n"));

    const dualBlock = buildManagedDescriptionBlock({
      kind: "change",
      state: chState,
      trailAbsDir: trailDir,
      summaryDocs: [],
      acceptanceReports: [
        {
          filename: "acceptance.html",
          openfolioUrl: "https://folio.example.com/share?tdoc=acceptance.html",
          attachmentLine: "!file[acceptance.html](/api/attachments/1/download)",
        },
        {
          filename: "acceptance.md",
          openfolioUrl: "https://folio.example.com/share?tdoc=acceptance.md",
          attachmentLine: "!file[acceptance.md](/api/attachments/2/download)",
        },
      ],
    });
    assert.ok(
      dualBlock.includes(
        "- **OpenFolio 在线查看**：[acceptance.html](https://folio.example.com/share?tdoc=acceptance.html) · [acceptance.md](https://folio.example.com/share?tdoc=acceptance.md)",
      ),
    );
    assert.ok(
      dualBlock.indexOf("!file[acceptance.html](/api/attachments/1/download)") <
        dualBlock.indexOf("!file[acceptance.md](/api/attachments/2/download)"),
    );
  } finally {
    rmSync(trailDir, { recursive: true, force: true });
  }
});

test("Multica edit-description failure parser and PR markdown link formatter handle TipTap drift edge cases", () => {
  assert.equal(formatPrMarkdownLink("https://github.com/org/repo/pull/61"), "[#61](https://github.com/org/repo/pull/61)");
  assert.equal(
    formatPrMarkdownLink("https://github.com/org/repo/pull/61/files?w=1#diff-1"),
    "[#61](https://github.com/org/repo/pull/61/files?w=1#diff-1)",
  );
  assert.equal(
    formatPrMarkdownLink("https://git.example.com/org/repo/merge_requests/176"),
    "[!176](https://git.example.com/org/repo/merge_requests/176)",
  );
  assert.equal(
    formatPrMarkdownLink("https://code.example.com/review/42"),
    "[查看 PR](https://code.example.com/review/42)",
  );
  assert.equal(formatPrMarkdownLink("   "), "");

  const trailDir = mkdtempSync(join(tmpdir(), "spectrail-pr-link-"));
  try {
    const chBlock = buildManagedDescriptionBlock({
      kind: "change",
      state: {
        schemaVersion: 2,
        id: "demo",
        title: "Demo",
        branch: "change/demo",
        stage: "accept",
        status: "active",
        pr: "https://git.example.com/org/repo/merge_requests/176",
        submodulePrs: {
          "packages/sub": { pr: "https://github.com/org/sub/pull/12" },
        },
      },
      trailAbsDir: trailDir,
      summaryDocs: [],
    });
    assert.ok(chBlock.includes("- **PR**：[!176](https://git.example.com/org/repo/merge_requests/176)"));
    assert.ok(chBlock.includes("- **子模块 `packages/sub` PR**：[#12](https://github.com/org/sub/pull/12)"));

    const topicBlock = buildManagedDescriptionBlock({
      kind: "topic",
      state: {
        schemaVersion: 2,
        id: "tp",
        title: "Topic",
        milestone: "M1",
        branch: "topic/tp",
        status: "active",
        prs: [
          "https://github.com/org/repo/pull/58",
          "https://git.example.com/org/repo/merge_requests/99",
        ],
        submodulePrs: {
          "libs/a": ["https://code.example.com/review/7"],
        },
      },
      trailAbsDir: trailDir,
      summaryDocs: [],
    });
    assert.ok(
      topicBlock.includes(
        "- **批次 PR**：[#58](https://github.com/org/repo/pull/58)、[!99](https://git.example.com/org/repo/merge_requests/99)",
      ),
    );
    assert.ok(topicBlock.includes("- **子模块 `libs/a` 批次 PR**：[查看 PR](https://code.example.com/review/7)"));
  } finally {
    rmSync(trailDir, { recursive: true, force: true });
  }

  // Real Multica CLI wrapped stderr with leading parentheses, Markdown link parentheses inside content,
  // nested JSON mentioning issue_description_edit_failed inside content, and trailing multi-line stderr warning.
  const liveContent = [
    "## SpecTrail",
    "",
    "- **PR**：[https://git.example.com/org/repo/merge\\_requests/176](https://git.example.com/org/repo/merge_requests/176)",
    "- 摘要示例：`{\"code\":\"issue_description_edit_failed\",\"content\":\"nested\"}`",
    "",
    "*Managed by SpecTrail*",
  ].join("\n");
  const serverPayload = JSON.stringify({
    actual_revision: 3,
    code: "issue_description_edit_failed",
    content: liveContent,
    error: "old_text was not found in the description",
    failure: { reason: "not_found", index: 0 },
  });
  const wrappedWithWarning =
    `edit issue description: nothing was written because --old does not match the description exactly once. ` +
    `Run \`multica issue get\`, quote the current text (with more context if it repeats), and retry (${serverPayload})\n` +
    `CLI package version reporting failed; daemon remains running: ETIMEDOUT`;

  assert.deepEqual(parseMulticaDescriptionEditFailure(wrappedWithWarning), {
    code: "issue_description_edit_failed",
    content: liveContent,
    actualRevision: 3,
    reason: "not_found",
  });

  // Raw JSON with empty live content and revision 0
  assert.deepEqual(
    parseMulticaDescriptionEditFailure(
      JSON.stringify({ code: "issue_description_edit_failed", content: "", actual_revision: 0 }),
    ),
    {
      code: "issue_description_edit_failed",
      content: "",
      actualRevision: 0,
      reason: null,
    },
  );

  // Invalid/negative/unsafe revision degrades to null; non-matching code returns null
  assert.deepEqual(
    parseMulticaDescriptionEditFailure(
      `retry (${JSON.stringify({ code: "issue_description_edit_failed", content: "ok", actual_revision: -1 })})`,
    ),
    {
      code: "issue_description_edit_failed",
      content: "ok",
      actualRevision: null,
      reason: null,
    },
  );
  assert.equal(
    parseMulticaDescriptionEditFailure(
      `retry (${JSON.stringify({ code: "other_error", content: "ok", actual_revision: 1 })})`,
    ),
    null,
  );
  assert.equal(parseMulticaDescriptionEditFailure("issue not found (404): id"), null);

  // System-level check: real `edit-description` stderr containing `"old_text was not found"`
  // populates `descriptionEditFailure` and MUST keep `err.notFound === false`.
  const fakeBinDir = mkdtempSync(join(tmpdir(), "spectrail-fake-multica-"));
  const prevPath = process.env.PATH ?? "";
  try {
    const binPath = join(fakeBinDir, "multica");
    writeFileSync(
      binPath,
      `#!/usr/bin/env node\nconsole.error(${JSON.stringify(wrappedWithWarning)});\nprocess.exit(1);\n`,
      "utf8",
    );
    chmodSync(binPath, 0o755);
    process.env.PATH = `${fakeBinDir}:${prevPath}`;
    assert.throws(
      () =>
        editMulticaIssueDescription(
          {
            schemaVersion: 2,
            serverUrl: "https://multica.example.com",
            workspaceId: "ws-1",
            workspaceSlug: "demo",
            bindingProperty: "SpecTrail",
            projects: {},
          },
          "issue-1",
          "old",
          "new",
        ),
      (err) => {
        assert.ok(err instanceof MulticaCliError);
        assert.equal(err.notFound, false, "issue_description_edit_failed must never be misclassified as notFound");
        assert.equal(err.descriptionEditFailure?.actualRevision, 3);
        assert.equal(err.descriptionEditFailure?.content, liveContent);
        return true;
      },
    );
  } finally {
    process.env.PATH = prevPath;
    rmSync(fakeBinDir, { recursive: true, force: true });
  }
});
