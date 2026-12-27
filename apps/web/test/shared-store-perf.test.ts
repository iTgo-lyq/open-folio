import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitReader } from "../src/server/git.ts";
import { SnapshotStore } from "../src/server/store.ts";
import { Repositories } from "../src/server/repositories.ts";
import { repositoryPermissions } from "../src/server/repository-permissions.ts";
import { RepositoryRefresher } from "../src/server/background-refresh.ts";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { Discovery } from "../src/server/discovery.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import {
  ProviderError,
  repositoryKey,
  type RepositoryIdentity,
  type RepositoryProvider,
} from "../src/server/providers/types.ts";
import {
  cookieHeader,
  requestOrigin,
  requirePersonalOrigin,
} from "../src/server/personal-http.ts";
import { AppError } from "../src/server/errors.ts";
import { formatSyncLogLine, sanitizeLogDetail } from "../src/server/sync-log.ts";
import { fastInspectMarkdown, inspectMarkdown } from "../src/lib/markdown.ts";
import { DEFAULT_LIMITS, type PullRequestInfo } from "../src/lib/model.ts";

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
      GIT_AUTHOR_NAME: "测试作者",
      GIT_AUTHOR_EMAIL: "1001+alice@users.noreply.github.com",
      GIT_COMMITTER_NAME: "测试作者",
      GIT_COMMITTER_EMAIL: "1001+alice@users.noreply.github.com",
      ...envExtra,
    },
  });
  return stdout.trim();
}

class CountingGitReader extends GitReader {
  scanTreeCalls = 0;
  diffTreeCalls = 0;
  readTrailHistoryCalls = 0;

  override async scanTree(
    ...args: Parameters<GitReader["scanTree"]>
  ): ReturnType<GitReader["scanTree"]> {
    this.scanTreeCalls++;
    return super.scanTree(...args);
  }

  override async diffTree(
    ...args: Parameters<GitReader["diffTree"]>
  ): ReturnType<GitReader["diffTree"]> {
    this.diffTreeCalls++;
    return super.diffTree(...args);
  }

  override async readTrailHistory(
    ...args: Parameters<GitReader["readTrailHistory"]>
  ): ReturnType<GitReader["readTrailHistory"]> {
    this.readTrailHistoryCalls++;
    return super.readTrailHistory(...args);
  }
}

async function createCodeAndDocRepos(root: string) {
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
  await mkdir(join(codeWork, "docs/specs/auth"), { recursive: true });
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
  await writeFile(join(codeWork, "docs/specs/auth/spec.md"), "# 认证能力\n\nv1\n");
  await git(codeWork, ["add", "."]);
  await git(codeWork, ["commit", "-m", "code c1"]);

  // Add second commit so remote history depth > 1
  await writeFile(join(codeWork, "docs/specs/auth/spec.md"), "# 认证能力\n\nv2\n");
  // Add an oversized markdown file to test FILE_TOO_LARGE reuse
  await writeFile(
    join(codeWork, "docs/specs/auth/huge.md"),
    "x".repeat(4096),
  );
  await git(codeWork, ["add", "."]);
  await git(codeWork, ["commit", "-m", "code c2"]);
  await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
  await git(codeWork, ["push", "-u", "origin", "develop"]);

  await git(docWork, ["init", "-b", "main"]);
  await mkdir(join(docWork, "changes/perf-opt"), { recursive: true });
  await writeFile(
    join(docWork, "changes/perf-opt/change.json"),
    JSON.stringify({
      schemaVersion: 2,
      id: "perf-opt",
      title: "性能优化",
      branch: "change/perf-opt",
      stage: "execute",
      status: "active",
      pr: "https://github.com/org/app/pull/77",
    }),
  );
  await writeFile(
    join(docWork, "changes/perf-opt/requirement.md"),
    "# 需求\n\n关联 [认证能力](docs/specs/auth/spec.md)。\n",
  );
  await git(docWork, ["add", "."]);
  await git(docWork, ["commit", "-m", "doc c1"], {
    GIT_AUTHOR_NAME: "张三",
    GIT_AUTHOR_EMAIL: "1001+zhangsan@users.noreply.github.com",
    GIT_AUTHOR_DATE: "2026-10-01T10:00:00Z",
  });
  await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
  await git(docWork, ["push", "-u", "origin", "main"]);

  return { codeRemote, codeWork, docRemote, docWork };
}

