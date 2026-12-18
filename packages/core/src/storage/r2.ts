import { createHash, createHmac } from "node:crypto";
import { join } from "node:path";
import { SpecTrailError } from "../errors.ts";
import type { MediaStorageConfig } from "../types.ts";
import {
  checkAllowedKeys,
  isNonEmptyString,
  isPlainObject,
  isSafeRelativePath,
  isValidHttpUrlNoCredentials,
} from "../validation.ts";
import { loadPrimaryWorkspaceEnv } from "./env.ts";
import type {
  MediaCredentialStatus,
  MediaObjectInfo,
  MediaStorageAdapter,
  MediaUploadOptions,
} from "./types.ts";

export interface R2MediaStorageConfig extends MediaStorageConfig {
  provider: "r2";
  bucket: string;
  publicBaseUrl: string;
  prefix?: string;
  endpoint?: string;
}

const R2_CONFIG_KEYS = new Set(["provider", "bucket", "publicBaseUrl", "prefix", "endpoint"]);
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const R2_REQUIRED_ENV_KEYS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
const S3_REQUEST_TIMEOUT_MS = 60_000;
const PUBLIC_VERIFY_TIMEOUT_MS = 30_000;
const FULL_GET_VERIFY_MAX_BYTES = 10 * 1024 * 1024;
const MAX_LIST_PAGES = 100;

