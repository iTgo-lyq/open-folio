import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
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

async function connect(t, cwd, plugin = codex) {
  const client = new Client({ name: "test", version: "1" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(plugin, "dist/server.mjs")], cwd,
    env: { PLUGIN_DATA: join(tmp, "ag-data") },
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
  assert.deepEqual(spectrail.args, [join(codex, "dist/server.mjs")]);
  assert.equal(spectrail.cwd, undefined);
  assert.equal(spectrail.env, undefined);
  assert.ok(spectrail.env_vars.includes("HTTPS_PROXY"));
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
    ["bind_workspace", "open_trails_pane", "show_active_trails", "sync_trails"]);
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
});

test("Codex exposes one thread UI, accepts empty arguments and rejects workspace overrides", async (t) => {
  const root = fixture("thread");
  const client = await connect(t, root);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["open_trails_pane", "search_trails", "sync_trails"]);
  const pane = tools.find((tool) => tool.name === "open_trails_pane");
  assert.deepEqual(pane._meta["openai/ui"].entrypoints, [{ type: "thread" }]);
  assert.ok(!tools.find((tool) => tool.name === "sync_trails").annotations?.readOnlyHint);
  assert.deepEqual((await client.listResources()).resources.map((r) => r.uri), ["ui://spectrail/pane.html"]);
  const { contents } = await client.readResource({ uri: pane._meta.ui.resourceUri });
  assert.equal(contents[0].mimeType, "text/html;profile=mcp-app");
  assert.match(contents[0].text, /data-surface="pane"/);
  assert.doesNotMatch(contents[0].text, /com\.google\.antigravity/);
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
    console.log(JSON.stringify(${JSON.stringify(status)}));
  `);
  const client = await connect(t, root);
  const first = await client.callTool({ name: "open_trails_pane", arguments: {} });
  assert.equal(first.structuredContent.syncing, true);
  assert.equal(existsSync(join(root, "args")), false);
  const sync = async () => (await client.callTool({ name: "sync_trails", arguments: {} })).structuredContent;
  const result = await sync();
  assert.deepEqual(JSON.parse(readFileSync(join(root, "args"), "utf8")), ["status", "--json"]);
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
