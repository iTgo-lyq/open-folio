import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import { personalFixture } from "./personal-fixture.ts";
import { DEFAULT_LIMITS } from "../src/lib/model.ts";
import { linkedChangeRefresh } from "../src/lib/reading-location.ts";
import { Discovery } from "../src/server/discovery.ts";
import { GitReader } from "../src/server/git.ts";
import { Repositories, type ReadContext } from "../src/server/repositories.ts";
import {
  PERMISSION_CHECK_MS,
  repositoryPermissions,
} from "../src/server/repository-permissions.ts";
import { ProviderError, repositoryKey } from "../src/server/providers/types.ts";
import { readSharedTarget } from "../src/server/shared-source.ts";
import { AppError } from "../src/server/errors.ts";

test("external document authority isolates tokens, hot snapshots, historical blobs and anonymous sources", async (t) => {
  const [accounts, code, docs] = await Promise.all([
    personalFixture(),
    fixture(),
    fixture(),
  ]);
  t.after(async () => {
    await Promise.all([accounts.cleanup(), code.cleanup(), docs.cleanup()]);
  });
  const project = accounts.repositories[0];
  const docRepository = {
    ...project,
    repositoryId: "999",
    fullName: "team/change-docs",
    cloneUrl: "https://sample.test/team/change-docs.git",
    webUrl: "https://sample.test/team/change-docs",
  };
  accounts.repositories.push(docRepository);
  const configuration = {
    schemaVersion: 3,
    integrationBranch: "develop",
    releaseBranch: "main",
    changeStorage: { repository: docRepository.webUrl, branch: "main" },
  };
  await code.put("docs/project/workflow.json", JSON.stringify(configuration));
  code.commit();
  docs.git(["checkout", "main"]);
  docs.git(["rm", "-r", "--", "docs"]);
  await docs.put(
    "changes/feature/change.json",
    JSON.stringify({
      schemaVersion: 1,
      id: "feature",
      title: "Private change",
      branch: "develop",
      stage: "requirement",
      size: "small",
      status: "active",
      confirmations: {},
      tasks: {},
      closure: {},
    }),
  );
  await docs.put(
    "changes/feature/requirement.md",
    "# Private requirement\n\nFirst draft",
  );
  docs.commit();
  const provider = accounts.provider;
  const probe = provider.probeWorkflow;
  provider.probeWorkflow = async (context, repository, branch) =>
    repository === project
      ? {
          kind: "file",
          commit: "a".repeat(40),
          bytes: Buffer.from(JSON.stringify(configuration)),
        }
      : probe(context, repository, branch);
  const assertRead = provider.assertRead;
  provider.assertRead = async (context, repository, branch) => {
    if (
      repository.repositoryId === docRepository.repositoryId &&
      context.identity.subjectId === "2"
    )
      throw new ProviderError("READ_DENIED", "Code-only token", 403);
    await assertRead(context, repository, branch);
  };
  const discover = new Discovery(
    join(accounts.root, "discovery"),
    accounts.sessions,
    accounts.git,
  );
  let docsProbeUnavailable = false;
  let afterDocumentProbe: (() => Promise<void>) | undefined;
  const makeService = () =>
    new Repositories(
      join(accounts.root, "repos"),
      accounts.sessions,
      discover,
      (dir, transport) => {
        const reader = new GitReader(
          dir,
          transport.url === docRepository.cloneUrl ? docs.remote : code.remote,
          "file",
        );
        const run = reader.run.bind(reader);
        reader.run = async (args, ...options) => {
          if (
            transport.url === docRepository.cloneUrl &&
            args[0] === "ls-remote"
          ) {
            if (docsProbeUnavailable)
              throw new AppError(
                "GIT_READ_FAILED",
                "Temporary document transport failure",
              );
            const result = await run(args, ...options);
            await afterDocumentProbe?.();
            return result;
          }
          return run(args, ...options);
        };
        return reader;
      },
    );
  let service = makeService();
  const [authorized, limited] = await Promise.all([
    accounts.connect("", "first"),
    accounts.connect("", "second"),
  ]);
  for (const connection of [authorized, limited])
    await discover.check(
      connection.cookie,
      connection.connection.id,
      project.webUrl,
      "develop",
    );
  const key = repositoryKey(project);
  const read = <R>(
    c: typeof authorized,
    action: (ctx: ReadContext) => Promise<R>,
  ) => service.read(c.cookie, c.connection.id, key, action);
  const initial = await read(authorized, (context) =>
    context.refresh(DEFAULT_LIMITS),
  );
  assert.deepEqual(
    initial.changes.map((change) => change.id),
    ["feature"],
  );
  const material = initial.documents.find(
    (doc) => doc.title === "Private requirement",
  )!;
  assert.equal(material.source, "documents");
  assert.equal(initial.changes[0]?.source?.entryBranch, "main");
  assert(initial.specs.some((spec) => spec.id === "platform"));
  await read(authorized, async (context) => {
    const document = await context.store.document(
      context.project,
      material.id,
      initial.id,
    );
    assert(JSON.stringify(document).includes("Private requirement"));
  });
  const documentRevision = initial.documentStorage!.commit!;
  const materialLink = {
    m: "changes",
    c: "feature",
    ct: "documents",
    document: "requirement.md",
    documentRevision,
  };
  await read(authorized, async (context) => {
    const workbench = await context.store.workbench(context.project);
    assert.equal(linkedChangeRefresh(materialLink, workbench), null);
    assert.deepEqual(
      linkedChangeRefresh({ ...materialLink, c: "new-change" }, workbench),
      { missing: true, expected: documentRevision },
    );
    assert.deepEqual(
      linkedChangeRefresh(
        { ...materialLink, document: "new-material.md" },
        workbench,
      ),
      { missing: true, expected: documentRevision },
    );
  });
  docsProbeUnavailable = true;
  let historicalSnapshot = initial.id;
  await read(authorized, async (context) => {
    const snapshot = await context.refresh(DEFAULT_LIMITS);
    historicalSnapshot = snapshot.id;
    assert.equal(
      snapshot.documentStorage?.commit,
      initial.documentStorage?.commit,
    );
    assert.match(snapshot.documentStorage?.message ?? "", /上次已读取/);
    assert.equal(snapshot.changes[0]?.id, "feature");
    assert(
      (
        await context.store.document(context.project, material.id, initial.id)
      ).body.includes("First draft"),
    );
  });
  docsProbeUnavailable = false;
  const resolveRepository = provider.resolveRepository;
  provider.resolveRepository = async (context, selector) => {
    if (selector.fullName === docRepository.fullName)
      throw new ProviderError(
        "PROVIDER_UNAVAILABLE",
        "Temporary repository API outage",
        503,
      );
    return resolveRepository(context, selector);
  };
  service = makeService();
  await read(authorized, async (context) => {
    assert.equal(
      (await context.store.snapshot(context.project)).changes[0]?.id,
      "feature",
    );
    const snapshot = await context.refresh(DEFAULT_LIMITS);
    assert.equal(snapshot.changes[0]?.id, "feature");
    historicalSnapshot = snapshot.id;
  });
  provider.resolveRepository = resolveRepository;
  await read(limited, async (context) => {
    const snapshot = await context.refresh(DEFAULT_LIMITS);
    assert.equal(snapshot.changes.length, 0);
    assert(snapshot.specs.some((spec) => spec.id === "platform"));
    assert(!snapshot.documents.some((doc) => doc.source === "documents"));
    assert(snapshot.documentStorage?.message);
  });
  await assert.rejects(
    readSharedTarget(
      service,
      {
        repository: project.webUrl,
        integrationBranch: "develop",
        change: "feature",
      },
      new AbortController().signal,
      async () => {
        throw Error("Anonymous route accessed the document source");
      },
    ),
    (error) => error instanceof AppError && error.code === "SHARE_UNAVAILABLE",
  );

  const { promise: probed, resolve: signalProbed } =
    Promise.withResolvers<void>();
  const { promise: resume, resolve: resumeProbe } =
    Promise.withResolvers<void>();
  afterDocumentProbe = () => {
    afterDocumentProbe = undefined;
    signalProbed();
    return resume;
  };
  const olderRefresh = read(authorized, (context) =>
    context.refresh(DEFAULT_LIMITS),
  );
  const newRevision = await (async () => {
    try {
      await Promise.race([
        probed,
        olderRefresh.then(() => {
          throw Error("Document probe finished early");
        }),
      ]);
      await docs.put(
        "changes/feature/requirement.md",
        "# Private requirement\n\nSecond draft",
      );
      const revision = docs.commit();
      const { promise: checking, resolve: signalChecking } =
        Promise.withResolvers<void>();
      const newerRefresh = read(authorized, async (context) => {
        const signal = AbortSignal.timeout(10_000);
        const snapshotCovering = (commit: string) =>
          context.store.snapshotIncludingDocumentRevision(
            context.project,
            commit,
            signal,
          );
        assert.deepEqual(
          linkedChangeRefresh(
            { ...materialLink, documentRevision: revision },
            await context.store.workbench(context.project),
          ),
          { missing: false, expected: revision },
        );
        assert.equal(await snapshotCovering(revision), null);
        const find = context.store.snapshotIncludingDocumentRevision.bind(
          context.store,
        );
        context.store.snapshotIncludingDocumentRevision = (...args) => {
          signalChecking();
          return find(...args);
        };
        return context.refresh(DEFAULT_LIMITS, false, true, revision);
      });
      await Promise.race([
        checking,
        newerRefresh.then(() => {
          throw Error("Link reused the old snapshot");
        }),
      ]);
      resumeProbe();
      const snapshot = await newerRefresh;
      assert.equal(
        (await olderRefresh).documentStorage?.commit,
        documentRevision,
      );
      assert.equal(snapshot.documentStorage?.commit, revision);
      await read(authorized, async (context) => {
        const signal = AbortSignal.timeout(10_000);
        const snapshotCovering = (commit: string) =>
          context.store.snapshotIncludingDocumentRevision(
            context.project,
            commit,
            signal,
          );
        assert.equal((await snapshotCovering(revision))?.id, snapshot.id);
        assert.equal(
          (await snapshotCovering(documentRevision))?.id,
          snapshot.id,
        );
        assert.equal(await snapshotCovering("f".repeat(40)), null);
      });
      return revision;
    } finally {
      resumeProbe();
    }
  })();
  accounts.controls.deny.add(docRepository.repositoryId);
  repositoryPermissions(accounts.sessions).now = () =>
    Date.now() + PERMISSION_CHECK_MS + 1;
  await read(authorized, async (context) => {
    const warm = await context.store.snapshot(context.project);
    assert.equal(warm.changes.length, 0);
    assert.equal(
      await context.store.snapshotIncludingDocumentRevision(
        context.project,
        newRevision,
        AbortSignal.timeout(10_000),
      ),
      null,
    );
    assert(warm.specs.some((spec) => spec.id === "platform"));
    await assert.rejects(
      context.store.document(context.project, material.id, historicalSnapshot),
      /文档不在当前/,
    );
  });
  await code.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...configuration,
      changeStorage: {
        ...configuration.changeStorage,
        branch: "invalid branch",
      },
    }),
  );
  code.commit();
  await read(authorized, async (context) => {
    const snapshot = await context.refresh(DEFAULT_LIMITS);
    assert(snapshot.specs.some((spec) => spec.id === "platform"));
    assert.equal(snapshot.changes.length, 0);
    assert(
      snapshot.sourceDiagnostics.some(
        (diagnostic) => diagnostic.code === "DOCUMENT_STORAGE",
      ),
    );
  });
});

