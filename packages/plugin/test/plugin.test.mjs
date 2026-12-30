import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const tmp = mkdtempSync(join(tmpdir(), "trails-plugin-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const build = fileURLToPath(new URL("../../../scripts/build-plugin.mjs", import.meta.url));
const market = join(tmp, "market");
const codex = join(market, "plugins", "spectrail-trails");
const antigravity = join(tmp, "antigravity");
execFileSync(process.execPath, [build, "--codex", "--out", market]);
execFileSync(process.execPath, [build, "--out", antigravity]);

function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

function fixture(name) {
  const root = join(tmp, name);
  const docs = join(root, ".spectrail/docs");
  write(join(root, ".spectrail/workflow.json"), {});
  write(join(docs, "changes/auth/change.json"), {
    id: "auth", title: name, status: "active", branch: "change/auth", stage: "execute",
  });
  write(join(docs, "topics/ui/topic.json"), { id: "ui", title: "界面", status: "active" });
  write(join(docs, "spikes/zoom/spike.json"), { id: "zoom", title: "探索缩放", status: "active" });
  for (const [day, status] of [[11, "archived"], [12, "archived"], [13, "merged"]]) {
    write(join(docs, `archive/changes/2026-12-${day}-fix/change.json`), {
      id: "fix", title: "修复", status, pr: `https://example.org/pr/${day}`,
    });
  }
  return root;
}

async function connect(t, cwd, plugin = codex, { env, roots, host } = {}) {
  const resolvedHost = host ?? (plugin === antigravity ? "antigravity" : "codex");
  const client = new Client({ name: "test", version: "1" }, roots ? { capabilities: { roots: {} } } : {});
  if (roots) client.setRequestHandler(ListRootsRequestSchema, () => ({ roots }));
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(plugin, "dist/server.mjs"), "--host", resolvedHost],
    cwd,
    env: {
      PLUGIN_DATA: join(tmp, "ag-data"),
      SPECTRAIL_CONFIG: join(tmp, "isolated-user-config.json"),
      ...env,
    },
  }));
  return client;
}

async function search(client, query = "") {
  const result = await client.callTool({ name: "search_trails", arguments: { query } });
  assert.deepEqual(result.content, []);
  return result.structuredContent.items;
}

test("Codex marketplace launches the correct bundle without pinning the thread cwd", () => {
  const json = (file) => JSON.parse(readFileSync(file, "utf8"));
  const { plugins } = json(join(market, ".agents/plugins/marketplace.json"));
  assert.equal(join(market, plugins[0].source.path), codex);
  const manifest = json(join(codex, ".codex-plugin/plugin.json"));
  assert.equal(manifest.interface.displayName, "SpecTrail");
  const { spectrail } = json(join(codex, manifest.mcpServers)).mcpServers;
  assert.equal(spectrail.command, "node");
  assert.deepEqual(spectrail.args, [join(codex, "dist/server.mjs"), "--host", "codex"]);
  assert.equal(spectrail.cwd, undefined);
  assert.equal(spectrail.env, undefined);
  assert.ok(spectrail.env_vars.includes("HTTPS_PROXY"));
  assert.ok(spectrail.env_vars.includes("CODEX_HOME"));
  assert.ok(spectrail.env_vars.includes("XDG_CONFIG_HOME"));
  assert.ok(spectrail.env_vars.includes("SPECTRAIL_CONFIG"));
  assert.ok(spectrail.env_vars.includes("OPENFOLIO_URL"));
  assert.equal(existsSync(join(codex, "hooks.json")), false);
});

test("Codex mentions list every local trail for any input, including reused archive IDs", async (t) => {
  const root = fixture("登录改造");
  write(join(root, ".spectrail/docs/spikes/old/spike.json"), { id: "old", status: "settled" });
  write(join(root, ".agents/skills/spec-trail/cli.mjs"), 'import fs from "node:fs"; fs.writeFileSync("called", "")');
  const client = await connect(t, join(root, ".agents/skills"));
  assert.equal(client.getServerCapabilities().extensions["openai/mentions"].searchTool, "search_trails");
  const links = await search(client);
  assert.deepEqual(links.map((item) => item.description), [
    ".spectrail/docs/changes/auth",
    ".spectrail/docs/archive/changes/2026-12-11-fix",
    ".spectrail/docs/archive/changes/2026-12-12-fix",
    ".spectrail/docs/topics/ui",
    ".spectrail/docs/spikes/zoom",
  ]);
  assert.equal(new Set(links.map((item) => item.uri)).size, links.length);
  assert.ok(links.every((item) => item.type === "resource_link"));
  for (const query of [" ", ".", "z", "随便", " AUTH 登录 ", "待合入", "no-match"]) {
    assert.deepEqual(await search(client, query), links);
  }
  const pending = links.filter((item) => item.description.startsWith(".spectrail/docs/archive/changes/"));
  for (const item of pending) {
    const { contents } = await client.readResource({ uri: item.uri });
    assert.ok(contents[0].text.includes(item.description));
    assert.match(contents[0].text, /待合入/);
  }
  rmSync(join(root, pending[0].description), { recursive: true });
  await assert.rejects(client.readResource({ uri: pending[0].uri }), /失效/);
  assert.deepEqual(await search(client, "."), links.filter((item) => item.uri !== pending[0].uri));
  assert.equal(existsSync(join(root, "called")), false);
});

