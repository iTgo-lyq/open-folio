import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitReader } from "../src/server/git.ts";
import { SnapshotStore } from "../src/server/store.ts";
import { AppError } from "../src/server/errors.ts";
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
  readTrailHistoryCalls = 0;

  override async scanTree(
    ...args: Parameters<GitReader["scanTree"]>
  ): ReturnType<GitReader["scanTree"]> {
    this.scanTreeCalls++;
    return super.scanTree(...args);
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
      assert.equal(lastDocReader.scanTreeCalls, 1);
      assert.equal(lastDocReader.readTrailHistoryCalls, 1);
      const change3 = r3.snapshot.changes[0]!;
      assert.equal(change3.creator?.name, "张三");
      assert.equal(change3.createdAt, "2026-10-01T10:00:00Z");
      assert.deepEqual(
        change3.collaborators.map((a) => a.login),
        ["zhangsan", "lisi"],
      );
      assert.equal(r3.snapshot.specRelatedTrails["billing"]?.length, 1);

      // Verify trail-history.json persisted on disk matches docCommit
      const histFile = JSON.parse(
        await readFile(join(store.directory(), "trail-history.json"), "utf8"),
      ) as { commit: string; entries: Record<string, unknown> };
      assert.equal(histFile.commit, r3.snapshot.documentStorage.commit);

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
      const { codeRemote, codeWork, docRemote } = await createCodeAndDocRepos(root);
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

      // Shared errorMap MUST NOT contain C's TOKEN_INVALID error
      const wbAfter = await storeA.workbench();
      assert.equal(wbAfter.refresh.errorCode, undefined);
      assert.equal(wbAfter.refresh.error, undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
