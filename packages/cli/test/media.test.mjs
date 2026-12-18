import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI_BIN = join(ROOT, ".agents/skills/spec-trail/cli.mjs");

function git(cwd, args, extraEnv = {}) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "SpecTrail Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "SpecTrail Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...extraEnv,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function escapeXml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Local HTTP stub emulating Cloudflare R2 path-style S3 API (`/s3/<bucket>/...`) and public readback (`/public/...`). */
async function startR2StubServer({ bucket = "open-folio-prototypes", pageSize = 2 } = {}) {
  const objects = new Map();
  const requests = [];
  let failPublicReadOnce = false;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: req.method,
        pathname: url.pathname,
        search: url.search,
        headers: { ...req.headers },
      });

      // Public readback route: /public/<key>
      if (url.pathname.startsWith("/public/")) {
        if (failPublicReadOnce) {
          failPublicReadOnce = false;
          res.writeHead(503);
          res.end("unavailable");
          return;
        }
        const key = url.pathname
          .slice("/public/".length)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
        const obj = objects.get(key);
        if (!obj) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": obj.contentType,
          "Content-Length": String(obj.body.length),
          ETag: `"${obj.etag}"`,
        });
        if (req.method === "HEAD") {
          res.end();
        } else {
          res.end(obj.body);
        }
        return;
      }

      // S3 API route: /s3/<bucket> or /s3/<bucket>/<key>
      const s3BucketPrefix = `/s3/${bucket}`;
      if (!url.pathname.startsWith(s3BucketPrefix)) {
        res.writeHead(404);
        res.end("unknown route");
        return;
      }

      const auth = req.headers.authorization ?? "";
      if (!String(auth).startsWith("AWS4-HMAC-SHA256 ") || !req.headers["x-amz-date"]) {
        res.writeHead(403);
        res.end("missing sigv4");
        return;
      }

      const rest = url.pathname.slice(s3BucketPrefix.length);
      // ListObjectsV2: GET /s3/<bucket>?list-type=2&prefix=...
      if (req.method === "GET" && (rest === "" || rest === "/") && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const token = Number.parseInt(url.searchParams.get("continuation-token") ?? "0", 10) || 0;
        const matched = [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort((a, b) => a[0].localeCompare(b[0]));
        const slice = matched.slice(token, token + pageSize);
        const isTruncated = token + pageSize < matched.length;
        const nextToken = isTruncated ? String(token + pageSize) : "";
        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          "<ListBucketResult>",
          `<IsTruncated>${isTruncated ? "true" : "false"}</IsTruncated>`,
          ...(isTruncated ? [`<NextContinuationToken>${nextToken}</NextContinuationToken>`] : []),
          ...slice.map(
            ([k, v]) =>
              `<Contents><Key>${escapeXml(k)}</Key><LastModified>${v.lastModified}</LastModified><ETag>&quot;${v.etag}&quot;</ETag><Size>${v.body.length}</Size></Contents>`,
          ),
          "</ListBucketResult>",
        ].join("");
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(xml);
        return;
      }

      const key = rest
        .replace(/^\/+/, "")
        .split("/")
        .map(decodeURIComponent)
        .join("/");

      if (req.method === "PUT") {
        if (req.headers["if-none-match"] === "*" && objects.has(key)) {
          res.writeHead(412);
          res.end("PreconditionFailed");
          return;
        }
        const etag = createHash("md5").update(body).digest("hex");
        const contentType = String(req.headers["content-type"] ?? "application/octet-stream");
        const lastModified = new Date().toUTCString();
        objects.set(key, { body, contentType, etag, lastModified });
        res.writeHead(200, { ETag: `"${etag}"` });
        res.end();
        return;
      }

      if (req.method === "HEAD") {
        const obj = objects.get(key);
        if (!obj) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": obj.contentType,
          "Content-Length": String(obj.body.length),
          ETag: `"${obj.etag}"`,
          "Last-Modified": obj.lastModified,
        });
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    endpoint: `${baseUrl}/s3`,
    publicBaseUrl: `${baseUrl}/public`,
    objects,
    requests,
    setFailPublicReadOnce(flag) {
      failPublicReadOnce = flag;
    },
    close() {
      return new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

function createMediaSandbox({ mediaStorage } = {}) {
  const baseDir = mkdtempSync(join(tmpdir(), "spectrail-media-e2e-"));
  const codeRemote = join(baseDir, "demo-app.git");
  const docRemote = join(baseDir, "demo-app-docs.git");
  const codeRepo = join(baseDir, "demo-app");

  git(baseDir, ["init", "--bare", "--initial-branch=develop", codeRemote]);
  git(baseDir, ["init", "--bare", "--initial-branch=main", docRemote]);

  const docSeed = join(baseDir, "doc-seed");
  git(baseDir, ["clone", docRemote, docSeed]);
  git(docSeed, ["checkout", "-b", "main"]);
  writeFileSync(join(docSeed, "README.md"), "# docs\n", "utf8");
  git(docSeed, ["add", "README.md"]);
  git(docSeed, ["commit", "-m", "init docs"]);
  git(docSeed, ["push", "-u", "origin", "main"]);
  rmSync(docSeed, { recursive: true, force: true });

  git(baseDir, ["clone", codeRemote, codeRepo]);
  git(codeRepo, ["checkout", "-b", "develop"]);
  mkdirSync(join(codeRepo, ".spectrail"), { recursive: true });
  mkdirSync(join(codeRepo, "docs/specs"), { recursive: true });
  writeFileSync(join(codeRepo, ".gitignore"), ".spectrail/docs/\n.env\n.env.local\n", "utf8");

  const workflow = {
    schemaVersion: 2,
    integrationBranch: "develop",
    releaseBranch: "master",
    openfolioUrl: "https://folio.example.com",
    specsPath: "docs/specs",
    ...(mediaStorage ? { mediaStorage } : {}),
    documentRepo: {
      repository: docRemote,
      branch: "main",
    },
  };
  writeFileSync(join(codeRepo, ".spectrail/workflow.json"), `${JSON.stringify(workflow, null, 2)}\n`, "utf8");
  git(codeRepo, ["add", "."]);
  git(codeRepo, ["commit", "-m", "init repo"]);
  git(codeRepo, ["push", "-u", "origin", "develop"]);

  function cli(args, { cwd = codeRepo, env = {} } = {}) {
    const cleanEnv = { ...process.env };
    delete cleanEnv.R2_ACCOUNT_ID;
    delete cleanEnv.R2_ACCESS_KEY_ID;
    delete cleanEnv.R2_SECRET_ACCESS_KEY;
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [CLI_BIN, ...args], {
        cwd,
        env: {
          ...cleanEnv,
          GIT_AUTHOR_NAME: "SpecTrail Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "SpecTrail Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += String(d);
      });
      child.stderr.on("data", (d) => {
        stderr += String(d);
      });
      child.on("error", rejectRun);
      child.on("close", (code) => {
        resolveRun({ status: code ?? 1, stdout, stderr });
      });
    });
  }

  return {
    baseDir,
    codeRepo,
    docDir: join(codeRepo, ".spectrail/docs"),
    cli,
    async init() {
      const initRes = await cli(["init", "--json"]);
      assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);
    },
    cleanup() {
      rmSync(baseDir, { recursive: true, force: true });
    },
  };
}

