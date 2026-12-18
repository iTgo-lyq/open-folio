import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LIMITS } from "../src/lib/model.ts";
import { sharedTrailFileUrl } from "../src/lib/share-link.ts";
import { Discovery } from "../src/server/discovery.ts";
import { GitReader } from "../src/server/git.ts";
import { sessionCookieName } from "../src/server/personal-http.ts";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import {
  ProviderError,
  SecretHandle,
  repositoryKey,
  type RepositoryIdentity,
  type RepositoryProvider,
} from "../src/server/providers/types.ts";
import { Repositories } from "../src/server/repositories.ts";
import { createShareLinkResponse, sharedResponse } from "../src/server/share-api.ts";
import { ShareLinks } from "../src/server/share-links.ts";

const exec = promisify(execFile);

async function git(cwd: string, args: string[]) {
  const { stdout } = await exec("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alice",
      GIT_AUTHOR_EMAIL: "1001+alice@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Alice",
      GIT_COMMITTER_EMAIL: "1001+alice@users.noreply.github.com",
    },
  });
  return stdout.trim();
}

const PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

describe("Anonymous Trail sharing, durable short links, trail-files proxy, and Agent text", () => {
  it("supports short links, multi-workspace doc failover, Topic/Change/Spike whitelist projection, HTML proxy, and Agent text", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-share-"));
    try {
      const codeRemote = join(root, "code-remote.git");
      const docRemote = join(root, "doc-remote.git");
      const codeWork = join(root, "code-work");
      const docWork = join(root, "doc-work");
      await mkdir(codeRemote, { recursive: true });
      await mkdir(docRemote, { recursive: true });
      await mkdir(codeWork, { recursive: true });
      await mkdir(docWork, { recursive: true });
      await git(codeRemote, ["init", "--bare"]);
      await git(docRemote, ["init", "--bare"]);

      // Code repo
      await git(codeWork, ["init", "-b", "develop"]);
      await mkdir(join(codeWork, ".spectrail"), { recursive: true });
      await mkdir(join(codeWork, "docs/specs/core"), { recursive: true });
      await writeFile(
        join(codeWork, ".spectrail/workflow.json"),
        JSON.stringify({
          schemaVersion: 2,
          integrationBranch: "develop",
          releaseBranch: "master",
          openfolioUrl: "http://127.0.0.1:11117",
          specsPath: "docs/specs",
          documentRepo: {
            repository: "https://github.com/org/app-docs.git",
            branch: "main",
          },
        }),
      );
      await writeFile(join(codeWork, "docs/specs/core/spec.md"), "# Core Spec\n");
      await git(codeWork, ["add", "."]);
      await git(codeWork, ["commit", "-m", "init code"]);
      await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
      await git(codeWork, ["push", "-u", "origin", "develop"]);

      // Doc repo with Topic, two Changes (one target, one secret), and a Spike
      await git(docWork, ["init", "-b", "main"]);
      await mkdir(join(docWork, "topics/alpha"), { recursive: true });
      await mkdir(join(docWork, "changes/public-feat/assets"), { recursive: true });
      await mkdir(join(docWork, "changes/secret-other"), { recursive: true });
      await mkdir(join(docWork, "spikes/explore-ui"), { recursive: true });

      await writeFile(
        join(docWork, "topics/alpha/topic.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "alpha",
          title: "Alpha 主题",
          milestone: "完成分享闭环",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "topics/alpha/overview.md"), "# Alpha 概览\n");

      await writeFile(
        join(docWork, "changes/public-feat/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "public-feat",
          title: "公开分享功能",
          topic: "alpha",
          spikes: ["explore-ui"],
          branch: "change/public-feat",
          stage: "accept",
          status: "active",
        }),
      );
      await writeFile(
        join(docWork, "changes/public-feat/summary.md"),
        "# 摘要\n\n详见 [需求](./requirement.md)、[报告](./acceptance.html)、[截图](./assets/shot.png) 以及越界链接 [私密](../secret-other/secret.md)。\n",
      );
      await writeFile(
        join(docWork, "changes/public-feat/requirement.md"),
        "# 需求说明\n\n支持统一 Trail 只读分享[^1]。\n\n[^1]: 脚注内容\n",
      );
      await writeFile(
        join(docWork, "changes/public-feat/acceptance.html"),
        "<!doctype html><script src='./assets/app.js'></script><h1>OK</h1>",
      );
      await writeFile(
        join(docWork, "changes/public-feat/assets/app.js"),
        "window.__sharedOk = true;",
      );
      await writeFile(join(docWork, "changes/public-feat/assets/shot.png"), PNG_BYTES);
      await writeFile(
        join(docWork, "changes/public-feat/assets/icon.svg"),
        "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
      );
      await writeFile(
        join(docWork, "changes/public-feat/assets/feed.xml"),
        "<?xml version='1.0'?><root xmlns:h='http://www.w3.org/1999/xhtml'><h:script>alert(1)</h:script></root>",
      );

      await writeFile(
        join(docWork, "changes/secret-other/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "secret-other",
          title: "不应泄露的其他 Change",
          branch: "change/secret-other",
          stage: "discuss",
          status: "active",
        }),
      );
      await writeFile(
        join(docWork, "changes/secret-other/secret.md"),
        "# TOP_SECRET_PAYLOAD\n",
      );

      await writeFile(
        join(docWork, "spikes/explore-ui/spike.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "explore-ui",
          title: "UI 探索",
          topic: "alpha",
          change: "public-feat",
          branch: "spike/explore-ui",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "spikes/explore-ui/notes.md"), "# 探索笔记\n");

      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "init docs"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      const codeIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "repo-1",
        fullName: "org/app",
        displayName: "org/app",
        webUrl: "https://github.com/org/app",
        cloneUrl: `file://${codeRemote}`,
        defaultBranch: "develop",
      };
      const docIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "repo-2",
        fullName: "org/app-docs",
        displayName: "org/app-docs",
        webUrl: "https://github.com/org/app-docs",
        cloneUrl: `file://${docRemote}`,
        defaultBranch: "main",
      };

      // User 1 (low-priv: code repo only, denied doc repo) vs User 2 (full dual-repo access)
      const fakeProvider: RepositoryProvider = {
        id: "github",
        describeConnection: () => ({
          id: "github",
          name: "GitHub",
          instance: "github.com",
          tokenUrl: "https://github.com/settings/tokens",
          permissions: ["Contents: Read"],
        }),
        parseRepositoryUrl(raw) {
          const u = new URL(raw);
          if (u.hostname !== "github.com") {
            throw new ProviderError("INVALID_PARAMETER", "bad host", 400);
          }
          const fullName = u.pathname.replace(/^\/|\.git$/g, "");
          return { fullName };
        },
        async authenticate(secret) {
          const tok = secret.use((v) => v);
          return tok.includes("low")
            ? {
                providerId: "github",
                instanceId: "github.com",
                subjectId: "u-low",
                login: "lowpriv",
                displayName: "LowPriv",
              }
            : {
                providerId: "github",
                instanceId: "github.com",
                subjectId: "u-full",
                login: "alice",
                displayName: "Alice",
              };
        },
        async listRepositories() {
          return { items: [codeIdentity], nextCursor: null };
        },
        async resolveRepository(ctx, ref) {
          if (ref.fullName === "org/app-docs") {
            if (ctx.identity.login === "lowpriv") {
              throw new ProviderError("REPOSITORY_NOT_FOUND", "无权读取文档仓", 404);
            }
            return docIdentity;
          }
          return codeIdentity;
        },
        async assertRead(ctx, repo) {
          if (repo.fullName === "org/app-docs" && ctx.identity.login === "lowpriv") {
            throw new ProviderError("REPOSITORY_NOT_FOUND", "无权读取文档仓", 404);
          }
        },
        async probeWorkflow() {
          const bytes = await readFile(join(codeWork, ".spectrail/workflow.json"));
          return { kind: "file" as const, commit: "a".repeat(40), bytes };
        },
        async gitTransport(_ctx, repo) {
          return {
            url: repo.fullName === "org/app-docs" ? `file://${docRemote}` : `file://${codeRemote}`,
            username: "x-access-token",
            secret: new SecretHandle("tok"),
          };
        },
      };

      const registry = new ProviderRegistry([fakeProvider]);
      const dataRoot = join(root, "data");
      const sessions = new PersonalSessions(dataRoot, registry);
      const discoveries = new Discovery(dataRoot, sessions);
      const repos = new Repositories(
        join(dataRoot, "repositories-v3"),
        sessions,
        discoveries,
        (dir, transport) => new GitReader(dir, transport.url),
      );

      const signal = new AbortController().signal;
      // Register low-priv user first (so it appears earlier in candidate list if sorted)
      const regLow = await sessions.register("", "lowpriv", "pass123456", signal, "Test");
      const boundLow = await sessions.bind(
        regLow.cookie,
        "github",
        "ghp_low_token_123456",
        "LowPriv",
        signal,
        regLow.session.browserRevision,
      );
      await discoveries.check(
        regLow.cookie,
        boundLow.connection.id,
        "https://github.com/org/app",
        "develop",
      );

      // Register full-access user
      const regFull = await sessions.register("", "alice", "pass123456", signal, "Test");
      const boundFull = await sessions.bind(
        regFull.cookie,
        "github",
        "ghp_full_token_123456",
        "Full",
        signal,
        regFull.session.browserRevision,
      );
      await discoveries.check(
        regFull.cookie,
        boundFull.connection.id,
        "https://github.com/org/app",
        "develop",
      );

      const repoKey = repositoryKey(codeIdentity);
      const fullCookie = `${sessionCookieName}=${regFull.cookie}`;
      const latestSession = await sessions.get(regFull.cookie);

      // 1. POST /api/share-links enforces auth, origin, and X-OpenFolio-Revision
      const unauthCreate = await createShareLinkResponse(
        new Request("http://127.0.0.1:11117/api/share-links", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:11117",
          },
          body: JSON.stringify({
            connectionId: boundFull.connection.id,
            repositoryKey: repoKey,
            repository: "https://github.com/org/app",
            kind: "change",
            trail: "public-feat",
          }),
        }),
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(unauthCreate.status, 401);

      const badRevCreate = await createShareLinkResponse(
        new Request("http://127.0.0.1:11117/api/share-links", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:11117",
            cookie: fullCookie,
            "x-openfolio-revision": "9999",
          },
          body: JSON.stringify({
            connectionId: boundFull.connection.id,
            repositoryKey: repoKey,
            repository: "https://github.com/org/app",
            kind: "change",
            trail: "public-feat",
          }),
        }),
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(badRevCreate.status, 409);

      // 0. Deterministically prime a doc-less current.json using low-priv workspace
      // (code-only access), then verify cold-start anonymous failover still refreshes
      // with full-access workspace instead of failing closed on cached doc-less snapshot.
      await repos.read(
        regLow.cookie,
        boundLow.connection.id,
        repoKey,
        async (ctx) => {
          const outcome = await ctx.refresh(DEFAULT_LIMITS, true);
          assert.ok(outcome.snapshot.documentStorage.message);
        },
        undefined,
        undefined,
        "develop",
      );
      const coldFailoverRes = await sharedResponse(
        new Request(
          "http://127.0.0.1:11117/api/shared-trails/trail?repository=https%3A%2F%2Fgithub.com%2Forg%2Fapp&kind=change&trail=public-feat&integrationBranch=develop",
        ),
        ["trail"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(coldFailoverRes.status, 200);

      const createRes = await createShareLinkResponse(
        new Request("http://127.0.0.1:11117/api/share-links", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:11117",
            cookie: fullCookie,
            "x-openfolio-revision": String(latestSession.browserRevision),
          },
          body: JSON.stringify({
            connectionId: boundFull.connection.id,
            repositoryKey: repoKey,
            repository: "https://github.com/org/app",
            kind: "change",
            trail: "public-feat",
            integrationBranch: "develop",
            location: { tdoc: "requirement.md" },
          }),
        }),
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(createRes.status, 200);
      const created = (await createRes.json()) as {
        web: string;
        agent: string;
        shortId: string;
      };
      assert.match(created.shortId, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(created.web, `/s/${created.shortId}`);
      assert.equal(created.agent, `/s/${created.shortId}/agent`);

      // Idempotent shortId for same target + location
      const stored = await new ShareLinks(dataRoot).read(created.shortId);
      assert.equal(stored.kind, "change");
      assert.equal(stored.trail, "public-feat");
      assert.deepEqual(stored.location, { tdoc: "requirement.md" });

      // 2. Anonymous trail read fails over past low-priv workspace to full workspace & projects whitelist only
      const trailRes = await sharedResponse(
        new Request(
          "http://127.0.0.1:11117/api/shared-trails/trail?repository=https%3A%2F%2Fgithub.com%2Forg%2Fapp&kind=change&trail=public-feat&integrationBranch=develop",
        ),
        ["trail"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(trailRes.status, 200);
      assert.equal(trailRes.headers.get("cache-control"), "no-store");
      assert.equal(trailRes.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.equal(trailRes.headers.get("x-frame-options"), null);
      const projected = (await trailRes.json()) as {
        snapshotId: string;
        spacePath: string;
        trail: { id: string; key: string };
        documents: Array<{ id: string; path: string; kind: string }>;
        relations: { topic?: { id: string }; spikes: Array<{ id: string }> };
      };
      assert.equal(projected.trail.id, "public-feat");
      assert.equal(projected.relations.topic?.id, "alpha");
      assert.deepEqual(projected.relations.spikes.map((s) => s.id), ["explore-ui"]);
      assert.ok(projected.spacePath.includes(`repo=${repoKey}`));
      assert.ok(projected.documents.every((d) => d.path.startsWith("changes/public-feat/")));
      assert.ok(!JSON.stringify(projected).includes("secret-other"));

      // 3. Topic anonymous projection includes child Change & Spike summaries (never falsely 0)
      const topicRes = await sharedResponse(
        new Request(
          "http://127.0.0.1:11117/api/shared-trails/trail?repository=https%3A%2F%2Fgithub.com%2Forg%2Fapp&kind=topic&trail=alpha",
        ),
        ["trail"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(topicRes.status, 200);
      const topicBody = (await topicRes.json()) as {
        trail: { id: string };
        relations: { topicChanges: Array<{ id: string }>; topicSpikes: Array<{ id: string }> };
      };
      assert.equal(topicBody.trail.id, "alpha");
      assert.deepEqual(topicBody.relations.topicChanges.map((c) => c.id), ["public-feat"]);
      assert.deepEqual(topicBody.relations.topicSpikes.map((s) => s.id), ["explore-ui"]);

      // 4. Anonymous trail-files proxy serves HTML & JS with SAMEORIGIN and blocks cross-trail traversal
      const htmlPath = sharedTrailFileUrl(
        {
          repository: "https://github.com/org/app",
          kind: "change",
          trail: "public-feat",
          integrationBranch: "develop",
        },
        projected.snapshotId,
        "acceptance.html",
      );
      const htmlSegs = htmlPath
        .replace(/^\/api\/shared-trails\//, "")
        .split("/");
      const htmlRes = await sharedResponse(
        new Request(`http://127.0.0.1:11117${htmlPath}`),
        htmlSegs,
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(htmlRes.headers.get("x-frame-options"), "SAMEORIGIN");
      assert.equal(
        htmlRes.headers.get("content-security-policy"),
        "sandbox allow-scripts allow-forms allow-popups; frame-ancestors 'self'",
      );
      assert.equal(htmlRes.headers.get("access-control-allow-origin"), "*");
      assert.equal(htmlRes.headers.get("access-control-allow-credentials"), null);
      assert.ok((await htmlRes.text()).includes("<h1>OK</h1>"));

      // Non-HTML active formats (.svg, .xml) receive strict no-script sandbox CSP
      for (const relAsset of ["assets/icon.svg", "assets/feed.xml"]) {
        const assetPath = sharedTrailFileUrl(
          {
            repository: "https://github.com/org/app",
            kind: "change",
            trail: "public-feat",
            integrationBranch: "develop",
          },
          projected.snapshotId,
          relAsset,
        );
        const assetSegs = assetPath.replace(/^\/api\/shared-trails\//, "").split("/");
        const assetRes = await sharedResponse(
          new Request(`http://127.0.0.1:11117${assetPath}`),
          assetSegs,
          repos,
          DEFAULT_LIMITS,
        );
        assert.equal(assetRes.status, 200);
        assert.equal(
          assetRes.headers.get("content-security-policy"),
          "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
        );
      }

      // Corrupted short-link JSON file degrades to 404 SHARE_LINK_NOT_FOUND instead of 500
      const corruptId = "aaaaaaaaaaaaaaaaaaaaaa";
      await writeFile(join(dataRoot, "share-links", `${corruptId}.json`), "{corrupt json", "utf8");
      const corruptRes = await sharedResponse(
        new Request(`http://127.0.0.1:11117/s/${corruptId}/agent`),
        ["agent", corruptId],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(corruptRes.status, 404);

      // Attempt traversal out of trail relDir
      const escapeRes = await sharedResponse(
        new Request(`http://127.0.0.1:11117/api/shared-trails/trail-files/${htmlSegs[1]}/${projected.snapshotId}/../secret-other/secret.md`),
        ["trail-files", htmlSegs[1]!, projected.snapshotId, "..", "secret-other", "secret.md"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(escapeRes.status, 400);

      // 5. Agent text endpoint: full bundle + short link default single doc + query override rejection
      const agentFullRes = await sharedResponse(
        new Request(
          "http://127.0.0.1:11117/share/agent?repository=https%3A%2F%2Fgithub.com%2Forg%2Fapp&kind=change&trail=public-feat&integrationBranch=develop",
        ),
        ["agent"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(agentFullRes.status, 200);
      assert.equal(agentFullRes.headers.get("content-type"), "text/plain; charset=utf-8");
      const agentFull = await agentFullRes.text();
      assert.ok(agentFull.includes("# 公开分享功能"));
      assert.ok(agentFull.includes("## 文件：summary.md"));
      assert.ok(agentFull.includes("## 文件：requirement.md"));
      assert.ok(agentFull.includes("#share-reference-unavailable"));
      assert.ok(!agentFull.includes("TOP_SECRET_PAYLOAD"));

      // Short link agent respects saved location.tdoc ("requirement.md")
      const agentShortRes = await sharedResponse(
        new Request(`http://127.0.0.1:11117/s/${created.shortId}/agent`),
        ["agent", created.shortId],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(agentShortRes.status, 200);
      const agentShort = await agentShortRes.text();
      assert.ok(agentShort.includes("## 文件：requirement.md"));
      assert.ok(!agentShort.includes("## 文件：summary.md"));
      assert.ok(agentShort.includes(`/s/${created.shortId}`));

      // Short link rejects query parameter target override
      const overrideRes = await sharedResponse(
        new Request(`http://127.0.0.1:11117/s/${created.shortId}/agent?trail=secret-other`),
        ["agent", created.shortId],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(overrideRes.status, 400);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
