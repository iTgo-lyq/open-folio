import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rm, rename, mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fixture } from "./fixture.ts";
import { DEFAULT_LIMITS, primaryRecord } from "../src/lib/model.ts";
import { GitReader } from "../src/server/git.ts";
import { AppError } from "../src/server/errors.ts";
import { repositoryResponse } from "../src/server/repository-api.ts";
import type { Repositories, ReadContext } from "../src/server/repositories.ts";
import { SnapshotStore } from "../src/server/store.ts";
const confirmedAt = "2026-10-03T01:50:00+08:00";
const workflow = {
  schemaVersion: 3,
  integrationBranch: "develop",
  releaseBranch: "main",
  prototype: { status: "enabled", packagePath: "packages/prototype" },
};
const entry = {
  id: "page",
  title: "页面",
  kind: "page",
  artifact: {
    type: "git",
    path: "packages/prototype/preview/page",
    sourceCommit: "a".repeat(40),
  },
  devices: ["pc-web", "mobile"],
};
const state = {
  schemaVersion: 1,
  id: "preview-demo",
  title: "原型场景",
  branch: "change/preview-demo",
  size: "small",
  status: "active",
  stage: "execution",
  confirmations: {},
  tasks: { T1: { title: "交付", status: "doing" } },
  closure: {},
  previews: [entry],
};
const changePath = "docs/project/changes/preview-demo/change.json";
const html = (text: string) =>
  `<!doctype html><html><head><meta charset=utf-8></head><body><h1>${text}</h1><script>window.mock={count:1}</script></body></html>`;
async function source() {
  const f = await fixture();
  await f.put("docs/project/workflow.json", JSON.stringify(workflow));
  f.commit();
  f.git(["checkout", "-b", state.branch]);
  await f.put(changePath, JSON.stringify(state));
  await f.put(`${entry.artifact.path}/index.html`, html("first"));
  const revision = f.commit();
  await f.register({ [state.id]: state.branch });
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  return { ...f, revision };
}
const preview = (
  f: Awaited<ReturnType<typeof source>>,
  revision?: string,
  limits = DEFAULT_LIMITS,
) =>
  f.store.preview(f.project, state.id, revision, limits, undefined, entry.id);

test("previews use pushed immutable commits, retain historical reads beyond document cache, and honor current baseline disable", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  const initial = await preview(f);
  assert.equal(initial.descriptor.revision, f.revision);
  assert.match(initial.html!, /first/);
  await f.put(`${entry.artifact.path}/index.html`, html("not pushed"));
  const next = f.commit(false);
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.match((await preview(f)).html!, /first/);
  f.git(["push"]);
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.equal((await preview(f)).descriptor.revision, next);
  for (let i = 0; i < 4; i++)
    await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const cold = f.makeStore();
  assert.match(
    (
      await cold.preview(
        f.project,
        state.id,
        f.revision,
        DEFAULT_LIMITS,
        undefined,
        entry.id,
      )
    ).html!,
    /first/,
  );
  f.git(["checkout", "develop"]);
  await f.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...workflow,
      prototype: { status: "disabled" },
    }),
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const disabled = await preview(f, f.revision);
  assert.equal(disabled.html, undefined);
  assert.equal(disabled.descriptor.policy.status, "disabled");
});

test("a cancelled planning Change serves its preview from current and historical snapshots", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  await f.put("docs/project/workflow.json", JSON.stringify(workflow));
  await f.put(`${entry.artifact.path}/index.html`, html("before cancellation"));
  const sourceCommit = f.commit();
  await f.put(
    changePath,
    JSON.stringify({
      ...state,
      branch: "develop",
      stage: "requirement",
      tasks: {},
      previews: [{ ...entry, artifact: { ...entry.artifact, sourceCommit } }],
    }),
  );
  const revision = f.commit();
  const before = await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  execFileSync(
    process.execPath,
    [
      resolve(".agents/skills/spec-trail/cli.mjs"),
      "change",
      "cancel",
      "--change",
      state.id,
      "--mode",
      "keep",
      "--date",
      "2026-11-15",
      "--reason",
      "Fixture cancellation",
    ],
    { cwd: f.author },
  );
  const archived = f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  for (const [version, snapshot, expected, pinned] of [
    [undefined, undefined, archived, true],
    [undefined, before.id, revision, false],
    [revision, undefined, revision, false],
  ] as const) {
    const result = await f.store.preview(
      f.project,
      state.id,
      version,
      DEFAULT_LIMITS,
      snapshot,
      entry.id,
    );
    assert.equal(
      result.descriptor.revision,
      expected,
      result.descriptor.message,
    );
    assert.equal(result.descriptor.pinned, pinned);
    assert.equal(
      result.descriptor.entries[0]?.artifact?.sourceCommit,
      sourceCommit,
    );
    assert.match(result.html!, /before cancellation/);
  }
});

