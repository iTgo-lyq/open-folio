import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  UPDATE_CHECK_FAILURE_TTL_MS,
  UPDATE_CHECK_TTL_MS,
  checkForUpdates,
  readRepoVersionMeta,
  readUserConfig,
  validateUpdateCheckUrl,
} from "../src/index.ts";
import { resolveDistributionMeta } from "../../../scripts/lib/build-plugin-bundle.mjs";

function startStubServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function writeVersionFile(dir, meta) {
  const filePath = join(dir, "version.json");
  writeFileSync(filePath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  return filePath;
}

test("validateUpdateCheckUrl and resolveDistributionMeta validate updateCheckUrl strictly", () => {
  assert.equal(validateUpdateCheckUrl("https://example.com/releases/latest"), "https://example.com/releases/latest");
  assert.equal(validateUpdateCheckUrl("http://127.0.0.1:8080/latest.json"), "http://127.0.0.1:8080/latest.json");
  assert.equal(validateUpdateCheckUrl("ftp://example.com/latest"), null);
  assert.equal(validateUpdateCheckUrl("https://user:pass@example.com/latest"), null);
  assert.equal(validateUpdateCheckUrl("https://example.com/" + "a".repeat(2050)), null);
  assert.equal(validateUpdateCheckUrl(""), null);

  const ok = resolveDistributionMeta({
    version: "1.12.0",
    spectrail: { origin: "internal", upstreamBaseVersion: "1.12.0", updateCheckUrl: "https://internal.example/latest" },
  });
  assert.equal(ok.updateCheckUrl, "https://internal.example/latest");

  assert.throws(
    () =>
      resolveDistributionMeta({
        version: "1.12.0",
        spectrail: { origin: "internal", upstreamBaseVersion: "1.12.0", updateCheckUrl: "https://u:p@bad.example/latest" },
      }),
    /Invalid spectrail\.updateCheckUrl/,
  );
});

test("checkForUpdates parses 302 Location (with query) and 200 JSON, rejects prerelease, caches 3h/15m", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "spectrail-update-"));
  let mode = "redirect-new";
  let hits = 0;

  const stub = await startStubServer((req, res) => {
    hits++;
    if (mode === "redirect-new") {
      res.writeHead(302, { Location: "https://github.com/org/repo/releases/tag/v1.13.0?ref=latest" });
      res.end();
      return;
    }
    if (mode === "redirect-same") {
      res.writeHead(302, { Location: "/org/repo/releases/tag/v1.12.0" });
      res.end();
      return;
    }
    if (mode === "redirect-pre") {
      res.writeHead(302, { Location: "https://github.com/org/repo/releases/tag/v1.14.0-rc.1" });
      res.end();
      return;
    }
    if (mode === "json-new") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tag_name: "v1.15.0" }));
      return;
    }
    if (mode === "json-huge") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "1.16.0", pad: "x".repeat(20_000) }));
      return;
    }
    if (mode === "error-500") {
      res.writeHead(500);
      res.end("boom");
      return;
    }
    if (mode === "slow") {
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ version: "1.99.0" }));
      }, 400);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const configPath = join(tmp, "config.json");
    const cachePath = join(tmp, "update-check.json");
    const versionFile = writeVersionFile(tmp, {
      version: "1.12.0",
      origin: "upstream",
      upstreamBaseVersion: "1.12.0",
      updateCheckUrl: `${stub.url}/releases/latest`,
    });
    const baseNow = Date.parse("2026-12-20T10:00:00.000Z");

    // 1. 302 redirect with query string -> update-available
    const r1 = await checkForUpdates({ versionFilePath: versionFile, configPath, cachePath, now: baseNow });
    assert.equal(r1.state, "update-available");
    assert.equal(r1.latestVersion, "1.13.0");
    assert.equal(r1.cached, false);
    assert.equal(hits, 1);

    // 2. Within 3h TTL -> cache hit, no extra HTTP request
    const r2 = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: baseNow + UPDATE_CHECK_TTL_MS - 1_000,
    });
    assert.equal(r2.state, "update-available");
    assert.equal(r2.cached, true);
    assert.equal(hits, 1);

    // 3. ignoredVersion in plugin-less config.json is retained & suppresses notice
    writeFileSync(
      configPath,
      JSON.stringify({ schemaVersion: 1, updateCheck: { ignoredVersion: "1.13.0" } }),
      "utf8",
    );
    assert.deepEqual(readUserConfig(configPath).config.updateCheck, { ignoredVersion: "1.13.0" });
    const rIgnored = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: baseNow + 10_000,
    });
    assert.equal(rIgnored.state, "ignored");
    assert.equal(rIgnored.ignoredVersion, "1.13.0");
    assert.equal(hits, 1);

    // 4. Past 3h TTL -> refetches; 200 JSON tag_name works & overrides ignored lower version
    mode = "json-new";
    const rJson = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: baseNow + UPDATE_CHECK_TTL_MS + 1_000,
    });
    assert.equal(rJson.state, "update-available");
    assert.equal(rJson.latestVersion, "1.15.0");
    assert.equal(rJson.cached, false);
    assert.equal(hits, 2);

    // 5. Same version -> up-to-date
    mode = "redirect-same";
    const rSame = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: baseNow + UPDATE_CHECK_TTL_MS * 2 + 2_000,
    });
    assert.equal(rSame.state, "up-to-date");
    assert.equal(hits, 3);

    // 6. Prerelease tag rejected -> check-failed with 15m cooldown
    mode = "redirect-pre";
    const preNow = baseNow + UPDATE_CHECK_TTL_MS * 3 + 3_000;
    const rPre = await checkForUpdates({ versionFilePath: versionFile, configPath, cachePath, now: preNow });
    assert.equal(rPre.state, "check-failed");
    assert.equal(hits, 4);

    // Within 15m failure cooldown -> no network call
    const rCool = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: preNow + UPDATE_CHECK_FAILURE_TTL_MS - 1_000,
    });
    assert.equal(rCool.state, "check-failed");
    assert.equal(rCool.cached, true);
    assert.equal(hits, 4);

    // 7. Oversized JSON body rejected -> check-failed
    mode = "json-huge";
    const hugeNow = preNow + UPDATE_CHECK_FAILURE_TTL_MS + 1_000;
    const rHuge = await checkForUpdates({ versionFilePath: versionFile, configPath, cachePath, now: hugeNow });
    assert.equal(rHuge.state, "check-failed");
    assert.equal(hits, 5);

    // 8. Timeout -> check-failed silently
    mode = "slow";
    const slowNow = hugeNow + UPDATE_CHECK_FAILURE_TTL_MS + 1_000;
    const rSlow = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      timeoutMs: 80,
      now: slowNow,
    });
    assert.equal(rSlow.state, "check-failed");
    assert.equal(hits, 6);

    // 9. Corrupted config.json -> fail-closed (no network call, no cooldown cache overwrite)
    writeFileSync(configPath, "{ invalid json", "utf8");
    const rBadCfg = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: slowNow + UPDATE_CHECK_FAILURE_TTL_MS + 5_000,
    });
    assert.equal(rBadCfg.state, "check-failed");
    assert.equal(rBadCfg.cached, undefined);
    assert.equal(hits, 6);

    // 10. updateCheck.enabled === false -> disabled without network call
    writeFileSync(configPath, JSON.stringify({ schemaVersion: 1, updateCheck: { enabled: false } }), "utf8");
    const rDisabled = await checkForUpdates({
      versionFilePath: versionFile,
      configPath,
      cachePath,
      now: slowNow + UPDATE_CHECK_FAILURE_TTL_MS + 10_000,
    });
    assert.equal(rDisabled.state, "disabled");
    assert.equal(hits, 6);

    // 11. Downstream origin without updateCheckUrl -> unsupported-origin without network call
    writeFileSync(configPath, JSON.stringify({ schemaVersion: 1 }), "utf8");
    const forkVersionFile = writeVersionFile(tmp, {
      version: "1.12.0",
      origin: "corp-fork",
      upstreamBaseVersion: "1.12.0",
    });
    const rFork = await checkForUpdates({
      versionFilePath: forkVersionFile,
      configPath,
      cachePath,
      now: slowNow + UPDATE_CHECK_FAILURE_TTL_MS + 20_000,
    });
    assert.equal(rFork.state, "unsupported-origin");
    assert.equal(hits, 6);

    // 12. Runtime URL validation rejects credentialed URL in hand-edited version.json
    const badMetaFile = writeVersionFile(tmp, {
      version: "1.12.0",
      origin: "upstream",
      upstreamBaseVersion: "1.12.0",
      updateCheckUrl: "https://token:secret@example.com/latest",
    });
    assert.equal(readRepoVersionMeta(badMetaFile), null);
    assert.equal(await checkForUpdates({ versionFilePath: badMetaFile, configPath, cachePath }), null);

    // Verify cache contains valid JSON with schemaVersion 1
    const rawCache = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(rawCache.schemaVersion, 1);
  } finally {
    await stub.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