const VALID_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

test("cli media end-to-end: primary .env from worktree, upload/412/update/list/info, --rm safety, and missing-cred prompt", async () => {
  const stub = await startR2StubServer({ pageSize: 1 });
  const sandbox = createMediaSandbox({
    mediaStorage: {
      provider: "r2",
      bucket: "open-folio-prototypes",
      publicBaseUrl: stub.publicBaseUrl,
      endpoint: stub.endpoint,
    },
  });

  try {
    await sandbox.init();
    // 1. Create and handoff a Change to an isolated worktree
    assert.equal(
      (await sandbox.cli(["change", "create", "--id", "media-demo", "--title", "Media Demo", "--json"])).status,
      0,
    );
    assert.equal(
      (await sandbox.cli(["doc", "publish", "--scope", "change/media-demo", "-m", "init change", "--json"])).status,
      0,
    );
    const handoff = JSON.parse((await sandbox.cli(["change", "handoff", "--id", "media-demo", "--json"])).stdout);
    const wtDir = resolve(sandbox.codeRepo, handoff.worktree);
    const wtDoc = join(wtDir, ".spectrail/docs");
    const pngRel = ".spectrail/docs/changes/media-demo/assets/shot & 1.png";
    const pngAbs = join(wtDir, pngRel);
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    mkdirSync(dirname(pngAbs), { recursive: true });
    writeFileSync(pngAbs, pngBytes);

    // 2. Missing .env -> AUTH_ERROR explicitly instructing Agent to confirm with user
    const noEnvRes = await sandbox.cli(["media", "upload", pngRel, "--json"], { cwd: wtDir });
    assert.equal(noEnvRes.status, 1);
    const noEnvPayload = JSON.parse(noEnvRes.stdout);
    assert.equal(noEnvPayload.error.code, "AUTH_ERROR");
    assert.match(noEnvPayload.error.message, /请先向用户确认/);
    assert.match(noEnvPayload.error.message, /R2_ACCOUNT_ID/);

    // Also doc publish with missing .env blocks, shell-quotes filenames with spaces/&, & highlights human confirmation
    const docMissingCreds = await sandbox.cli(["doc", "publish", "-m", "try media", "--json"], { cwd: wtDir });
    assert.equal(docMissingCreds.status, 1);
    const docMissingPayload = JSON.parse(docMissingCreds.stdout);
    assert.equal(docMissingPayload.error.code, "GATE_FAILED");
    assert.match(docMissingPayload.error.message, /请先向用户确认/);
    assert.match(docMissingPayload.error.message, /cli media upload '\.spectrail\/docs\/changes\/media-demo\/assets\/shot & 1\.png' --rm/);

    // 3. Configure .env ONLY in primary workspace (worktree has no .env!)
    writeFileSync(
      join(sandbox.codeRepo, ".env"),
      [
        `R2_ACCOUNT_ID=${VALID_ACCOUNT_ID}`,
        "R2_ACCESS_KEY_ID=test-access-key",
        "R2_SECRET_ACCESS_KEY=test-secret-key",
      ].join("\n") + "\n",
      "utf8",
    );
    assert.equal(existsSync(join(wtDir, ".env")), false);

    // Invalid path-traversal scope is rejected cleanly
    const badScopeRes = await sandbox.cli(["media", "list", "--scope", "change/..", "--json"], { cwd: wtDir });
    assert.equal(badScopeRes.status, 1);
    assert.equal(JSON.parse(badScopeRes.stdout).error.code, "INVALID_ARGS");

    // Public verification failure must NOT delete local file when --rm is passed
    stub.setFailPublicReadOnce(true);
    const failedVerify = await sandbox.cli(["media", "upload", pngRel, "--rm", "--json"], { cwd: wtDir });
    assert.equal(failedVerify.status, 1);
    assert.equal(JSON.parse(failedVerify.stdout).error.code, "NETWORK_ERROR");
    assert.equal(existsSync(pngAbs), true, "local file must remain intact if public readback fails");

    // Clean stub object so upload succeeds cleanly
    stub.objects.clear();

    // 4. Upload from worktree succeeds, uses primary .env, isolates key under demo-app/changes/<date>-media-demo/..., removes local file
    const upRes = await sandbox.cli(["media", "upload", pngRel, "--rm", "--json"], { cwd: wtDir });
    assert.equal(upRes.status, 0, upRes.stderr || upRes.stdout);
    const upPayload = JSON.parse(upRes.stdout);
    assert.equal(upPayload.uploaded.length, 1);
    const item = upPayload.uploaded[0];
    assert.match(item.key, /^demo-app\/changes\/\d{4}-\d{2}-\d{2}-media-demo\/assets\/shot & 1\.png$/);
    assert.equal(item.removed, true);
    assert.equal(existsSync(pngAbs), false);

    // Verify public verification sent Accept-Encoding: identity and Cache-Control: no-cache
    const pubReq = stub.requests.find((r) => r.pathname.startsWith("/public/"));
    assert.ok(pubReq);
    assert.equal(pubReq.headers["accept-encoding"], "identity");
    assert.equal(pubReq.headers["cache-control"], "no-cache");

    // 5. Re-uploading same path is rejected with ALREADY_EXISTS (412) and leaves local file intact
    writeFileSync(pngAbs, Buffer.from([137, 80, 78, 71, 9, 9, 9]));
    const dupRes = await sandbox.cli(["media", "upload", pngRel, "--rm", "--json"], { cwd: wtDir });
    assert.equal(dupRes.status, 1);
    assert.equal(JSON.parse(dupRes.stdout).error.code, "ALREADY_EXISTS");
    assert.equal(existsSync(pngAbs), true);

    // 6. Explicit update overwrites object & removes local file
    const updatedBytes = Buffer.from([137, 80, 78, 71, 7, 7, 7, 7, 7]);
    writeFileSync(pngAbs, updatedBytes);
    const updRes = await sandbox.cli(["media", "update", pngRel, "--rm", "--json"], { cwd: wtDir });
    assert.equal(updRes.status, 0, updRes.stderr || updRes.stdout);
    assert.equal(existsSync(pngAbs), false);
    assert.deepEqual(stub.objects.get(item.key).body, updatedBytes);

    // 7. Upload a second file outside .spectrail/docs to test pagination in `media list`
    const extShot = join(wtDir, "tmp-extra.webp");
    writeFileSync(extShot, Buffer.from("RIFFWEBP"));
    const up2 = await sandbox.cli(["media", "upload", "tmp-extra.webp", "--rm", "--json"], { cwd: wtDir });
    assert.equal(up2.status, 0, up2.stderr || up2.stdout);
    assert.match(JSON.parse(up2.stdout).uploaded[0].key, /\/assets\/tmp-extra\.webp$/);

    // List paginates across pageSize=1 and unescapes XML `&`
    const listRes = await sandbox.cli(["media", "list", "--json"], { cwd: wtDir });
    assert.equal(listRes.status, 0, listRes.stderr || listRes.stdout);
    const listPayload = JSON.parse(listRes.stdout);
    assert.equal(listPayload.count, 2);
    assert.ok(listPayload.objects.some((o) => o.key === item.key));

    // Info works with ALREADY-REMOVED local trail path (lexical mapping)
    const infoRes = await sandbox.cli(["media", "info", pngRel, "--json"], { cwd: wtDir });
    assert.equal(infoRes.status, 0, infoRes.stderr || infoRes.stdout);
    assert.equal(JSON.parse(infoRes.stdout).object.size, updatedBytes.length);

    // 8. Reused Trail ID created locally must NOT inherit old archived Change date
    const oldDate = "2025-01-02";
    const oldArchiveDir = join(wtDoc, `archive/changes/${oldDate}-reused-id`);
    mkdirSync(oldArchiveDir, { recursive: true });
    writeFileSync(
      join(oldArchiveDir, "change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "reused-id",
        title: "Old",
        branch: "change/reused-id",
        stage: "archive",
        status: "merged",
      }),
      "utf8",
    );
    git(wtDoc, ["add", "."]);
    git(wtDoc, ["commit", "-m", "add historical reused-id"], {
      GIT_COMMITTER_DATE: "2025-01-02T04:00:00Z",
    });
    // Simulate a prior committed active file at changes/reused-id/change.json that was then removed
    mkdirSync(join(wtDoc, "changes/reused-id"), { recursive: true });
    writeFileSync(
      join(wtDoc, "changes/reused-id/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "reused-id",
        title: "Old Active",
        branch: "change/reused-id",
        stage: "discuss",
        status: "active",
      }),
      "utf8",
    );
    git(wtDoc, ["add", "."]);
    git(wtDoc, ["commit", "-m", "old active"], { GIT_COMMITTER_DATE: "2025-01-02T04:00:00Z" });
    rmSync(join(wtDoc, "changes/reused-id"), { recursive: true, force: true });
    git(wtDoc, ["add", "-A"]);
    git(wtDoc, ["commit", "-m", "remove old active"], { GIT_COMMITTER_DATE: "2025-01-03T04:00:00Z" });

    // Now create brand-new uncommitted local Trail reusing `reused-id`
    mkdirSync(join(wtDoc, "changes/reused-id/assets"), { recursive: true });
    writeFileSync(
      join(wtDoc, "changes/reused-id/change.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: "reused-id",
        title: "New Active",
        branch: "change/reused-id",
        stage: "discuss",
        status: "active",
      }),
      "utf8",
    );
    const reusedPng = ".spectrail/docs/changes/reused-id/assets/new.png";
    writeFileSync(join(wtDir, reusedPng), Buffer.from([137, 80, 78, 71]));
    // Passing active file with explicit archive scope must be rejected as conflict
    const conflictScope = await sandbox.cli(
      ["media", "upload", reusedPng, "--scope", `change/${oldDate}-reused-id`, "--json"],
      { cwd: wtDir },
    );
    assert.equal(conflictScope.status, 1);
    assert.equal(JSON.parse(conflictScope.stdout).error.code, "INVALID_ARGS");

    const reusedUp = await sandbox.cli(["media", "upload", reusedPng, "--json"], { cwd: wtDir });
    assert.equal(reusedUp.status, 0, reusedUp.stderr || reusedUp.stdout);
    const reusedKey = JSON.parse(reusedUp.stdout).uploaded[0].key;
    assert.ok(!reusedKey.includes(oldDate), `expected today's date, got ${reusedKey}`);
  } finally {
    sandbox.cleanup();
    await stub.close();
  }
});

