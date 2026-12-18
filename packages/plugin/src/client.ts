import {
  McpAppClient,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "./mcp-app-client.ts";

declare const __PLUGIN_VERSION__: string | undefined;
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "0.0.0";
const IS_CODEX = document.documentElement.dataset.host === "codex";
const VISIBLE_REFRESH_COOLDOWN_MS = 3_000;

type SurfaceMode = "inline" | "pane";
type TrailKind = "change" | "topic" | "spike";
type TrailGroup = "active" | "pending_merge";

interface SyncIssue {
  severity: "error" | "warning";
  title: string;
  detail: string;
  nextCommand?: string;
}

interface TrailItem {
  key: string;
  projectLabel?: string;
  kind: TrailKind;
  group: TrailGroup;
  id: string;
  title: string;
  status: string;
  stage?: string;
  substage?: "agent";
  stageLabel: string;
  branch?: string;
  pr?: string;
  prState?: string;
  topic?: string;
  parent?: string;
  milestone?: string;
  relDir: string;
  pillLabel: string;
  attachContextText: string;
  inspectPrompt: string;
  inspectButtonLabel: string;
}

type WorkspaceState = "ready" | "preview" | "unbound" | "not_spectrail";

interface KnownWorkspaceOption {
  path: string;
  name: string;
}

interface InlinePayload {
  surface?: SurfaceMode;
  workspacePath: string | null;
  workspaceName: string | null;
  workspaceState?: WorkspaceState;
  nonSpecTrailWorkspace?: string | null;
  knownWorkspaces?: KnownWorkspaceOption[];
  items: TrailItem[];
  syncIssue: SyncIssue | null;
  autoMerged: string[];
  syncing?: boolean;
}

interface AppState {
  surface: SurfaceMode;
  loading: boolean;
  syncingRemote: boolean;
  bindingPath: string | null;
  manualPathInput: string;
  payload: InlinePayload | null;
  attachedKey: string | null;
  attachingKey: string | null;
  sendingKey: string | null;
  sentKey: string | null;
  inlineError: string | null;
  caps: {
    updateModelContext: boolean;
    message: boolean;
    serverTools: boolean;
  };
}

function detectInitialSurface(): SurfaceMode {
  return document.documentElement.dataset.surface === "pane" ? "pane" : "inline";
}

const state: AppState = {
  surface: detectInitialSurface(),
  loading: true,
  syncingRemote: false,
  bindingPath: null,
  manualPathInput: "",
  payload: null,
  attachedKey: null,
  attachingKey: null,
  sendingKey: null,
  sentKey: null,
  inlineError: null,
  caps: {
    updateModelContext: false,
    message: false,
    serverTools: false,
  },
};

let sentResetTimer: ReturnType<typeof setTimeout> | null = null;
let explicitWorkspacePath: string | null = null;
let initialResultReceived = false;
let initialSyncStarted = false;
let syncInFlight: Promise<void> | null = null;
let lastSyncFinishedAtMs = 0;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const app = new McpAppClient(
  { name: "SpecTrail", version: PLUGIN_VERSION },
  IS_CODEX ? { availableDisplayModes: ["fullscreen"] } : {},
  { autoResize: state.surface === "inline" },
);

// The host can restore an existing attachment before the first tool result,
// or clear it from the composer without any click in the pane.
let restoredText: string | undefined;
function restoreModelContext(ctx: Record<string, unknown> | undefined): void {
  if (!IS_CODEX || !ctx || !("openai/modelContext" in ctx)) return;
  const context = ctx["openai/modelContext"] as { content?: Array<{ type: string; text?: string }> } | null;
  const text = context?.content?.find((block) => block.type === "text")?.text;
  if (!state.payload) {
    restoredText = text;
    return;
  }
  state.attachedKey = state.payload.items.find((item) => item.attachContextText === text)?.key ?? null;
}

app.ontoolinput = ({ arguments: args }) => {
  const argPath =
    args && typeof args === "object" && typeof args.workspacePath === "string" && args.workspacePath.trim()
      ? args.workspacePath.trim()
      : null;
  explicitWorkspacePath = argPath;
  state.loading = true;
  state.inlineError = null;
  render();
};

function syncTrails(options: {
  reason: "initial" | "manual" | "visible";
  force: boolean;
}): Promise<void> {
  if (!state.caps.serverTools) return Promise.resolve();
  if (IS_CODEX && (state.attachingKey || state.sendingKey)) return Promise.resolve();
  if (syncInFlight || state.bindingPath) return syncInFlight ?? Promise.resolve();

  if (options.reason === "initial") {
    if (initialSyncStarted) return Promise.resolve();
    initialSyncStarted = true;
  }

  if (!options.force) {
    if (!initialResultReceived) return Promise.resolve();
    if (Date.now() - lastSyncFinishedAtMs < VISIBLE_REFRESH_COOLDOWN_MS) {
      return Promise.resolve();
    }
  }

  const toolArgs: Record<string, unknown> = {};
  const preview = IS_CODEX && state.payload?.workspaceState === "preview";
  if (!IS_CODEX) {
    const targetWorkspace = state.surface === "inline"
      ? explicitWorkspacePath ?? state.payload?.workspacePath
      : explicitWorkspacePath;
    toolArgs.forceFresh = options.reason !== "initial";
    if (targetWorkspace) toolArgs.workspacePath = targetWorkspace;
  }

  state.syncingRemote = true;
  state.inlineError = null;
  render();

  syncInFlight = (async () => {
    try {
      const res = await app.callServerTool({
        name: "sync_trails",
        arguments: toolArgs,
      });
      if (res.isError || !res.structuredContent) {
        const detail = res.content.find((block) => block.type === "text");
        throw new Error(detail?.text || "同步工具未返回任务数据。");
      }
      const next = res.structuredContent as unknown as InlinePayload;
      if (state.attachedKey && !next.items.some((item) => item.key === state.attachedKey)) {
        if (preview && state.caps.updateModelContext) {
          try {
            await app.updateModelContext({ content: [] });
          } catch {
            state.inlineError = "请在输入框中手动移除之前附加的任务。";
          }
        }
        state.attachedKey = null;
      }
      state.payload = { ...next, surface: state.surface };
      lastSyncFinishedAtMs = Date.now();
    } catch (err) {
      const action = preview || state.payload?.workspaceState === "unbound" ? "加载项目" : "远端同步";
      state.inlineError = `${action}失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      state.syncingRemote = false;
      syncInFlight = null;
      render();
    }
  })();

  return syncInFlight;
}

app.ontoolresult = (result) => {
  state.loading = false;
  initialResultReceived = true;
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    const incoming = result.structuredContent as unknown as InlinePayload;
    if (incoming.surface === "pane" || incoming.surface === "inline") {
      state.surface = incoming.surface;
      document.documentElement.dataset.surface = incoming.surface;
    }
    state.payload = incoming;
    if (IS_CODEX && restoredText) {
      state.attachedKey = incoming.items.find((item) => item.attachContextText === restoredText)?.key ?? null;
      restoredText = undefined;
    }
    if (state.attachedKey && !incoming.items.some((item) => item.key === state.attachedKey)) {
      state.attachedKey = null;
    }
    if (state.payload.syncing && state.caps.serverTools) {
      void syncTrails({ reason: "initial", force: true });
    } else if (!state.payload.syncing) {
      lastSyncFinishedAtMs = Date.now();
    }
  }
  render();
};

app.ontoolcancelled = () => {
  state.loading = false;
  render();
};

app.onhostcontextchanged = (ctx) => {
  if (IS_CODEX && "openai/modelContext" in ctx) {
    restoreModelContext(ctx);
    render();
  }
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bindWorkspace(workspacePath: string): Promise<void> {
  const trimmed = workspacePath.trim();
  if (!trimmed || !state.caps.serverTools || state.bindingPath) return;

  state.bindingPath = trimmed;
  state.syncingRemote = true;
  state.inlineError = null;
  render();

  try {
    const res = await app.callServerTool({
      name: "bind_workspace",
      arguments: { workspacePath: trimmed },
    });
    if (res?.structuredContent && typeof res.structuredContent === "object") {
      const next = res.structuredContent as unknown as InlinePayload;
      state.payload = {
        ...next,
        surface: state.surface,
      };
      if (next.workspacePath) {
        explicitWorkspacePath = next.workspacePath;
        state.manualPathInput = "";
      }
      lastSyncFinishedAtMs = Date.now();
    }
  } catch (err) {
    state.inlineError = `绑定仓库失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    state.bindingPath = null;
    state.syncingRemote = false;
    render();
  }
}

async function toggleAttachSingle(item: TrailItem): Promise<void> {
  if (!state.caps.updateModelContext || state.attachingKey) return;
  const isUnselecting = state.attachedKey === item.key;
  const nextKey = isUnselecting ? null : item.key;

  state.attachingKey = item.key;
  state.inlineError = null;
  render();

  try {
    await app.updateModelContext({
      content: nextKey
        ? [
            {
              type: "text",
              text: item.attachContextText,
              _meta: IS_CODEX
                ? { "openai/title": item.pillLabel }
                : { "com.google.antigravity/ui": { label: item.pillLabel } },
            },
          ]
        : [],
    });
    state.attachedKey = nextKey;
  } catch (err) {
    state.inlineError = `附加失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    state.attachingKey = null;
    render();
  }
}

async function sendInspectMessage(item: TrailItem): Promise<void> {
  if (!state.caps.message) return;

  state.sendingKey = item.key;
  state.inlineError = null;
  render();

  try {
    const res = await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: item.inspectPrompt,
        },
      ],
    });
    if (res?.isError) {
      state.inlineError = "发送指令失败，请重试。";
    } else {
      state.sentKey = item.key;
      if (sentResetTimer) clearTimeout(sentResetTimer);
      sentResetTimer = setTimeout(() => {
        if (state.sentKey === item.key) {
          state.sentKey = null;
          render();
        }
      }, 1500);
    }
  } catch (err) {
    state.inlineError = `发送失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    state.sendingKey = null;
    render();
  }
}

function getBadgeInfo(item: TrailItem): { text: string; cls: string } {
  if (item.group === "pending_merge") {
    return { text: "Change · 待合入", cls: "pill-warning" };
  }
  if (item.kind === "change") {
    return {
      text: `Change · ${item.stageLabel}`,
      cls: item.substage === "agent" ? "pill-agent" : "pill-change",
    };
  }
  if (item.kind === "topic") {
    return { text: "Topic", cls: "pill-topic" };
  }
  return { text: "Spike", cls: "pill-spike" };
}

function renderRow(item: TrailItem): string {
  const isAttached = state.attachedKey === item.key;
  const isAttaching = state.attachingKey === item.key;
  const isSending = state.sendingKey === item.key;
  const isSent = state.sentKey === item.key;
  const badge = getBadgeInfo(item);
  const refreshing = IS_CODEX && state.payload?.workspaceState === "preview" && state.syncingRemote;

  const subParts: string[] = [];
  if (item.branch) subParts.push(`分支 ${item.branch}`);
  if (item.topic) subParts.push(`Topic ${item.topic}`);
  if (item.parent) subParts.push(`父项 ${item.parent}`);
  if (item.prState) subParts.push(item.prState);
  if (subParts.length === 0 && item.milestone) subParts.push(item.milestone);

  return `
    <div class="row ${isAttached ? "is-attached" : ""}" data-key="${escapeHtml(item.key)}">
      <div class="row-main">
        <div class="row-title-line">
          <span class="pill ${badge.cls}">${escapeHtml(badge.text)}</span>
          <span class="row-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
          <span class="row-id">${escapeHtml(item.id)}</span>
        </div>
        ${
          subParts.length > 0
            ? `<div class="row-sub" title="${escapeHtml(subParts.join(" · "))}">${escapeHtml(
                subParts.join(" · ")
              )}</div>`
            : ""
        }
      </div>
      <div class="row-actions">
        ${
          state.caps.updateModelContext
            ? `<button
                type="button"
                class="btn ${isAttached ? "btn-attached" : "btn-ghost"}"
                data-action="attach"
                data-key="${escapeHtml(item.key)}"
                ${isAttaching || refreshing ? "disabled" : ""}
                title="${isAttached ? "点击取消附加" : "作为单选上下文芯片附加到下一条消息"}"
              >${isAttaching ? "处理中…" : isAttached ? "✓ 已附加" : "@ 附加"}</button>`
            : ""
        }
        ${
          state.caps.message
            ? `<button
                type="button"
                class="btn ${isSent ? "btn-sent" : "btn-solid"}"
                data-action="inspect"
                data-key="${escapeHtml(item.key)}"
                ${isSending || isSent || refreshing ? "disabled" : ""}
                title="让 Agent 阅读文档并确认此项现状"
              >${isSending ? "发送中…" : isSent ? "✓ 已发送" : escapeHtml(item.inspectButtonLabel)}</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderRows(items: TrailItem[]): string {
  return items.map((item, index) => {
    const label = item.projectLabel;
    const heading = IS_CODEX && label && label !== items[index - 1]?.projectLabel
      ? `<h2 class="project-heading">${escapeHtml(label)}</h2>`
      : "";
    return heading + renderRow(item);
  }).join("");
}

function renderEmptyBody(payload: InlinePayload | null): string {
  if (state.loading && !payload) {
    return `<div class="empty">正在读取进行中的 SpecTrail…</div>`;
  }

  if (payload?.workspaceState === "not_spectrail") {
    const repoLabel = payload.workspaceName ? `「${escapeHtml(payload.workspaceName)}」` : "";
    return `
      <div class="setup">
        <div class="setup-title">当前仓库${repoLabel}未接入 SpecTrail</div>
        <div class="setup-desc">未在当前工作区检测到 <code>.spectrail</code> 配置。切换到已接入 SpecTrail 的仓库后会自动展示。</div>
      </div>
    `;
  }

  if (payload?.workspaceState === "unbound") {
    if (IS_CODEX) {
      return `<div class="setup">
        <div class="setup-title">暂无可显示的受信 SpecTrail 项目</div>
        <div class="setup-desc">请在已接入的项目中发送首条消息，再重新打开面板。</div>
      </div>`;
    }
    const known = payload.knownWorkspaces ?? [];
    const description = "在当前对话发送任意消息后会自动绑定对应仓库并支持刷新" +
      (known.length ? "；或直接选择最近会话使用过的仓库立即绑定：" : "；也可输入本地仓库绝对路径立即绑定：");
    return `
      <div class="setup">
        <div class="setup-title">等待关联当前对话仓库</div>
        <div class="setup-desc">${description}</div>
        ${
          known.length > 0
            ? `<div class="setup-choices">
                ${known
                  .map(
                    (ws) => `<button
                      type="button"
                      class="choice-btn"
                      data-action="bind-workspace"
                      data-path="${escapeHtml(ws.path)}"
                      ${state.bindingPath || state.syncingRemote ? "disabled" : ""}
                      title="${escapeHtml(ws.path)}"
                    >
                      <span class="choice-name">${escapeHtml(ws.name)}</span>
                      <span class="choice-path">${escapeHtml(ws.path)}</span>
                    </button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        ${
          state.caps.serverTools
            ? `<form class="setup-form" id="bind-form">
                <input
                  type="text"
                  class="setup-input"
                  id="bind-path-input"
                  placeholder="输入 SpecTrail 仓库路径，如 /path/to/repo"
                  value="${escapeHtml(state.manualPathInput)}"
                  ${state.bindingPath ? "disabled" : ""}
                />
                <button type="submit" class="btn btn-solid" ${state.bindingPath ? "disabled" : ""}>${
                  state.bindingPath ? "绑定中…" : "绑定"
                }</button>
              </form>`
            : ""
        }
      </div>
    `;
  }

  return `<div class="empty">${
    payload?.syncIssue ? "请先解决上述问题后再点击刷新。" : "当前没有进行中或待合入的 Trail。"
  }</div>`;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const payload = state.payload;
  const items = payload?.items ?? [];
  const syncIssue = payload?.syncIssue ?? null;
  const autoMerged = payload?.autoMerged ?? [];
  const preview = IS_CODEX && payload?.workspaceState === "preview";
  // Updating an attachment rebuilds the list. Keep the visible project in view.
  const scrollTop = preview ? root.querySelector(".body")?.scrollTop : 0;

  const metaParts: string[] = [];
  if (payload?.workspaceName) metaParts.push(payload.workspaceName);
  if (preview && !payload?.workspacePath) metaParts.push("全部项目", "本地快照");
  if (payload?.workspacePath || preview) metaParts.push(`${items.length} 项`);

  if (IS_CODEX && payload?.syncing && !state.caps.serverTools) metaParts.push("仅本地快照");

  const heading = state.surface === "pane" ? "SpecTrail" : "进行中的 SpecTrail";
  const showRefreshBtn = state.caps.serverTools;
  const localOnly = preview || (IS_CODEX && payload?.workspaceState === "unbound");
  const refreshTitle = localOnly ? "刷新本地快照" : "同步远端文档仓与待合入 PR 状态";
  const busy = state.syncingRemote || (IS_CODEX && (state.attachingKey || state.sendingKey));

  root.innerHTML = `
    <div class="card">
      <header class="head">
        <div class="head-left">
          <svg class="brand-mark" viewBox="173 182 911 911" width="15" height="15" fill="currentColor" aria-hidden="true">
            <path d="M222 365Q222 319 263 298L440 210Q479 190 522 201L1005 328Q1034 336 1034 366L1034 434Q1034 464 1005 457L454 324Q398 310 398 368L398 885Q398 943 454 927L771 834Q792 828 812 836L951 892Q997 911 950 927L513 1070Q472 1084 433 1063L263 973Q222 951 222 905Z"/>
            <path d="M733 467Q733 443 756 449L1010 517Q1035 524 1035 550L1035 852Q1035 878 1011 868L755 769Q733 761 733 737Z" fill-opacity="0.42"/>
          </svg>
          <span class="head-title">${heading}</span>
        </div>
        <div class="head-right">
          ${
            autoMerged.length > 0
              ? `<span class="head-note">已自动归档合入 ${autoMerged.length} 项</span>`
              : ""
          }
          ${metaParts.length > 0 ? `<span class="head-meta" title="${escapeHtml(payload?.workspacePath ?? "")}">${escapeHtml(metaParts.join(" · "))}</span>` : ""}
          ${
            showRefreshBtn
              ? `<button
                  type="button"
                  class="btn-refresh ${state.syncingRemote ? "is-syncing" : ""}"
                  data-action="refresh"
                  ${busy ? "disabled" : ""}
                  title="${refreshTitle}"
                  aria-label="刷新 SpecTrail 状态"
                >
                  <svg class="refresh-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.62" />
                    <path d="M13.5 2.75v2.6h-2.6" />
                  </svg>
                  ${state.surface === "pane" ? `<span>${state.syncingRemote ? "同步中" : "刷新"}</span>` : ""}
                </button>`
              : state.syncingRemote
                ? `<span class="head-sync">同步远端中…</span>`
                : ""
          }
        </div>
      </header>

      ${preview && payload?.workspacePath ? `<div class="preview-bar">
        <span class="head-sync">本地快照</span>
        <span class="head-meta" title="${escapeHtml(payload.workspacePath)}">${escapeHtml(payload.workspacePath)}</span>
      </div>` : ""}
      ${
        syncIssue
          ? `<div class="banner banner-${syncIssue.severity}">
              <div class="banner-title">${escapeHtml(syncIssue.title)}</div>
              <div class="banner-detail">${escapeHtml(syncIssue.detail)}</div>
              ${
                syncIssue.nextCommand
                  ? `<div class="banner-cmd">建议命令：<code>${escapeHtml(syncIssue.nextCommand)}</code></div>`
                  : ""
              }
            </div>`
          : ""
      }

      ${
        state.inlineError
          ? `<div class="banner banner-error">
              <div class="banner-detail">${escapeHtml(state.inlineError)}</div>
            </div>`
          : ""
      }

      <div class="body">
        ${items.length === 0 ? renderEmptyBody(payload) : renderRows(items)}
      </div>
    </div>
  `;

  if (scrollTop) root.querySelector(".body")?.scrollTo(0, scrollTop);
  bindEvents();
}

function bindEvents(): void {
  const items = state.payload?.items ?? [];
  const byKey = new Map(items.map((item) => [item.key, item]));

  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "refresh") {
        void syncTrails({ reason: "manual", force: true });
        return;
      }
      if (action === "bind-workspace") {
        const path = btn.dataset.path || "";
        if (path) void bindWorkspace(path);
        return;
      }

      const key = btn.dataset.key || "";
      const item = byKey.get(key);
      if (!item) return;

      if (action === "attach") {
        void toggleAttachSingle(item);
      } else if (action === "inspect") {
        void sendInspectMessage(item);
      }
    });
  });

  const input = document.getElementById("bind-path-input") as HTMLInputElement | null;
  if (input) {
    input.addEventListener("input", () => {
      state.manualPathInput = input.value;
    });
  }
  const form = document.getElementById("bind-form") as HTMLFormElement | null;
  if (form) {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input) state.manualPathInput = input.value;
      if (state.manualPathInput.trim()) {
        void bindWorkspace(state.manualPathInput);
      }
    });
  }
}

function bindVisibilityRefresh(): void {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.surface === "pane") {
      void syncTrails({ reason: "visible", force: false });
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && state.surface === "pane") {
      void syncTrails({ reason: "visible", force: false });
    }
  });
}

async function init(): Promise<void> {
  bindVisibilityRefresh();
  render();
  try {
    await app.connect();
  } catch (err) {
    state.loading = false;
    state.inlineError = `初始化失败：${err instanceof Error ? err.message : String(err)}`;
    render();
    return;
  }

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  restoreModelContext(ctx);
  const hostCaps = app.getHostCapabilities();
  state.caps = {
    updateModelContext: Boolean(hostCaps?.updateModelContext),
    message: Boolean(hostCaps?.message),
    serverTools: Boolean(hostCaps?.serverTools),
  };
  if (state.payload?.syncing && state.caps.serverTools) {
    void syncTrails({ reason: "initial", force: true });
  }
  render();
}

void init();