test("Codex references cannot cross worktrees, Git boundaries or target arbitrary files", async (t) => {
  const a = fixture("worktree-a");
  const b = fixture("worktree-b");
  const nested = join(a, "other");
  write(join(nested, ".git"), "gitdir: elsewhere");
  const [one, two, other] = await Promise.all([connect(t, a), connect(t, b), connect(t, nested)]);
  const [ref] = await search(one, "auth");
  assert.notEqual(ref.uri, (await search(two, "auth"))[0].uri);
  await assert.rejects(two.readResource({ uri: ref.uri }), /失效/);
  await assert.rejects(one.readResource({ uri: ref.uri.replace(/auth$/, "..%2Fsecrets") }));
  assert.deepEqual(await search(other), []);
});

test("Antigravity retains both UI resources, binding, aux_pane and hooks", async (t) => {
  const root = fixture("ag");
  const client = await connect(t, root, antigravity);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(),
    ["bind_workspace", "open_trails_pane", "resolve_trail_share_link", "show_active_trails", "sync_trails"]);
  const pane = tools.find((tool) => tool.name === "open_trails_pane");
  assert.equal(pane._meta["com.google.antigravity/ui"].entrypoints[0].type, "aux_pane");
  assert.equal(client.getServerCapabilities().extensions?.["openai/mentions"], undefined);
  for (const surface of ["inline", "pane"]) {
    const { contents } = await client.readResource({ uri: `ui://spectrail/${surface}.html` });
    assert.ok(contents[0].text.includes(`data-surface="${surface}"`));
  }
  assert.ok(existsSync(join(antigravity, "dist/hook.mjs")));
  const result = await client.callTool({ name: "show_active_trails", arguments: { workspacePath: root } });
  assert.equal(result.structuredContent.items.length, 5);

  // Hook prefetch worker invokes cli status with --skip-plugin-check and does not inject SPECTRAIL_SKIP_PLUGIN_CHECK
  const hookRoot = fixture("ag-hook-prefetch");
  const hookCli = join(hookRoot, ".agents/skills/spec-trail/cli.mjs");
  write(hookCli, `
    import fs from "node:fs";
    fs.writeFileSync("hook-args", JSON.stringify(process.argv.slice(2)));
    fs.writeFileSync("hook-env", String(process.env.SPECTRAIL_SKIP_PLUGIN_CHECK || ""));
    console.log(JSON.stringify({ active: { topics: [], changes: [], spikes: [] }, pendingMerge: [], autoMerged: [] }));
  `);
  const hookEnv = { ...process.env, PLUGIN_DATA: join(tmp, "ag-hook-data"), SPECTRAIL_CONFIG: join(tmp, "isolated-user-config.json") };
  delete hookEnv.SPECTRAIL_SKIP_PLUGIN_CHECK;
  execFileSync(process.execPath, [join(antigravity, "dist/hook.mjs"), "--prefetch", hookRoot], { env: hookEnv });
  assert.deepEqual(JSON.parse(readFileSync(join(hookRoot, "hook-args"), "utf8")), ["status", "--json", "--skip-plugin-check"]);
  assert.equal(readFileSync(join(hookRoot, "hook-env"), "utf8"), "");
});

