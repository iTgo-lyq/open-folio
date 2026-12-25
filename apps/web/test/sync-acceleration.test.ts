import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitReader } from "../src/server/git.ts";
import {
  SnapshotStore,
  setStoreDocsSyncedCommit,
  type FastCompareHooks,
} from "../src/server/store.ts";
import { GitHubProvider } from "../src/server/providers/github.ts";
import {
  ProviderError,
  SecretHandle,
  type ProviderContext,
  type RepositoryIdentity,
} from "../src/server/providers/types.ts";
import {
  NotifyRateLimiter,
  syncNotifyResponse,
} from "../src/server/sync-notify.ts";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { Discovery } from "../src/server/discovery.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import { Repositories } from "../src/server/repositories.ts";
import { repositoryKey } from "../src/server/providers/types.ts";
import { diffSnapshots, gitBlobSha1 } from "../src/server/incremental.ts";
import { applySnapshotDelta } from "../src/lib/snapshot-delta.ts";
import { DEFAULT_LIMITS } from "../src/lib/model.ts";

const exec = promisify(execFile);

async function git(
  cwd: string,
  args: string[],
  envExtra: Record<string, string> = {},
) {
  const { stdout } = await exec("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alice",
      GIT_AUTHOR_EMAIL: "1001+alice@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Alice",
      GIT_COMMITTER_EMAIL: "1001+alice@users.noreply.github.com",
      ...envExtra,
    },
  });
  return stdout.trim();
}

describe("GitHubProvider 1-RTT checkBranchHead & compareBranch", () => {
  it("handles 200/304 ETag zero-quota checks, 404 fallback, 403 READ_DENIED, and merge/truncation flags", async () => {
    const sha1 = "a".repeat(40);
    const sha2 = "b".repeat(40);
    const seenHeaders: Record<string, string | null>[] = [];

    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const h = new Headers(init?.headers);
      seenHeaders.push({
        url,
        accept: h.get("accept"),
        ifNoneMatch: h.get("if-none-match"),
      });

      if (url.endsWith("/commits/develop")) {
        if (h.get("if-none-match") === '"etag-code-1"') {
          return new Response(null, { status: 304, headers: { etag: '"etag-code-1"' } });
        }
        return new Response(`${sha1}\n`, {
          status: 200,
          headers: { etag: '"etag-code-1"' },
        });
      }

      if (url.includes(`/compare/${sha1}...main`)) {
        if (h.get("if-none-match") === '"etag-doc-id"') {
          return new Response(null, { status: 304, headers: { etag: '"etag-doc-id"' } });
        }
        return new Response(
          JSON.stringify({ status: "identical", commits: [], files: [] }),
          { status: 200, headers: { etag: '"etag-doc-id"' } },
        );
      }

      if (url.includes(`/compare/${sha2}...main`)) {
        return new Response(
          JSON.stringify({
            status: "ahead",
            total_commits: 2,
            commits: [
              {
                sha: "c".repeat(40),
                parents: [{ sha: sha2 }, { sha: sha1 }],
                commit: {
                  author: { name: "Bob", email: "2+bob@users.noreply.github.com", date: "2026-12-25T00:00:00Z" },
                },
              },
            ],
            files: [],
          }),
          { status: 200 },
        );
      }

      if (url.includes("/compare/")) {
        if (url.includes("denied")) {
          return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
        }
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }

      return new Response("not found", { status: 404 });
    };

    const provider = new GitHubProvider(fetcher);
    const ctx: ProviderContext = {
      secret: new SecretHandle("ghp_testtoken123456"),
      signal: new AbortController().signal,
      identity: {
        providerId: "github",
        instanceId: "github.com",
        subjectId: "1",
        login: "alice",
        displayName: "Alice",
      },
    };
    const repo: RepositoryIdentity = {
      providerId: "github",
      instanceId: "github.com",
      repositoryId: "100",
      fullName: "org/app",
      displayName: "app",
      webUrl: "https://github.com/org/app",
      cloneUrl: "https://github.com/org/app.git",
      defaultBranch: "develop",
    };

    const h1 = await provider.checkBranchHead(ctx, repo, "develop");
    assert.deepEqual(h1, { status: "ok", commit: sha1, etag: '"etag-code-1"' });

    const h2 = await provider.checkBranchHead(ctx, repo, "develop", h1.etag);
    assert.deepEqual(h2, { status: "not-modified", etag: '"etag-code-1"' });

    const c1 = await provider.compareBranch(ctx, repo, sha1, "main");
    assert.deepEqual(c1, { status: "identical", commit: sha1, etag: '"etag-doc-id"' });

    const c2 = await provider.compareBranch(ctx, repo, sha1, "main", c1.etag);
    assert.deepEqual(c2, { status: "identical", commit: sha1, etag: '"etag-doc-id"' });

    const cMergeTrunc = await provider.compareBranch(ctx, repo, sha2, "main");
    assert.equal(cMergeTrunc.status, "ahead");
    if (cMergeTrunc.status === "ahead") {
      assert.equal(cMergeTrunc.truncated, true);
      assert.equal(cMergeTrunc.commits[0]?.isMerge, true);
    }

    const c404 = await provider.compareBranch(ctx, repo, "d".repeat(40), "other");
    assert.deepEqual(c404, { status: "fallback", reason: "not-found" });

    await assert.rejects(
      () => provider.compareBranch(ctx, repo, "e".repeat(40), "denied"),
      (err: unknown) => err instanceof ProviderError && err.code === "READ_DENIED",
    );
  });
});

