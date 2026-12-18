import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  DEFAULT_LIMITS,
  encodeTrailScope,
} from "../src/lib/model.ts";
import { GitReader } from "../src/server/git.ts";
import { SnapshotStore } from "../src/server/store.ts";
import { Repositories } from "../src/server/repositories.ts";
import { PersonalSessions } from "../src/server/personal-sessions.ts";
import { Discovery } from "../src/server/discovery.ts";
import { ProviderRegistry } from "../src/server/providers/registry.ts";
import {
  ProviderError,
  SecretHandle,
  repositoryKey,
  type RepositoryIdentity,
  type RepositoryProvider,
} from "../src/server/providers/types.ts";
import { repositoryResponse } from "../src/server/repository-api.ts";
import { parsePrototypesV2 } from "../src/server/schema.ts";
import { sessionCookieName } from "../src/server/personal-http.ts";
import { AppError } from "../src/server/errors.ts";

const exec = promisify(execFile);

async function git(cwd: string, args: string[]) {
  const { stdout } = await exec("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alice",
      GIT_AUTHOR_EMAIL: "1001+alice@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Alice",
      GIT_COMMITTER_EMAIL: "1001+alice@users.noreply.github.com",
    },
  });
  return stdout.trim();
}

const PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

describe("Prototypes indexing, Trail first-level materials, and bare-Git trail-files proxy", () => {
  it("indexes first-level Trail files + prototypes.json and serves trail-files safely with auth & isolation", async () => {
    const root = await mkdtemp(join(tmpdir(), "openfolio-proto-srv-"));
    try {
      const codeRemote = join(root, "code-remote.git");
      const docRemote = join(root, "doc-remote.git");
      const codeWork = join(root, "code-work");
      const docWork = join(root, "doc-work");

      await mkdir(codeRemote, { recursive: true });
      await mkdir(docRemote, { recursive: true });
      await mkdir(codeWork, { recursive: true });
      await mkdir(docWork, { recursive: true });
      await git(codeRemote, ["init", "--bare"]);
      await git(docRemote, ["init", "--bare"]);

      // Code repo
      await git(codeWork, ["init", "-b", "develop"]);
      await mkdir(join(codeWork, ".spectrail"), { recursive: true });
      await mkdir(join(codeWork, "docs/specs/ui"), { recursive: true });
      await writeFile(
        join(codeWork, ".spectrail/workflow.json"),
        JSON.stringify({
          schemaVersion: 2,
          integrationBranch: "develop",
          releaseBranch: "master",
          openfolioUrl: "http://127.0.0.1:11117",
          specsPath: "docs/specs",
          maxTrailSizeMb: 25,
          documentRepo: {
            repository: "https://github.com/org/app-docs.git",
            branch: "main",
          },
        }),
      );
      await writeFile(join(codeWork, "docs/specs/ui/spec.md"), "# UI\n");
      await git(codeWork, ["add", "."]);
      await git(codeWork, ["commit", "-m", "init code"]);
      await git(codeWork, ["remote", "add", "origin", `file://${codeRemote}`]);
      await git(codeWork, ["push", "-u", "origin", "develop"]);

      // Doc repo with first-level .md/.html/.png/.pdf, nested proto/ + assets/, symlink, and prototypes.json
      await git(docWork, ["init", "-b", "main"]);
      await mkdir(join(docWork, "changes/demo/proto"), { recursive: true });
      await mkdir(join(docWork, "changes/demo/assets"), { recursive: true });
      await writeFile(
        join(docWork, "changes/demo/change.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "demo",
          title: "原型演练",
          branch: "change/demo",
          stage: "execute",
          status: "active",
        }),
      );
      await writeFile(join(docWork, "changes/demo/summary.md"), "# 摘要\n");
      await writeFile(
        join(docWork, "changes/demo/acceptance.html"),
        "<!doctype html><script type='module' src='./proto/app.js'></script>",
      );
      await writeFile(join(docWork, "changes/demo/cover.png"), PNG_BYTES);
      await writeFile(join(docWork, "changes/demo/spec.pdf"), "%PDF-1.4");
      await writeFile(join(docWork, "changes/demo/proto/index.html"), "<h1>Proto</h1>");
      await writeFile(join(docWork, "changes/demo/proto/app.js"), "export const ok = true;");
      await writeFile(join(docWork, "changes/demo/proto/style.css"), "body { color: #111; }");
      await writeFile(join(docWork, "changes/demo/assets/nested.md"), "# should NOT appear in top-level list");
      await writeFile(join(docWork, "changes/demo/assets/shot.png"), PNG_BYTES);
      await symlink("index.html", join(docWork, "changes/demo/proto/link.html"));
      await writeFile(
        join(docWork, "prototypes.json"),
        JSON.stringify({
          schemaVersion: 2,
          nodes: [
            {
              id: "ui-module",
              title: "UI 模块",
              children: [
                {
                  id: "demo-html",
                  title: "交互原型",
                  type: "html",
                  source: { kind: "change", id: "demo" },
                  viewports: {
                    pc: {
                      light: "proto/index.html?theme=light",
                      dark: "proto/index.html?theme=dark",
                    },
                    mobile: "proto/index.html#mobile",
                  },
                },
                {
                  id: "demo-missing",
                  title: "缺失文件",
                  type: "image",
                  source: { kind: "change", id: "demo" },
                  viewports: {
                    pc: {
                      light: "assets/shot.png",
                      dark: "assets/nope.png",
                    },
                  },
                },
              ],
            },
          ],
        }),
      );
      await git(docWork, ["add", "."]);
      await git(docWork, ["commit", "-m", "init docs"]);
      await git(docWork, ["remote", "add", "origin", `file://${docRemote}`]);
      await git(docWork, ["push", "-u", "origin", "main"]);

      // Wire PersonalSessions + fake provider + Repositories
      const codeIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "repo-1",
        fullName: "org/app",
        displayName: "org/app",
        webUrl: "https://github.com/org/app",
        cloneUrl: `file://${codeRemote}`,
        defaultBranch: "develop",
      };
      const docIdentity: RepositoryIdentity = {
        providerId: "github",
        instanceId: "github.com",
        repositoryId: "repo-2",
        fullName: "org/app-docs",
        displayName: "org/app-docs",
        webUrl: "https://github.com/org/app-docs",
        cloneUrl: `file://${docRemote}`,
        defaultBranch: "main",
      };

      let allowDocAccess = true;
      const fakeProvider: RepositoryProvider = {
        id: "github",
        describeConnection: () => ({
          id: "github",
          name: "GitHub",
          instance: "github.com",
          tokenUrl: "https://github.com/settings/tokens",
          permissions: ["Contents: Read"],
        }),
        parseRepositoryUrl(raw) {
          const fullName = raw.includes("app-docs") ? "org/app-docs" : "org/app";
          return { fullName };
        },
        async authenticate() {
          return {
            providerId: "github",
            instanceId: "github.com",
            subjectId: "u-a",
            login: "alice",
            displayName: "Alice",
          };
        },
        async listRepositories() {
          return { items: [codeIdentity], nextCursor: null };
        },
        async resolveRepository(_ctx, ref) {
          if (ref.fullName === "org/app-docs") {
            if (!allowDocAccess) {
              throw new ProviderError("REPOSITORY_NOT_FOUND", "无权读取文档仓", 404);
            }
            return docIdentity;
          }
          return codeIdentity;
        },
        async assertRead(_ctx, repo) {
          if (repo.fullName === "org/app-docs" && !allowDocAccess) {
            throw new ProviderError("REPOSITORY_NOT_FOUND", "无权读取文档仓", 404);
          }
        },
        async probeWorkflow() {
          const bytes = await readFile(join(codeWork, ".spectrail/workflow.json"));
          return {
            kind: "file" as const,
            commit: "a".repeat(40),
            bytes,
          };
        },
        async gitTransport(_ctx, repo) {
          return {
            url: repo.fullName === "org/app-docs" ? `file://${docRemote}` : `file://${codeRemote}`,
            username: "x-access-token",
            secret: new SecretHandle("tok"),
          };
        },
      };

      const registry = new ProviderRegistry([fakeProvider]);
      const dataRoot = join(root, "data");
      const sessions = new PersonalSessions(dataRoot, registry);
      const discoveries = new Discovery(dataRoot, sessions);
      const repos = new Repositories(
        join(dataRoot, "repositories-v3"),
        sessions,
        discoveries,
        (dir, transport) => new GitReader(dir, transport.url),
      );

      const signal = new AbortController().signal;
      const reg = await sessions.register("", "alice", "pass123456", signal, "Test");
      const bound = await sessions.bind(
        reg.cookie,
        "github",
        "ghp_test_token_123456",
        "主工作台",
        signal,
        reg.session.browserRevision,
      );
      const conn = bound.connection;
      const cookie = `${sessionCookieName}=${reg.cookie}`;
      const key = repositoryKey(codeIdentity);

      // Refresh via service.read so shared repo.git + docs.git are populated
      const { snapshot, storeDir } = await repos.read(
        reg.cookie,
        conn.id,
        key,
        async (ctx) => {
          const outcome = await ctx.refresh(DEFAULT_LIMITS, false);
          return { snapshot: outcome.snapshot, storeDir: ctx.store.directory() };
        },
        { repositoryId: codeIdentity.repositoryId, fullName: codeIdentity.fullName },
        undefined,
        "develop",
      );

      // 1. Trail first-level indexing check
      const demo = snapshot.changes.find((c) => c.id === "demo");
      assert.ok(demo);
      const docRelPaths = demo.documents.map((d) => d.relPath);
      assert.deepEqual(docRelPaths, ["summary.md", "acceptance.html", "cover.png", "spec.pdf"]);
      assert.ok(!docRelPaths.some((p) => p.includes("/")));
      assert.equal(demo.documents.find((d) => d.relPath === "acceptance.html")?.kind, "html");
      assert.equal(demo.documents.find((d) => d.relPath === "spec.pdf")?.kind, "unsupported");
      // Subdirectory image is still in assets gallery alongside top-level cover.png
      assert.deepEqual(
        demo.assets.map((a) => a.relPath),
        ["assets/shot.png", "cover.png"],
      );

      // 2. Prototypes indexing check
      assert.ok(snapshot.prototypes);
      assert.equal(snapshot.prototypes.nodes.length, 1);
      const group = snapshot.prototypes.nodes[0];
      assert.equal(group.kind, "group");
      assert.equal(group.children.length, 2);
      const htmlLeaf = group.children[0];
      assert.equal(htmlLeaf.kind, "leaf");
      assert.equal(htmlLeaf.trailKey, demo.key);
      assert.equal(htmlLeaf.viewportErrors, undefined);
      const missingLeaf = group.children[1];
      assert.equal(missingLeaf.kind, "leaf");
      assert.equal(typeof missingLeaf.viewportErrors?.pc, "object");
      const themedErr = missingLeaf.viewportErrors?.pc as { light?: string; dark?: string };
      assert.equal(themedErr.light, undefined);
      assert.ok(themedErr.dark);
      assert.equal(snapshot.prototypes.trailPrototypes[demo.key]?.length, 2);

      // 3. SnapshotStore.document() rejects html with 400 DOCUMENT_UNREADABLE (not 410 BLOB_MISSING)
      const htmlDoc = demo.documents.find((d) => d.relPath === "acceptance.html")!;
      const docResp = await repositoryResponse(
        new Request(
          `http://127.0.0.1/api/repositories/${key}/documents/${htmlDoc.documentId}?connectionId=${conn.id}&snapshot=${snapshot.id}&integrationBranch=develop&repositoryId=repo-1&fullName=org/app`,
          { headers: { cookie } },
        ),
        key,
        ["documents", htmlDoc.documentId],
        repos,
      );
      assert.equal(docResp.status, 400);

      // 4. trail-files proxy serves HTML, JS, CSS, PNG with exact MIME & SAMEORIGIN, preserving docs.git/config
      const docsConfigBefore = await readFile(join(storeDir, "docs.git/config"), "utf8");
      const ctxToken = Buffer.from(
        JSON.stringify({
          c: conn.id,
          b: "develop",
          r: codeIdentity.repositoryId,
          f: codeIdentity.fullName,
        }),
        "utf8",
      ).toString("base64url");
      const trailScope = encodeTrailScope("changes/demo");

      const callTrailFile = (method: string, fileSegs: string[], scopeOverride = trailScope) =>
        repositoryResponse(
          new Request(
            `http://127.0.0.1/api/repositories/${key}/trail-files/${ctxToken}/${snapshot.id}/${scopeOverride}/${fileSegs.join("/")}`,
            { method, headers: { cookie } },
          ),
          key,
          ["trail-files", ctxToken, snapshot.id, scopeOverride, ...fileSegs],
          repos,
        );

      const htmlRes = await callTrailFile("GET", ["proto", "index.html"]);
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(htmlRes.headers.get("x-frame-options"), "SAMEORIGIN");
      assert.equal(htmlRes.headers.get("content-security-policy"), "frame-ancestors 'self'");
      assert.equal(await htmlRes.text(), "<h1>Proto</h1>");

      const jsRes = await callTrailFile("GET", ["proto", "app.js"]);
      assert.equal(jsRes.status, 200);
      assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(await jsRes.text(), "export const ok = true;");

      const headCssRes = await callTrailFile("HEAD", ["proto", "style.css"]);
      assert.equal(headCssRes.status, 200);
      assert.equal(headCssRes.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(headCssRes.headers.get("content-length"), String("body { color: #111; }".length));
      assert.equal(await headCssRes.text(), "");

      // Verify docs.git/config was NEVER modified by readBareBlob
      const docsConfigAfter = await readFile(join(storeDir, "docs.git/config"), "utf8");
      assert.equal(docsConfigAfter, docsConfigBefore);

      // 5. Security guards: decoded slash traversal, "..", bad trailScope, directory, symlink
      assert.equal((await callTrailFile("GET", ["../../prototypes.json"])).status, 400);
      assert.equal((await callTrailFile("GET", ["..", "prototypes.json"])).status, 400);
      assert.equal((await callTrailFile("GET", ["prototypes.json"], "root~escape")).status, 400);
      assert.equal((await callTrailFile("GET", ["proto"])).status, 404);
      assert.equal((await callTrailFile("GET", ["proto", "link.html"])).status, 404);

      // 6. Unauthorized caller on doc repo gets 403 on trail-files and no prototypes on workbench
      allowDocAccess = false;
      const storeWithDeny = new SnapshotStore(
        join(dataRoot, "repositories-v3"),
        (dir) => new GitReader(dir, `file://${codeRemote}`),
        basename(storeDir),
        async () => {
          throw new AppError("FORBIDDEN", "denied", 403);
        },
      );
      await assert.rejects(
        () => storeWithDeny.readTrailFile(snapshot.id, "changes/demo/proto/index.html"),
        (err: unknown) => err instanceof AppError && err.status === 403,
      );
      // Verify workbench strips prototypes when doc repo is unauthorized
      const wb = await storeWithDeny.workbench(snapshot.id);
      assert.equal(wb.snapshot?.prototypes, undefined);

      // 7. Server Zod schema rejects incomplete, extra-key, and traversal dual-link targets
      assert.equal(
        parsePrototypesV2({
          schemaVersion: 2,
          nodes: [
            {
              id: "missing-dark",
              title: "缺暗色",
              type: "html",
              source: { kind: "change", id: "demo" },
              viewports: { pc: { light: "proto/index.html" } },
            },
          ],
        }).ok,
        false,
      );
      assert.equal(
        parsePrototypesV2({
          schemaVersion: 2,
          nodes: [
            {
              id: "extra-key",
              title: "多余字段",
              type: "image",
              source: { kind: "url" },
              viewports: {
                pc: {
                  light: "https://example.com/a.png",
                  dark: "https://example.com/b.png",
                  auto: "https://example.com/c.png",
                },
              },
            },
          ],
        }).ok,
        false,
      );
      assert.equal(
        parsePrototypesV2({
          schemaVersion: 2,
          nodes: [
            {
              id: "traversal-query",
              title: "非法路径带参数",
              type: "html",
              source: { kind: "change", id: "demo" },
              viewports: {
                pc: {
                  light: "../secret.html?theme=light",
                  dark: "proto/index.html?theme=dark",
                },
              },
            },
          ],
        }).ok,
        false,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