test("Codex exposes one thread UI, accepts empty arguments and rejects workspace overrides", async (t) => {
  const root = fixture("thread");
  const client = await connect(t, root);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(),
    ["open_trails_pane", "resolve_trail_share_link", "search_trails", "sync_trails"]);
  const pane = tools.find((tool) => tool.name === "open_trails_pane");
  assert.deepEqual(pane._meta["openai/ui"].entrypoints, [{ type: "thread" }]);
  assert.ok(!tools.find((tool) => tool.name === "sync_trails").annotations?.readOnlyHint);
  assert.deepEqual((await client.listResources()).resources.map((r) => r.uri), ["ui://spectrail/pane.html"]);
  const { contents } = await client.readResource({ uri: pane._meta.ui.resourceUri });
  assert.equal(contents[0].mimeType, "text/html;profile=mcp-app");
  assert.match(contents[0].text, /data-surface="pane"/);
  assert.match(contents[0].text, /data-host="codex"/);
  for (const name of ["open_trails_pane", "sync_trails"]) {
    const { structuredContent: result } = await client.callTool({ name, arguments: {} });
    assert.equal(result.workspacePath, root);
    assert.equal(result.items.length, 5);
    assert.equal(new Set(result.items.map((item) => item.key)).size, 5);
    assert.equal(result.syncing, false);
    assert.match(result.syncIssue.title, /未找到 SpecTrail CLI/);
    const rejected = await client.callTool({ name, arguments: { workspacePath: tmp } });
    assert.equal(rejected.isError, true);
  }

  const unrelated = await connect(t, tmp);
  const { structuredContent } = await unrelated.callTool({ name: "open_trails_pane", arguments: {} });
  assert.equal(structuredContent.workspaceState, "not_spectrail");
  assert.deepEqual(structuredContent.items, []);
});

test("pane first paints locally, then reconciles actual CLI JSON and keeps offline data", async (t) => {
  const root = fixture("sync");
  const cli = join(root, ".agents/skills/spec-trail/cli.mjs");
  const status = {
    active: { topics: ["ui"], changes: [{ id: "auth", stage: "execute" }], spikes: [{ id: "zoom" }] },
    pendingMerge: [{ id: "fix", pr: "https://example.org/pr/12", prState: "MISMATCH" }],
    autoMerged: ["done"],
  };
  write(cli, `
    import fs from "node:fs";
    fs.writeFileSync("args", JSON.stringify(process.argv.slice(2)));
    fs.writeFileSync("skip-flag", String(process.env.SPECTRAIL_SKIP_PLUGIN_CHECK || ""));
    console.log(JSON.stringify(${JSON.stringify(status)}));
  `);
  const client = await connect(t, root);
  const first = await client.callTool({ name: "open_trails_pane", arguments: {} });
  assert.equal(first.structuredContent.syncing, true);
  assert.equal(existsSync(join(root, "args")), false);
  const sync = async () => (await client.callTool({ name: "sync_trails", arguments: {} })).structuredContent;
  const result = await sync();
  assert.deepEqual(JSON.parse(readFileSync(join(root, "args"), "utf8")), ["status", "--json", "--skip-plugin-check"]);
  assert.equal(readFileSync(join(root, "skip-flag"), "utf8"), "");
  assert.equal(result.syncIssue, null);
  assert.equal(result.syncing, false);
  assert.deepEqual(result.autoMerged, ["done"]);
  assert.deepEqual(result.items.map((item) => item.id), ["auth", "fix", "ui", "zoom"]);
  assert.match(result.items[1].relDir, /2026-12-12-fix$/);
  assert.match(result.items[1].prState, /不一致/);
  assert.equal(result.items[1].inspectButtonLabel, "检查合入");
  assert.equal(result.items[0].inspectButtonLabel, "确认现状");

  write(cli, 'console.log(JSON.stringify({doc: {state:"unknown",offlineError:"offline"},pendingMerge:[]}))');
  const offline = await sync();
  assert.match(offline.syncIssue.detail, /offline/);
  assert.equal(offline.items.length, 5);

  write(cli, 'console.error("sync failed"); process.exit(1)');
  const failed = await sync();
  assert.match(failed.syncIssue.detail, /sync failed/);
  assert.equal(failed.items.length, 5);
});

function draftHome(name) {
  const HOME = join(tmp, name);
  mkdirSync(HOME);
  const CODEX_HOME = join(tmp, name + "-config");
  const config = join(CODEX_HOME, "config.toml");
  const trust = (...paths) => write(config, paths.map((path) =>
    `[projects.${JSON.stringify(path)}]\ntrust_level = "trusted"\n`).join(""));
  return { env: { HOME, CODEX_HOME }, config, trust };
}

async function panel(client, name = "open_trails_pane") {
  const result = await client.callTool({ name, arguments: {} });
  assert.ok(!result.isError);
  return result.structuredContent;
}