test("external archive requires the exact code merge for integration and release", async (t) => {
  const [accounts, code, docs] = await Promise.all([
    personalFixture(),
    fixture(),
    fixture(),
  ]);
  t.after(() =>
    Promise.all([accounts.cleanup(), code.cleanup(), docs.cleanup()]),
  );
  const project = accounts.repositories[0];
  const repository = "https://sample.test/team/change-docs";
  const documentRepository = {
    ...project,
    repositoryId: "999",
    fullName: "team/change-docs",
    webUrl: repository,
    cloneUrl: repository + ".git",
  };
  accounts.repositories.push(documentRepository);
  const branch = "change/feature";
  const date = "2026-10-25T00:00:00Z";
  const releaseBase = code.git(["rev-parse", "main"]);
  await code.put(
    "docs/project/workflow.json",
    JSON.stringify({
      schemaVersion: 3,
      integrationBranch: "develop",
      releaseBranch: "main",
      changeStorage: { repository, branch: "main" },
    }),
  );
  code.commit();
  code.git(["checkout", "-b", branch]);
  await code.put("feature.txt", "Superseded candidate\n");
  const staleHead = code.commit();
  await code.put("feature.txt", "Approved candidate\n");
  await code.put("package.json", JSON.stringify({ version: "1.2.3" }));
  const head = code.commit();

  docs.git(["checkout", "main"]);
  docs.git(["rm", "-r", "--", "docs"]);
  const archive = "archive/2026-10-25-feature";
  const completed = (id: string, path: string, codeCommit: string) => ({
    schemaVersion: 1,
    id,
    title: "Independent archive",
    branch: `change/${id}`,
    stage: "close",
    size: "small",
    status: "completed",
    confirmations: {},
    tasks: { T1: { title: "Implement", status: "done" } },
    closure: {
      verification: { result: "passed", summary: "Passed", at: date },
      acceptance: {
        result: "accepted",
        summary: "Accepted",
        source: "Fixture",
        at: date,
      },
      specs: { result: "not_needed", summary: "No Specs change", at: date },
      archive: {
        result: "done",
        summary: "Archived",
        path,
        codeCommit,
        at: date,
      },
    },
  });
  await docs.put(
    `${archive}/change.json`,
    JSON.stringify({ ...completed("feature", archive, head), branch }),
  );
  // A record migrated from same-repository history keeps its release override without a PR.
  const history = "archive/2026-10-01-history";
  await docs.put(
    `${history}/change.json`,
    JSON.stringify({
      ...completed("history", history, releaseBase),
      deliveryOverride: "releaseMerged",
    }),
  );
  // An override on unreleased code is not trusted from the document repository alone.
  const spoofed = "archive/2026-10-02-spoofed";
  await docs.put(
    `${spoofed}/change.json`,
    JSON.stringify({
      ...completed("spoofed", spoofed, staleHead),
      deliveryOverride: "releaseMerged",
    }),
  );
  docs.commit();

  accounts.provider.listPullRequests = async (_context, target, query) => {
    assert.equal(target.repositoryId, project.repositoryId);
    return {
      items: code.pullRequests
        .filter((pr) => !query.base || pr.base.branch === query.base)
        .map((pr) => ({
          ...pr,
          url: project.webUrl + "/requests/" + pr.number,
        })),
      nextCursor: null,
    };
  };
  const service = new Repositories(
    join(accounts.root, "workspace"),
    accounts.sessions,
    accounts.discovery,
    (directory, transport) =>
      new GitReader(
        directory,
        transport.url === documentRepository.cloneUrl
          ? docs.remote
          : code.remote,
        "file",
      ),
  );
  const { cookie, connection } = await accounts.connect();
  await accounts.discovery.check(
    cookie,
    connection.id,
    project.webUrl,
    "develop",
  );
  const refresh = () =>
    service.read(cookie, connection.id, repositoryKey(project), (context) =>
      context.refresh(DEFAULT_LIMITS),
    );
  const initial = await refresh();
  assert.equal(
    initial.deliveryByChange?.feature.stage,
    "pendingIntegration",
    JSON.stringify(initial.changes),
  );
  assert.equal(initial.deliveryByChange?.history.stage, "releaseMerged");
  assert(initial.branches.some((source) => source.name === branch));
  assert.notEqual(initial.deliveryByChange?.spoofed.stage, "releaseMerged");

  const stale = code.recordMerge("feature", branch, staleHead);
  stale.head.commit = staleHead;
  assert.equal(
    (await refresh()).deliveryByChange?.feature.stage,
    "pendingIntegration",
  );

  code.git(["checkout", "develop"]);
  code.git(["merge", "--no-ff", branch, "-m", "Integrate feature"]);
  code.git(["push", "origin", "develop"]);
  const change = code.recordMerge("feature", branch);
  const integrated = await refresh();
  assert.equal(integrated.deliveryByChange?.feature.stage, "pendingRelease");
  assert.equal(
    integrated.deliveryByChange?.feature.changePrs[0].number,
    change.number,
  );
  assert.equal(integrated.integrations.records.feature.status, "found");
  assert(!integrated.branches.some((source) => source.name === branch));
  code.git(["push", "origin", "--delete", branch]);

  code.git(["checkout", "main"]);
  code.git(["merge", "--no-ff", "develop", "-m", "Release feature"]);
  code.git(["push", "origin", "main"]);
  const release = code.recordMerge("release", "develop");
  release.base.branch = "main";
  release.mergedAt = date;
  release.body =
    "Release\n\nSpecTrail-Version: 1.2.3\nSpecTrail-Includes: feature";
  const published = await refresh();
  assert.equal(published.deliveryByChange?.feature.stage, "releaseMerged");
  assert.equal(
    published.deliveryByChange?.feature.releaseMergedPrNumber,
    release.number,
  );
  assert.equal(
    published.deliveryByChange?.feature.releasePrs[0].number,
    release.number,
  );
  assert.equal(
    published.deliveryByChange?.feature.releasePrs[0].version,
    "1.2.3",
  );
  assert.equal(
    published.documentStorage?.commit,
    initial.documentStorage?.commit,
  );

  code.git(["reset", "--hard", releaseBase]);
  code.git(["push", "--force-with-lease", "origin", "main"]);
  const reset = await refresh();
  assert.equal(reset.deliveryByChange?.feature.stage, "pendingRelease");
  assert.deepEqual(reset.deliveryByChange?.feature.releasePrs, []);
});
