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
  assert.deepEqual(spectrail, { command: "node", args: [join(codex, "dist/server.mjs")] });
  assert.equal(existsSync(join(codex, "hooks.json")), false);
});

test("Codex mentions are local, searchable and resolvable, including reused archive IDs", async (t) => {
  const root = fixture("登录改造");
  write(join(root, ".agents/skills/spec-trail/cli.mjs"), 'import fs from "node:fs"; fs.writeFileSync("called", "")');
  const client = await connect(t, join(root, ".agents/skills"));
  assert.equal(client.getServerCapabilities().extensions["openai/mentions"].searchTool, "search_trails");
  const links = await search(client);
  assert.equal(links.length, 5);
  assert.equal(new Set(links.map((item) => item.uri)).size, 5);
  assert.ok(links.every((item) => item.type === "resource_link"));
  assert.deepEqual(await search(client, " AUTH 登录 "), [links[0]]);
  assert.equal((await search(client, "topic 界面")).length, 1);
  assert.equal((await search(client, "SPIKE")).length, 1);
  assert.deepEqual(await search(client, "none"), []);
  const pending = await search(client, "待合入");
  assert.equal(pending.length, 2);
  for (const item of pending) {
    const { contents } = await client.readResource({ uri: item.uri });
    assert.ok(contents[0].text.includes(item.description));
    assert.match(contents[0].text, /检查|待合入/);
  }
  rmSync(join(root, pending[0].description), { recursive: true });
  await assert.rejects(client.readResource({ uri: pending[0].uri }), /失效/);
  assert.equal((await search(client, "待合入")).length, 1);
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
  const result = await client.callTool({name: "show_active_trails", arguments: {workspacePath: root}});
  assert.equal(result.structuredContent.items.length, 5);
});