test("integrated archive previews survive source deletion, a cold rebuild, and document migration", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  const directory = "docs/project/archive/2026-10-03-preview-demo",
    at = confirmedAt;
  const step = (result: string) => ({ at, summary: "已验证", result });
  await mkdir(join(f.author, "docs/project/archive"), { recursive: true });
  await rename(
    join(f.author, "docs/project/changes/preview-demo"),
    join(f.author, directory),
  );
  const archivedEntry = {
    ...entry,
    artifact: {
      ...entry.artifact,
      path: `${directory}/previews/page`,
      sourceCommit: f.revision,
    },
  };
  await f.put(`${directory}/previews/page/index.html`, html("fixed archive"));
  await f.put(
    `${directory}/change.json`,
    JSON.stringify({
      ...state,
      status: "completed",
      stage: "close",
      previews: [archivedEntry],
      tasks: { T1: { title: "交付", status: "done" } },
      closure: {
        verification: step("passed"),
        acceptance: step("accepted"),
        specs: step("not_needed"),
        archive: { ...step("done"), path: directory },
      },
    }),
  );
  await f.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...workflow,
      prototype: {
        ...workflow.prototype,
        decision: { at, summary: "历史决定" },
      },
    }),
  );
  const archived = f.commit();
  f.git(["checkout", "develop"]);
  // The planning copy was registered after the source branched; remove it in
  // the candidate before committing the merge (only the archive is immutable).
  f.git(["merge", "--no-ff", "--no-commit", state.branch]);
  f.git(["rm", "-r", "--ignore-unmatch", "docs/project/changes/preview-demo"]);
  f.git(["commit", "-m", "Delivery\n\nSpecTrail-Change: preview-demo"]);
  const merged = f.git(["rev-parse", "HEAD"]);
  f.recordMerge(state.id, state.branch, merged);
  await f.put("docs/project/workflow.json", JSON.stringify(workflow));
  f.commit();
  f.git(["push", "origin", "--delete", state.branch]);
  f.git(["branch", "-d", state.branch]);
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const result = await preview(f);
  assert(result.descriptor.pinned);
  assert.equal(result.descriptor.revision, merged);
  assert.match(result.html!, /fixed archive/);
  assert.equal(result.descriptor.entries[0].artifact?.sourceCommit, f.revision);
  await rm(join(f.root, "cache"), { recursive: true, force: true });
  const cold = f.makeStore();
  await cold.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.match(
    (
      await cold.preview(
        f.project,
        state.id,
        merged,
        DEFAULT_LIMITS,
        undefined,
        entry.id,
      )
    ).html!,
    /fixed archive/,
  );
  for (const revision of [archived, f.revision]) {
    const denied = await cold.preview(
      f.project,
      state.id,
      revision,
      DEFAULT_LIMITS,
      undefined,
      entry.id,
    );
    assert.equal(denied.html, undefined);
    assert.match(denied.descriptor.message!, /固定合并提交/);
  }

  const documents = await fixture();
  t.after(documents.cleanup);
  documents.git(["checkout", "main"]);
  documents.git(["rm", "-r", "docs"]);
  const path = directory.slice("docs/project/".length);
  const original = JSON.parse(
    f.git(["show", `${merged}:${directory}/change.json`]),
  );
  const migrated = {
    ...original,
    closure: {
      ...original.closure,
      archive: { ...original.closure.archive, path, codeCommit: archived },
    },
  };
  await documents.put(`${path}/change.json`, JSON.stringify(migrated));
  documents.commit();
  f.git(["rm", "-r", directory]);
  const repository = "https://github.com/fixture/preview-documents";
  await f.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...workflow,
      changeStorage: { repository, branch: "main" },
    }),
  );
  f.commit();

  let canReadDocuments = true;
  let remainingAuthorizations = Infinity;
  const migratedStore = new SnapshotStore(
    join(f.root, "migrated-cache"),
    (dir) => {
      const reader = new GitReader(dir, f.remote, "file");
      reader.openDocuments = async () => ({
        reader: new GitReader(
          join(documents.root, "cache"),
          documents.remote,
          "file",
        ),
        repositoryKey: repository,
      });
      return reader;
    },
    f.project.id,
    async () => {
      if (!canReadDocuments || remainingAuthorizations-- <= 0)
        throw Error("Document read revoked");
    },
  );
  const refresh = () =>
    migratedStore.refresh(f.project, DEFAULT_LIMITS, f.context);
  const read = (revision?: string) =>
    migratedStore.preview(
      f.project,
      state.id,
      revision,
      DEFAULT_LIMITS,
      undefined,
      entry.id,
    );
  await refresh();
  const fromMerge = await read();
  assert.equal(
    fromMerge.descriptor.revision,
    merged,
    fromMerge.descriptor.message,
  );
  assert.equal(fromMerge.descriptor.workspaceOnly, true);
  assert.match(fromMerge.html!, /fixed archive/);
  assert.equal((await read(archived)).html, undefined);
  await assert.rejects(
    migratedStore.preview(
      f.project,
      state.id,
      merged,
      DEFAULT_LIMITS,
      undefined,
      entry.id,
      true,
      "publish",
    ),
    { code: "DOCUMENT_PROTOTYPE_UNSUPPORTED" },
  );

  f.pullRequests.splice(0);
  await documents.put(
    `${path}/change.json`,
    JSON.stringify({ ...migrated, deliveryOverride: "releaseMerged" }),
  );
  documents.commit();
  await refresh();
  assert.equal((await read()).html, undefined);
  f.git(["checkout", "main"]);
  f.git(["merge", "--no-ff", "-m", "Release historical prototype", merged]);
  f.git(["push", "origin", "main"]);
  await refresh();
  const historical = await migratedStore.snapshot(f.project);
  const fromHistory = await read();
  assert.equal(
    fromHistory.descriptor.revision,
    archived,
    fromHistory.descriptor.message,
  );
  assert.match(fromHistory.html!, /fixed archive/);
  assert.equal((await read(merged)).html, undefined);

  const corrected = {
    ...archivedEntry,
    title: "Corrected historical prototype",
  };
  await f.put(
    `${directory}/change.json`,
    JSON.stringify({ ...original, previews: [corrected] }),
  );
  await f.put(
    `${directory}/previews/page/index.html`,
    html("published archive correction"),
  );
  const correction = f.commit();
  f.git(["rm", "-r", directory]);
  f.commit();
  await documents.put(
    `${path}/change.json`,
    JSON.stringify({
      ...migrated,
      previews: [corrected],
    }),
  );
  documents.commit();
  await refresh();
  const correctedSnapshot = await migratedStore.snapshot(f.project);
  const correctedHistory = await read(correction);
  assert.equal(
    correctedHistory.descriptor.revision,
    correction,
    correctedHistory.descriptor.message,
  );
  assert.match(correctedHistory.html!, /published archive correction/);
  assert.equal((await read(archived)).html, undefined);

  const service = {
    sessions: {
      get: async (cookie: string) => ({ authenticated: cookie === "fixture" }),
    },
    read: async (
      cookie: string,
      _connection: string,
      _key: string,
      operation: (context: ReadContext) => Promise<Response>,
    ) => {
      if (cookie !== "fixture")
        throw new AppError("SESSION_REQUIRED", "Login required", 401);
      return operation({
        project: f.project,
        store: migratedStore,
      } as ReadContext);
    },
  } as unknown as Repositories;
  const endpoint = (cookie?: string, method = "GET", revision = correction) =>
    repositoryResponse(
      new Request(
        `https://folio.test/preview?connectionId=00000000-0000-4000-a000-000000000001&snapshot=${correctedSnapshot.id}&revision=${revision}`,
        {
          method,
          ...(cookie
            ? { headers: { Cookie: `openfolio-account=${cookie}` } }
            : {}),
        },
      ),
      f.project.id,
      ["previews", state.id, entry.id],
      service,
      DEFAULT_LIMITS,
    );
  const privateHtml = await endpoint("fixture");
  assert.equal(privateHtml.status, 200);
  assert.match(
    privateHtml.headers.get("Content-Security-Policy")!,
    /sandbox allow-scripts/,
  );
  assert.equal(privateHtml.headers.get("Cache-Control"), "private, no-store");
  assert.match(await privateHtml.text(), /published archive correction/);
  assert.equal(await (await endpoint("fixture", "HEAD")).text(), "");
  assert.equal((await endpoint("fixture", "GET", archived)).status, 404);
  assert.equal((await endpoint()).status, 401);

  remainingAuthorizations = 1;
  await assert.rejects(
    migratedStore.preview(
      f.project,
      state.id,
      correction,
      DEFAULT_LIMITS,
      historical.id,
      entry.id,
    ),
    { code: "DOCUMENT_PROTOTYPE_UNSUPPORTED" },
  );

  canReadDocuments = false;
  await assert.rejects(read(), { code: "DOCUMENT_PROTOTYPE_UNSUPPORTED" });
});

