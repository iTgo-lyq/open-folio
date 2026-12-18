export interface McpAppHostCapabilities {
  updateModelContext?: unknown;
  message?: unknown;
  serverTools?: unknown;
  openLinks?: unknown;
  [key: string]: unknown;
}

export interface McpAppHostContext {
  theme?: string;
  styles?: { variables?: Record<string, string | undefined> };
  [key: string]: unknown;
}

export interface McpAppToolCallResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpAppClientOptions {
  autoResize?: boolean;
  targetWindow?: { postMessage(message: unknown, targetOrigin: string): void };
  listenTarget?: EventTarget;
  requestTimeoutMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const APP_PROTOCOL_VERSION = "2026-01-26";

export function applyDocumentTheme(theme: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = theme;
}

export function applyHostStyleVariables(
  variables: Record<string, string | undefined>,
  root: HTMLElement | undefined = typeof document !== "undefined" ? document.documentElement : undefined,
): void {
  if (!root) return;
  for (const [key, value] of Object.entries(variables)) {
    if (value !== undefined) {
      root.style.setProperty(key, value);
    }
  }
}

export class McpAppClient {
  private readonly appInfo: { name: string; version: string };
  private readonly appCapabilities: Record<string, unknown>;
  private readonly options: McpAppClientOptions;
  private hostCapabilities: McpAppHostCapabilities | undefined;
  private hostContext: McpAppHostContext | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, PendingRpc>();
  private listener: ((event: Event) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastSize = "";

  ontoolinput: ((params: { arguments?: Record<string, unknown> }) => void) | null = null;
  ontoolresult: ((result: McpAppToolCallResult) => void) | null = null;
  ontoolcancelled: ((params?: Record<string, unknown>) => void) | null = null;
  onhostcontextchanged: ((ctx: McpAppHostContext) => void) | null = null;

  constructor(
    appInfo: { name: string; version: string },
    appCapabilities: Record<string, unknown> = {},
    options: McpAppClientOptions = {},
  ) {
    this.appInfo = appInfo;
    this.appCapabilities = appCapabilities;
    this.options = options;
  }

  private getTargetWindow(): { postMessage(message: unknown, targetOrigin: string): void } {
    if (this.options.targetWindow) return this.options.targetWindow;
    if (typeof window !== "undefined" && window.parent) return window.parent;
    throw new Error("MCP App host window is unavailable.");
  }

  private getListenTarget(): EventTarget {
    if (this.options.listenTarget) return this.options.listenTarget;
    if (typeof window !== "undefined") return window;
    throw new Error("Window event target is unavailable.");
  }

  private post(message: Record<string, unknown>): void {
    this.getTargetWindow().postMessage(message, "*");
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    const id = ++this.nextId;
    const effectiveTimeoutMs = timeoutMs ?? this.options.requestTimeoutMs ?? 30_000;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`Host request ${method} timed out.`));
      }, effectiveTimeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.post({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    this.post({ jsonrpc: "2.0", method, params });
  }

  private handleMessage(event: MessageEvent): void {
    const targetWin = this.options.targetWindow ?? (typeof window !== "undefined" ? window.parent : undefined);
    if (targetWin && event.source !== targetWin) return;
    const msg = event.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;

    // Response to our outgoing request
    if (!msg.method && typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      const errObj = msg.error as { message?: string; code?: number } | undefined;
      if (errObj) {
        entry.reject(new Error(errObj.message || `Host RPC error ${errObj.code ?? -1}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

    // Host-initiated request (has id)
    if (method && msg.id !== undefined && msg.id !== null) {
      if (method === "ping" || method === "ui/resource-teardown") {
        this.post({ jsonrpc: "2.0", id: msg.id, result: {} });
        if (method === "ui/resource-teardown") {
          this.close();
        }
      } else {
        this.post({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
      return;
    }

    // Host notification
    if (method === "ui/notifications/tool-input") {
      this.ontoolinput?.(params as { arguments?: Record<string, unknown> });
    } else if (method === "ui/notifications/tool-result") {
      this.ontoolresult?.(params as unknown as McpAppToolCallResult);
    } else if (method === "ui/notifications/tool-cancelled") {
      this.ontoolcancelled?.(params);
    } else if (method === "ui/notifications/host-context-changed") {
      this.hostContext = { ...(this.hostContext ?? {}), ...(params as McpAppHostContext) };
      this.onhostcontextchanged?.(params as McpAppHostContext);
    }
  }

  private setupAutoResize(): void {
    if (typeof document === "undefined" || typeof ResizeObserver === "undefined") return;
    const emitSize = () => {
      const root = document.documentElement;
      const body = document.body;
      const target = body ?? root;
      const rect = target.getBoundingClientRect();
      const width = Math.ceil(Math.max(rect.width, target.scrollWidth));
      const height = Math.ceil(rect.height);
      const key = `${width}x${height}`;
      if (key === this.lastSize || height <= 0) return;
      this.lastSize = key;
      this.notify("ui/notifications/size-changed", { width, height });
    };
    this.resizeObserver = new ResizeObserver(emitSize);
    this.resizeObserver.observe(document.documentElement);
    if (document.body) this.resizeObserver.observe(document.body);
    emitSize();
  }

  async connect(): Promise<void> {
    if (!this.listener) {
      this.listener = (event: Event) => this.handleMessage(event as MessageEvent);
      this.getListenTarget().addEventListener("message", this.listener);
    }

    const res = (await this.request("ui/initialize", {
      appInfo: this.appInfo,
      appCapabilities: this.appCapabilities,
      protocolVersion: APP_PROTOCOL_VERSION,
    })) as {
      hostCapabilities?: McpAppHostCapabilities;
      hostContext?: McpAppHostContext;
    } | null;

    this.hostCapabilities = res?.hostCapabilities ?? {};
    this.hostContext = res?.hostContext ?? {};
    this.notify("ui/notifications/initialized", {});
    if (this.options.autoResize) {
      this.setupAutoResize();
    }
  }

  getHostCapabilities(): McpAppHostCapabilities | undefined {
    return this.hostCapabilities;
  }

  getHostContext(): McpAppHostContext | undefined {
    return this.hostContext;
  }

  async callServerTool(params: { name: string; arguments: Record<string, unknown> }): Promise<McpAppToolCallResult> {
    const res = (await this.request("tools/call", params)) as McpAppToolCallResult | undefined;
    return res ?? { content: [] };
  }

  async updateModelContext(params: {
    content: Array<{ type: "text"; text: string; _meta?: Record<string, unknown> }>;
  }): Promise<void> {
    await this.request("ui/update-model-context", params);
  }

  async sendMessage(params: {
    role: "user";
    content: Array<{ type: "text"; text: string }>;
  }): Promise<{ isError?: boolean }> {
    const res = (await this.request("ui/message", params)) as { isError?: boolean } | undefined;
    return res ?? {};
  }

  async openLink(params: { url: string }): Promise<{ isError?: boolean }> {
    const res = (await this.request("ui/open-link", params)) as { isError?: boolean } | undefined;
    return res ?? {};
  }

  async toggleAuxPane(
    params: { tabType: "browserView"; uri: string },
    options?: { timeoutMs?: number },
  ): Promise<{ isError?: boolean }> {
    const res = (await this.request(
      "com.google.antigravity/toggle-aux-pane",
      params,
      options?.timeoutMs ?? 4_000,
    )) as { isError?: boolean } | undefined;
    return res ?? {};
  }

  close(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.listener) {
      this.getListenTarget().removeEventListener("message", this.listener);
      this.listener = null;
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("MCP App client closed"));
    }
    this.pending.clear();
  }
}