test("doc publish media gate: blocks new/unpushed binary media, allows svg/delete/--allow-media, exempts spike archive moves, and skips unconfigured repos", async () => {
  const stub = await startR2StubServer();

  // Part A: Unconfigured repo has zero regression when publishing images
  const unconfigured = createMediaSandbox();
  try {
    await unconfigured.init();
    const stUnconf = await unconfigured.cli(["status", "--skip-plugin-check"]);
    assert.equal(stUnconf.status, 0);
    assert.doesNotMatch(stUnconf.stdout, /媒体存储：已开启/);
    assert.equal(
      (await unconfigured.cli(["change", "create", "--id", "no-media-cfg", "--title", "No Media Cfg", "--json"])).status,
      0,
    );
    mkdirSync(join(unconfigured.docDir, "changes/no-media-cfg/assets"), { recursive: true });
    writeFileSync(join(unconfigured.docDir, "changes/no-media-cfg/assets/ok.png"), Buffer.from([137, 80, 78, 71]));
    const pubOk = await unconfigured.cli([
      "doc",
      "publish",
      "--scope",
      "change/no-media-cfg",
      "-m",
      "publish png without mediaStorage",
      "--json",
    ]);
    assert.equal(pubOk.status, 0, pubOk.stderr || pubOk.stdout);
  } finally {
    unconfigured.cleanup();
  }

  // Part B: Configured repo enforces gate accurately
  const sandbox = createMediaSandbox({
    mediaStorage: {
      provider: "r2",
      bucket: "open-folio-prototypes",
      publicBaseUrl: stub.publicBaseUrl,
      endpoint: stub.endpoint,
    },
  });

  try {
    await sandbox.init();
    const stConf = await sandbox.cli(["status", "--skip-plugin-check"]);
    assert.equal(stConf.status, 0);
    assert.match(stConf.stdout, /媒体存储：已开启（`r2`/);
    assert.match(stConf.stdout, /cli media upload/);
    const stConfJson = JSON.parse((await sandbox.cli(["status", "--json", "--skip-plugin-check"])).stdout);
    assert.deepEqual(stConfJson.workflow.mediaStorage, { provider: "r2" });
    writeFileSync(
      join(sandbox.codeRepo, ".env"),
      [
        `R2_ACCOUNT_ID=${VALID_ACCOUNT_ID}`,
        "R2_ACCESS_KEY_ID=test-access-key",
        "R2_SECRET_ACCESS_KEY=test-secret-key",
      ].join("\n") + "\n",
      "utf8",
    );

    // 1. Spike with historical PNG (added via --allow-media) -> spike archive -> doc publish must NOT block pure move
    const spStart = JSON.parse((await sandbox.cli(["spike", "start", "--id", "ui-media", "--title", "UI Media", "--json"])).stdout);
    const spWt = resolve(sandbox.codeRepo, spStart.worktree);
    const spDoc = join(spWt, ".spectrail/docs");
    mkdirSync(join(spDoc, "spikes/ui-media/assets"), { recursive: true });
    const pngPath = join(spDoc, "spikes/ui-media/assets/old.png");
    writeFileSync(pngPath, Buffer.from([137, 80, 78, 71, 42, 42]));
    writeFileSync(join(spDoc, "spikes/ui-media/assets/diagram.svg"), "<svg></svg>\n", "utf8");

    // Blocked by default
    const blocked = await sandbox.cli(["doc", "publish", "-m", "try add png", "--json"], { cwd: spWt });
    assert.equal(blocked.status, 1);
    const blockedJson = JSON.parse(blocked.stdout);
    assert.equal(blockedJson.error.code, "GATE_FAILED");
    assert.match(blockedJson.error.message, /old\.png/);
    assert.doesNotMatch(blockedJson.error.message, /diagram\.svg/);
    assert.match(blockedJson.error.message, /--allow-media/);

    // Explicit --allow-media succeeds
    const allowed = await sandbox.cli(["doc", "publish", "-m", "force allow png", "--allow-media", "--json"], { cwd: spWt });
    assert.equal(allowed.status, 0, allowed.stderr || allowed.stdout);

    // Archive spike (local moveDir) -> doc publish WITHOUT --allow-media must succeed because blob SHA matches deleted HEAD file
    const spArch = await sandbox.cli(["spike", "archive", "--status", "settled", "--summary", "done", "--json"], { cwd: spWt });
    assert.equal(spArch.status, 0, spArch.stderr || spArch.stdout);
    const archPub = await sandbox.cli(["doc", "publish", "--scope", "spike/ui-media", "-m", "archive spike", "--json"], {
      cwd: spWt,
    });
    assert.equal(archPub.status, 0, archPub.stderr || archPub.stdout);

    // 2. Deleting an existing PNG is allowed; adding SVG is allowed; unpushed manual commit with PNG is blocked even if deleted in working tree
    assert.equal(
      (await sandbox.cli(["change", "create", "--id", "gate-edge", "--title", "Gate Edge", "--json"])).status,
      0,
    );
    mkdirSync(join(sandbox.docDir, "changes/gate-edge/assets"), { recursive: true });
    writeFileSync(join(sandbox.docDir, "changes/gate-edge/assets/vector.svg"), "<svg/>", "utf8");
    const svgPub = await sandbox.cli(["doc", "publish", "--scope", "change/gate-edge", "-m", "add svg", "--json"]);
    assert.equal(svgPub.status, 0, svgPub.stderr || svgPub.stdout);

    // Commit a PNG manually in .spectrail/docs without pushing, then delete it in working tree -> doc publish must still block unpushed binary commit
    const sneakyPng = join(sandbox.docDir, "changes/gate-edge/assets/sneaky.png");
    writeFileSync(sneakyPng, Buffer.from([137, 80, 78, 71, 5, 6, 7]));
    git(sandbox.docDir, ["add", "changes/gate-edge/assets/sneaky.png"]);
    git(sandbox.docDir, ["commit", "-m", "manual sneaky png"]);
    rmSync(sneakyPng);

    const unpushedBlocked = await sandbox.cli([
      "doc",
      "publish",
      "--scope",
      "change/gate-edge",
      "-m",
      "delete sneaky",
      "--json",
    ]);
    assert.equal(unpushedBlocked.status, 1);
    assert.equal(JSON.parse(unpushedBlocked.stdout).error.code, "GATE_FAILED");
    assert.match(JSON.parse(unpushedBlocked.stdout).error.message, /未推送本地提交中包含的媒体文件/);

    // Reset sneaky unpushed commit; push a PNG via --allow-media, then verify deleting an already-pushed PNG passes without --allow-media
    git(sandbox.docDir, ["reset", "--hard", "origin/main"]);
    const pushedPng = join(sandbox.docDir, "changes/gate-edge/assets/pushed.png");
    writeFileSync(pushedPng, Buffer.from([137, 80, 78, 71, 8, 8, 8]));
    assert.equal(
      (
        await sandbox.cli([
          "doc",
          "publish",
          "--scope",
          "change/gate-edge",
          "-m",
          "allow pushed png",
          "--allow-media",
          "--json",
        ])
      ).status,
      0,
    );

    // Diverged doc repo regression (CR-001): remote deletes pushed.png while local has an unpushed text-only commit
    const peerDoc = join(sandbox.baseDir, "peer-doc");
    git(sandbox.baseDir, ["clone", join(sandbox.baseDir, "demo-app-docs.git"), peerDoc]);
    rmSync(join(peerDoc, "changes/gate-edge/assets/pushed.png"));
    git(peerDoc, ["add", "-A"]);
    git(peerDoc, ["commit", "-m", "remote delete pushed png"]);
    git(peerDoc, ["push", "origin", "main"]);

    writeFileSync(join(sandbox.docDir, "changes/gate-edge/notes.md"), "local text edit\n", "utf8");
    git(sandbox.docDir, ["add", "changes/gate-edge/notes.md"]);
    git(sandbox.docDir, ["commit", "-m", "local unpushed text commit"]);
    git(sandbox.docDir, ["fetch", "origin", "main"]);

    // Must NOT falsely trigger GATE_FAILED on remote's deleted PNG; auto-rebase pushes cleanly
    const divergedPub = await sandbox.cli(["doc", "publish", "--scope", "change/gate-edge", "--json"]);
    assert.equal(divergedPub.status, 0, divergedPub.stderr || divergedPub.stdout);

    // Also verify deleting a previously pushed PNG locally succeeds via doc publish without --allow-media
    const delPng = join(sandbox.docDir, "changes/gate-edge/assets/to-delete.png");
    writeFileSync(delPng, Buffer.from([137, 80, 78, 71, 9, 9]));
    assert.equal(
      (
        await sandbox.cli([
          "doc",
          "publish",
          "--scope",
          "change/gate-edge",
          "-m",
          "add to-delete png",
          "--allow-media",
          "--json",
        ])
      ).status,
      0,
    );
    rmSync(delPng);
    const delPub = await sandbox.cli([
      "doc",
      "publish",
      "--scope",
      "change/gate-edge",
      "-m",
      "remove old png",
      "--json",
    ]);
    assert.equal(delPub.status, 0, delPub.stderr || delPub.stdout);
  } finally {
    sandbox.cleanup();
    await stub.close();
  }
});