test("independent document bindings retain hosted and Git previews through review and delivery", async (t) => {
  const code = await fixture();
  const documents = await fixture();
  t.after(code.cleanup);
  t.after(documents.cleanup);
  const repository = "https://github.com/fixture/new-preview-documents";
  await code.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...workflow,
      changeStorage: { repository, branch: "main" },
    }),
  );
  code.commit();
  code.git(["checkout", "-b", state.branch]);
  await code.put("packages/prototype/order.js", "// review A");
  const sourceCommit = code.commit();
  const hosted = {
    ...entry,
    id: "hosted",
    artifact: {
      type: "hosted",
      url: "https://static.example.test/review-a/index.html",
      version: "review-a",
      digest: "sha256:" + "a".repeat(64),
      sourceCommit,
    },
  };
  const live = `changes/${state.id}`;
  const archive = `archive/2026-10-03-${state.id}`;
  const snapshotEntry = (directory: string) => ({
    ...entry,
    artifact: {
      ...entry.artifact,
      path: `${directory}/previews/page`,
      sourceCommit,
    },
  });
  documents.git(["checkout", "main"]);
  documents.git(["rm", "-r", "docs"]);
  await documents.put(
    `${live}/change.json`,
    JSON.stringify({
      ...state,
      previews: [hosted, snapshotEntry(live)],
    }),
  );
  await documents.put(`${live}/previews/page/index.html`, html("Git review A"));
  const reviewed = documents.commit();

  let authorized = true;
  const store = new SnapshotStore(
    join(code.root, "external-preview-cache"),
    (dir) => {
      const reader = new GitReader(dir, code.remote, "file");
      reader.openDocuments = async () => ({
        reader: new GitReader(
          join(documents.root, "cache"),
          documents.remote,
          "file",
        ),
        repositoryKey: repository,
      });
      return reader;
    },
    code.project.id,
    async () => {
      if (!authorized) throw Error("Document permission revoked");
    },
  );
  const refresh = () =>
    store.refresh(code.project, DEFAULT_LIMITS, code.context);
  const read = (revision?: string, snapshot?: string) =>
    store.preview(
      code.project,
      state.id,
      revision,
      DEFAULT_LIMITS,
      snapshot,
      entry.id,
    );

  await refresh();
  const review = await read();
  assert.equal(review.descriptor.revision, reviewed, review.descriptor.message);
  assert.equal(review.descriptor.workspaceOnly, true);
  assert.equal(review.descriptor.entries[0].url, hosted.artifact.url);
  assert.equal(review.descriptor.entries[1].sourceAvailable, true);
  assert.match(review.html!, /Git review A/);
  assert.equal((await read(sourceCommit)).html, undefined);

  code.git(["checkout", "develop"]);
  await code.put("packages/prototype/hosted.js", "// catalog B");
  await code.put(
    "packages/prototype/prototype.json",
    JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          ...hosted,
          sourcePath: "packages/prototype/hosted.js",
          artifact: {
            ...hosted.artifact,
            url: "https://static.example.test/catalog-b/index.html",
            version: "catalog-b",
          },
        },
      ],
    }),
  );
  code.commit();
  await refresh();
  assert.match((await read()).html!, /Git review A/);
  assert.equal((await read()).descriptor.entries[0].url, hosted.artifact.url);

  await mkdir(join(documents.author, "archive"), { recursive: true });
  await rename(join(documents.author, live), join(documents.author, archive));
  const step = (result: string) => ({
    result,
    at: confirmedAt,
    summary: "已验证",
  });
  await documents.put(
    `${archive}/change.json`,
    JSON.stringify({
      ...state,
      stage: "close",
      status: "completed",
      tasks: { T1: { title: "交付", status: "done" } },
      previews: [hosted, snapshotEntry(archive)],
      closure: {
        verification: step("passed"),
        acceptance: step("accepted"),
        specs: step("not_needed"),
        archive: { ...step("done"), path: archive, codeCommit: sourceCommit },
      },
    }),
  );
  const archived = documents.commit();
  await refresh();
  assert.match((await read()).html!, /Git review A/);
  code.git(["merge", "--no-ff", "-m", "Deliver review", state.branch]);
  code.recordMerge(state.id, state.branch);
  code.git(["push", "origin", "develop"]);
  code.git(["push", "origin", "--delete", state.branch]);
  await refresh();
  const afterMerge = await read();
  assert.equal(
    afterMerge.descriptor.revision,
    archived,
    afterMerge.descriptor.message,
  );
  assert.equal(afterMerge.descriptor.pinned, true);
  assert.equal(afterMerge.descriptor.entries[0].url, hosted.artifact.url);
  assert.equal(afterMerge.descriptor.entries[1].sourceAvailable, true);
  assert.match(afterMerge.html!, /Git review A/);
  assert.equal((await read(reviewed)).html, undefined);

  const cancelledId = "cancelled-prototype";
  const cancelledBranch = `change/${cancelledId}`;
  const cancellation = `archive/2026-10-03-${cancelledId}`;
  code.git(["checkout", "-b", cancelledBranch]);
  await code.put("packages/prototype/cancelled.js", "// cancelled prototype");
  const cancelledSource = code.commit();
  const cancelPreview = snapshotEntry(cancellation);
  cancelPreview.artifact.sourceCommit = cancelledSource;
  await documents.put(
    `${cancellation}/change.json`,
    JSON.stringify({
      ...state,
      id: cancelledId,
      branch: cancelledBranch,
      status: "cancelled",
      previews: [cancelPreview],
      cancellation: { at: confirmedAt, reason: "留存原型评审" },
    }),
  );
  await documents.put(
    `${cancellation}/previews/page/index.html`,
    html("retained cancellation"),
  );
  documents.commit();
  await refresh();
  const cancelled = await store.preview(
    code.project,
    cancelledId,
    undefined,
    DEFAULT_LIMITS,
    undefined,
    entry.id,
  );
  assert.equal(cancelled.descriptor.pinned, true);
  assert.equal(cancelled.descriptor.entries[0].sourceAvailable, true);
  assert.match(cancelled.html!, /retained cancellation/);

  const legacyId = "legacy-package-preview";
  const legacyBranch = `change/${legacyId}`;
  const legacyDirectory = `changes/${legacyId}`;
  code.git(["checkout", "develop"]);
  code.git(["checkout", "-b", legacyBranch]);
  await code.put(
    `${entry.artifact.path}/index.html`,
    html("legacy package preview"),
  );
  const legacySource = code.commit();
  const legacyState = {
    ...state,
    id: legacyId,
    branch: legacyBranch,
    previews: [
      { ...entry, artifact: { ...entry.artifact, sourceCommit: legacySource } },
    ],
  };
  await code.put(
    `docs/project/${legacyDirectory}/change.json`,
    JSON.stringify(legacyState),
  );
  code.commit();
  await code.put(
    `${entry.artifact.path}/index.html`,
    html("later package preview"),
  );
  code.commit();
  await documents.put(
    `${legacyDirectory}/change.json`,
    JSON.stringify(legacyState),
  );
  documents.commit();
  await refresh();
  const old = await store.preview(
    code.project,
    legacyId,
    undefined,
    DEFAULT_LIMITS,
    undefined,
    entry.id,
  );
  assert.match(old.html!, /legacy package preview/);

  authorized = false;
  await assert.rejects(read(), { code: "DOCUMENT_PROTOTYPE_UNSUPPORTED" });
});