test("new chat never treats home as the project or guesses the only trusted match", async (t) => {
  const { env, config, trust } = draftHome("draft");
  const a = fixture("trusted-one");
  const b = fixture("untrusted");
  const alias = join(tmp, "project-alias");
  symlinkSync(b, alias, "dir");
  const client = await connect(t, env.HOME, codex, { env });
  const empty = await panel(client);
  assert.equal(empty.workspaceState, "unbound");
  assert.equal(empty.workspaceName, null);
  assert.deepEqual(empty.items, []);
  assert.ok(!("knownWorkspaces" in empty));

  write(config, 'bad = "secret');
  assert.deepEqual(await panel(client), empty);
  trust(a, alias, join(a, ".spectrail"), join(tmp, "missing"), "relative");
  write(config, readFileSync(config, "utf8") + `[projects.${JSON.stringify(b)}]\ntrust_level = "untrusted"\n`);
  const preview = await panel(client);
  assert.equal(preview.workspaceState, "preview");
  assert.equal(preview.workspacePath, null);
  assert.equal(preview.items.length, 5);
  assert.ok(preview.items.every((item) => item.projectLabel === "trusted-one"));
  assert.ok(!JSON.stringify(preview).includes(b));
  const shared = await search(client, "x");
  assert.equal(shared.length, 5);
  assert.ok(shared.every((item) => item.name.startsWith("trusted-one · ")));
  const previewId = new URL(shared[0].uri).pathname.split("/")[1];
  for (const args of [{ previewId }, { workspacePath: b }]) {
    assert.ok((await client.callTool({ name: "sync_trails", arguments: args })).isError);
  }

  const fixed = await connect(t, b, codex, { env });
  assert.ok((await fixed.callTool({
    name: "sync_trails", arguments: { previewId },
  })).isError);
  assert.equal((await panel(fixed)).workspacePath, b);
  await assert.rejects(fixed.readResource({ uri: shared[0].uri }), /失效/);
  const same = await connect(t, a, codex, { env });
  assert.equal((await search(same))[0].uri, shared[0].uri);
  assert.ok((await same.readResource({ uri: shared[0].uri })).contents[0].text.includes(a));
});

test("draft pane opens with all projects grouped, revalidates trust and never runs a project CLI", async (t) => {
  const { env, trust } = draftHome("shared-home");
  const a = fixture("preview-a");
  const b = fixture("preview-b");
  for (const root of [a, b]) {
    write(join(root, ".agents/skills/spec-trail/cli.mjs"), 'import fs from "node:fs"; fs.writeFileSync("called", "")');
  }
  trust(b, a);
  const client = await connect(t, env.HOME, codex, { env });
  const first = await panel(client);
  assert.equal(first.workspaceState, "preview");
  assert.equal(first.workspacePath, null);
  assert.equal(first.workspaceName, null);
  assert.ok(!("previewId" in first) && !("knownWorkspaces" in first));
  assert.equal(first.syncing, false);
  assert.equal(new Set(first.items.map((item) => item.key)).size, 10);
  assert.deepEqual(first.items.map((item) => item.projectLabel), [
    ...Array(5).fill("preview-a"), ...Array(5).fill("preview-b"),
  ]);
  for (const item of first.items) {
    const root = item.projectLabel === "preview-a" ? a : b;
    assert.ok(item.inspectPrompt.includes(root));
    assert.ok(item.attachContextText.includes(root));
    assert.ok(item.pillLabel.startsWith(item.projectLabel + " · "));
  }
  const all = await search(client, "x");
  assert.equal(all.length, 10);
  assert.ok(all[0].name.startsWith("preview-a · Change"));
  assert.ok(all[1].name.startsWith("preview-b · Change"));
  assert.deepEqual(all.slice(0, 2).map((item) => item.uri), [first.items[0].key, first.items[5].key]);
  assert.deepEqual(await search(client, "z"), all);
  assert.deepEqual(await search(client), all);
  for (const [index, root] of [a, b].entries()) {
    const { contents } = await client.readResource({ uri: all[index].uri });
    assert.ok(contents[0].text.includes(root));
  }
  assert.equal((await search(client, "-b")).length, 5);
  assert.deepEqual(await panel(client, "sync_trails"), first);
  trust(b);
  const revoked = await panel(client, "sync_trails");
  assert.deepEqual(revoked.items, first.items.slice(5));
  assert.ok(!JSON.stringify(revoked).includes(a));
  assert.deepEqual(await search(client), all.filter((item) => item.name.startsWith("preview-b · ")));
  await assert.rejects(client.readResource({ uri: first.items[0].key }), /失效/);
  trust();
  assert.equal((await panel(client, "sync_trails")).workspaceState, "unbound");
  assert.ok(!existsSync(join(a, "called")) && !existsSync(join(b, "called")));
});

