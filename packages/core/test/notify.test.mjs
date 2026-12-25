import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notifyOpenfolioSync, publishDocScopes, parseScopeList } from "../src/index.ts";

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Tester",
      GIT_AUTHOR_EMAIL: "tester@example.com",
      GIT_COMMITTER_NAME: "Tester",
      GIT_COMMITTER_EMAIL: "tester@example.com",
    },
  }).trim();
}

test("publishDocScopes notifies OpenFolio after pushing doc repo and silently ignores errors/timeouts", async () => {
  const root = mkdtempSync(join(tmpdir(), "spectrail-notify-"));
  const received = [];
  let responseMode = "ok";

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    received.push({
      method: req.method,
      url: req.url,
      contentType: req.headers["content-type"],
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    });
    if (responseMode === "slow") {
      await new Promise((r) => setTimeout(r, 400));
    }
    res.writeHead(responseMode === "error" ? 500 : 202, {
      "Content-Type": "application/json",
    });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/folio/`;

  try {
    const codeDir = join(root, "code");
    const docRemote = join(root, "doc-remote.git");
    const docDir = join(codeDir, ".spectrail", "docs");
    mkdirSync(codeDir, { recursive: true });
    mkdirSync(docRemote, { recursive: true });
    mkdirSync(docDir, { recursive: true });

    git(codeDir, ["init", "-b", "develop"]);
    git(codeDir, ["remote", "add", "origin", "git@github.com:Org/App.git"]);

    git(docRemote, ["init", "--bare"]);
    git(docDir, ["init", "-b", "main"]);
    git(docDir, ["config", "user.name", "Tester"]);
    git(docDir, ["config", "user.email", "tester@example.com"]);
    git(docDir, ["remote", "add", "origin", docRemote]);
    mkdirSync(join(docDir, "changes/demo"), { recursive: true });
    writeFileSync(
      join(docDir, "changes/demo/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "demo",
        title: "Demo",
        branch: "change/demo",
        stage: "discuss",
        status: "active",
      }),
    );

    const res1 = await publishDocScopes({
      docDir,
      docBranch: "main",
      scopes: parseScopeList("change/demo"),
      message: "docs: init demo",
      notifyOpenfolio: {
        repoRoot: codeDir,
        workflowOpenfolioUrl: baseUrl,
        integrationBranch: "develop",
      },
    });
    assert.equal(res1.pushed, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].method, "POST");
    assert.equal(received[0].url, "/folio/api/sync/notify");
    assert.equal(received[0].contentType, "application/json");
    assert.deepEqual(received[0].body, {
      repository: "https://github.com/Org/App",
      integrationBranch: "develop",
    });

    // No-op publish (nothing pushed) MUST NOT notify
    const resNoop = await publishDocScopes({
      docDir,
      docBranch: "main",
      scopes: parseScopeList("change/demo"),
      notifyOpenfolio: {
        repoRoot: codeDir,
        workflowOpenfolioUrl: baseUrl,
        integrationBranch: "develop",
      },
    });
    assert.equal(resNoop.pushed, false);
    assert.equal(received.length, 1);

    // 500 error & timeout & reserved example.com host all silently succeed
    responseMode = "error";
    await notifyOpenfolioSync({
      repoRoot: codeDir,
      workflowOpenfolioUrl: baseUrl,
      integrationBranch: "develop",
    });
    assert.equal(received.length, 2);

    responseMode = "slow";
    await notifyOpenfolioSync({
      repoRoot: codeDir,
      workflowOpenfolioUrl: baseUrl,
      integrationBranch: "develop",
      timeoutMs: 80,
    });

    // Reserved example.com host is skipped cleanly without making any request
    const beforeExample = received.length;
    await notifyOpenfolioSync({
      repoRoot: codeDir,
      workflowOpenfolioUrl: "https://folio.example.com",
      integrationBranch: "develop",
    });
    assert.equal(received.length, beforeExample);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