test("Change previews ignore historical workflow and fail on invalid current config, moved paths or invalid references", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  for (const oldWorkflow of [
    JSON.stringify({ ...workflow, prototype: { status: "disabled" } }),
    "{broken",
    null,
  ]) {
    if (oldWorkflow === null) f.git(["rm", "docs/project/workflow.json"]);
    else await f.put("docs/project/workflow.json", oldWorkflow);
    const revision = f.commit();
    await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
    assert.match((await preview(f)).html!, /first/);
    assert.match((await preview(f, revision)).html!, /first/);
  }
  const snapshot = await f.store.snapshot(f.project);
  f.git(["checkout", "develop"]);
  await f.put("docs/project/workflow.json", "{broken");
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const invalid = await f.store.preview(
    f.project,
    state.id,
    f.revision,
    DEFAULT_LIMITS,
    snapshot.id,
    entry.id,
  );
  assert.equal(invalid.html, undefined);
  assert.equal(invalid.descriptor.failed, true);
  assert.equal(invalid.descriptor.policy.status, "invalid");
  assert.match(invalid.descriptor.message!, /workflow.json/);
  await f.put(
    "docs/project/workflow.json",
    JSON.stringify({
      ...workflow,
      prototype: {
        ...workflow.prototype,
        packagePath: "packages/new-prototype",
      },
    }),
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const moved = await preview(f, f.revision);
  assert.equal(moved.html, undefined);
  assert.equal(moved.descriptor.entries[0].available, false);
  assert.match(moved.descriptor.entries[0].message!, /默认分支当前配置/);
  await f.put("docs/project/workflow.json", JSON.stringify(workflow));
  f.commit();
  f.git(["checkout", state.branch]);
  const { artifact, ...metadata } = entry;
  await f.put(
    changePath,
    JSON.stringify({
      ...state,
      previews: [{ ...metadata, artifact: { ...artifact, type: "invalid" } }],
    }),
  );
  const invalidRevision = f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const rejected = await preview(f, invalidRevision);
  assert.equal(rejected.html, undefined);
  assert.equal(rejected.descriptor.entries[0].available, false);
  assert.match(rejected.descriptor.entries[0].message!, /关联字段不合法/);
});