test("draft auto-preview needs one exact trusted local MCP root", async (t) => {
  const { env, trust } = draftHome("roots-home");
  const a = fixture("root-a");
  const b = fixture("root-b");
  trust(a);
  const roots = [{ uri: pathToFileURL(a).href }];
  const client = await connect(t, env.HOME, codex, { env, roots });
  const selected = await panel(client);
  assert.equal(selected.workspacePath, a);
  assert.equal(selected.workspaceState, "preview");
  assert.equal(selected.items.length, 5);
  assert.equal(selected.items[0].projectLabel, undefined);
  roots.push({ uri: pathToFileURL(b).href });
  assert.equal((await panel(client)).workspaceState, "unbound");
  roots.shift();
  assert.equal((await panel(client)).workspaceState, "unbound");
  roots[0].uri = "https://example.org/project";
  assert.equal((await panel(client)).workspaceState, "unbound");
});

test("shared mentions match project names only and fall back to every available task", async (t) => {
  const { env, trust } = draftHome("query-home");
  const a = fixture("Open-Folio");
  const b = fixture("folio-文档");
  const c = fixture("other");
  const empty = join(tmp, "no-tasks");
  write(join(empty, ".spectrail/workflow.json"), {});
  write(join(c, ".spectrail/docs/changes/auth/change.json"), {
    id: "auth", title: "Open-Folio 任务", status: "active",
  });
  trust(c, b, empty, a);
  const client = await connect(t, env.HOME, codex, { env });
  const all = await search(client);
  assert.equal(all.length, 15);
  for (const query of ["   ", "unrelated", "no-tasks", "auth"]) {
    assert.deepEqual(await search(client, query), all);
  }
  const open = await search(client, "  OPEN-f  ");
  assert.deepEqual(open, all.filter((item) => item.name.startsWith("Open-Folio · ")));
  assert.deepEqual(await search(client, "文档"), all.filter((item) => item.name.startsWith("folio-文档 · ")));
  assert.deepEqual(await search(client, "FoLIo"), all.filter((item) => !item.name.startsWith("other · ")));
  assert.ok((await client.readResource({ uri: open[0].uri })).contents[0].text.includes(a));
  trust(empty);
  const preview = await panel(client);
  assert.equal(preview.workspaceState, "preview");
  assert.deepEqual(preview.items, []);
});

test("shared mentions disambiguate same-name checkouts and preserve exact links", async (t) => {
  const { env, trust } = draftHome("same-name-home");
  const a = fixture("checkout-a/repo");
  const b = fixture("checkout-b/repo");
  trust(a, b);
  const client = await connect(t, env.HOME, codex, { env });
  const links = await search(client, "y");
  assert.deepEqual(await search(client, "REPO"), links);
  assert.equal(new Set(links.map((item) => item.uri)).size, 10);
  assert.ok(links[0].name.startsWith(a + " · "));
  assert.ok(links[1].name.startsWith(b + " · "));
  const { items } = await panel(client);
  assert.equal(items[0].projectLabel, a);
  assert.equal(items[5].projectLabel, b);
  assert.ok(items[5].pillLabel.startsWith(b + " · "));
  rmSync(join(a, links[0].description), { recursive: true });
  await assert.rejects(client.readResource({ uri: links[0].uri }), /失效/);
  assert.ok((await client.readResource({ uri: links[1].uri })).contents[0].text.includes(b));
  assert.equal((await search(client)).length, 9);
});

