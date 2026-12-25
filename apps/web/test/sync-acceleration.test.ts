import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitReader, listBareBlobPaths } from "../src/server/git.ts";
import {
  SnapshotStore,
  setStoreDocsSyncedCommit,
  type FastCompareHooks,
} from "../src/server/store.ts";
import { repositoryResponse } from "../src/server/repository-api.ts";
import { sessionCookieName } from "../src/server/personal-http.ts";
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

    // CR-004: 200 OK without ETag header MUST NOT echo stale ifNoneMatch back as new ETag
    const noEtagProvider = new GitHubProvider(async () => new Response(`${sha2}\n`, { status: 200 }));
    const hNoEtag = await noEtagProvider.checkBranchHead(ctx, repo, "develop", '"stale-etag"');
    assert.deepEqual(hNoEtag, { status: "ok", commit: sha2 });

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

describe("Review regression guards: read-only listBareBlobPaths, empty-diff collaborator history, Repositories + repositoryResponse auth & delta", () => {
  it("keeps docs.git/config untouched on listBareBlobPaths, fails closed on missing commit, and updates collaborators on multi-commit empty-diff", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-cr-git-"));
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
      await mkdir(join(docWork, "changes/collab-test"), { recursive: true });
      await writeFile(
        join(docWork, "changes/collab-test/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "collab-test",
          title: "协作者同步",
          branch: "change/collab-test",
          stage: "execute",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "changes/collab-test/requirement.md"), "# 需求\n\n初始\n");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c1"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      const cacheRoot = join(root, "repositories-v3");
      const storeId = "cr-git-repo";
      const project = {
        id: "repo-cr-1",
        name: "org/app",
        repositoryUrl: "https://github.com/org/app",
        integrationBranch: "develop",
      };
      const store = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async (_cfg, sig) => ({
            reader: new GitReader(join(dir, "..", "docs.git"), `file://${docRemote}`, sig),
            repositoryKey: "doc-key",
          });
          return reader;
        },
        storeId,
      );

      const r1 = await store.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
      });
      const docsGitDir = join(cacheRoot, storeId, "docs.git");
      const configBefore = await readFile(join(docsGitDir, "config"), "utf8");
      const paths = await listBareBlobPaths(
        docsGitDir,
        r1.snapshot.documentStorage.commit!,
        ["changes"],
      );
      assert.ok(paths.has("changes/collab-test/requirement.md"));
      assert.equal(await readFile(join(docsGitDir, "config"), "utf8"), configBefore);

      // Missing commit MUST reject instead of returning an empty Set
      await assert.rejects(
        () => listBareBlobPaths(docsGitDir, "f".repeat(40), ["changes"]),
        (err: unknown) => err instanceof Error && err.message.includes("失败"),
      );

      // Multi-commit empty net tree diff where Bob edits & reverts requirement.md:
      // git-incremental must still pick up Bob in collaborators via extraTouchedTrailKeys.
      await writeFile(join(docWork, "changes/collab-test/requirement.md"), "# 需求\n\nBob 临时修改\n");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "bob edit"], {
        GIT_AUTHOR_NAME: "Bob",
        GIT_AUTHOR_EMAIL: "2002+bob@users.noreply.github.com",
      });
      await writeFile(join(docWork, "changes/collab-test/requirement.md"), "# 需求\n\n初始\n");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "bob revert"], {
        GIT_AUTHOR_NAME: "Bob",
        GIT_AUTHOR_EMAIL: "2002+bob@users.noreply.github.com",
      });
      await git(docWork, ["push", "origin", "main"]);

      const r2 = await store.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
      });
      const logins = (r2.snapshot.changes[0]?.collaborators ?? []).map((c) => c.login);
      assert.ok(logins.includes("alice"));
      assert.ok(logins.includes("bob"), `expected bob in collaborators, got ${JSON.stringify(logins)}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("enforces forced doc re-auth on compareBranch 404 under warm 5-min cache, degrades expired sinceSnapshot to full, and isolates coalesced waiters", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-cr-repo-api-"));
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
      const codeC1 = await git(codeWork, ["rev-parse", "HEAD"]);
      await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
      await git(codeWork, ["push", "-u", "origin", "develop"]);

      await git(docWork, ["init", "-b", "main"]);
      await mkdir(join(docWork, "changes/secret-change"), { recursive: true });
      await writeFile(
        join(docWork, "changes/secret-change/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "secret-change",
          title: "机密变更",
          branch: "change/secret-change",
          stage: "execute",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "changes/secret-change/requirement.md"), "# Secret\n");
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c1"]);
      const docC1 = await git(docWork, ["rev-parse", "HEAD"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      const appRepo: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "801",
        fullName: "org/app",
        displayName: "app",
        webUrl: "https://github.com/org/app",
        cloneUrl: "https://github.com/org/app.git",
        defaultBranch: "develop",
      };
      const docRepo: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "802",
        fullName: "org/app-docs",
        displayName: "app-docs",
        webUrl: "https://github.com/org/app-docs",
        cloneUrl: "https://github.com/org/app-docs.git",
        defaultBranch: "main",
      };

      let docRevokedForAlice = false;
      let codeRevokedForBob = false;
      let holdAliceCompare = () => {};
      let aliceInCompare: (() => void) | null = null;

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
          const clean = input.replace(/\.git$/i, "").replace(/\/+$/, "");
          const fullName = clean.endsWith("app-docs") ? "org/app-docs" : "org/app";
          return { fullName };
        },
        authenticate: async (secret: SecretHandle) => {
          const tok = secret.use((t) => t);
          if (tok.includes("bob")) {
            return {
              providerId: "github",
              instanceId: "github.com",
              subjectId: "2",
              login: "bob",
              displayName: "Bob",
            };
          }
          return {
            providerId: "github",
            instanceId: "github.com",
            subjectId: "1",
            login: "alice",
            displayName: "Alice",
          };
        },
        listRepositories: async () => ({ items: [appRepo], nextCursor: null }),
        resolveRepository: async (_ctx: ProviderContext, sel: { fullName?: string }) =>
          sel.fullName === "org/app-docs" ? docRepo : appRepo,
        assertRead: async (ctx: ProviderContext, repo: RepositoryIdentity) => {
          if (ctx.identity.login === "bob" && codeRevokedForBob && repo.fullName === "org/app") {
            throw new ProviderError("READ_DENIED", "Bob 无权读取代码仓库。", 403);
          }
          if (ctx.identity.login === "alice" && docRevokedForAlice && repo.fullName === "org/app-docs") {
            throw new ProviderError("READ_DENIED", "Alice 无权读取文档仓库。", 403);
          }
        },
        probeWorkflow: async () => ({
          kind: "file" as const,
          commit: codeC1,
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
        gitTransport: async (_ctx: ProviderContext, repo: RepositoryIdentity) => ({
          url: repo.cloneUrl,
          username: "git",
          secret: new SecretHandle("ghp_dummy123456"),
        }),
        checkBranchHead: async () => ({
          status: "ok" as const,
          commit: codeC1,
          etag: '"etag-code"',
        }),
        compareBranch: async (ctx: ProviderContext, _repo: RepositoryIdentity, baseCommit: string) => {
          if (ctx.identity.login === "alice" && aliceInCompare) {
            const notify = aliceInCompare;
            aliceInCompare = null;
            notify();
            await new Promise<void>((resolve) => {
              holdAliceCompare = resolve;
            });
          }
          if (ctx.identity.login === "alice" && docRevokedForAlice) {
            // Simulates GitHub returning 404 when private doc repo access is revoked
            return { status: "fallback" as const, reason: "not-found" as const };
          }
          return {
            status: "identical" as const,
            commit: baseCommit,
            etag: '"etag-doc"',
          };
        },
      };

      const registry = new ProviderRegistry([fakeProvider]);
      const sessions = new PersonalSessions(join(root, "personal"), registry);
      const discoveries = new Discovery(join(root, "discovery"), sessions);
      const repos = new Repositories(
        join(root, "repositories-v3"),
        sessions,
        discoveries,
        (dir, transport) => {
          const localRemote = transport.url.includes("app-docs")
            ? `file://${docRemote}`
            : `file://${codeRemote}`;
          return new GitReader(dir, localRemote);
        },
      );

      const sig = new AbortController().signal;
      const regAlice = await sessions.register("", "alice", "Password1234!", sig, "DevA");
      const boundAlice = await sessions.bind(
        regAlice.cookie,
        "github",
        "ghp_alice_token_1234",
        "Alice",
        sig,
        regAlice.session.browserRevision,
      );
      await discoveries.check(
        regAlice.cookie,
        boundAlice.connection.id,
        "https://github.com/org/app",
        "develop",
      );

      const repoKey = repositoryKey(appRepo);
      const baseOrigin = "http://127.0.0.1:11117";
      const aliceCookieHeader = `${sessionCookieName}=${regAlice.cookie}`;

      // 1. Initial refresh warms both code & doc 5-min permission caches
      const initRes = await repositoryResponse(
        new Request(
          `${baseOrigin}/api/repositories/${repoKey}/refresh?connectionId=${boundAlice.connection.id}`,
          {
            method: "POST",
            headers: { origin: baseOrigin, cookie: aliceCookieHeader },
          },
        ),
        repoKey,
        ["refresh"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(initRes.status, 200);
      const initBody = (await initRes.json()) as { snapshotId: string };
      assert.ok(initBody.snapshotId);

      // 2. Expired sinceSnapshot gracefully degrades to delta.type === "full"
      const expiredRes = await repositoryResponse(
        new Request(
          `${baseOrigin}/api/repositories/${repoKey}/refresh?connectionId=${boundAlice.connection.id}&sinceSnapshot=00000000-0000-4000-8000-000000000000`,
          {
            method: "POST",
            headers: { origin: baseOrigin, cookie: aliceCookieHeader },
          },
        ),
        repoKey,
        ["refresh"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(expiredRes.status, 200);
      const expiredBody = (await expiredRes.json()) as { delta: { type: string } };
      assert.equal(expiredBody.delta.type, "full");

      // 3. CR-001: Revoke private doc repo access WHILE 5-min permission cache is warm.
      //    compareBranch returns 404 fallback -> forced doc auth recheck detects READ_DENIED ->
      //    refresh MUST return delta.type === "full" (NOT "unchanged") and /workbench MUST strip docs.
      docRevokedForAlice = true;
      const revokedRes = await repositoryResponse(
        new Request(
          `${baseOrigin}/api/repositories/${repoKey}/refresh?connectionId=${boundAlice.connection.id}&sinceSnapshot=${initBody.snapshotId}`,
          {
            method: "POST",
            headers: { origin: baseOrigin, cookie: aliceCookieHeader },
          },
        ),
        repoKey,
        ["refresh"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(revokedRes.status, 200);
      const revokedBody = (await revokedRes.json()) as { delta: { type: string } };
      assert.equal(revokedBody.delta.type, "full");

      const wbAfterRevoke = await repositoryResponse(
        new Request(
          `${baseOrigin}/api/repositories/${repoKey}/workbench?connectionId=${boundAlice.connection.id}`,
          {
            method: "GET",
            headers: { cookie: aliceCookieHeader },
          },
        ),
        repoKey,
        ["workbench"],
        repos,
        DEFAULT_LIMITS,
      );
      assert.equal(wbAfterRevoke.status, 200);
      const wbBody = (await wbAfterRevoke.json()) as {
        snapshot: { changes: unknown[]; documentStorage: { message?: string } };
      };
      assert.equal(wbBody.snapshot.changes.length, 0);
      assert.ok(wbBody.snapshot.documentStorage.message);

      // 4. CR-007: Coalesced waiter isolation across workspaces (Bob cannot piggyback on Alice's refresh)
      docRevokedForAlice = false;
      const regBob = await sessions.register("", "bob", "Password1234!", sig, "DevB");
      const boundBob = await sessions.bind(
        regBob.cookie,
        "github",
        "ghp_bob_token_5678",
        "Bob",
        sig,
        regBob.session.browserRevision,
      );
      await discoveries.check(
        regBob.cookie,
        boundBob.connection.id,
        "https://github.com/org/app",
        "develop",
      );
      // Warm Alice's doc cache again via a quick refresh, then hold Alice inside compareBranch
      await repos.read(
        regAlice.cookie,
        boundAlice.connection.id,
        repoKey,
        (ctx) => ctx.refresh(DEFAULT_LIMITS),
      );

      let aliceEntered!: () => void;
      const aliceEnteredPromise = new Promise<void>((r) => {
        aliceEntered = r;
      });
      aliceInCompare = aliceEntered;

      const aliceRefresh = repos.read(
        regAlice.cookie,
        boundAlice.connection.id,
        repoKey,
        (ctx) => ctx.refresh(DEFAULT_LIMITS),
        undefined,
        sig,
        "develop",
        { deferPermissionCheckForRefresh: true },
      );
      await aliceEnteredPromise;

      // Now revoke Bob's code repo access and have Bob join while Alice's refresh is in flight
      codeRevokedForBob = true;
      const bobRefresh = repos.read(
        regBob.cookie,
        boundBob.connection.id,
        repoKey,
        (ctx) => ctx.refresh(DEFAULT_LIMITS),
        undefined,
        sig,
        "develop",
        { deferPermissionCheckForRefresh: true },
      );

      // Release Alice's in-flight refresh
      holdAliceCompare();

      const aliceOut = await aliceRefresh;
      assert.equal(aliceOut.docStatus, "refreshed");
      assert.equal(aliceOut.snapshot.documentStorage.commit, docC1);
      await assert.rejects(
        () => bobRefresh,
        (err: unknown) => err instanceof Error && err.message.includes("无权"),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