test("previews reject unreachable revisions, invalid entries, symlinks, LFS and resource limits without losing documents", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  await assert.rejects(preview(f, "../../etc/passwd"), {
    code: "INVALID_PARAMETER",
  });
  assert.equal((await preview(f, "0".repeat(40))).html, undefined);
  const limited = await preview(f, undefined, {
    ...DEFAULT_LIMITS,
    previewBytes: 2,
  });
  assert.equal(limited.html, undefined);
  assert.match(limited.descriptor.entries[0].message!, /大小/);
  assert((await f.store.snapshot(f.project)).specs.length);
  await rm(join(f.author, entry.artifact.path, "index.html"));
  await symlink(
    "/etc/passwd",
    join(f.author, entry.artifact.path, "index.html"),
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.equal((await preview(f)).html, undefined);
  await rm(join(f.author, entry.artifact.path, "index.html"));
  await f.put(
    `${entry.artifact.path}/index.html`,
    "version https://git-lfs.github.com/spec/v1\noid sha256:123\nsize 200\n",
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.match((await preview(f)).descriptor.entries[0].message!, /LFS/);
  await f.put(
    `${entry.artifact.path}/index.html`,
    '<!doctype html><script src="./chunk.js"></script>',
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.match((await preview(f)).descriptor.entries[0].message!, /自包含/);
  await f.put(`${entry.artifact.path}/index.html`, html("valid"));
  await f.put(
    changePath,
    JSON.stringify({
      ...state,
      previews: [entry, { id: "broken", kind: "page", devices: [] }],
    }),
  );
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const partial = await preview(f);
  assert.match(partial.html!, /valid/);
  assert.equal(partial.descriptor.entries[1].available, false);
});

test("archives without previews need no retention tag, including fixed revision links", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  await f.put("docs/project/workflow.json", JSON.stringify(workflow));
  const at = confirmedAt,
    step = (result: string) => ({ at, summary: "已验证", result });
  const directory = "docs/project/archive/2026-10-03-example";
  const archived = {
    ...state,
    id: "example",
    branch: "main",
    status: "completed",
    stage: "close",
    previews: undefined,
    tasks: { T1: { title: "交付", status: "done" } },
    closure: {
      verification: step("passed"),
      acceptance: step("accepted"),
      specs: step("not_needed"),
      archive: { ...step("done"), path: directory },
    },
  };
  for (const previews of [undefined, []]) {
    await f.put(
      `${directory}/change.json`,
      JSON.stringify({ ...archived, previews }),
    );
    const revision = f.commit();
    await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
    for (const version of [undefined, revision]) {
      const result = await f.store.preview(
        f.project,
        "example",
        version,
        DEFAULT_LIMITS,
      );
      assert.equal(result.html, undefined);
      assert.match(result.descriptor.message!, /没有关联原型/);
    }
  }
});

test("two Changes can share one exported entry without a separate prototype manifest", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  f.git(["checkout", "-b", "change/shared-consumer"]);
  await f.put(
    "docs/project/changes/shared-consumer/change.json",
    JSON.stringify({
      ...state,
      id: "shared-consumer",
      branch: "change/shared-consumer",
    }),
  );
  const revision = f.commit();
  await f.register({ "shared-consumer": "change/shared-consumer" });
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  const original = await preview(f),
    reused = await f.store.preview(
      f.project,
      "shared-consumer",
      undefined,
      DEFAULT_LIMITS,
      undefined,
      entry.id,
    );
  assert.equal(reused.html, original.html);
  assert.equal(reused.descriptor.revision, revision);
  assert.deepEqual(
    reused.descriptor.entries[0].artifact,
    original.descriptor.entries[0].artifact,
  );
});

