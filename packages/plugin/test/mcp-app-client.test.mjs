import assert from "node:assert/strict";
import test from "node:test";
import { McpAppClient } from "../src/mcp-app-client.ts";
import { validateToolArgs } from "../src/mcp-stdio.ts";

function createMsgEvent(source, data) {
  return Object.assign(new Event("message"), { source, data });
}

test("McpAppClient completes ui/initialize handshake, handles host RPCs, and dispatches notifications", async () => {
  const bus = new EventTarget();
  const sent = [];
  const hostWin = {
    postMessage(msg) {
      sent.push(msg);
      if (msg.method === "ui/initialize") {
        queueMicrotask(() => {
          bus.dispatchEvent(
            createMsgEvent(hostWin, {
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                hostCapabilities: { serverTools: {}, updateModelContext: {}, message: {} },
                hostContext: { theme: "dark" },
              },
            }),
          );
        });
      } else if (msg.method === "tools/call") {
        queueMicrotask(() => {
          bus.dispatchEvent(
            createMsgEvent(hostWin, {
              jsonrpc: "2.0",
              id: msg.id,
              result: { content: [], structuredContent: { ok: true } },
            }),
          );
        });
      } else if (msg.method === "ui/update-model-context" || msg.method === "ui/message") {
        queueMicrotask(() => {
          bus.dispatchEvent(
            createMsgEvent(hostWin, {
              jsonrpc: "2.0",
              id: msg.id,
              result: {},
            }),
          );
        });
      }
    },
  };

  const client = new McpAppClient(
    { name: "SpecTrail", version: "1.1.0" },
    { availableDisplayModes: ["fullscreen"] },
    { targetWindow: hostWin, listenTarget: bus, autoResize: false, requestTimeoutMs: 2_000 },
  );

  const received = [];
  client.ontoolinput = (p) => received.push(["input", p]);
  client.ontoolresult = (p) => received.push(["result", p]);
  client.onhostcontextchanged = (p) => received.push(["ctx", p]);

  await client.connect();
  assert.equal(client.getHostContext().theme, "dark");
  assert.ok(client.getHostCapabilities().serverTools);
  assert.equal(sent[0].method, "ui/initialize");
  assert.equal(sent[1].method, "ui/notifications/initialized");

  // Outgoing calls
  const toolRes = await client.callServerTool({ name: "sync_trails", arguments: {} });
  assert.deepEqual(toolRes.structuredContent, { ok: true });
  await client.updateModelContext({ content: [{ type: "text", text: "ctx" }] });
  const msgRes = await client.sendMessage({ role: "user", content: [{ type: "text", text: "hi" }] });
  assert.deepEqual(msgRes, {});

  // Host-initiated ping & notifications
  bus.dispatchEvent(
    createMsgEvent(hostWin, {
      jsonrpc: "2.0",
      id: 99,
      method: "ping",
      params: {},
    }),
  );
  assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 99, result: {} });

  bus.dispatchEvent(
    createMsgEvent(hostWin, {
      jsonrpc: "2.0",
      method: "ui/notifications/tool-input",
      params: { arguments: { workspacePath: "/repo" } },
    }),
  );
  bus.dispatchEvent(
    createMsgEvent(hostWin, {
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "light" },
    }),
  );
  assert.equal(received.length, 2);
  assert.equal(received[0][0], "input");
  assert.equal(client.getHostContext().theme, "light");

  // Null or foreign event.source must be ignored
  bus.dispatchEvent(
    createMsgEvent(null, {
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "spoofed" },
    }),
  );
  assert.equal(client.getHostContext().theme, "light");

  // Host-initiated teardown responds {} and closes client
  bus.dispatchEvent(
    createMsgEvent(hostWin, {
      jsonrpc: "2.0",
      id: 100,
      method: "ui/resource-teardown",
      params: {},
    }),
  );
  assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 100, result: {} });
});

test("validateToolArgs rejects Object.prototype keys under additionalProperties: false", () => {
  const strictEmpty = { type: "object", properties: {}, additionalProperties: false };
  assert.equal(validateToolArgs({}, strictEmpty), null);
  assert.match(validateToolArgs({ toString: "x" }, strictEmpty), /未声明的参数/);
  assert.match(validateToolArgs({ constructor: "x" }, strictEmpty), /未声明的参数/);
});
