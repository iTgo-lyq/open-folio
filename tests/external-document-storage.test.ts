import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fixture } from "./fixture.ts";
import { personalFixture } from "./personal-fixture.ts";
import { DEFAULT_LIMITS } from "../src/lib/model.ts";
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
    cloneUrl: "https://github.com/team/change-docs.git",
    webUrl: "https://github.com/team/change-docs",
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
  const parse = provider.parseRepositoryUrl;
  provider.parseRepositoryUrl = (input) =>
    input === docRepository.webUrl
      ? { fullName: docRepository.fullName }
      : parse(input);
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
  const service = new Repositories(
    join(accounts.root, "repos"),
    accounts.sessions,
    discover,
    (dir, transport) =>
      new GitReader(
        dir,
        transport.url === docRepository.cloneUrl ? docs.remote : code.remote,
        "file",
      ),
  );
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

  await docs.put(
    "changes/feature/requirement.md",
    "# Private requirement\n\nSecond draft",
  );
  docs.commit();
  await read(authorized, async (context) => {
    const snapshot = await context.refresh(DEFAULT_LIMITS);
    assert.notEqual(snapshot.id, initial.id);
    assert.notEqual(
      snapshot.documentStorage?.commit,
      initial.documentStorage?.commit,
    );
  });
  accounts.controls.deny.add(docRepository.repositoryId);
  repositoryPermissions(accounts.sessions).now = () =>
    Date.now() + PERMISSION_CHECK_MS + 1;
  await read(authorized, async (context) => {
    const warm = await context.store.snapshot(context.project);
    assert.equal(warm.changes.length, 0);
    assert(warm.specs.some((spec) => spec.id === "platform"));
    await assert.rejects(
      context.store.document(context.project, material.id, initial.id),
      /文档不在当前/,
    );
  });
});