test("per-commit preview limits do not cap unmerged source archives or block document refresh", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  for (const id of ["first-archive", "second-archive"]) {
    const directory = `docs/project/archive/2026-10-03-${id}`,
      at = confirmedAt;
    const step = (result: string) => ({ at, summary: "已验证", result });
    await f.put(
      `${directory}/change.json`,
      JSON.stringify({
        ...state,
        id,
        status: "completed",
        stage: "close",
        tasks: { T1: { title: "交付", status: "done" } },
        closure: {
          verification: step("passed"),
          acceptance: step("accepted"),
          specs: step("not_needed"),
          archive: { ...step("done"), path: directory },
        },
      }),
    );
    const revision = f.commit();
    const tag = `refs/tags/spec-trail/archive-v2/${id}`;
    f.git(["tag", tag.slice(10), revision]);
    f.git(["push", "origin", tag]);
  }
  await f.register({
    "first-archive": state.branch,
    "second-archive": state.branch,
  });
  const limits = { ...DEFAULT_LIMITS, previewEntries: 1 };
  const snapshot = await f.store.refresh(f.project, limits);
  assert.equal(Object.hasOwn(snapshot, "archiveRefs"), false);
  assert(snapshot.specs.length);
  assert.equal(snapshot.changes.length, 3);
  for (const id of ["first-archive", "second-archive"]) {
    const result = await f.store.preview(
      f.project,
      id,
      undefined,
      limits,
      undefined,
      entry.id,
    );
    assert.match(result.html!, /first/);
  }
});