test("shared surfaces distinguish no host root from a revoked or ambiguous root", async (t) => {
  const { env, trust } = draftHome("mention-roots");
  const a = fixture("mention-a");
  const b = fixture("mention-b");
  trust(a, b);
  const roots = [];
  const client = await connect(t, env.HOME, codex, { env, roots });
  async function assertNoProjects() {
    assert.deepEqual(await search(client, "mention-b"), []);
    const result = await panel(client, "sync_trails");
    assert.equal(result.workspaceState, "unbound");
    assert.deepEqual(result.items, []);
    assert.doesNotMatch(JSON.stringify(result), /mention-[ab]/);
  }
  const links = await search(client);
  assert.equal(links.length, 10);
  assert.equal((await panel(client)).items.length, 10);
  roots.push({ uri: pathToFileURL(a).href });
  const scoped = await search(client, "mention-b");
  assert.equal(scoped.length, 5);
  assert.ok(scoped.every((item) => item.name.startsWith("mention-a · ")));
  assert.equal((await panel(client)).workspacePath, a);
  await assert.rejects(client.readResource({ uri: links[1].uri }), /失效/);
  trust(b);
  await assertNoProjects();
  await assert.rejects(client.readResource({ uri: links[0].uri }), /失效/);
  await assert.rejects(client.readResource({ uri: links[1].uri }), /失效/);
  roots.push({ uri: pathToFileURL(b).href });
  await assertNoProjects();
  roots.splice(0, 2, { uri: "https://example.org" });
  await assertNoProjects();
  client.setRequestHandler(ListRootsRequestSchema, () => { throw new Error("roots unavailable"); });
  await assertNoProjects();
});

test("plugin respects user config cliPriority over default upstream CLI path", async (t) => {
  const root = fixture("multi-cli");
  const customRel = ".agents/skills/spec-trail-internal/cli.mjs";
  const defaultRel = ".agents/skills/spec-trail/cli.mjs";
  const userCfgPath = join(tmp, "priority-config.json");
  write(userCfgPath, {
    schemaVersion: 1,
    plugin: {
      enabled: true,
      hosts: ["codex"],
      preferredOrigin: "internal",
      cliPriority: [customRel, defaultRel],
    },
  });
  write(join(root, customRel), `
    import fs from "node:fs";
    fs.writeFileSync("used-cli", "internal");
    console.log(JSON.stringify({ active: { topics: ["ui"], changes: [{ id: "auth" }], spikes: [{ id: "zoom" }] }, pendingMerge: [], autoMerged: [] }));
  `);
  write(join(root, defaultRel), `
    import fs from "node:fs";
    fs.writeFileSync("used-cli", "upstream");
    console.log(JSON.stringify({ active: { topics: ["ui"], changes: [{ id: "auth" }], spikes: [{ id: "zoom" }] }, pendingMerge: [], autoMerged: [] }));
  `);

  const client = await connect(t, root, codex, { env: { SPECTRAIL_CONFIG: userCfgPath } });
  const res = (await client.callTool({ name: "sync_trails", arguments: {} })).structuredContent;
  assert.equal(res.syncIssue, null);
  assert.equal(readFileSync(join(root, "used-cli"), "utf8"), "internal");
});

test("plugin formats active Change substage='agent' as Agent 主理中 across card, pill, and attach context", async (t) => {
  const root = fixture("agent-substage");
  write(join(root, ".spectrail/docs/changes/auth/change.json"), {
    schemaVersion: 2,
    id: "auth",
    title: "Auth",
    branch: "change/auth",
    stage: "discuss",
    substage: "agent",
    status: "active",
  });
  const client = await connect(t, root, codex);
  const res = (await client.callTool({ name: "sync_trails", arguments: {} })).structuredContent;
  const authItem = res.items.find((i) => i.kind === "change" && i.id === "auth");
  assert.ok(authItem);
  assert.equal(authItem.substage, "agent");
  assert.equal(authItem.stageLabel, "讨论中 · Agent 主理中");
  assert.ok(authItem.pillLabel.includes("讨论中 · Agent 主理中"), authItem.pillLabel);
  assert.ok(authItem.attachContextText.includes("讨论中 · Agent 主理中"), authItem.attachContextText);
  assert.ok(authItem.inspectPrompt.includes("讨论中 · Agent 主理中"), authItem.inspectPrompt);
});

