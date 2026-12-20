import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_CODEX_ENV_VARS,
  compareSemver,
  disablePluginCommandAction,
  getHostInstallDir,
  getHostMetaPath,
  ignoreUpstreamCommandAction,
  inspectPluginCommandAction,
  installPluginCommandAction,
  readUserConfig,
  reconcilePluginStatus,
  writeUserConfig,
} from "../src/index.ts";

function createFakeBundle(root, metaOverrides = {}) {
  const dir = join(root, `bundle-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  const version = metaOverrides.version ?? "1.1.0";
  const origin = metaOverrides.origin ?? "upstream";
  const meta = {
    schemaVersion: 1,
    name: "spectrail-trails",
    origin,
    version,
    upstreamBaseVersion: metaOverrides.upstreamBaseVersion ?? version,
    cliPriority: metaOverrides.cliPriority ?? [".agents/skills/spec-trail/cli.mjs"],
    extraCodexEnvVars: metaOverrides.extraCodexEnvVars ?? [],
  };
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
  writeFileSync(join(dir, "server.mjs"), "// fake server\n", "utf8");
  writeFileSync(join(dir, "hook.mjs"), "// fake hook\n", "utf8");
  writeFileSync(join(dir, "ui.html"), "<html><body>ui</body></html>\n", "utf8");
  writeFileSync(join(dir, "logo.svg"), "<svg></svg>\n", "utf8");
  writeFileSync(join(dir, "AGENTS.md"), "# rule\n", "utf8");
  writeFileSync(join(dir, "README.md"), "# readme\n", "utf8");
  writeFileSync(join(dir, "CODEX.md"), "# codex\n", "utf8");
  return dir;
}

test("compareSemver follows SemVer 2.0 precedence including prereleases", () => {
  assert.equal(compareSemver("1.1.0", "1.1.0"), 0);
  assert.equal(compareSemver("1.1.0+build.1", "1.1.0+build.2"), 0);
  assert.equal(compareSemver("1.2.0", "1.10.0"), -1);
  assert.equal(compareSemver("2.0.0", "1.99.99"), 1);
  assert.equal(compareSemver("1.2.0-alpha.1", "1.2.0"), -1);
  assert.equal(compareSemver("1.2.0-alpha.2", "1.2.0-alpha.10"), -1);
  assert.equal(compareSemver("1.2.0-beta", "1.2.0-alpha.99"), 1);
});

test("readUserConfig fails fast on malformed or invalid user configs without overwriting", () => {
  const tmp = mkdtempSync(join(tmpdir(), "st-user-cfg-"));
  try {
    const cfgPath = join(tmp, "config.json");
    assert.deepEqual(readUserConfig(cfgPath), { exists: false, path: cfgPath, config: null, error: null });

    writeFileSync(cfgPath, "{ broken json", "utf8");
    const broken = readUserConfig(cfgPath);
    assert.equal(broken.exists, true);
    assert.equal(broken.config, null);
    assert.match(broken.error, /JSON/);

    writeFileSync(cfgPath, JSON.stringify({ schemaVersion: 1, plugin: { enabled: true, hosts: [], preferredOrigin: "upstream" } }), "utf8");
    const emptyHosts = readUserConfig(cfgPath);
    assert.match(emptyHosts.error, /hosts 不能为空/);

    writeFileSync(
      cfgPath,
      JSON.stringify({
        schemaVersion: 1,
        plugin: { enabled: true, hosts: ["antigravity"], preferredOrigin: "upstream", cliPriority: ["../escape/cli.mjs"] },
      }),
      "utf8",
    );
    const badPath = readUserConfig(cfgPath);
    assert.match(badPath.error, /非法路径/);

    // Whitespace-prefixed traversal or absolute paths must also be rejected
    for (const evil of [" ../escape/cli.mjs", " /etc/evil.mjs", "a/b.mjs "]) {
      writeFileSync(
        cfgPath,
        JSON.stringify({
          schemaVersion: 1,
          plugin: { enabled: true, hosts: ["antigravity"], preferredOrigin: "upstream", cliPriority: [evil] },
        }),
        "utf8",
      );
      assert.match(readUserConfig(cfgPath).error, /非法路径/);
    }

    // SemVer leading-zero numeric prerelease must be rejected
    writeFileSync(
      cfgPath,
      JSON.stringify({
        schemaVersion: 1,
        plugin: { enabled: true, hosts: ["antigravity"], preferredOrigin: "upstream", ignoredUpstreamVersion: "1.0.0-01" },
      }),
      "utf8",
    );
    assert.match(readUserConfig(cfgPath).error, /SemVer/);

    writeUserConfig(
      {
        schemaVersion: 1,
        plugin: {
          enabled: true,
          hosts: ["antigravity", "codex"],
          preferredOrigin: "internal",
          cliPriority: [".agents/skills/spec-trail-internal/cli.mjs"],
        },
      },
      cfgPath,
    );
    const ok = readUserConfig(cfgPath);
    assert.equal(ok.error, null);
    assert.deepEqual(ok.config.plugin.hosts, ["antigravity", "codex"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("multi-host installer writes aligned dist/meta.json and handles Codex warnings", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "st-hosts-"));
  try {
    const homeDir = join(tmp, "home");
    const cfgPath = join(tmp, "config.json");
    mkdirSync(homeDir, { recursive: true });

    const bundleDir = createFakeBundle(tmp, {
      origin: "internal",
      version: "1.2.0",
      upstreamBaseVersion: "1.1.0",
      extraCodexEnvVars: ["CORP_TOKEN"],
    });

    const codexCalls = [];
    const res = await installPluginCommandAction({
      bundleDir,
      hosts: ["antigravity", "codex"],
      configPath: cfgPath,
      homeDir,
      runCodexRegister: (dir) => {
        codexCalls.push(dir);
        return { ok: false, warning: "codex binary missing (test warning)" };
      },
    });

    assert.equal(codexCalls.length, 1);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /codex binary missing/);

    // Verify both hosts have aligned dist/meta.json right beside server.mjs
    for (const host of ["antigravity", "codex"]) {
      const meta = JSON.parse(readFileSync(getHostMetaPath(host, homeDir), "utf8"));
      assert.equal(meta.origin, "internal");
      assert.equal(meta.version, "1.2.0");
      assert.equal(meta.upstreamBaseVersion, "1.1.0");
    }

    // Verify Antigravity manifest uses --host antigravity
    const agMcp = JSON.parse(readFileSync(join(getHostInstallDir("antigravity", homeDir), "mcp_config.json"), "utf8"));
    assert.deepEqual(agMcp.mcpServers.trails.args, ["${PLUGIN_ROOT}/dist/server.mjs", "--host", "antigravity"]);

    // Verify Codex manifest passes XDG_CONFIG_HOME, SPECTRAIL_CONFIG, and extraCodexEnvVars
    const codexMcp = JSON.parse(
      readFileSync(join(getHostInstallDir("codex", homeDir), "plugins/spectrail-trails/.mcp.json"), "utf8"),
    );
    assert.equal(codexMcp.mcpServers.spectrail.args[1], "--host");
    assert.equal(codexMcp.mcpServers.spectrail.args[2], "codex");
    for (const v of [...DEFAULT_CODEX_ENV_VARS, "CORP_TOKEN"]) {
      assert.ok(codexMcp.mcpServers.spectrail.env_vars.includes(v), `missing env_var ${v}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("reconcilePluginStatus covers full unconfigured -> install -> auto-update -> upstream-ahead -> ignore -> clear lifecycle", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "st-lifecycle-"));
  try {
    const homeDir = join(tmp, "home");
    const cfgPath = join(tmp, "config.json");
    mkdirSync(homeDir, { recursive: true });
    // Even if host directories already exist on disk, unconfigured status MUST NOT auto-probe or install.
    mkdirSync(join(homeDir, ".gemini/config/plugins"), { recursive: true });

    const downstreamV1 = createFakeBundle(tmp, {
      origin: "internal",
      version: "1.0.0",
      upstreamBaseVersion: "1.1.0",
    });

    // 1. Unconfigured -> prompts explicitly, installs nothing
    const r0 = await reconcilePluginStatus({ bundleDir: downstreamV1, configPath: cfgPath, homeDir });
    assert.equal(r0.summary.state, "unconfigured");
    assert.equal(existsSync(cfgPath), false);
    assert.equal(existsSync(getHostInstallDir("antigravity", homeDir)), false);
    assert.ok(r0.actions.some((a) => a.includes("不会自动探测宿主")));

    // 2. User disables -> silent
    await disablePluginCommandAction({ configPath: cfgPath });
    const rDisabled = await reconcilePluginStatus({ bundleDir: downstreamV1, configPath: cfgPath, homeDir });
    assert.equal(rDisabled.summary.state, "disabled");
    assert.deepEqual(rDisabled.actions, []);

    // 3. User installs downstream v1.0.0 (upstreamBase 1.1.0) on antigravity
    await installPluginCommandAction({
      bundleDir: downstreamV1,
      hosts: ["antigravity"],
      preferredOrigin: "internal",
      configPath: cfgPath,
      homeDir,
    });

    // Already up-to-date on same repo
    const rSame = await reconcilePluginStatus({ bundleDir: downstreamV1, configPath: cfgPath, homeDir });
    assert.equal(rSame.summary.state, "up-to-date");

    // 4. Preferred origin newer version (internal 1.1.0, upstreamBase 1.1.0) -> auto-updates!
    const downstreamV2 = createFakeBundle(tmp, {
      origin: "internal",
      version: "1.1.0",
      upstreamBaseVersion: "1.1.0",
    });
    const rAuto = await reconcilePluginStatus({ bundleDir: downstreamV2, configPath: cfgPath, homeDir });
    assert.equal(rAuto.summary.state, "auto-updated");
    assert.equal(rAuto.summary.installed.version, "1.1.0");
    assert.match(rAuto.statusLine, /已自动更新 internal@1\.1\.0/);
    assert.equal(rAuto.actions.length, 1);
    assert.match(rAuto.actions[0], /已自动更新至 `internal@1\.1\.0`.*重载或重启插件/);
    assert.match(rAuto.actions[0], /\[SpecTrail\]\(customization:\/\/spectrail-trails\)/);

    // 5. Upstream repo at 1.1.0 (<= upstreamBaseVersion 1.1.0) -> silent non-preferred
    const upstreamV11 = createFakeBundle(tmp, { origin: "upstream", version: "1.1.0", upstreamBaseVersion: "1.1.0" });
    const rUpSame = await reconcilePluginStatus({ bundleDir: upstreamV11, configPath: cfgPath, homeDir });
    assert.equal(rUpSame.summary.state, "non-preferred");
    assert.deepEqual(rUpSame.actions, []);

    // 6. Upstream repo at 1.2.0 (> upstreamBaseVersion 1.1.0) -> upstream-ahead reminder
    const upstreamV12 = createFakeBundle(tmp, { origin: "upstream", version: "1.2.0", upstreamBaseVersion: "1.2.0" });
    const rAhead = await reconcilePluginStatus({ bundleDir: upstreamV12, configPath: cfgPath, homeDir });
    assert.equal(rAhead.summary.state, "upstream-ahead");
    assert.ok(rAhead.actions.some((a) => a.includes("1.2.0") && a.includes("ignore-upstream")));

    // 7. User ignores 1.2.0 -> silent on 1.2.0, re-alerts on 1.3.0
    await ignoreUpstreamCommandAction("1.2.0", { configPath: cfgPath });
    const rIgnored = await reconcilePluginStatus({ bundleDir: upstreamV12, configPath: cfgPath, homeDir });
    assert.equal(rIgnored.summary.state, "upstream-ignored");
    assert.deepEqual(rIgnored.actions, []);

    const upstreamV13 = createFakeBundle(tmp, { origin: "upstream", version: "1.3.0", upstreamBaseVersion: "1.3.0" });
    const rAhead13 = await reconcilePluginStatus({ bundleDir: upstreamV13, configPath: cfgPath, homeDir });
    assert.equal(rAhead13.summary.state, "upstream-ahead");

    // 8. Preferred origin upgrades to internal 1.2.0 (upstreamBase 1.2.0) -> auto-updates AND clears ignoredUpstreamVersion!
    const downstreamV3 = createFakeBundle(tmp, {
      origin: "internal",
      version: "1.2.0",
      upstreamBaseVersion: "1.2.0",
    });
    const rAutoClear = await reconcilePluginStatus({ bundleDir: downstreamV3, configPath: cfgPath, homeDir });
    assert.equal(rAutoClear.summary.state, "auto-updated");
    assert.equal(readUserConfig(cfgPath).config.plugin.ignoredUpstreamVersion, undefined);

    // 9. Non-preferred install requires --force; forcing upstream 1.3.0 keeps preferredOrigin="internal" and clears ignore,
    // and returning to lagging internal (upstreamBase 1.2.0 < 1.3.0) MUST NOT silently downgrade back to 1.2.0!
    await assert.rejects(
      () => installPluginCommandAction({ bundleDir: upstreamV13, configPath: cfgPath, homeDir }),
      (err) => err.code === "GATE_FAILED",
    );
    await ignoreUpstreamCommandAction("1.3.0", { configPath: cfgPath });
    await installPluginCommandAction({ bundleDir: upstreamV13, force: true, configPath: cfgPath, homeDir });
    const afterForce = readUserConfig(cfgPath).config.plugin;
    assert.equal(afterForce.preferredOrigin, "internal");
    assert.equal(afterForce.installed.origin, "upstream");
    assert.equal(afterForce.installed.version, "1.3.0");
    assert.equal(afterForce.ignoredUpstreamVersion, undefined);

    const rNoDowngrade = await reconcilePluginStatus({ bundleDir: downstreamV3, configPath: cfgPath, homeDir });
    assert.equal(rNoDowngrade.summary.state, "up-to-date");
    assert.equal(readUserConfig(cfgPath).config.plugin.installed.origin, "upstream");

    // Once internal catches up to upstreamBaseVersion 1.3.0, it auto-switches back to preferredOrigin!
    const downstreamV4 = createFakeBundle(tmp, {
      origin: "internal",
      version: "1.3.0",
      upstreamBaseVersion: "1.3.0",
    });
    const rCatchUp = await reconcilePluginStatus({ bundleDir: downstreamV4, configPath: cfgPath, homeDir });
    assert.equal(rCatchUp.summary.state, "auto-updated");
    assert.equal(rCatchUp.summary.installed.origin, "internal");

    // 10. Disabling after installing preferredOrigin="internal" still protects preferredOrigin on later non-preferred install
    await disablePluginCommandAction({ configPath: cfgPath });
    await assert.rejects(
      () =>
        installPluginCommandAction({
          bundleDir: upstreamV13,
          hosts: ["antigravity"],
          configPath: cfgPath,
          homeDir,
        }),
      (err) => err.code === "GATE_FAILED",
    );

    // 11. inspectPluginCommandAction works even with bundleDir: null
    const inspected = inspectPluginCommandAction({ bundleDir: null, configPath: cfgPath, homeDir });
    assert.equal(inspected.configExists, true);
    assert.equal(inspected.available, null);
    assert.equal(inspected.hostStatus.find((h) => h.host === "antigravity").installedMeta.version, "1.3.0");

    // 12. Codex-only auto-update emits reload action BEFORE non-fatal warnings and omits Antigravity link
    const codexCfg = join(tmp, "codex-only-config.json");
    const codexHome = join(tmp, "codex-only-home");
    await installPluginCommandAction({
      bundleDir: downstreamV1,
      hosts: ["codex"],
      preferredOrigin: "internal",
      configPath: codexCfg,
      homeDir: codexHome,
      runCodexRegister: () => ({ ok: true }),
    });
    const rCodexAuto = await reconcilePluginStatus({
      bundleDir: downstreamV2,
      configPath: codexCfg,
      homeDir: codexHome,
      runCodexRegister: () => ({ ok: false, warning: "codex register warn" }),
    });
    assert.equal(rCodexAuto.summary.state, "auto-updated");
    assert.equal(rCodexAuto.actions.length, 2);
    assert.match(rCodexAuto.actions[0], /已自动更新至 `internal@1\.1\.0`.*宿主：codex.*重载或重启插件/);
    assert.doesNotMatch(rCodexAuto.actions[0], /customization:\/\/spectrail-trails/);
    assert.equal(rCodexAuto.actions[1], "codex register warn");

    // 13. All plugin config write paths preserve user `updateCheck` preferences.
    const preserveCfg = join(tmp, "preserve-update-check.json");
    const preserveHome = join(tmp, "preserve-update-check-home");
    const expectedUpdateCheck = { enabled: false, ignoredVersion: "1.13.0" };
    writeUserConfig({ schemaVersion: 1, updateCheck: expectedUpdateCheck }, preserveCfg);

    await installPluginCommandAction({
      bundleDir: downstreamV1,
      hosts: ["antigravity"],
      preferredOrigin: "internal",
      configPath: preserveCfg,
      homeDir: preserveHome,
    });
    assert.deepEqual(readUserConfig(preserveCfg).config.updateCheck, expectedUpdateCheck);

    await reconcilePluginStatus({
      bundleDir: downstreamV2,
      configPath: preserveCfg,
      homeDir: preserveHome,
    });
    assert.deepEqual(readUserConfig(preserveCfg).config.updateCheck, expectedUpdateCheck);

    await ignoreUpstreamCommandAction("1.2.0", { configPath: preserveCfg });
    assert.deepEqual(readUserConfig(preserveCfg).config.updateCheck, expectedUpdateCheck);

    await disablePluginCommandAction({ configPath: preserveCfg });
    assert.deepEqual(readUserConfig(preserveCfg).config.updateCheck, expectedUpdateCheck);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