test("unmerged source archives treat constructor as an ordinary id without retention tags", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  const id = "constructor",
    directory = `docs/project/archive/2026-10-03-${id}`,
    at = confirmedAt;
  const step = (result: string) => ({ at, summary: "已验证", result });
  await f.put(
    `${directory}/change.json`,
    JSON.stringify({
      ...state,
      id,
      status: "completed",
      stage: "close",
      tasks: { T1: { title: "交付", status: "done" } },
      closure: {
        verification: step("passed"),
        acceptance: step("accepted"),
        specs: step("not_needed"),
        archive: { ...step("done"), path: directory },
      },
    }),
  );
  const revision = f.commit(),
    tag = `refs/tags/spec-trail/archive-v2/${id}`;
  f.git(["tag", tag.slice(10), revision]);
  f.git(["push", "origin", tag]);
  await f.register({ [id]: state.branch });
  for (const store of [f.store, f.makeStore()]) {
    const snapshot = await store.refresh(f.project, DEFAULT_LIMITS, f.context);
    assert.equal(Object.hasOwn(snapshot, "archivePins"), false);
    const result = await store.preview(
      f.project,
      id,
      undefined,
      DEFAULT_LIMITS,
      undefined,
      entry.id,
    );
    assert.match(result.html!, /first/);
  }
});

