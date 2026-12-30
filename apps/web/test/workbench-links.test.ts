import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "../src/lib/model.ts";
import { findTrail } from "../src/lib/trails-view.ts";
import {
  CliLinksRateLimiter,
  cliLinksResponse,
} from "../src/server/cli-links.ts";
import { Discovery } from "../src/server/discovery.ts";
import { sessionCookieName } from "../src/server/personal-http.ts";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import {
  SecretHandle,
  repositoryKey,
  type ProviderContext,
  type RepositoryIdentity,
  type RepositoryProvider,
  type RepositorySelector,
} from "../src/server/providers/types.ts";
import { Repositories } from "../src/server/repositories.ts";
import { ShareLinks } from "../src/server/share-links.ts";
import {
  resolveWorkbenchLinkTarget,
  workbenchLinkResolveResponse,
} from "../src/server/workbench-links.ts";

function makeFakeProvider(
  providerId: string,
  instanceId: string,
  host: string,
  reposByToken: Record<string, RepositoryIdentity[]>,
): RepositoryProvider {
  return {
    id: providerId,
    describeConnection() {
      return {
        id: providerId,
        name: providerId,
        instance: instanceId,
        tokenUrl: `https://${host}/settings/tokens`,
        permissions: ["repo"],
      };
    },
    parseRepositoryUrl(rawUrl: string) {
      const u = new URL(rawUrl);
      if (u.hostname.toLowerCase() !== host) {
        throw new Error("unsupported host");
      }
      const clean = u.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
      if (!/^[\w.-]+\/[\w.-]+$/.test(clean)) {
        throw new Error("invalid path");
      }
      return {
        providerId,
        instanceId,
        fullName: clean.toLowerCase(),
      };
    },
    async authenticate(token: SecretHandle) {
      const val = token.use((v) => v);
      return {
        providerId,
        instanceId,
        subjectId: `sub-${val}`,
        login: `user-${val}`,
        displayName: `User ${val}`,
      };
    },
    async listRepositories(ctx: ProviderContext) {
      const list = reposByToken[ctx.secret.use((v) => v)] ?? [];
      return { items: list, nextCursor: undefined };
    },
    async resolveRepository(_ctx: ProviderContext, selector: RepositorySelector) {
      for (const list of Object.values(reposByToken)) {
        const hit = list.find(
          (r) =>
            (selector.repositoryId && r.repositoryId === selector.repositoryId) ||
            r.fullName.toLowerCase() === selector.fullName.toLowerCase(),
        );
        if (hit) return hit;
      }
      throw new Error("not found");
    },
    async probeWorkflow(_ctx: ProviderContext, _repo: RepositoryIdentity, integrationBranch: string) {
      return {
        kind: "file",
        commit: "a".repeat(40),
        bytes: Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            integrationBranch,
            releaseBranch: "master",
            openfolioUrl: "http://127.0.0.1:11117",
            specsPath: "docs/project/specs",
            documentRepo: {
              repository: "https://github.com/org/docs.git",
              branch: "main",
            },
          }),
        ),
      };
    },
    async assertRead() {},
    async readTextFile() {
      return null;
    },
    async checkBranchHead() {
      return null;
    },
    async compareBranch() {
      return null;
    },
    async readPullRequest() {
      return null;
    },
    async readSubmoduleMetadata() {
      return null;
    },
    gitAuthArgs() {
      return [];
    },
  } as unknown as RepositoryProvider;
}

function makeRepo(
  providerId: string,
  instanceId: string,
  host: string,
  fullName: string,
  repositoryId: string,
): RepositoryIdentity {
  return {
    providerId,
    instanceId,
    repositoryId,
    fullName,
    displayName: fullName.split("/")[1] ?? fullName,
    webUrl: `https://${host}/${fullName}`,
    cloneUrl: `https://${host}/${fullName}.git`,
    defaultBranch: "develop",
    archived: false,
  };
}