function isCleanBaseUrl(value: unknown): value is string {
  if (!isValidHttpUrlNoCredentials(value)) return false;
  try {
    const parsed = new URL(value);
    return !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

export function validateR2MediaStorageConfig(value: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) return ["mediaStorage 必须为对象"];
  checkAllowedKeys(value, R2_CONFIG_KEYS, errors);

  if (typeof value.bucket !== "string" || !BUCKET_RE.test(value.bucket)) {
    errors.push("mediaStorage.bucket 必须为合法 R2/S3 桶名（3-63 位小写字母、数字或连字符）");
  }
  if (!isCleanBaseUrl(value.publicBaseUrl)) {
    errors.push("mediaStorage.publicBaseUrl 必须为无凭据、无 query/hash 的 http/https 地址");
  }
  if (value.prefix !== undefined && !isSafeRelativePath(value.prefix)) {
    errors.push("mediaStorage.prefix 必须为合法相对路径");
  }
  if (value.endpoint !== undefined && !isCleanBaseUrl(value.endpoint)) {
    errors.push("mediaStorage.endpoint 必须为无凭据、无 query/hash 的 http/https 地址");
  }
  return errors;
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKeyPath(key: string): string {
  return key.split("/").map(rfc3986Encode).join("/");
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function readXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match?.[1] !== undefined ? unescapeXml(match[1]) : undefined;
}

function stripQuotes(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return value.replace(/^"+|"+$/g, "") || undefined;
}

interface ResolvedR2Credentials {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
}

export function createR2MediaStorageAdapter(
  config: R2MediaStorageConfig,
  primaryRoot: string,
  processEnv?: NodeJS.ProcessEnv,
): MediaStorageAdapter {
  const env = loadPrimaryWorkspaceEnv(primaryRoot, processEnv);
  const primaryEnvPath = join(primaryRoot, ".env");
  const normalizedPublicBase = `${config.publicBaseUrl.replace(/\/+$/, "")}/`;

  function checkCredentials(): MediaCredentialStatus {
    const missingKeys: string[] = [];
    const invalidKeys: string[] = [];

    for (const key of R2_REQUIRED_ENV_KEYS) {
      const val = env[key]?.trim();
      if (!val) {
        missingKeys.push(key);
      } else if (key === "R2_ACCOUNT_ID" && !ACCOUNT_ID_RE.test(val)) {
        invalidKeys.push(key);
      }
    }

    const configured = missingKeys.length === 0 && invalidKeys.length === 0;
    if (configured) {
      return { configured: true, missingKeys, invalidKeys, primaryEnvPath };
    }

    const issues: string[] = [];
    if (missingKeys.length > 0) issues.push(`缺失：${missingKeys.join(", ")}`);
    if (invalidKeys.length > 0) issues.push(`格式非法：${invalidKeys.join(", ")}（须为 32 位十六进制）`);
    return {
      configured: false,
      missingKeys,
      invalidKeys,
      primaryEnvPath,
      hint: [
        `对象存储（r2）本地凭据未就绪（${issues.join("；")}）。`,
        `请先向用户确认：在主工作区 \`${primaryEnvPath}\`（chmod 600，Git 忽略）补齐 ${R2_REQUIRED_ENV_KEYS.join(" / ")} 后重试；`,
        "或仅在用户明确同意后使用 `cli doc publish --allow-media` 跳过媒体检查（严禁 Agent 未经确认擅自跳过）。",
      ].join("\n"),
    };
  }

  function requireCredentials(): ResolvedR2Credentials {
    const status = checkCredentials();
    if (!status.configured) {
      throw new SpecTrailError({
        code: "AUTH_ERROR",
        message: status.hint ?? `缺少 R2 凭据，请先向用户确认主工作区 ${primaryEnvPath} 配置。`,
      });
    }
    const accountId = env.R2_ACCOUNT_ID!.trim();
    const accessKeyId = env.R2_ACCESS_KEY_ID!.trim();
    const secretAccessKey = env.R2_SECRET_ACCESS_KEY!.trim();
    const endpoint = (config.endpoint ?? `https://${accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, "");
    return { accountId, accessKeyId, secretAccessKey, endpoint };
  }

  function publicUrlFor(key: string): string {
    return new URL(encodeKeyPath(key), normalizedPublicBase).href;
  }

  async function signedRequest(opts: {
    method: "PUT" | "HEAD" | "GET";
    key?: string;
    query?: Array<[string, string]>;
    body?: Uint8Array;
    extraHeaders?: Record<string, string>;
  }): Promise<Response> {
    const creds = requireCredentials();
    const endpointUrl = new URL(creds.endpoint);
    const basePath = endpointUrl.pathname.replace(/\/+$/, "");
    const encodedKey = opts.key ? encodeKeyPath(opts.key) : "";
    const canonicalUri = `${basePath}/${rfc3986Encode(config.bucket)}${encodedKey ? `/${encodedKey}` : ""}`;

    const sortedQuery = [...(opts.query ?? [])]
      .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(v)] as const)
      .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
    const canonicalQuery = sortedQuery.map(([k, v]) => `${k}=${v}`).join("&");

    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const payloadHash = sha256Hex(opts.body ?? new Uint8Array(0));
    const signedHeaderNames = "host;x-amz-content-sha256;x-amz-date";
    const canonicalHeaders =
      `host:${endpointUrl.host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;

    const canonicalRequest = [
      opts.method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaderNames,
      payloadHash,
    ].join("\n");

    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const kDate = hmacSha256(`AWS4${creds.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, "auto");
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    const requestUrl = `${endpointUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
    const headers: Record<string, string> = {
      ...(opts.extraHeaders ?? {}),
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaderNames}, Signature=${signature}`,
    };

    try {
      return await fetch(requestUrl, {
        method: opts.method,
        headers,
        body: opts.body ? Buffer.from(opts.body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      throw new SpecTrailError({
        code: "NETWORK_ERROR",
        message: `R2 请求失败：${(err as Error)?.message ?? String(err)}`,
        retryable: true,
      });
    }
  }

  function classifyHttpError(status: number, action: string, key?: string): SpecTrailError {
    if (status === 401 || status === 403) {
      return new SpecTrailError({
        code: "AUTH_ERROR",
        message: `R2 ${action} 鉴权失败（HTTP ${status}），请检查主工作区 \`${primaryEnvPath}\` 的凭据与目标桶权限。`,
      });
    }
    const retryable = status === 409 || status === 429 || status >= 500;
    return new SpecTrailError({
      code: "NETWORK_ERROR",
      message: `R2 ${action}${key ? `（${key}）` : ""}失败（HTTP ${status}）。`,
      retryable,
    });
  }

  function cancelBody(res: Response): void {
    res.body?.cancel().catch(() => {});
  }

  async function verifyPublicReadback(key: string, expectedBytes: Uint8Array): Promise<void> {
    const url = publicUrlFor(key);
    const useHead = expectedBytes.byteLength > FULL_GET_VERIFY_MAX_BYTES;
    let res: Response;
    try {
      res = await fetch(url, {
        method: useHead ? "HEAD" : "GET",
        headers: {
          "Accept-Encoding": "identity",
          "Cache-Control": "no-cache",
        },
        redirect: "error",
        signal: AbortSignal.timeout(PUBLIC_VERIFY_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      throw new SpecTrailError({
        code: "NETWORK_ERROR",
        message: `公开链接回读校验失败（${url}）：${(err as Error)?.message ?? String(err)}`,
        retryable: true,
      });
    }

    if (!res.ok) {
      cancelBody(res);
      throw new SpecTrailError({
        code: "NETWORK_ERROR",
        message: `公开链接回读校验失败（${url}，HTTP ${res.status}），请检查桶公开访问域名与权限。`,
        retryable: true,
      });
    }

    if (useHead) {
      cancelBody(res);
      const lenHeader = res.headers.get("content-length");
      const contentLen = lenHeader !== null ? Number.parseInt(lenHeader, 10) : Number.NaN;
      if (!Number.isFinite(contentLen) || contentLen !== expectedBytes.byteLength) {
        throw new SpecTrailError({
          code: "NETWORK_ERROR",
          message: `公开链接回读长度不一致（${url}：期望 ${expectedBytes.byteLength} 字节，实际 ${lenHeader ?? "未知"}）。`,
          retryable: true,
        });
      }
      return;
    }

    let actual: Buffer;
    try {
      actual = Buffer.from(await res.arrayBuffer());
    } catch (err: unknown) {
      throw new SpecTrailError({
        code: "NETWORK_ERROR",
        message: `公开链接回读响应体失败（${url}）：${(err as Error)?.message ?? String(err)}`,
        retryable: true,
      });
    }
    if (!actual.equals(expectedBytes)) {
      throw new SpecTrailError({
        code: "NETWORK_ERROR",
        message: `公开链接回读内容与本地上传字节不一致（${url}），请稍后重试或检查缓存。`,
        retryable: true,
      });
    }
  }

  return {
    provider: "r2",
    checkCredentials,
    publicUrlFor,

    async upload(opts: MediaUploadOptions): Promise<MediaObjectInfo> {
      const extraHeaders: Record<string, string> = {
        "Content-Type": opts.contentType,
        "Cache-Control": "public, no-cache",
      };
      if (!opts.overwrite) {
        extraHeaders["If-None-Match"] = "*";
      }

      const res = await signedRequest({
        method: "PUT",
        key: opts.key,
        body: opts.body,
        extraHeaders,
      });
      cancelBody(res);

      if (!opts.overwrite && res.status === 412) {
        throw new SpecTrailError({
          code: "ALREADY_EXISTS",
          message: `远端对象已存在：\`${opts.key}\`（公开地址：${publicUrlFor(opts.key)}）。如需覆盖更新请使用 \`cli media update\`。`,
          nextCommand: `cli media update <file> --key ${opts.key}`,
        });
      }
      if (!res.ok) {
        throw classifyHttpError(res.status, opts.overwrite ? "更新上传" : "上传", opts.key);
      }

      await verifyPublicReadback(opts.key, opts.body);

      return {
        key: opts.key,
        url: publicUrlFor(opts.key),
        size: opts.body.byteLength,
        contentType: opts.contentType,
        etag: stripQuotes(res.headers.get("etag")),
        lastModified: new Date().toISOString(),
      };
    },

    async info(key: string): Promise<MediaObjectInfo | null> {
      const res = await signedRequest({ method: "HEAD", key });
      cancelBody(res);
      if (res.status === 404) return null;
      if (!res.ok) throw classifyHttpError(res.status, "查询对象", key);

      const lenHeader = res.headers.get("content-length");
      const size = lenHeader !== null ? Number.parseInt(lenHeader, 10) : 0;
      return {
        key,
        url: publicUrlFor(key),
        size: Number.isFinite(size) ? size : 0,
        contentType: res.headers.get("content-type") ?? undefined,
        etag: stripQuotes(res.headers.get("etag")),
        lastModified: res.headers.get("last-modified") ?? undefined,
      };
    },

    async list(prefix: string): Promise<MediaObjectInfo[]> {
      const objects: MediaObjectInfo[] = [];
      let continuationToken: string | undefined;

      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const query: Array<[string, string]> = [["list-type", "2"]];
        if (prefix) query.push(["prefix", prefix]);
        if (continuationToken) query.push(["continuation-token", continuationToken]);

        const res = await signedRequest({ method: "GET", query });
        if (!res.ok) {
          cancelBody(res);
          throw classifyHttpError(res.status, "列举对象", prefix || "/");
        }

        let xml: string;
        try {
          xml = await res.text();
        } catch (err: unknown) {
          throw new SpecTrailError({
            code: "NETWORK_ERROR",
            message: `R2 列举对象响应读取失败（${prefix || "/"}）：${(err as Error)?.message ?? String(err)}`,
            retryable: true,
          });
        }
        const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
        let match: RegExpExecArray | null;
        while ((match = contentsRe.exec(xml)) !== null) {
          const block = match[1]!;
          const key = readXmlTag(block, "Key");
          if (!key) continue;
          const sizeRaw = readXmlTag(block, "Size");
          const size = sizeRaw !== undefined ? Number.parseInt(sizeRaw, 10) : 0;
          objects.push({
            key,
            url: publicUrlFor(key),
            size: Number.isFinite(size) ? size : 0,
            etag: stripQuotes(readXmlTag(block, "ETag")),
            lastModified: readXmlTag(block, "LastModified"),
          });
        }

        const truncated = readXmlTag(xml, "IsTruncated") === "true";
        const nextToken = readXmlTag(xml, "NextContinuationToken");
        if (!truncated || !isNonEmptyString(nextToken)) break;
        continuationToken = nextToken;
      }

      return objects;
    },
  };
}