test("hosted Change references are fixed, accept any HTTP/HTTPS source, and do not require retained source commits", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  const { artifact: ignored, ...base } = entry;
  const artifact = {
    type: "hosted",
    version: "v1",
    url: "http://preview.example.test/v1/index.html#orders",
    sourceCommit: f.revision,
    digest: "sha256:" + "a".repeat(64),
    thumbnails: [
      { device: "pc-web", url: "https://preview.example.test/v1/pc.png" },
    ],
  };
  await f.put(
    changePath,
    JSON.stringify({ ...state, previews: [{ ...base, artifact }] }),
  );
  const first = f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.equal((await preview(f)).descriptor.entries[0].available, true);
  const project = f.project;
  const read = (revision?: string) =>
    f.store.preview(project, state.id, revision, DEFAULT_LIMITS);
  const initial = await read();
  assert.equal(initial.html, undefined);
  assert.equal(initial.descriptor.entries[0].url, artifact.url);
  assert.equal(initial.descriptor.entries[0].sourceAvailable, true);
  await f.put(
    changePath,
    JSON.stringify({
      ...state,
      previews: [
        {
          ...base,
          artifact: {
            ...artifact,
            version: "v2",
            url: "https://preview.example.test/v2/index.html",
            sourceCommit: "0".repeat(40),
          },
        },
      ],
    }),
  );
  f.commit();
  await f.store.refresh(project, DEFAULT_LIMITS);
  assert.equal((await read()).descriptor.entries[0].sourceAvailable, false);
  assert.equal((await read(first)).descriptor.entries[0].url, artifact.url);
});

test("new Git fallback reads its Change-owned snapshot independently from current package output", async (t) => {
  const f = await source();
  t.after(f.cleanup);
  const { artifact: ignored, ...base } = entry;
  const path = "docs/project/changes/preview-demo/previews/page";
  await f.put(`${path}/index.html`, html("change snapshot"));
  await f.put(
    changePath,
    JSON.stringify({
      ...state,
      previews: [
        {
          ...base,
          artifact: {
            type: "git",
            path,
            sourceCommit: f.revision,
          },
        },
      ],
    }),
  );
  await f.put(`${entry.artifact.path}/index.html`, html("current output"));
  f.commit();
  await f.store.refresh(f.project, DEFAULT_LIMITS, f.context);
  assert.match((await preview(f)).html!, /change snapshot/);
});