describe("ShareLinks mode isolation & backward compatibility", () => {
  it("isolates /w/[id] and /s/[id] short links while keeping legacy share files compatible", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-wlinks-"));
    try {
      const links = new ShareLinks(root);
      const target = {
        repository: "https://github.com/org/app",
        kind: "change" as const,
        trail: "token-rotate",
        integrationBranch: "develop",
      };

      const share = await links.prepare(target, { tdoc: "requirement.md" });
      const workbench = await links.prepareWorkbench(target, {
        tdoc: "requirement.md",
      });
      const workbenchAgain = await links.prepareWorkbench(target, {
        tdoc: "requirement.md",
      });

      assert.notEqual(share.shortId, workbench.shortId);
      assert.equal(workbench.shortId, workbenchAgain.shortId);
      assert.equal(await links.has(workbench.shortId), true);

      // Strict cross-mode isolation
      const readShare = await links.read(share.shortId);
      assert.equal(readShare.kind, "change");
      const readWorkbench = await links.readWorkbench(workbench.shortId);
      assert.equal(readWorkbench.mode, "workbench");
      assert.equal(readWorkbench.location?.tdoc, "requirement.md");

      await assert.rejects(() => links.read(workbench.shortId), {
        code: "SHARE_LINK_NOT_FOUND",
      });
      await assert.rejects(() => links.readWorkbench(share.shortId), {
        code: "SHARE_LINK_NOT_FOUND",
      });

      // Prototype share link cannot be read as workbench link
      const proto = await links.prepare(
        {
          repository: "https://github.com/org/app",
          kind: "prototypes",
          integrationBranch: "develop",
        },
        { p: "home" },
      );
      await assert.rejects(() => links.readWorkbench(proto.shortId), {
        code: "SHARE_LINK_NOT_FOUND",
      });

      // Reject sentinel and unsafe tdoc names in workbench mode
      for (const bad of ["__overview__", "__state__", "../secret.md", "a/b.md", " requirement.md"]) {
        await assert.rejects(
          () => links.prepareWorkbench(target, { tdoc: bad }),
          { code: "INVALID_PARAMETER" },
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("POST /api/cli/links & workbench link resolution", () => {
  it("issues tracked workbench/share short links, blocks untracked writes & abuse, and enforces strict workbench permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-cli-links-"));
    try {
      const repoA = makeRepo("github", "github.com", "github.com", "org/app", "101");
      const repoB = makeRepo("github", "github.com", "github.com", "org/other", "202");
      const repoC = makeRepo("github", "github.com", "github.com", "org/untracked", "303");

      const provider = makeFakeProvider("github", "github.com", "github.com", {
        "tok-conn1": [repoA],
        "tok-conn2": [repoB, repoC],
        "tok-bob": [repoB],
      });
      const registry = new ProviderRegistry([provider]);
      const sessions = new PersonalSessions(join(root, "personal"), registry);
      const discoveries = new Discovery(join(root, "discovery-v2"), sessions);
      const repos = new Repositories(join(root, "cache"), sessions, discoveries);

      const signal = new AbortController().signal;
      // Register Alice with two connections (conn1 active -> repoA; conn2 inactive -> repoB + untracked repoC)
      const aliceReg = await sessions.register(
        "",
        "alice",
        "password1234",
        signal,
        "test-browser",
      );
      const aliceCookie = aliceReg.cookie;
      const conn1 = await sessions.bind(
        aliceCookie,
        "github",
        "tok-conn1",
        "Work GH",
        signal,
      );
      const conn2 = await sessions.bind(
        aliceCookie,
        "github",
        "tok-conn2",
        "Alt GH",
        signal,
      );
      // Untrack repoC on conn2, then switch Alice back to conn1 as active
      await sessions.updatePreferences(aliceCookie, {
        untrackedRepositories: {
          [repositoryKey(repoC)]: {
            providerId: repoC.providerId,
            instanceId: repoC.instanceId,
            repositoryId: repoC.repositoryId,
            fullName: repoC.fullName,
          },
        },
      });
      await sessions.switchConnection(aliceCookie, conn1.connection.id, signal);

      // Register Bob with no access to repoA
      const bobReg = await sessions.register(
        "",
        "bob",
        "password1234",
        signal,
        "bob-browser",
      );
      const bobCookie = bobReg.cookie;
      const bobConn = await sessions.bind(
        bobCookie,
        "github",
        "tok-bob",
        "Bob GH",
        signal,
      );

      await discoveries.check(aliceCookie, conn1.connection.id, repoA.webUrl, "develop");
      await sessions.switchConnection(aliceCookie, conn2.connection.id, signal);
      await discoveries.check(aliceCookie, conn2.connection.id, repoB.webUrl, "develop");
      await discoveries.check(aliceCookie, conn2.connection.id, repoC.webUrl, "develop");
      await sessions.switchConnection(aliceCookie, conn1.connection.id, signal);
      await discoveries.check(bobCookie, bobConn.connection.id, repoB.webUrl, "develop");

      const postCliLink = (
        body: unknown,
        limiter?: CliLinksRateLimiter,
      ) =>
        cliLinksResponse(
          new Request("http://127.0.0.1:11117/api/cli/links", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
          { repos, limiter },
        );

      // 1. Tracked repo workbench short link
      const wRes = await postCliLink({
        mode: "workbench",
        repository: "https://github.com/org/app",
        kind: "change",
        trail: "token-rotate",
        integrationBranch: "develop",
        tdoc: "requirement.md",
      });
      assert.equal(wRes.status, 200);
      const wJson = (await wRes.json()) as {
        mode: string;
        shortId: string;
        web: string;
      };
      assert.equal(wJson.mode, "workbench");
      assert.match(wJson.shortId, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(wJson.web, `/w/${wJson.shortId}`);

      // 2. Tracked repo read-only share short link (matches ShareLinks.prepare hash)
      const sRes = await postCliLink({
        mode: "share",
        repository: "https://github.com/org/app",
        kind: "change",
        trail: "token-rotate",
        integrationBranch: "develop",
        tdoc: "requirement.md",
      });
      assert.equal(sRes.status, 200);
      const sJson = (await sRes.json()) as {
        mode: string;
        shortId: string;
        web: string;
        agent: string;
      };
      assert.equal(sJson.mode, "share");
      assert.notEqual(sJson.shortId, wJson.shortId);
      assert.equal(sJson.web, `/s/${sJson.shortId}`);
      assert.equal(sJson.agent, `/s/${sJson.shortId}/agent`);

      const filesBefore = (await readdir(join(root, "share-links"))).length;

      // 3. Untracked repo returns 404 and MUST NOT write any file
      const untrackedRes = await postCliLink({
        mode: "workbench",
        repository: "https://github.com/org/untracked",
        kind: "change",
        trail: "secret-change",
        integrationBranch: "develop",
      });
      assert.equal(untrackedRes.status, 404);
      const unknownRes = await postCliLink({
        mode: "workbench",
        repository: "https://github.com/stranger/unknown",
        kind: "change",
        trail: "x",
        integrationBranch: "develop",
      });
      assert.equal(unknownRes.status, 404);
      assert.equal((await readdir(join(root, "share-links"))).length, filesBefore);

      // 4. Reject prototypes & sentinel tdoc
      const protoRes = await postCliLink({
        mode: "share",
        repository: "https://github.com/org/app",
        kind: "prototypes",
        trail: "home",
        integrationBranch: "develop",
      });
      assert.equal(protoRes.status, 400);
      const sentinelRes = await postCliLink({
        mode: "workbench",
        repository: "https://github.com/org/app",
        kind: "change",
        trail: "token-rotate",
        integrationBranch: "develop",
        tdoc: "__state__",
      });
      assert.equal(sentinelRes.status, 400);

      // 5. Rate limiter: idempotent hits do not consume creation budget; burst new creations cap at 25
      //    across URL spelling variants (trailing slash / .git) sharing the same canonical repository key
      let clock = 1_000_000;
      const limiter = new CliLinksRateLimiter(() => clock);
      const repoVariants = [
        "https://github.com/org/app",
        "https://github.com/org/app/",
        "https://github.com/org/app.git",
        "https://github.com/org/app.git/",
      ];
      for (let i = 0; i < 25; i++) {
        const r = await postCliLink(
          {
            mode: "workbench",
            repository: repoVariants[i % repoVariants.length],
            kind: "change",
            trail: `burst-item-${i}`,
            integrationBranch: "develop",
          },
          limiter,
        );
        assert.equal(r.status, 200);
      }
      // 26th distinct creation using another URL variant still hits the same canonical repo create bucket -> 429
      const limitedRes = await postCliLink(
        {
          mode: "workbench",
          repository: "https://github.com/org/app.git",
          kind: "change",
          trail: "burst-item-overflow",
          integrationBranch: "develop",
        },
        limiter,
      );
      assert.equal(limitedRes.status, 429);
      // Advance 1.1s for request window reset; idempotent hit on existing short link still succeeds even with 0 create tokens
      clock += 1_100;
      const idempotentRes = await postCliLink(
        {
          mode: "workbench",
          repository: "https://github.com/org/app",
          kind: "change",
          trail: "burst-item-0",
          integrationBranch: "develop",
        },
        limiter,
      );
      assert.equal(idempotentRes.status, 200);

      // 6. Workbench resolution states
      const targetA = {
        repository: "https://github.com/org/app",
        kind: "change" as const,
        trail: "token-rotate",
        integrationBranch: "develop",
        tdoc: "requirement.md",
      };

      // Unauthenticated
      assert.deepEqual(
        await resolveWorkbenchLinkTarget(repos, "", targetA),
        { status: "unauthenticated" },
      );

      // Authenticated Alice active connection hit -> standard workbench URL
      const aliceResolved = await resolveWorkbenchLinkTarget(
        repos,
        aliceCookie,
        targetA,
      );
      assert.equal(aliceResolved.status, "resolved");
      if (aliceResolved.status === "resolved") {
        const u = new URL(aliceResolved.url, "http://127.0.0.1");
        assert.equal(u.pathname, "/");
        assert.equal(u.searchParams.get("repo"), repositoryKey(repoA));
        assert.equal(u.searchParams.get("fullName"), "org/app");
        assert.equal(u.searchParams.get("integrationBranch"), "develop");
        assert.equal(u.searchParams.get("m"), "trails");
        assert.equal(u.searchParams.get("trail"), "change:active:token-rotate");
        assert.equal(u.searchParams.get("tdoc"), "requirement.md");
      }

      // Archived trail dirName resolves directly to archive key
      const archivedResolved = await resolveWorkbenchLinkTarget(repos, aliceCookie, {
        ...targetA,
        trail: "2026-12-28-token-rotate",
      });
      assert.equal(archivedResolved.status, "resolved");
      if (archivedResolved.status === "resolved") {
        const u = new URL(archivedResolved.url, "http://127.0.0.1");
        assert.equal(
          u.searchParams.get("trail"),
          "change:archive:2026-12-28-token-rotate",
        );
      }

      // Authenticated Alice hitting repoB on her second connection -> switch_connection
      const switchRes = await resolveWorkbenchLinkTarget(repos, aliceCookie, {
        repository: "https://github.com/org/other",
        kind: "topic",
        trail: "roadmap",
        integrationBranch: "develop",
      });
      assert.equal(switchRes.status, "switch_connection");
      if (switchRes.status === "switch_connection") {
        assert.equal(switchRes.connection.id, conn2.connection.id);
        assert.equal(switchRes.connection.label, "Alt GH");
      }

      // Untracked repoC on Alice's second connection MUST NOT suggest switch_connection
      const untrackedResolve = await resolveWorkbenchLinkTarget(
        repos,
        aliceCookie,
        {
          repository: "https://github.com/org/untracked",
          kind: "change",
          trail: "secret-change",
          integrationBranch: "develop",
        },
      );
      assert.equal(untrackedResolve.status, "unavailable");

      // Bob does not have repoA -> unavailable (never leaks Alice's connection or downgrades)
      const bobRes = await resolveWorkbenchLinkTarget(repos, bobCookie, targetA);
      assert.equal(bobRes.status, "unavailable");

      // 7. POST /api/workbench-links/resolve enforces session + revision + origin
      const unauthApi = await workbenchLinkResolveResponse(
        new Request("http://127.0.0.1:11117/api/workbench-links/resolve", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:11117",
          },
          body: JSON.stringify({ shortId: wJson.shortId }),
        }),
        repos,
      );
      assert.equal(unauthApi.status, 401);

      const aliceSession = await sessions.get(aliceCookie);
      const authApi = await workbenchLinkResolveResponse(
        new Request("http://127.0.0.1:11117/api/workbench-links/resolve", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:11117",
            Cookie: `${sessionCookieName}=${aliceCookie}`,
            "X-OpenFolio-Revision": String(aliceSession.browserRevision),
          },
          body: JSON.stringify({ shortId: wJson.shortId }),
        }),
        repos,
      );
      assert.equal(authApi.status, 200);
      const authApiJson = (await authApi.json()) as { status: string; url: string };
      assert.equal(authApiJson.status, "resolved");
      assert.ok(authApiJson.url.startsWith("/?repo="));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("findTrail scoped archive fallback", () => {
  it("resolves change:active:<id> to archived change without colliding with same-id topic", () => {
    const snapshot = {
      topics: [
        {
          key: "topic:active:shared-id",
          kind: "topic",
          id: "shared-id",
          dirName: "shared-id",
          archived: false,
          title: "Topic",
          documents: [],
          collaborators: [],
        },
      ],
      changes: [
        {
          key: "change:archive:2026-12-28-shared-id",
          kind: "change",
          id: "shared-id",
          dirName: "2026-12-28-shared-id",
          archived: true,
          archiveDate: "2026-12-28",
          title: "Archived Change",
          documents: [],
          collaborators: [],
        },
      ],
      spikes: [],
    } as unknown as Snapshot;

    const hit = findTrail(snapshot, "change:active:shared-id");
    assert.equal(hit?.key, "change:archive:2026-12-28-shared-id");

    const topicHit = findTrail(snapshot, "topic:active:shared-id");
    assert.equal(topicHit?.key, "topic:active:shared-id");
  });
});
