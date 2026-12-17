import { StringDecoder } from "node:string_decoder";

export const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
] as const;

export class McpStdioError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "McpStdioError";
    this.code = code;
  }
}

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolExtra {
  _meta?: Record<string, unknown>;
}

export interface RegisteredTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonSchemaObject;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  handler: (args: Record<string, unknown>, extra: ToolExtra) => Promise<ToolResult> | ToolResult;
}

export interface ResourceDescriptor {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

export interface ResourceReadResult {
  contents: Array<{
    uri: string;
    mimeType?: string;
    text: string;
  }>;
}

export interface ResourceTemplateDescriptor {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates tool arguments against a simple object JSON Schema. Returns an error string or null. */
export function validateToolArgs(args: unknown, schema: JsonSchemaObject): string | null {
  if (!isPlainObject(args)) {
    return "工具参数必须是 JSON 对象。";
  }
  const props = schema.properties ?? {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(props, key)) {
        return `不接受未声明的参数：${key}`;
      }
    }
  }
  for (const req of schema.required ?? []) {
    if (!Object.hasOwn(args, req) || args[req] === undefined) {
      return `缺少必填参数：${req}`;
    }
  }
  for (const [key, propSchema] of Object.entries(props)) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) continue;
    const expectedType = propSchema.type;
    if (expectedType === "string" && typeof args[key] !== "string") {
      return `参数 ${key} 必须是字符串。`;
    }
    if (expectedType === "boolean" && typeof args[key] !== "boolean") {
      return `参数 ${key} 必须是布尔值。`;
    }
    if (expectedType === "number" && typeof args[key] !== "number") {
      return `参数 ${key} 必须是数字。`;
    }
  }
  return null;
}

export class McpStdioServer {
  private readonly serverInfo: { name: string; title?: string; version: string };
  private readonly extraCapabilities: Record<string, unknown>;
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly staticResources = new Map<
    string,
    { descriptor: ResourceDescriptor; handler: () => Promise<ResourceReadResult> | ResourceReadResult }
  >();
  private readonly templates: Array<{
    descriptor: ResourceTemplateDescriptor;
    read: (uri: URL) => Promise<ResourceReadResult | null> | ResourceReadResult | null;
  }> = [];
  private dynamicResourceProvider: {
    list: () => Promise<ResourceDescriptor[]> | ResourceDescriptor[];
    read: (uri: URL) => Promise<ResourceReadResult | null> | ResourceReadResult | null;
  } | null = null;

  private clientCapabilities: Record<string, unknown> | undefined;
  private output: NodeJS.WritableStream = process.stdout;
  private nextRequestId = 0;
  private readonly pending = new Map<string | number, PendingRequest>();

  constructor(
    serverInfo: { name: string; title?: string; version: string },
    options: { capabilities?: Record<string, unknown> } = {},
  ) {
    this.serverInfo = serverInfo;
    this.extraCapabilities = options.capabilities ?? {};
  }

  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  registerResource(
    descriptor: ResourceDescriptor,
    handler: () => Promise<ResourceReadResult> | ResourceReadResult,
  ): void {
    this.staticResources.set(descriptor.uri, { descriptor, handler });
  }

  registerResourceTemplate(
    descriptor: ResourceTemplateDescriptor,
    read: (uri: URL) => Promise<ResourceReadResult | null> | ResourceReadResult | null,
  ): void {
    this.templates.push({ descriptor, read });
  }

  setDynamicResources(provider: {
    list: () => Promise<ResourceDescriptor[]> | ResourceDescriptor[];
    read: (uri: URL) => Promise<ResourceReadResult | null> | ResourceReadResult | null;
  }): void {
    this.dynamicResourceProvider = provider;
  }

  getClientCapabilities(): Record<string, unknown> | undefined {
    return this.clientCapabilities;
  }

  async listRoots(options: { timeout?: number } = {}): Promise<{ roots: Array<{ uri: string; name?: string }> }> {
    const res = await this.sendRequest("roots/list", {}, options.timeout ?? 5_000);
    if (!isPlainObject(res) || !Array.isArray(res.roots)) {
      return { roots: [] };
    }
    const roots: Array<{ uri: string; name?: string }> = [];
    for (const item of res.roots) {
      if (isPlainObject(item) && typeof item.uri === "string") {
        roots.push({
          uri: item.uri,
          ...(typeof item.name === "string" ? { name: item.name } : {}),
        });
      }
    }
    return { roots };
  }

  private writeJson(payload: Record<string, unknown>): void {
    this.output.write(`${JSON.stringify(payload)}\n`);
  }