describe("Shared SnapshotStore & decoupled Git performance", () => {
  it("decouples code/doc scans (with FILE_TOO_LARGE), shallow-fetches code, streams incremental/force-push trail history, and caches hot snapshots", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-perf-t1-"));
    try {
      const { codeRemote, codeWork, docRemote, docWork } =
        await createCodeAndDocRepos(root);
      const cacheRoot = join(root, "repositories-v3");
      const limits = { ...DEFAULT_LIMITS, markdownBytes: 1024 };

      let lastCodeReader!: CountingGitReader;
      let lastDocReader!: CountingGitReader;
      const store = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new CountingGitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async (_cfg, signal) => {
            const docReader = new CountingGitReader(
              join(dir, "..", "docs.git"),
              `file://${docRemote}`,
              signal,
            );
            lastDocReader = docReader;
            return { reader: docReader, repositoryKey: "doc-repo-key" };
          };
          lastCodeReader = reader;
          return reader;
        },
        "shared-repo-key",
      );

      const project = {
        id: "repo-1",
        name: "org/app",
        repositoryUrl: "https://github.com/org/app",
        integrationBranch: "develop",
      };

      const prMap = new Map<string, PullRequestInfo>([
        [
          "https://github.com/org/app/pull/77",
          {
            url: "https://github.com/org/app/pull/77",
            diffUrl: "https://github.com/org/app/pull/77/files",
            number: 77,
            title: "perf: decoupled sync",
            state: "open",
          },
        ],
      ]);

      // 1. Initial full refresh
      const r1 = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(r1.docStatus, "refreshed");
      assert.equal(lastCodeReader.scanTreeCalls, 1);
      assert.equal(lastDocReader.scanTreeCalls, 1);
      assert.equal(lastDocReader.readTrailHistoryCalls, 1);
      assert.equal(r1.snapshot.changes[0]?.creator?.name, "张三");
      assert.equal(r1.snapshot.changes[0]?.creator?.subjectId, "1001");
      assert.equal(r1.snapshot.specRelatedTrails["auth"]?.length, 1);
      // Oversized file should exist as readable: false
      const huge = r1.snapshot.documents.find((d) => d.path.endsWith("huge.md"));
      assert.equal(huge?.readable, false);

      // Verify code repo is shallow (--depth=1) even though remote has 2 commits
      const codeDepth = await git(join(store.directory(), "repo.git"), [
        "rev-list",
        "--count",
        "develop",
      ]);
      assert.equal(codeDepth, "1");

      // 2. Code-only commit: MUST skip doc scanTree & readTrailHistory, yet still re-link new Spec
      await mkdir(join(codeWork, "docs/specs/billing"), { recursive: true });
      await writeFile(
        join(codeWork, "docs/specs/billing/spec.md"),
        "# 计费能力\n",
      );
      await git(codeWork, ["add", "."]);
      await git(codeWork, ["commit", "-m", "code c3 add billing spec"]);
      await git(codeWork, ["push", "origin", "develop"]);

      const r2 = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(r2.docStatus, "refreshed");
      assert.equal(lastCodeReader.scanTreeCalls, 1);
      assert.equal(lastDocReader.scanTreeCalls, 0);
      assert.equal(lastDocReader.readTrailHistoryCalls, 0);
      assert.equal(r2.snapshot.specs.length, 2);
      assert.equal(r2.snapshot.changes[0]?.creator?.name, "张三");
      assert.equal(r2.snapshot.specRelatedTrails["auth"]?.length, 1);

      // 3. Doc-only commit by second Chinese collaborator: MUST skip code scanTree & incrementally merge collaborator
      await writeFile(
        join(docWork, "changes/perf-opt/technical.md"),
        "# 技术设计\n\n关联 [计费能力](docs/specs/billing/spec.md)。\n",
      );
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c2 collaborator"], {
        GIT_AUTHOR_NAME: "李四研发",
        GIT_AUTHOR_EMAIL: "2002+lisi@users.noreply.github.com",
        GIT_AUTHOR_DATE: "2026-10-02T12:00:00Z",
      });
      await git(docWork, ["push", "origin", "main"]);

      const r3 = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(r3.docStatus, "refreshed");
      assert.equal(lastCodeReader.scanTreeCalls, 0);
      assert.equal(lastDocReader.scanTreeCalls, 0);
      assert.equal(lastDocReader.diffTreeCalls, 1);
      assert.equal(lastDocReader.readTrailHistoryCalls, 1);
      const change3 = r3.snapshot.changes[0]!;
      assert.equal(change3.creator?.name, "张三");
      assert.equal(change3.createdAt, "2026-10-01T10:00:00Z");
      assert.deepEqual(
        change3.collaborators.map((a) => a.login),
        ["zhangsan", "lisi"],
      );
      assert.equal(r3.snapshot.specRelatedTrails["billing"]?.length, 1);

      // 3b. Second incremental commit by third collaborator: verify exact collaborator ordering parity with cold full scan
      await writeFile(
        join(docWork, "changes/perf-opt/plan.md"),
        "# 计划\n\nT1\n",
      );
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "doc c3 third collaborator"], {
        GIT_AUTHOR_NAME: "赵六",
        GIT_AUTHOR_EMAIL: "4004+zhaoliu@users.noreply.github.com",
        GIT_AUTHOR_DATE: "2026-10-03T12:00:00Z",
      });
      await git(docWork, ["push", "origin", "main"]);

      const r3b = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      const coldFull = await lastDocReader.readTrailHistory(
        r3b.snapshot.documentStorage.commit!,
        null,
        {
          repository: "https://github.com/org/app-docs.git",
          branch: "main",
        },
      );
      assert.deepEqual(
        r3b.snapshot.changes[0]?.collaborators,
        coldFull.entries["changes/perf-opt"]?.collaborators,
      );
      assert.deepEqual(
        r3b.snapshot.changes[0]?.collaborators.map((a) => a.login),
        ["zhangsan", "zhaoliu", "lisi"],
      );

      // Verify trail-history.json persisted on disk matches docCommit
      const histFile = JSON.parse(
        await readFile(join(store.directory(), "trail-history.json"), "utf8"),
      ) as { commit: string; entries: Record<string, unknown> };
      assert.equal(histFile.commit, r3b.snapshot.documentStorage.commit);

      // 4. Force-push rewrite on doc repo: MUST fall back to full scan and reflect rewritten author
      await git(docWork, ["checkout", "--orphan", "rewritten"]);
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "rewritten history"], {
        GIT_AUTHOR_NAME: "王五",
        GIT_AUTHOR_EMAIL: "3003+wangwu@users.noreply.github.com",
        GIT_AUTHOR_DATE: "2026-10-05T08:00:00Z",
      });
      await git(docWork, ["branch", "-M", "rewritten", "main"]);
      await git(docWork, ["push", "--force", "origin", "main"]);

      const r4 = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(r4.docStatus, "refreshed");
      assert.equal(lastDocReader.scanTreeCalls, 1);
      assert.equal(r4.snapshot.changes[0]?.creator?.name, "王五");
      assert.deepEqual(
        r4.snapshot.changes[0]?.collaborators.map((a) => a.login),
        ["wangwu"],
      );

      // 5. Hot snapshot memory cache: deleting snapshot file on disk still serves cached snapshot, and checkedAt updates cache
      const r4Checked = await store.refresh(project, limits, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(r4Checked.snapshot.id, r4.snapshot.id);
      assert.ok(
        r4Checked.snapshot.checkedAt &&
          r4.snapshot.checkedAt &&
          r4Checked.snapshot.checkedAt >= r4.snapshot.checkedAt,
      );

      await unlink(join(store.directory(), "snapshots", `${r4.snapshot.id}.json`));
      const hotLoaded = await store.loadSnapshot(r4.snapshot.id);
      assert.equal(hotLoaded?.id, r4.snapshot.id);
      assert.equal(hotLoaded?.checkedAt, r4Checked.snapshot.checkedAt);

      // 6. Explicit failure on invalid commit in readTrailHistory (never silently returns empty)
      await assert.rejects(
        () =>
          lastDocReader.readTrailHistory("f".repeat(40), null, {
            repository: "https://github.com/org/app-docs.git",
            branch: "main",
          }),
        (err: unknown) =>
          err instanceof AppError && err.code === "GIT_READ_FAILED",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("protects shared doc data on low-privilege refresh and isolates caller-scoped errors across concurrent waiters", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-perf-priv-"));
    try {
      const { codeRemote, codeWork, docRemote, docWork } = await createCodeAndDocRepos(root);
      const cacheRoot = join(root, "repositories-v3");
      const project = {
        id: "repo-1",
        name: "org/app",
        repositoryUrl: "https://github.com/org/app",
        integrationBranch: "develop",
      };

      const prMap = new Map<string, PullRequestInfo>([
        [
          "https://github.com/org/app/pull/77",
          {
            url: "https://github.com/org/app/pull/77",
            diffUrl: "https://github.com/org/app/pull/77/files",
            number: 77,
            title: "perf: shared",
            state: "open",
          },
        ],
      ]);

      // User A (code + doc access) populates shared cache
      const storeA = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async (_cfg, signal) => ({
            reader: new GitReader(join(dir, "..", "docs.git"), `file://${docRemote}`, signal),
            repositoryKey: "doc-repo-key",
          });
          return reader;
        },
        "shared-repo-key",
        async () => {},
      );

      const initial = await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      assert.equal(initial.docStatus, "refreshed");
      assert.equal(initial.snapshot.changes.length, 1);

      // Push a new code commit; User B (code-only, denied doc repo) refreshes
      await writeFile(
        join(codeWork, "docs/specs/auth/spec.md"),
        "# 认证能力\n\nv3 by code-only refresh\n",
      );
      await git(codeWork, ["add", "."]);
      await git(codeWork, ["commit", "-m", "code c3"]);
      await git(codeWork, ["push", "origin", "develop"]);

      let resolvePrCalledByB = false;
      const storeB = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async () => {
            throw new AppError("READ_DENIED", "无文档仓权限", 403);
          };
          return reader;
        },
        "shared-repo-key",
        async () => {
          throw new AppError("READ_DENIED", "无文档仓权限", 403);
        },
      );

      const lowPriv = await storeB.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => {
          resolvePrCalledByB = true;
          return new Map();
        },
      });
      assert.equal(lowPriv.docStatus, "preserved-denied");
      assert.equal(resolvePrCalledByB, false);

      // User B reading workbench sees stripped docs
      const wbB = await storeB.workbench();
      assert.equal(wbB.snapshot?.changes.length, 0);
      assert.ok(wbB.snapshot?.documentStorage.message);

      // User A reading workbench STILL sees full Trails and preserved PR state + updated codeCommit
      const wbA = await storeA.workbench();
      assert.equal(wbA.snapshot?.codeCommit, lowPriv.snapshot.codeCommit);
      assert.equal(wbA.snapshot?.changes.length, 1);
      assert.equal(wbA.snapshot?.changes[0]?.pr?.state, "open");
      assert.equal(wbA.snapshot?.changes[0]?.creator?.name, "张三");

      // Concurrent caller error isolation: User C fails with TOKEN_INVALID while User A awaits
      let releaseC!: () => void;
      const cReady = new Promise<void>((resolve) => {
        releaseC = resolve;
      });
      const storeC = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async () => {
            await cReady;
            throw new AppError("TOKEN_INVALID", "token expired", 401);
          };
          return reader;
        },
        "shared-repo-key",
      );

      const pC = storeC.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
      });
      // Wait a tick so C claims pendingMap, then A queues behind C
      await new Promise((r) => setTimeout(r, 20));
      const pA = storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMap,
      });
      releaseC();

      await assert.rejects(
        () => pC,
        (err: unknown) => err instanceof AppError && err.code === "TOKEN_INVALID",
      );
      const outcomeA = await pA;
      assert.equal(outcomeA.docStatus, "refreshed");

      // Fast-path refresh with unchanged commits detects newly hydrated PR diff stats via prChanged
      const prMapWithStats = new Map(prMap);
      const firstPrUrl = [...prMap.keys()][0]!;
      prMapWithStats.set(firstPrUrl, {
        ...prMap.get(firstPrUrl)!,
        additions: 88,
        deletions: 14,
        changedFiles: 4,
      });
      const statsRefresh = await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => prMapWithStats,
      });
      assert.notEqual(statsRefresh.snapshot.id, outcomeA.snapshot.id);
      assert.equal(statsRefresh.snapshot.changes[0]?.pr?.additions, 88);
      assert.equal(statsRefresh.snapshot.changes[0]?.pr?.deletions, 14);
      assert.equal(statsRefresh.snapshot.changes[0]?.pr?.changedFiles, 4);

      // Merged PR without stats is still fetched once to backfill stats, then reused without re-fetching
      const mergedWithoutStats = new Map(prMap);
      mergedWithoutStats.set(firstPrUrl, {
        ...prMap.get(firstPrUrl)!,
        state: "merged",
      });
      await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => mergedWithoutStats,
      });

      const backfillCalls: string[][] = [];
      const backfilled = await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async (urls) => {
          backfillCalls.push(urls);
          return new Map([
            [
              firstPrUrl,
              {
                ...mergedWithoutStats.get(firstPrUrl)!,
                additions: 88,
                deletions: 14,
                changedFiles: 4,
              },
            ],
          ]);
        },
      });
      assert.deepEqual(backfillCalls, [[firstPrUrl]]);
      assert.equal(backfilled.snapshot.changes[0]?.pr?.state, "merged");
      assert.equal(backfilled.snapshot.changes[0]?.pr?.additions, 88);

      // Fast-path refresh skips immutable merged PR with complete stats completely
      let skippedFastPathCalled = false;
      const reusedFast = await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async () => {
          skippedFastPathCalled = true;
          return new Map();
        },
      });
      assert.equal(skippedFastPathCalled, false);
      assert.equal(reusedFast.snapshot.changes[0]?.pr?.state, "merged");
      assert.equal(reusedFast.snapshot.changes[0]?.pr?.additions, 88);

      // Full refresh path (after new doc commit) also skips immutable merged PR and fetches only new/open PRs
      const secondPrUrl = "https://github.com/org/app/pull/99";
      await mkdir(join(docWork, "changes/c2"), { recursive: true });
      await writeFile(
        join(docWork, "changes/c2/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "c2",
          title: "Change 2",
          status: "active",
          stage: "execute",
          branch: "change/c2",
          pr: secondPrUrl,
        }),
      );
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "add c2"]);
      await git(docWork, ["push", "origin", "main"]);

      const fullRefreshCalls: string[][] = [];
      const fullRefreshed = await storeA.refresh(project, DEFAULT_LIMITS, {
        signal: new AbortController().signal,
        beforePublish: async () => {},
        resolvePullRequests: async (urls) => {
          fullRefreshCalls.push(urls);
          return new Map([
            [
              secondPrUrl,
              {
                url: secondPrUrl,
                diffUrl: `${secondPrUrl}/files`,
                number: 99,
                title: "feat: c2",
                state: "open",
                additions: 12,
                deletions: 3,
                changedFiles: 1,
              },
            ],
          ]);
        },
      });
      assert.deepEqual(fullRefreshCalls, [[secondPrUrl]]);
      const mergedChange = fullRefreshed.snapshot.changes.find((c) => c.pr?.url === firstPrUrl);
      const openChange = fullRefreshed.snapshot.changes.find((c) => c.id === "c2");
      assert.equal(mergedChange?.pr?.state, "merged");
      assert.equal(mergedChange?.pr?.additions, 88);
      assert.equal(openChange?.pr?.state, "open");
      assert.equal(openChange?.pr?.additions, 12);

      // Shared errorMap MUST NOT contain C's TOKEN_INVALID error
      const wbAfter = await storeA.workbench();
      assert.equal(wbAfter.refresh.errorCode, undefined);
      assert.equal(wbAfter.refresh.error, undefined);

      // Aborted signal during openDocuments MUST throw rather than falling into preserved-denied
      const abortCtrl = new AbortController();
      const storeAbort = new SnapshotStore(
        cacheRoot,
        (dir) => {
          const reader = new GitReader(dir, `file://${codeRemote}`);
          reader.openDocuments = async () => {
            abortCtrl.abort();
            throw new AppError("GIT_READ_FAILED", "Git 读取已取消。", 503);
          };
          return reader;
        },
        "shared-repo-key",
      );
      await assert.rejects(
        () =>
          storeAbort.refresh(project, DEFAULT_LIMITS, {
            signal: abortCtrl.signal,
            beforePublish: async () => {},
          }),
        (err: unknown) =>
          err instanceof AppError && err.code === "GIT_READ_FAILED",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shares one repository instance across multiple workspaces and deduplicates/fails over background refresh", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-shared-multi-"));
    try {
      const { codeRemote, docRemote } = await createCodeAndDocRepos(root);

      const codeIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "5001",
        fullName: "org/app",
        displayName: "app",
        webUrl: "https://github.com/org/app",
        cloneUrl: "https://github.com/org/app.git",
        defaultBranch: "develop",
      };
      const docIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "5002",
        fullName: "org/app-docs",
        displayName: "app-docs",
        webUrl: "https://github.com/org/app-docs",
        cloneUrl: "https://github.com/org/app-docs.git",
        defaultBranch: "main",
      };

      const state = {
        bobCanReadDoc: false,
        aliceRevoked: false,
        gitTransportCallsByLogin: [] as string[],
      };

      const provider: RepositoryProvider = {
        id: "github",
        describeConnection: () => ({
          id: "github",
          name: "GitHub",
          instance: "github.com",
          tokenUrl: "https://github.com/settings/tokens",
          permissions: ["Contents: Read"],
        }),
        parseRepositoryUrl: (input) => {
          if (input.includes("app-docs")) return { fullName: "org/app-docs" };
          return { fullName: "org/app" };
        },
        authenticate: async (secret) => ({
          providerId: "github",
          instanceId: "github.com",
          subjectId: secret.use((v) => (v.includes("bob") ? "2002" : "1001")),
          login: secret.use((v) => (v.includes("bob") ? "bob" : "alice")),
          displayName: secret.use((v) => (v.includes("bob") ? "Bob" : "Alice")),
        }),
        listRepositories: async () => ({ items: [codeIdentity], nextCursor: null }),
        resolveRepository: async (ctx, selector) => {
          if (ctx.identity.login === "alice" && state.aliceRevoked) {
            throw new ProviderError("TOKEN_INVALID", "revoked", 401);
          }
          if (
            selector.repositoryId === "5002" ||
            selector.fullName === "org/app-docs"
          ) {
            if (ctx.identity.login === "bob" && !state.bobCanReadDoc) {
              throw new ProviderError("READ_DENIED", "no doc access", 403);
            }
            return docIdentity;
          }
          return codeIdentity;
        },
        assertRead: async (ctx, repo) => {
          if (ctx.identity.login === "alice" && state.aliceRevoked) {
            throw new ProviderError("TOKEN_INVALID", "revoked", 401);
          }
          if (
            repo.repositoryId === "5002" &&
            ctx.identity.login === "bob" &&
            !state.bobCanReadDoc
          ) {
            throw new ProviderError("READ_DENIED", "no doc access", 403);
          }
        },
        probeWorkflow: async () => ({
          kind: "file",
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
        gitTransport: async (ctx, repo) => {
          state.gitTransportCallsByLogin.push(
            `${ctx.identity.login}:${repo.displayName}`,
          );
          return {
            url: repo.cloneUrl,
            username: "x-access-token",
            secret: ctx.secret,
          };
        },
      };

      const registry = new ProviderRegistry([provider]);
      const sessions = new PersonalSessions(join(root, "personal"), registry);
      const disc = new Discovery(join(root, "discovery"), sessions);
      const reposRoot = join(root, "repositories-v3");
      const repos = new Repositories(reposRoot, sessions, disc, (dir, transport) => {
        const localUrl = transport.url.includes("app-docs")
          ? `file://${docRemote}`
          : `file://${codeRemote}`;
        return new GitReader(dir, localUrl);
      });

      const sig = new AbortController().signal;
      const bobReg = await sessions.register("", "bob", "password1234", sig, "Dev");
      const bobBound = await sessions.bind(
        bobReg.cookie,
        "github",
        "ghp_bob_token_12345",
        "Bob",
        sig,
        bobReg.session.browserRevision,
      );
      const aliceReg = await sessions.register(
        "",
        "alice",
        "password1234",
        sig,
        "Dev",
      );
      const aliceBound = await sessions.bind(
        aliceReg.cookie,
        "github",
        "ghp_alice_token_12345",
        "Alice",
        sig,
        aliceReg.session.browserRevision,
      );

      // Both users discover the same repository
      await disc.check(
        bobReg.cookie,
        bobBound.connection.id,
        "https://github.com/org/app",
        "develop",
      );
      await disc.check(
        aliceReg.cookie,
        aliceBound.connection.id,
        "https://github.com/org/app",
        "develop",
      );

      const repoKey = repositoryKey(codeIdentity);
      let fakeNow = 1_000_000;
      repositoryPermissions(sessions).now = () => fakeNow;
      const errors: unknown[] = [];
      const refresher = new RepositoryRefresher(repos, {
        now: () => fakeNow,
        limits: async () => DEFAULT_LIMITS,
        onError: (e) => errors.push(e),
      });

      // Scan 1: Bob is listed first (no doc access) -> fails over to Alice (doc access) and locks Alice as preferred
      await refresher.scan();
      assert.equal(errors.length, 0);

      // Verify ONLY ONE shared repository cache directory exists under repositories-v3/
      const repoEntries = (await readdir(reposRoot)).filter(
        (name) => name !== "writer.lock",
      );
      assert.equal(repoEntries.length, 1);

      // Both users read the shared snapshot via hot read path (zero new gitTransport calls!)
      const transportCountBeforeRead = state.gitTransportCallsByLogin.length;
      const aliceWb = await repos.read(
        aliceReg.cookie,
        aliceBound.connection.id,
        repoKey,
        (ctx) => ctx.store.workbench(),
      );
      const bobWb = await repos.read(
        bobReg.cookie,
        bobBound.connection.id,
        repoKey,
        (ctx) => ctx.store.workbench(),
      );
      assert.equal(
        state.gitTransportCallsByLogin.length,
        transportCountBeforeRead,
      );
      assert.equal(aliceWb.snapshot?.changes.length, 1);
      assert.equal(bobWb.snapshot?.changes.length, 0);
      assert.ok(bobWb.snapshot?.documentStorage.message);

      // Scan 2 (after idle interval): uses preferredWorkspace (Alice) ONLY — 1 repo refresh instead of 2!
      state.gitTransportCallsByLogin.length = 0;
      fakeNow += 6 * 60_000;
      await refresher.scan();
      assert.deepEqual(state.gitTransportCallsByLogin, [
        "alice:app",
        "alice:app-docs",
      ]);

      // Scan 3: Alice's token is revoked & Bob now has doc access -> fails over to Bob cleanly!
      state.aliceRevoked = true;
      state.bobCanReadDoc = true;
      state.gitTransportCallsByLogin.length = 0;
      fakeNow += 6 * 60_000;
      await refresher.scan();
      assert.equal(errors.length, 0);
      assert.deepEqual(state.gitTransportCallsByLogin, [
        "bob:app",
        "bob:app-docs",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("handles multi-hop x-forwarded-proto headers for reverse proxy origin and cookies", () => {
    const req = new Request("http://127.0.0.1:11117/api/session", {
      method: "POST",
      headers: {
        host: "proxy.example.net",
        origin: "https://proxy.example.net",
        "x-forwarded-proto": "https, http",
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(requestOrigin(req), "https://proxy.example.net");
    assert.doesNotThrow(() => requirePersonalOrigin(req));
    const header = cookieHeader(req, "tok123", Date.now() + 60_000);
    assert.ok(header.includes("; Secure"));
  });

  it("redacts secrets in sync logs and preserves heading.id parity in fastInspectMarkdown", () => {
    const redacted = sanitizeLogDetail(
      "fatal: unable to access https://user:ghp_SuperSecretToken123456@github.com/org/repo.git Authorization: Basic YWJjZGVmZ2hpamts",
    );
    assert.ok(redacted);
    assert.ok(!redacted.includes("ghp_SuperSecretToken123456"));
    assert.ok(!redacted.includes("YWJjZGVmZ2hpamts"));
    assert.ok(!redacted.includes("user:"));

    const line = formatSyncLogLine({
      trigger: "manual",
      repo: "org/app",
      branch: "develop",
      mode: "git-incremental",
      docStatus: "refreshed",
      totalMs: 12.34,
      stages: { docNetMs: 5.1, indexMs: 1.2 },
      changedFiles: 1,
    });
    assert.ok(line.includes("[openfolio-sync]"));
    assert.ok(line.includes("mode=git-incremental"));

    const sampleMd = [
      "---",
      "title: front",
      "---",
      "# **Bold** `code_var` and [Link](docs/specs/auth/spec.md)",
      "",
      "## Section with \\*escaped\\* & foo_bar_baz",
      "",
      "```md",
      "# Not a heading inside fence",
      "```",
      "",
      "Setext Title",
      "------------",
      "",
      "See [ref link][SPEC-REF].",
      "",
      "[spec-ref]: docs/specs/billing/spec.md",
    ].join("\n");
    const remarkRes = inspectMarkdown(sampleMd);
    const fastRes = fastInspectMarkdown(sampleMd);
    assert.equal(fastRes.title, remarkRes.title);
    assert.deepEqual(fastRes.headings, remarkRes.headings);
    assert.deepEqual(
      fastRes.links.map((l) => l.url),
      remarkRes.links.map((l) => l.url),
    );
  });
});