test("Antigravity resolve_trail_share_link handles unique archive keys, offline CLI invocation, safety checks, and read-only session lookup", async (t) => {
  const repoA = fixture("ag-share-a");
  const repoB = fixture("ag-share-b");
  const pluginData = join(tmp, "ag-share-data");
  const cliA = join(repoA, ".agents/skills/spec-trail/cli.mjs");
  const cliB = join(repoB, ".agents/skills/spec-trail/cli.mjs");
  write(cliA, `
    import fs from "node:fs";
    fs.writeFileSync("share-args", JSON.stringify(process.argv.slice(2)));
    const id = process.argv[process.argv.indexOf("--id") + 1];
    const kind = process.argv[process.argv.indexOf("--kind") + 1];
    console.log(JSON.stringify({
      webUrl: "http://127.0.0.1:11117/share?kind=" + kind + "&trail=" + id,
      agentUrl: "http://127.0.0.1:11117/share/agent?kind=" + kind + "&trail=" + id,
    }));
  `);
  write(cliB, `
    import fs from "node:fs";
    const args = process.argv.slice(2);
    if (args[0] === "link") {
      console.log(JSON.stringify({ error: { code: "INVALID_ARGS", message: "未知命令：link（运行 \`cli --help\` 查看可用命令）" } }));
      process.exit(1);
    }
    fs.writeFileSync("legacy-share-args", JSON.stringify(args));
    console.log(JSON.stringify({ webUrl: "https://openfolio.example.com/share?repo=b" }));
  `);

  const client = await connect(t, repoA, antigravity, { env: { PLUGIN_DATA: pluginData } });

  // Unique keys for reused archive IDs
  const listed = (await client.callTool({ name: "show_active_trails", arguments: { workspacePath: repoA } }))
    .structuredContent;
  assert.equal(new Set(listed.items.map((item) => item.key)).size, listed.items.length);
  const archives = listed.items.filter((item) => item.group === "pending_merge");
  assert.deepEqual(archives.map((item) => item.trailRef), ["2026-12-11-fix", "2026-12-12-fix"]);

  // Bind session to repoA, then resolve a share link for repoB without overwriting session binding
  await client.callTool({
    name: "bind_workspace",
    arguments: { workspacePath: repoA },
    _meta: { conversationId: "conv-share-test" },
  });
  const sessionsBefore = JSON.parse(readFileSync(join(pluginData, "sessions.json"), "utf8"));
  assert.equal(sessionsBefore["conv-share-test"].workspacePath, repoA);

  const resolvedArchive = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "change", trailRef: "2026-12-11-fix", workspacePath: repoA },
    _meta: { conversationId: "conv-share-test" },
  });
  assert.ok(!resolvedArchive.isError);
  assert.deepEqual(resolvedArchive.structuredContent, {
    webUrl: "http://127.0.0.1:11117/share?kind=change&trail=2026-12-11-fix",
  });
  assert.deepEqual(JSON.parse(readFileSync(join(repoA, "share-args"), "utf8")), [
    "link",
    "--id",
    "2026-12-11-fix",
    "--kind",
    "change",
    "--json",
  ]);

  const resolvedB = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "change", trailRef: "auth", workspacePath: repoB },
    _meta: { conversationId: "conv-share-test" },
  });
  assert.ok(!resolvedB.isError);
  assert.equal(resolvedB.structuredContent.webUrl, "https://openfolio.example.com/share?repo=b");
  assert.deepEqual(JSON.parse(readFileSync(join(repoB, "legacy-share-args"), "utf8")), [
    "share",
    "link",
    "--id",
    "auth",
    "--kind",
    "change",
    "--json",
  ]);
  const sessionsAfter = JSON.parse(readFileSync(join(pluginData, "sessions.json"), "utf8"));
  assert.equal(sessionsAfter["conv-share-test"].workspacePath, repoA);

  // Deleted or malformed explicit workspacePath must fail closed rather than falling back to repoA
  const deletedPathRes = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "change", trailRef: "auth", workspacePath: join(tmp, "deleted-worktree") },
    _meta: { conversationId: "conv-share-test" },
  });
  assert.equal(deletedPathRes.isError, true);

  // Reject invalid trailRef/kind before executing CLI
  rmSync(join(repoA, "share-args"), { force: true });
  const badRef = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "change", trailRef: "--help", workspacePath: repoA },
  });
  assert.equal(badRef.isError, true);
  assert.equal(existsSync(join(repoA, "share-args")), false);

  const badKind = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "other", trailRef: "auth", workspacePath: repoA },
  });
  assert.equal(badKind.isError, true);

  // Reject dangerous or credentialed URLs returned by CLI
  for (const dangerousUrl of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user:secret@example.com/share",
  ]) {
    write(cliA, `console.log(JSON.stringify({ webUrl: ${JSON.stringify(dangerousUrl)} }));`);
    const rejected = await client.callTool({
      name: "resolve_trail_share_link",
      arguments: { kind: "change", trailRef: "auth", workspacePath: repoA },
    });
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /拒绝打开/);
  }

  // Surface structured CLI errors cleanly
  write(cliA, `console.error(JSON.stringify({ error: { code: "CONFIG_ERROR", message: "缺少 origin 远端" } })); process.exit(1);`);
  const failed = await client.callTool({
    name: "resolve_trail_share_link",
    arguments: { kind: "change", trailRef: "auth", workspacePath: repoA },
  });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /缺少 origin 远端/);
});