describe("SnapshotStore 1-RTT Compare fast path, SHA-1 fallback, and readTrailFile guard", () => {
  it("applies 1-RTT SHA-1-verified patch without git fetch, aligns doc commits, falls back on SHA mismatch, and syncs docs.git on demand for readTrailFile", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-t2-"));
    try {
      const codeRemote = join(root, "code-remote.git");
      const codeWork = join(root, "code-work");
      const docRemote = join(root, "doc-remote.git");
      const docWork = join(root, "doc-work");
      await mkdir(codeRemote, { recursive: true });
      await mkdir(codeWork, { recursive: true });
      await mkdir(docRemote, { recursive: true });
      await mkdir(docWork, { recursive: true });
      await git(codeRemote, ["init", "--bare"]);
      await git(docRemote, ["init", "--bare"]);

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
      await git(codeWork, ["commit", "-m", "code c1"]);
      await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
      await git(codeWork, ["push", "-u", "origin", "develop"]);

      await git(docWork, ["init", "-b", "main"]);
      await mkdir(join(docWork, "changes/fast-sync"), { recursive: true });
      const initReq = "# 需求\n\n第一版\n";
      await writeFile(
        join(docWork, "changes/fast-sync/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "fast-sync",
          title: "同步加速",
          branch: "change/fast-sync",
          stage: "execute",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "changes/fast-sync/requirement.md"), initReq);
      await writeFile(join(docWork, "changes/fast-sync/preview.html"), "<html>v1</html>");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c1"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      let codeFetchCount = 0;
      let docFetchCount = 0;
      let bgScheduledTarget: string | undefined;
      let onDemandSyncCalls = 0;

      const cacheRoot = join(root, "repositories-v3");
      const storeId = "compare-test-repo";
      const storeKey = `${cacheRoot}/${storeId}`;
      const project = {
        id: "repo-1",
        name: "org/app",
        repositoryUrl: "https://github.com/org/app",
        integrationBranch: "develop",
      };

      const store = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          const origCodeFetch = reader.fetchBranch.bind(reader);
          reader.fetchBranch = async (...args) => {
            codeFetchCount++;
            return origCodeFetch(...args);
          };
          reader.openDocuments = async (_cfg, sig) => {
            const dr = new GitReader(join(dir, "..", "docs.git"), `file://${docRemote}`, sig);
            const origDocFetch = dr.fetchBranch.bind(dr);
            dr.fetchBranch = async (...args) => {
              docFetchCount++;
              return origDocFetch(...args);
            };
            return { reader: dr, repositoryKey: "doc-key" };
          };
          return reader;
        },
        storeId,
        undefined,
        async (source, sig) => {
          onDemandSyncCalls++;
          const dr = new GitReader(
            join(cacheRoot, storeId, "docs.git"),
            `file://${docRemote}`,
            sig,
          );
          const fetched = await dr.fetchBranch(source.branch, { shallow: false, signal: sig });
          setStoreDocsSyncedCommit(storeKey, fetched);
        },
      );

      // 1. Cold start populates snapshot via Git
      const r1 = await store.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        workspaceId: "ws-alice",
      });
      assert.equal(codeFetchCount, 1);
      assert.equal(docFetchCount, 1);

      // 2. Push commit c2 modifying requirement.md AND preview.html on remote,
      //    then test 1-RTT Compare fast path (0 git fetches!) for requirement.md edit first
      const nextReq = "# 需求\n\n第一版\n第二版更新\n";
      const nextReqSha = gitBlobSha1(Buffer.from(nextReq, "utf8"));
      await writeFile(join(docWork, "changes/fast-sync/requirement.md"), nextReq);
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c2"], {
        GIT_AUTHOR_NAME: "Bob",
        GIT_AUTHOR_EMAIL: "2002+bob@users.noreply.github.com",
        GIT_AUTHOR_DATE: "2026-12-25T10:00:00Z",
      });
      const docC2 = await git(docWork, ["rev-parse", "HEAD"]);
      await git(docWork, ["push", "origin", "main"]);

      let codeVerified = 0;
      let docVerified = 0;
      const fastCompareOk: FastCompareHooks = {
        checkCodeHead: async () => ({ status: "not-modified", etag: '"c1"' }),
        compareDocs: async () => ({
          status: "ahead",
          commit: docC2,
          truncated: false,
          commits: [
            {
              sha: docC2,
              isMerge: false,
              authorName: "Bob",
              authorEmail: "2002+bob@users.noreply.github.com",
              authorDate: "2026-12-25T10:00:00Z",
            },
          ],
          files: [
            {
              filename: "changes/fast-sync/requirement.md",
              status: "modified",
              sha: nextReqSha,
              patch: "@@ -1,3 +1,4 @@\n # 需求\n \n 第一版\n+第二版更新",
            },
          ],
        }),
        onCodeVerified: () => {
          codeVerified++;
        },
        onDocVerified: () => {
          docVerified++;
        },
        scheduleBackgroundDocsSync: (target) => {
          bgScheduledTarget = target;
        },
      };

      const r2 = await store.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        workspaceId: "ws-alice",
        fastCompare: fastCompareOk,
      });
      // Zero git fetches on critical path!
      assert.equal(codeFetchCount, 1);
      assert.equal(docFetchCount, 1);
      assert.equal(codeVerified, 1);
      assert.equal(docVerified, 1);
      assert.equal(bgScheduledTarget, docC2);
      assert.equal(r2.snapshot.documentStorage.commit, docC2);
      // Surviving unmodified doc (`change.json`) MUST also have commit stamped to docC2!
      const changeJsonDoc = r2.snapshot.documents.find((d) =>
        d.path.endsWith("change.json"),
      );
      assert.equal(changeJsonDoc?.commit, docC2);
      // Collaborator merged in order: creator Alice first, then Bob
      assert.deepEqual(
        r2.snapshot.changes[0]?.collaborators.map((a) => a.login),
        ["alice", "bob"],
      );

      // 3. Before background docs.git sync runs, `readTrailFile` for docC2 MUST trigger on-demand sync and succeed!
      const htmlFile = await store.readTrailFile(
        r2.snapshot.id,
        "changes/fast-sync/preview.html",
      );
      assert.equal(onDemandSyncCalls, 1);
      assert.equal(htmlFile.body.toString("utf8"), "<html>v1</html>");

      // 4. Push commit c3 and feed a corrupted SHA-1 in Compare -> MUST fall back to Git incremental fetch!
      await writeFile(join(docWork, "changes/fast-sync/preview.html"), "<html>v3</html>");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c3"]);
      const docC3 = await git(docWork, ["rev-parse", "HEAD"]);
      await git(docWork, ["push", "origin", "main"]);

      const r3 = await store.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        workspaceId: "ws-alice",
        fastCompare: {
          checkCodeHead: async () => ({ status: "not-modified" }),
          compareDocs: async () => ({
            status: "ahead",
            commit: docC3,
            truncated: false,
            commits: [
              {
                sha: docC3,
                isMerge: false,
                authorName: "Alice",
                authorEmail: "1001+alice@users.noreply.github.com",
                authorDate: "2026-12-25T11:00:00Z",
              },
            ],
            files: [
              {
                filename: "changes/fast-sync/preview.html",
                status: "modified",
                sha: "f".repeat(40), // Wrong SHA -> must trigger Git fallback!
                patch: "@@ -1 +1 @@\n-<html>v1</html>\n+<html>v3</html>",
              },
            ],
          }),
        },
      });
      assert.equal(r3.snapshot.documentStorage.commit, docC3);
      assert.equal(codeFetchCount, 2);
      assert.equal(docFetchCount, 2);
      const htmlV3 = await store.readTrailFile(
        r3.snapshot.id,
        "changes/fast-sync/preview.html",
      );
      assert.equal(htmlV3.body.toString("utf8"), "<html>v3</html>");

      // 5. Stateless multi-hop diffSnapshots (r1 -> r3) + inline active doc + applySnapshotDelta parity
      const reqDoc = r3.snapshot.documents.find((d) =>
        d.path.endsWith("requirement.md"),
      )!;
      const deltaMulti = await diffSnapshots(r1.snapshot, r3.snapshot, {
        activeDocIds: [reqDoc.id],
        readBlob: async (sha) => {
          try {
            return await (await import("node:fs/promises")).readFile(
              join(store.directory(), "blobs", sha),
            );
          } catch {
            return null;
          }
        },
      });
      assert.equal(deltaMulti.type, "delta");
      if (deltaMulti.type === "delta") {
        // Unmodified change.json MUST NOT be sent in upsertedDocuments (commit-only change ignored)
        assert.equal(
          deltaMulti.upsertedDocuments.some((d) => d.path.endsWith("change.json")),
          false,
        );
        assert.equal(deltaMulti.inlineDocuments?.[reqDoc.id], nextReq);
        const merged = applySnapshotDelta(r1.snapshot, deltaMulti);
        assert.ok(merged);
        // Surviving change.json MUST still have commit aligned to r3's docCommit
        assert.equal(
          merged.documents.find((d) => d.path.endsWith("change.json"))?.commit,
          docC3,
        );
        assert.deepEqual(merged.changes, r3.snapshot.changes);
        assert.ok(JSON.stringify(deltaMulti).length < 10_000);
      }

      // Unchanged & codeCommit change -> unchanged / full
      const deltaSame = await diffSnapshots(r3.snapshot, r3.snapshot);
      assert.equal(deltaSame.type, "unchanged");
      const deltaCodeChanged = await diffSnapshots(r3.snapshot, {
        ...r3.snapshot,
        id: "11111111-1111-4111-8111-111111111111",
        codeCommit: "9".repeat(40),
      });
      assert.equal(deltaCodeChanged.type, "full");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Unauthenticated POST /api/sync/notify with 1-QPS silent rate limiting", () => {
  it("rejects non-JSON/invalid input, silently accepts untracked repos, and enforces canonical 1-QPS per target", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-t4-"));
    try {
      const appRepo: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "501",
        fullName: "org/app",
        displayName: "app",
        webUrl: "https://github.com/org/app",
        cloneUrl: "https://github.com/org/app.git",
        defaultBranch: "develop",
      };
      const fakeProvider = {
        id: "github",
        describeConnection: () => ({
          id: "github",
          name: "GitHub",
          instance: "github.com",
          tokenUrl: "https://github.com/settings/tokens",
          permissions: [],
        }),
        parseRepositoryUrl: (input: string) => {
          const u = new URL(input);
          if (u.hostname !== "github.com") throw new Error("bad host");
          return {
            fullName: u.pathname.replace(/^\/|\/$/g, "").replace(/\.git$/, ""),
          };
        },
        authenticate: async () => ({
          providerId: "github",
          instanceId: "github.com",
          subjectId: "1",
          login: "alice",
          displayName: "Alice",
        }),
        listRepositories: async () => ({ items: [appRepo], nextCursor: null }),
        resolveRepository: async () => appRepo,
        assertRead: async () => {},
        probeWorkflow: async () => ({
          kind: "file" as const,
          commit: "a".repeat(40),
          bytes: Buffer.from(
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
          ),
        }),
        gitTransport: async () => ({
          url: appRepo.cloneUrl,
          username: "alice",
          secret: new SecretHandle("ghp_dummy123456"),
        }),
      };

      const registry = new ProviderRegistry([fakeProvider]);
      const sessions = new PersonalSessions(join(root, "personal"), registry);
      const discoveries = new Discovery(join(root, "discovery"), sessions);
      const repos = new Repositories(
        join(root, "repositories-v3"),
        sessions,
        discoveries,
      );

      // Register account, bind workspace, and discover `org/app` on `develop`
      const sig = new AbortController().signal;
      const reg = await sessions.register("", "alice", "Password1234!", sig, "Dev");
      const bound = await sessions.bind(
        reg.cookie,
        "github",
        "ghp_alice_token_1234",
        "Alice",
        sig,
        reg.session.browserRevision,
      );
      await discoveries.check(
        reg.cookie,
        bound.connection.id,
        "https://github.com/org/app",
        "develop",
      );

      let fakeNow = 10_000;
      const limiter = new NotifyRateLimiter(() => fakeNow);
      const triggered: Array<{ repoKey: string; branch: string }> = [];
      const trigger = async (repoKey: string, branch: string) => {
        triggered.push({ repoKey, branch });
      };

      // 1. Non-JSON Content-Type rejected (415)
      const resText = await syncNotifyResponse(
        new Request("http://127.0.0.1:11117/api/sync/notify", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({ repository: "https://github.com/org/app" }),
        }),
        { repos, limiter, trigger },
      );
      assert.equal(resText.status, 415);

      // 2. Invalid repository URL rejected (400)
      const resBad = await syncNotifyResponse(
        new Request("http://127.0.0.1:11117/api/sync/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repository: "http://evil.local/foo" }),
        }),
        { repos, limiter, trigger },
      );
      assert.equal(resBad.status, 400);

      // 3. Untracked repo -> silent 202 with 0 triggers
      const resUntracked = await syncNotifyResponse(
        new Request("http://127.0.0.1:11117/api/sync/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repository: "https://github.com/other/unknown",
            integrationBranch: "develop",
          }),
        }),
        { repos, limiter, trigger },
      );
      assert.equal(resUntracked.status, 202);
      assert.deepEqual(await resUntracked.json(), { ok: true });
      assert.equal(triggered.length, 0);

      // 4. Tracked repo: 3 rapid calls within 1s (mixed casing + .git) -> all 202, only 1 trigger!
      for (const repoUrl of [
        "https://github.com/org/app",
        "https://github.com/Org/App.git",
        "https://github.com/org/app",
      ]) {
        const res = await syncNotifyResponse(
          new Request("http://127.0.0.1:11117/api/sync/notify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              repository: repoUrl,
              integrationBranch: "develop",
            }),
          }),
          { repos, limiter, trigger },
        );
        assert.equal(res.status, 202);
        assert.deepEqual(await res.json(), { ok: true });
      }
      assert.equal(triggered.length, 1);
      assert.equal(triggered[0]?.repoKey, repositoryKey(appRepo));
      assert.equal(triggered[0]?.branch, "develop");

      // 5. After 1001 ms, omitting integrationBranch triggers tracked branch again
      fakeNow += 1001;
      const resAfter = await syncNotifyResponse(
        new Request("http://127.0.0.1:11117/api/sync/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repository: "https://github.com/org/app" }),
        }),
        { repos, limiter, trigger },
      );
      assert.equal(resAfter.status, 202);
      assert.equal(triggered.length, 2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
