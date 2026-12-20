import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import { GitHubProvider } from "../src/server/providers/github.ts";
import {
  ProviderError,
  SecretHandle,
  type RepositoryIdentity,
  type RepositoryProvider,
} from "../src/server/providers/types.ts";

function fakeProvider(): RepositoryProvider {
  return {
    id: "github",
    describeConnection: () => ({
      id: "github",
      name: "GitHub",
      instance: "github.com",
      tokenUrl: "https://github.com/settings/tokens",
      permissions: ["Contents: Read"],
    }),
    parseRepositoryUrl: () => ({ fullName: "org/app" }),
    authenticate: async (secret) => ({
      providerId: "github",
      instanceId: "github.com",
      subjectId: secret.use((v) => (v.includes("two") ? "2" : "1")),
      login: secret.use((v) => (v.includes("two") ? "bob" : "alice")),
      displayName: secret.use((v) => (v.includes("two") ? "Bob" : "Alice")),
    }),
    listRepositories: async () => ({ items: [], nextCursor: null }),
    resolveRepository: async () => {
      throw new Error("not used");
    },
    assertRead: async () => {},
    probeWorkflow: async () => ({ kind: "branch-missing" }),
    gitTransport: async () => {
      throw new Error("not used");
    },
  };
}

describe("PersonalSessions v2", () => {
  it("handles account registration, login, encrypted multi-token bind, preferences, and unbind", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openfolio-sessions-v2-"));
    try {
      const store = new PersonalSessions(
        dir,
        new ProviderRegistry([fakeProvider()]),
      );
      const signal = new AbortController().signal;

      const reg = await store.register("", "Alice", "supersecret123", signal, "Mac 浏览器");
      assert.equal(reg.session.authenticated, true);
      assert.equal(reg.session.connected, false);

      const bound = await store.bind(
        reg.cookie,
        "github",
        "ghp_token_one_123456",
        "主工作台",
        signal,
        reg.session.browserRevision,
      );
      assert.equal(bound.session.connected, true);
      assert.equal(bound.connection.label, "主工作台");

      const prefs = await store.updatePreferences(
        reg.cookie,
        { module: "trails", railCollapsed: false },
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.equal(prefs.module, "trails");
      assert.equal(prefs.railCollapsed, false);

      // Per-repo trailDocRules atomic merge, empty override, null reset, and validation
      const repoA = "a".repeat(64);
      const repoB = "b".repeat(64);
      const savedA = await store.updatePreferences(
        reg.cookie,
        {
          trailDocRules: {
            [repoA]: [
              { file: " summary.md ", label: " 摘要 " },
              { file: "plan.md", label: "   " },
            ],
          },
        },
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.deepEqual(savedA.trailDocRules?.[repoA], [
        { file: "summary.md", label: "摘要" },
        { file: "plan.md" },
      ]);

      // Updating repoB merges without clobbering repoA; explicit [] is preserved
      const savedB = await store.updatePreferences(
        reg.cookie,
        { trailDocRules: { [repoB]: [] } },
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.deepEqual(savedB.trailDocRules?.[repoA], [
        { file: "summary.md", label: "摘要" },
        { file: "plan.md" },
      ]);
      assert.deepEqual(savedB.trailDocRules?.[repoB], []);

      // Reload from disk verifies persistence and compatibility
      const reloadedStore = new PersonalSessions(
        dir,
        new ProviderRegistry([fakeProvider()]),
      );
      const reloadedSession = await reloadedStore.get(reg.cookie);
      assert.deepEqual(
        reloadedSession.workspace?.preferences.trailDocRules?.[repoB],
        [],
      );

      // Null deletes individual repo override; deleting last entry removes map cleanly
      const afterDeleteA = await reloadedStore.updatePreferences(
        reg.cookie,
        { trailDocRules: { [repoA]: null } },
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.equal(afterDeleteA.trailDocRules?.[repoA], undefined);
      assert.deepEqual(afterDeleteA.trailDocRules?.[repoB], []);

      const afterDeleteAll = await reloadedStore.updatePreferences(
        reg.cookie,
        { trailDocRules: { [repoB]: null } },
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.equal(afterDeleteAll.trailDocRules, undefined);

      // Reject invalid filename / duplicate filename / invalid repoKey
      await assert.rejects(
        reloadedStore.updatePreferences(
          reg.cookie,
          { trailDocRules: { [repoA]: [{ file: "../bad.md" }] } },
          bound.connection.id,
          bound.session.browserRevision,
        ),
        (err: { code?: string }) => err.code === "INVALID_PARAMETER",
      );
      await assert.rejects(
        reloadedStore.updatePreferences(
          reg.cookie,
          {
            trailDocRules: {
              [repoA]: [{ file: "summary.md" }, { file: "summary.md" }],
            },
          },
          bound.connection.id,
          bound.session.browserRevision,
        ),
        (err: { code?: string }) => err.code === "INVALID_PARAMETER",
      );
      await assert.rejects(
        reloadedStore.updatePreferences(
          reg.cookie,
          { trailDocRules: { "not-a-repo-key": [] } },
          bound.connection.id,
          bound.session.browserRevision,
        ),
        (err: { code?: string }) => err.code === "INVALID_PARAMETER",
      );

      const devices = await store.devices(reg.cookie, bound.session.browserRevision);
      assert.equal(devices.length, 1);
      assert.equal(devices[0].current, true);

      const unbound = await store.unbind(
        reg.cookie,
        bound.connection.id,
        bound.session.browserRevision,
      );
      assert.equal(unbound.connected, false);
      assert.equal(unbound.connections.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("GitHubProvider v2", () => {
  it("probes .spectrail/workflow.json and resolves PR metadata without iframe embedUrl", async () => {
    const repo: RepositoryIdentity = {
      providerId: "github",
      instanceId: "github.com",
      repositoryId: "1001",
      fullName: "org/app",
      displayName: "app",
      webUrl: "https://github.com/org/app",
      cloneUrl: "https://github.com/org/app.git",
      defaultBranch: "master",
    };

    const wfContent = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        integrationBranch: "develop",
        releaseBranch: "master",
        openfolioUrl: "https://folio.example.com",
        specsPath: "docs/project/specs",
        documentRepo: { repository: "https://github.com/org/app-docs.git", branch: "main" },
      }),
    ).toString("base64");

    const sha = "a".repeat(40);
    const tree1 = "b".repeat(40);
    const tree2 = "c".repeat(40);
    const blobSha = "d".repeat(40);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const json = (body: unknown, headers?: Record<string, string>) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json", ...headers },
        });
      if (url.endsWith("/repos/org/app")) {
        return json({ id: 1001, full_name: "org/app", name: "app", default_branch: "master" });
      }
      if (url.includes("/git/matching-refs/heads/team/develop")) {
        return json([{ ref: "refs/heads/team/develop", object: { type: "commit", sha } }]);
      }
      if (url.includes("/git/matching-refs/heads/develop")) {
        return json([{ ref: "refs/heads/develop", object: { type: "commit", sha } }]);
      }
      if (url.endsWith(`/commits/${sha}`)) {
        return json({ sha, commit: { tree: { sha: tree1 } } });
      }
      if (url.endsWith(`/git/trees/${tree1}`)) {
        return json({
          truncated: false,
          tree: [{ path: ".spectrail", mode: "040000", type: "tree", sha: tree2 }],
        });
      }
      if (url.endsWith(`/git/trees/${tree2}`)) {
        return json({
          truncated: false,
          tree: [{ path: "workflow.json", mode: "100644", type: "blob", sha: blobSha }],
        });
      }
      if (url.endsWith(`/git/blobs/${blobSha}`)) {
        return json({
          encoding: "base64",
          size: Buffer.from(wfContent, "base64").length,
          content: wfContent,
        });
      }
      if (url.endsWith("/graphql") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as {
          query: string;
          variables: { owner: string; name: string };
        };
        assert.equal(payload.variables.owner, "org");
        assert.equal(payload.variables.name, "app");
        const repository: Record<string, unknown> = {};
        const errors: Array<{ type: string; message: string; path?: Array<string | number> }> = [];
        for (const m of payload.query.matchAll(/(p\d+):\s*pullRequest\(number:\s*(\d+)\)/g)) {
          const alias = m[1]!;
          const num = Number(m[2]);
          if (num === 42) {
            repository[alias] = {
              number: 42,
              title: "feat: workbench v2",
              url: "https://github.com/org/app/pull/42",
              state: "OPEN",
              isDraft: true,
              baseRefName: "develop",
              headRefName: "change/workbench-v2",
              mergedAt: null,
              updatedAt: "2026-12-16T04:00:00Z",
              additions: 120,
              deletions: 35,
              changedFiles: 7,
            };
          } else if (num === 43) {
            repository[alias] = {
              number: 43,
              title: "fix: zero diff",
              url: "https://github.com/org/app/pull/43",
              state: "MERGED",
              isDraft: false,
              baseRefName: "develop",
              headRefName: "change/zero-diff",
              mergedAt: "2026-12-17T08:00:00Z",
              updatedAt: "2026-12-17T08:00:00Z",
              additions: 0,
              deletions: 0,
              changedFiles: 0,
            };
          } else if (num === 44) {
            repository[alias] = {
              number: 44,
              title: "chore: closed pr",
              url: "https://github.com/org/app/pull/44",
              state: "CLOSED",
              isDraft: false,
              baseRefName: "develop",
              headRefName: "change/closed",
              mergedAt: null,
              updatedAt: "2026-12-17T09:00:00Z",
              additions: 10,
              deletions: 2,
              changedFiles: 1,
            };
          } else if (num === 404) {
            repository[alias] = null;
            errors.push({
              type: "NOT_FOUND",
              message: "Could not resolve to a PullRequest with the number of 404.",
              path: ["repository", alias],
            });
          } else if (num === 403) {
            repository[alias] = null;
            errors.push({
              type: "INSUFFICIENT_SCOPES",
              message: "Resource not accessible by personal access token",
              path: ["repository", alias],
            });
          } else if (num === 500) {
            repository[alias] = null;
            errors.push({
              type: "INTERNAL",
              message: "Something went wrong while executing your query.",
              path: ["repository", alias],
            });
          } else {
            repository[alias] = {
              number: num,
              title: `pr #${num}`,
              url: `https://github.com/org/app/pull/${num}`,
              state: "OPEN",
              isDraft: false,
              baseRefName: "develop",
              headRefName: `change/pr-${num}`,
              mergedAt: null,
              updatedAt: "2026-12-17T10:00:00Z",
              additions: num,
              deletions: 1,
              changedFiles: 2,
            };
          }
        }
        return json({ data: { repository }, ...(errors.length ? { errors } : {}) });
      }
      return new Response("not found", { status: 404 });
    };

    const provider = new GitHubProvider(mockFetch);
    const ctx = {
      identity: {
        providerId: "github",
        instanceId: "github.com",
        subjectId: "1",
        login: "alice",
        displayName: "Alice",
      },
      secret: new SecretHandle("ghp_test_token"),
      signal: new AbortController().signal,
    };

    const probe = await provider.probeWorkflow(ctx, repo, "develop");
    assert.equal(probe.kind, "file");
    assert.equal(probe.commit, sha);

    // Branch names containing `/` must keep path slashes unencoded for GitHub matching-refs
    const slashProbe = await provider.probeWorkflow(ctx, repo, "team/develop");
    assert.equal(slashProbe.kind, "file");

    const prs = await provider.resolvePullRequests(ctx, repo, [
      "https://github.com/org/app/pull/42",
      "https://github.com/org/app/pull/42/files",
      "https://github.com/org/app/pull/43",
      "https://github.com/org/app/pull/44",
      "https://github.com/org/app/pull/404/files",
      "https://github.com/org/app/pull/403",
      "https://github.com/org/app/pull/500",
      "https://github.com/other/repo/pull/9",
    ]);
    const pr42 = prs.get("https://github.com/org/app/pull/42")!;
    assert.equal(pr42.state, "draft");
    assert.equal(pr42.number, 42);
    assert.equal(pr42.additions, 120);
    assert.equal(pr42.deletions, 35);
    assert.equal(pr42.changedFiles, 7);
    assert.equal(pr42.diffUrl, "https://github.com/org/app/pull/42/files");
    assert.equal(pr42.embedUrl, undefined);

    // Duplicate URL variant pointing to same PR number is also hydrated
    assert.equal(prs.get("https://github.com/org/app/pull/42/files")?.additions, 120);

    const pr43 = prs.get("https://github.com/org/app/pull/43")!;
    assert.equal(pr43.state, "merged");
    assert.equal(pr43.additions, 0);
    assert.equal(pr43.deletions, 0);
    assert.equal(pr43.changedFiles, 0);

    assert.equal(prs.get("https://github.com/org/app/pull/44")?.state, "closed");

    // Partial NOT_FOUND does not poison valid PRs and avoids /files/files
    const pr404 = prs.get("https://github.com/org/app/pull/404/files")!;
    assert.equal(pr404.state, "unknown");
    assert.equal(pr404.diffUrl, "https://github.com/org/app/pull/404/files");
    assert.equal(pr404.error, undefined);

    // Per-alias INSUFFICIENT_SCOPES surfaces permission error
    const pr403 = prs.get("https://github.com/org/app/pull/403")!;
    assert.equal(pr403.state, "unknown");
    assert.match(pr403.error ?? "", /Pull requests: read/);

    // Per-alias non-NOT_FOUND transient GraphQL error surfaces unreadable error
    const pr500 = prs.get("https://github.com/org/app/pull/500")!;
    assert.equal(pr500.state, "unknown");
    assert.equal(pr500.error, "PR 状态暂时无法获取");

    // Foreign repo PR stays unknown
    assert.equal(prs.get("https://github.com/other/repo/pull/9")?.state, "unknown");

    // Batching > 50 PRs splits cleanly across multiple GraphQL requests and maps non-draft OPEN -> "open"
    let gqlCalls = 0;
    const batchProvider = new GitHubProvider(async (input, init) => {
      if (String(input).endsWith("/graphql")) gqlCalls++;
      return mockFetch(input, init);
    });
    const manyUrls = Array.from({ length: 55 }, (_, i) => `https://github.com/org/app/pull/${100 + i}`);
    const manyPrs = await batchProvider.resolvePullRequests(ctx, repo, [
      ...manyUrls,
      // Out-of-32-bit-int PR number degrades individually without breaking the GraphQL batch
      "https://github.com/org/app/pull/9999999999",
    ]);
    assert.equal(gqlCalls, 2);
    assert.equal(manyPrs.get("https://github.com/org/app/pull/154")?.state, "open");
    assert.equal(manyPrs.get("https://github.com/org/app/pull/154")?.additions, 154);
    assert.equal(manyPrs.get("https://github.com/org/app/pull/9999999999")?.state, "unknown");

    // HTTP 401 rethrows TOKEN_INVALID from resolvePullRequests
    const unauthProvider = new GitHubProvider(async () => new Response("Unauthorized", { status: 401 }));
    await assert.rejects(
      () => unauthProvider.resolvePullRequests(ctx, repo, ["https://github.com/org/app/pull/42"]),
      (err: unknown) => err instanceof ProviderError && err.code === "TOKEN_INVALID",
    );

    // data.repository === null with FORBIDDEN degrades batch with permission error
    const forbiddenRepoProvider = new GitHubProvider(
      async () =>
        new Response(
          JSON.stringify({
            data: { repository: null },
            errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const forbiddenPrs = await forbiddenRepoProvider.resolvePullRequests(ctx, repo, [
      "https://github.com/org/app/pull/42",
    ]);
    assert.equal(forbiddenPrs.get("https://github.com/org/app/pull/42")?.state, "unknown");
    assert.match(forbiddenPrs.get("https://github.com/org/app/pull/42")?.error ?? "", /Pull requests: read/);

    // GraphQL HTTP-200 RATE_LIMITED triggers GitHubCooldown and throws RATE_LIMITED with retryAfter
    const deadlines = new Map<string, number>();
    let nowMs = 1_700_000_000_000;
    const rlProvider = new GitHubProvider(
      async () =>
        new Response(
          JSON.stringify({
            data: null,
            errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json", "retry-after": "30" },
          },
        ),
      { now: () => nowMs, deadlines },
    );
    await assert.rejects(
      () => rlProvider.resolvePullRequests(ctx, repo, ["https://github.com/org/app/pull/42"]),
      (err: unknown) =>
        err instanceof ProviderError && err.code === "RATE_LIMITED" && err.retryAfter === "30",
    );
    assert.equal(deadlines.size, 1);

    // Mid-batch abort rethrows OPERATION_CANCELLED and stops subsequent batches
    const abortCtrl = new AbortController();
    let abortedBatchCalls = 0;
    const abortProvider = new GitHubProvider(async () => {
      abortedBatchCalls++;
      abortCtrl.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await assert.rejects(
      () =>
        abortProvider.resolvePullRequests({ ...ctx, signal: abortCtrl.signal }, repo, manyUrls),
      (err: unknown) => err instanceof ProviderError && err.code === "OPERATION_CANCELLED",
    );
    assert.equal(abortedBatchCalls, 1);

    // Cross-repo PRs are grouped per owner/repo; denied submodule repo degrades locally without breaking main repo.
    const groupedVars: Array<{ owner: string; name: string }> = [];
    const crossProvider = new GitHubProvider(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { variables: { owner: string; name: string } };
      groupedVars.push(body.variables);
      if (body.variables.name === "sub-denied") {
        return new Response(
          JSON.stringify({
            data: { repository: null },
            errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              p0: {
                number: body.variables.name === "app" ? 10 : 42,
                title: `PR for ${body.variables.name}`,
                url: `https://github.com/org/${body.variables.name}/pull/${body.variables.name === "app" ? 10 : 42}`,
                state: "OPEN",
                isDraft: false,
                baseRefName: "develop",
                headRefName: "change/sub",
                mergedAt: null,
                updatedAt: "2026-12-20T00:00:00Z",
                additions: 5,
                deletions: 1,
                changedFiles: 2,
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const crossMap = await crossProvider.resolvePullRequests(ctx, repo, [
      "https://github.com/org/app/pull/10",
      "https://github.com/org/sub-ok/pull/42",
      "https://github.com/org/sub-denied/pull/7",
    ]);
    assert.equal(groupedVars.length, 3);
    assert.equal(crossMap.get("https://github.com/org/app/pull/10")?.state, "open");
    assert.equal(crossMap.get("https://github.com/org/sub-ok/pull/42")?.state, "open");
    assert.equal(crossMap.get("https://github.com/org/sub-denied/pull/7")?.state, "unknown");
    assert.match(crossMap.get("https://github.com/org/sub-denied/pull/7")?.error ?? "", /权限/);
  });
});