test("Codex resolve_trail_share_link resolves trusted project items (including merged archive and multi-project preview) and enforces boundaries", async (t) => {
  const a = fixture("codex-share-a");
  const b = fixture("codex-share-b");
  const untrusted = fixture("codex-share-untrusted");
  for (const [root, tag] of [[a, "a"], [b, "b"], [untrusted, "u"]]) {
    write(join(root, ".agents/skills/spec-trail/cli.mjs"), `
      const id = process.argv[process.argv.indexOf("--id") + 1];
      const kind = process.argv[process.argv.indexOf("--kind") + 1];
      console.log(JSON.stringify({ webUrl: "https://openfolio.example.com/${tag}/" + kind + "/" + id }));
    `);
  }

  // Single-project thread
  const single = await connect(t, a, codex);
  const singlePane = (await single.callTool({ name: "open_trails_pane", arguments: {} })).structuredContent;
  const archiveItem = singlePane.items.find((item) => item.trailRef === "2026-12-11-fix");
  assert.ok(archiveItem);
  const singleRes = await single.callTool({
    name: "resolve_trail_share_link",
    arguments: { key: archiveItem.key },
  });
  assert.ok(!singleRes.isError);
  assert.equal(singleRes.structuredContent.webUrl, "https://openfolio.example.com/a/change/2026-12-11-fix");

  // Allows locally merged archive item (MERGED_LOCAL scenario) while rejecting missing, cancelled, and traversal entries in same project
  write(join(a, ".spectrail/docs/archive/changes/2026-12-14-cancelled/change.json"), {
    id: "cancelled",
    title: "取消",
    status: "cancelled",
  });
  const mergedKey = archiveItem.key.replace("2026-12-11-fix", "2026-12-13-fix");
  const mergedRes = await single.callTool({
    name: "resolve_trail_share_link",
    arguments: { key: mergedKey },
  });
  assert.ok(!mergedRes.isError);
  assert.equal(mergedRes.structuredContent.webUrl, "https://openfolio.example.com/a/change/2026-12-13-fix");

  for (const sameProjectInvalid of [
    archiveItem.key.replace("2026-12-11-fix", "2026-12-99-missing"),
    archiveItem.key.replace("2026-12-11-fix", "2026-12-14-cancelled"),
    archiveItem.key.replace("2026-12-11-fix", "..%2F..%2Fsecrets"),
  ]) {
    const invalidRes = await single.callTool({
      name: "resolve_trail_share_link",
      arguments: { key: sameProjectInvalid },
    });
    assert.equal(invalidRes.isError, true, `expected rejection for ${sameProjectInvalid}`);
  }

  // Rejects workspacePath override and malformed/foreign keys
  const overrideRejected = await single.callTool({
    name: "resolve_trail_share_link",
    arguments: { key: archiveItem.key, workspacePath: b },
  });
  assert.equal(overrideRejected.isError, true);

  for (const badKey of ["not-a-uri", "https://example.com/x", "spectrail://trails/unknown/active/change/auth"]) {
    const badRes = await single.callTool({
      name: "resolve_trail_share_link",
      arguments: { key: badKey },
    });
    assert.equal(badRes.isError, true);
  }

  // Multi-project shared preview resolves each project's Trail against its own CLI
  const home = draftHome("codex-share-home");
  home.trust(a, b);
  const shared = await connect(t, home.env.HOME, codex, { env: home.env });
  const sharedPane = await panel(shared);
  const itemA = sharedPane.items.find((item) => item.projectLabel === "codex-share-a" && item.id === "auth");
  const itemB = sharedPane.items.find((item) => item.projectLabel === "codex-share-b" && item.id === "zoom");
  assert.ok(itemA && itemB);
  const resA = await shared.callTool({ name: "resolve_trail_share_link", arguments: { key: itemA.key } });
  const resB = await shared.callTool({ name: "resolve_trail_share_link", arguments: { key: itemB.key } });
  assert.equal(resA.structuredContent.webUrl, "https://openfolio.example.com/a/change/auth");
  assert.equal(resB.structuredContent.webUrl, "https://openfolio.example.com/b/spike/zoom");

  // Revoking trust blocks resolution immediately
  home.trust(a);
  const revoked = await shared.callTool({ name: "resolve_trail_share_link", arguments: { key: itemB.key } });
  assert.equal(revoked.isError, true);
});
