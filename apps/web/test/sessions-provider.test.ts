import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import { GitHubProvider } from "../src/server/providers/github.ts";
import {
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

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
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
      if (url.includes("/pulls?state=all")) {
        return json([
          {
            number: 42,
            title: "feat: workbench v2",
            html_url: "https://github.com/org/app/pull/42",
            state: "open",
            draft: true,
            base: { ref: "develop" },
            head: { ref: "change/workbench-v2" },
            merged_at: null,
            updated_at: "2026-12-16T04:00:00Z",
          },
        ]);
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
    ]);
    const pr42 = prs.get("https://github.com/org/app/pull/42")!;
    assert.equal(pr42.state, "draft");
    assert.equal(pr42.number, 42);
    assert.equal(pr42.diffUrl, "https://github.com/org/app/pull/42/files");
    assert.equal(pr42.embedUrl, undefined);
  });
});