  private sendRequest(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = `srv-${++this.nextRequestId}`;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`MCP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.writeJson({ jsonrpc: "2.0", id, method, params });
    });
  }

  private buildCapabilities(): Record<string, unknown> {
    const caps: Record<string, unknown> = { ...this.extraCapabilities };
    if (this.tools.size > 0 && !caps.tools) {
      caps.tools = {};
    }
    if (
      (this.staticResources.size > 0 || this.templates.length > 0 || this.dynamicResourceProvider) &&
      !caps.resources
    ) {
      caps.resources = {};
    }
    return caps;
  }

  private async handleRequest(msg: JsonRpcMessage): Promise<void> {
    const id = msg.id!;
    const method = msg.method!;
    const params = isPlainObject(msg.params) ? msg.params : {};

    try {
      let result: unknown;
      switch (method) {
        case "initialize": {
          const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
            ? requestedVersion
            : SUPPORTED_PROTOCOL_VERSIONS[0];
          this.clientCapabilities = isPlainObject(params.capabilities) ? params.capabilities : {};
          result = {
            protocolVersion,
            capabilities: this.buildCapabilities(),
            serverInfo: this.serverInfo,
          };
          break;
        }
        case "ping": {
          result = {};
          break;
        }
        case "tools/list": {
          result = {
            tools: [...this.tools.values()].map((t) => ({
              name: t.name,
              ...(t.title ? { title: t.title } : {}),
              description: t.description,
              inputSchema: t.inputSchema,
              ...(t.annotations ? { annotations: t.annotations } : {}),
              ...(t._meta ? { _meta: t._meta } : {}),
            })),
          };
          break;
        }
        case "tools/call": {
          const toolName = typeof params.name === "string" ? params.name : "";
          const tool = this.tools.get(toolName);
          if (!tool) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `Unknown tool: ${toolName}`);
          }
          const rawArgs = params.arguments === undefined ? {} : params.arguments;
          const validationError = validateToolArgs(rawArgs, tool.inputSchema);
          if (validationError) {
            result = {
              isError: true,
              content: [{ type: "text", text: validationError }],
            };
          } else {
            try {
              const extra: ToolExtra = {
                _meta: isPlainObject(params._meta) ? params._meta : undefined,
              };
              result = await tool.handler(rawArgs as Record<string, unknown>, extra);
            } catch (err) {
              result = {
                isError: true,
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
              };
            }
          }
          break;
        }
        case "resources/list": {
          const resources: ResourceDescriptor[] = [...this.staticResources.values()].map((r) => r.descriptor);
          if (this.dynamicResourceProvider) {
            resources.push(...(await this.dynamicResourceProvider.list()));
          }
          result = { resources };
          break;
        }
        case "resources/templates/list": {
          result = {
            resourceTemplates: this.templates.map((t) => t.descriptor),
          };
          break;
        }
        case "resources/read": {
          const uriStr = typeof params.uri === "string" ? params.uri : "";
          if (!uriStr) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, "Missing resource uri");
          }
          const staticEntry = this.staticResources.get(uriStr);
          if (staticEntry) {
            result = await staticEntry.handler();
            break;
          }
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(uriStr);
          } catch {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `Invalid resource uri: ${uriStr}`);
          }
          let found: ResourceReadResult | null = null;
          if (this.dynamicResourceProvider) {
            found = await this.dynamicResourceProvider.read(parsedUrl);
          }
          if (!found) {
            for (const tpl of this.templates) {
              found = await tpl.read(parsedUrl);
              if (found) break;
            }
          }
          if (!found) {
            throw new McpStdioError(JSONRPC_INVALID_PARAMS, `资源不存在或已失效：${uriStr}`);
          }
          result = found;
          break;
        }
        default:
          throw new McpStdioError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
      }

      this.writeJson({ jsonrpc: "2.0", id, result });
    } catch (err) {
      const code = err instanceof McpStdioError ? err.code : JSONRPC_INTERNAL_ERROR;
      const message = err instanceof Error ? err.message : String(err);
      this.writeJson({
        jsonrpc: "2.0",
        id,
        error: { code, message },
      });
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcMessage;
    try {
      const parsed = JSON.parse(trimmed);
      if (!isPlainObject(parsed)) return;
      msg = parsed as JsonRpcMessage;
    } catch {
      this.writeJson({
        jsonrpc: "2.0",
        id: null,
        error: { code: JSONRPC_PARSE_ERROR, message: "Parse error" },
      });
      return;
    }

    // Response to a server-initiated request (e.g. roots/list)
    if (!msg.method && msg.id !== undefined && msg.id !== null) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? -1}`));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Notification (no id) -> ignore silently
    if (msg.method && (msg.id === undefined || msg.id === null)) {
      return;
    }

    // Client request
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      void this.handleRequest(msg);
    }
  }

  connect(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): void {
    this.output = output;
    const decoder = new StringDecoder("utf8");
    let buffer = "";

    input.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        this.handleLine(line);
        idx = buffer.indexOf("\n");
      }
    });

    input.on("end", () => {
      buffer += decoder.end();
      if (buffer.trim()) {
        this.handleLine(buffer);
      }
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("MCP stdio stream closed"));
      }
      this.pending.clear();
    });
  }
}
