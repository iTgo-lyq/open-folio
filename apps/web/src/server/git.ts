import "server-only";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_TRAIL_FILE_BYTES,
  parseTrailDocPath,
  type Diagnostic,
  type DocumentRef,
  type Limits,
  type TrailAuthor,
  type WorkflowConfig,
} from "../lib/model.ts";
import { fastInspectMarkdown } from "../lib/markdown.ts";
import { AppError } from "./errors.ts";
import { sanitizeLogDetail } from "./sync-log.ts";
import { isSvgImage } from "./svg.ts";
import { readBlobs } from "./git-objects.ts";
import { parseWorkflowV2 } from "./schema.ts";
import type { GitTransport } from "./providers/types.ts";

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 120_000;

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export const scanFingerprint = (limits: Limits) =>
  hash(JSON.stringify(["spectrail-v2-scan-3", limits]));

export const documentId = (
  source: "code" | "documents",
  branch: string,
  path: string,
) => hash(`${source}\0${branch}\0${path}`).slice(0, 32);

export function imageMime(b: Buffer): string | undefined {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return "image/png";
  }
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString())) {
    return "image/gif";
  }
  if (
    b.subarray(0, 4).toString() === "RIFF" &&
    b.subarray(8, 12).toString() === "WEBP"
  ) {
    return "image/webp";
  }
  if (
    b.subarray(4, 8).toString() === "ftyp" &&
    ["avif", "avis"].includes(b.subarray(8, 12).toString())
  ) {
    return "image/avif";
  }
  if (isSvgImage(b)) return "image/svg+xml";
}

export function safeRelativePath(p: string): boolean {
  if (!p || /[\\\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split("/").every((part) => part && part !== "." && part !== "..");
}

function fileExtension(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"]);
const HTML_EXTS = new Set([".html", ".htm"]);
const READONLY_GIT_TIMEOUT_MS = 30_000;

export function classifyDocumentPath(
  source: "code" | "documents",
  path: string,
): DocumentRef["kind"] | null {
  if (!safeRelativePath(path)) return null;
  const ext = fileExtension(path);
  if (source === "code") {
    if (ext === ".md") return "markdown";
    if (ext === ".json") return "json";
    if (IMAGE_EXTS.has(ext)) return "image";
    return null;
  }
  if (path === "prototypes.json") return "json";
  const trailParsed = parseTrailDocPath(path);
  if (!trailParsed) return null;
  const isFirstLevel = !trailParsed.relPath.includes("/");
  if (isFirstLevel) {
    if (ext === ".md") return "markdown";
    if (ext === ".json") return "json";
    if (IMAGE_EXTS.has(ext)) return "image";
    if (HTML_EXTS.has(ext)) return "html";
    return "unsupported";
  }
  return IMAGE_EXTS.has(ext) ? "image" : null;
}

export function buildDocumentRefFromBlob(input: {
  source: "code" | "documents";
  branch: string;
  commit: string;
  path: string;
  sha: string;
  size: number;
  kind: DocumentRef["kind"];
  limits: Limits;
  content?: Buffer;
}): {
  document: DocumentRef;
  links?: { url: string; line: number }[];
} {
  const { source, branch, commit, path, sha, size, kind, limits, content } = input;
  const id = documentId(source, branch, path);
  const baseName = path.slice(path.lastIndexOf("/") + 1);

  if (kind === "html") {
    const readable = size <= MAX_TRAIL_FILE_BYTES;
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind: "html",
        mime: "text/html; charset=utf-8",
        title: baseName,
        headings: [],
        readable,
        diagnostics: readable
          ? []
          : [
              {
                code: "FILE_TOO_LARGE",
                severity: "warning",
                path,
                message: `HTML 文件体积 (${size} B) 超过代理读取上限 (${MAX_TRAIL_FILE_BYTES} B)。`,
              },
            ],
        source,
      },
    };
  }

  if (kind === "unsupported") {
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind: "unsupported",
        title: baseName,
        headings: [],
        readable: false,
        diagnostics: [],
        source,
      },
    };
  }

  const maxForKind =
    kind === "markdown"
      ? limits.markdownBytes
      : kind === "json"
        ? limits.jsonBytes
        : limits.imageBytes;

  if (size > maxForKind) {
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind,
        title: baseName,
        headings: [],
        readable: false,
        diagnostics: [
          {
            code: "FILE_TOO_LARGE",
            severity: "warning",
            path,
            message: `文件体积 (${size} B) 超过限制 (${maxForKind} B)。`,
          },
        ],
        source,
      },
    };
  }

  if (!content) {
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind,
        title: baseName,
        headings: [],
        readable: false,
        diagnostics: [],
        source,
      },
    };
  }

  if (kind === "image") {
    const mime = imageMime(content);
    if (!mime) {
      return {
        document: {
          id,
          branch,
          commit,
          path,
          blob: sha,
          bytes: size,
          kind: "unsupported",
          title: baseName,
          headings: [],
          readable: false,
          diagnostics: [
            {
              code: "IMAGE_INVALID",
              severity: "warning",
              path,
              message: "图片格式校验未通过，已跳过预览。",
            },
          ],
          source,
        },
      };
    }
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind: "image",
        mime,
        title: baseName,
        headings: [],
        readable: true,
        diagnostics: [],
        source,
      },
    };
  }

  if (kind === "json") {
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind: "json",
        title: baseName,
        headings: [],
        readable: true,
        diagnostics: [],
        source,
      },
    };
  }

  // Markdown
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return {
      document: {
        id,
        branch,
        commit,
        path,
        blob: sha,
        bytes: size,
        kind: "markdown",
        title: baseName,
        headings: [],
        readable: false,
        diagnostics: [
          {
            code: "INVALID_UTF8",
            severity: "warning",
            path,
            message: "文档不是有效的 UTF-8 文本。",
          },
        ],
        source,
      },
    };
  }

  const inspected = fastInspectMarkdown(text);
  return {
    document: {
      id,
      branch,
      commit,
      path,
      blob: sha,
      bytes: size,
      kind: "markdown",
      title: inspected.title || baseName,
      headings: inspected.headings,
      readable: true,
      diagnostics: [],
      source,
    },
    links: inspected.links,
  };
}

function readOnlyBareGitEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

function readOnlyBareGitArgs(gitDir: string, args: string[]): string[] {
  return [
    "-c",
    "protocol.allow=never",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "gc.auto=0",
    "-c",
    "maintenance.auto=false",
    "--literal-pathspecs",
    "-C",
    gitDir,
    ...args,
  ];
}

function spawnReadOnlyGit(
  gitDir: string,
  args: string[],
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ status: number; stdout: Buffer; stderr: string }> {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), READONLY_GIT_TIMEOUT_MS);
  const combined = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  return new Promise((resolve, reject) => {
    const child = spawn("git", readOnlyBareGitArgs(gitDir, args), {
      env: readOnlyBareGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      signal: combined,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;

    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxBytes) {
        child.kill("SIGKILL");
        finishErr(new AppError("LIMIT_EXCEEDED", "文件体积超过允许读取上限。", 422));
        return;
      }
      outChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes < 16 * 1024) {
        errBytes += chunk.length;
        errChunks.push(chunk);
      }
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        finishErr(new AppError("NOT_FOUND", "文档仓库缓存不存在。", 404));
        return;
      }
      finishErr(
        new AppError(
          "GIT_READ_FAILED",
          combined.aborted ? "读取文件超时或已取消。" : "读取文档仓文件失败。",
          503,
        ),
      );
    });
    child.on("close", (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (combined.aborted || sig) {
        reject(new AppError("GIT_READ_FAILED", "读取文件超时或已取消。", 503));
        return;
      }
      resolve({
        status: code ?? 1,
        stdout: Buffer.concat(outChunks, outBytes),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

/**
 * Pure read-only local bare-Git blob reader for static Trail/prototype files.
 * Never reads or writes `docs.git/config` and never creates temp directories.
 */
export async function readBareBlob(
  gitDir: string,
  commit: string,
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
  options?: { metadataOnly?: boolean },
): Promise<{ size: number; body: Buffer }> {
  if (!/^[a-f0-9]{40,64}$/.test(commit) || !safeRelativePath(path)) {
    throw new AppError("INVALID_PARAMETER", "文件路径或提交参数不合法。", 400);
  }
  try {
    await access(join(gitDir, "HEAD"));
  } catch {
    throw new AppError("NOT_FOUND", "文档仓库缓存尚未就绪。", 404);
  }

  const ls = await spawnReadOnlyGit(
    gitDir,
    ["ls-tree", "-l", "-z", commit, "--", path],
    256 * 1024,
    signal,
  );
  if (ls.status !== 0) {
    throw new AppError("NOT_FOUND", "指定版本或文件不存在。", 404);
  }
  const entries = parseLsTreeZ(ls.stdout);
  const entry = entries.find((e) => e.path === path);
  if (!entry || entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
    throw new AppError("NOT_FOUND", "目标文件不存在。", 404);
  }
  if (entry.size > maxBytes) {
    throw new AppError("LIMIT_EXCEEDED", `文件 ${path} 超过大小限制。`, 422);
  }
  if (options?.metadataOnly) {
    return { size: entry.size, body: Buffer.alloc(0) };
  }

  const cat = await spawnReadOnlyGit(
    gitDir,
    ["cat-file", "blob", entry.sha],
    maxBytes,
    signal,
  );
  if (cat.status !== 0) {
    throw new AppError("NOT_FOUND", "目标文件对象不存在。", 404);
  }
  return { size: cat.stdout.length, body: cat.stdout };
}

/**
 * Pure read-only check for whether a bare Git repository contains `commit`.
 * Never reads or writes `config` and never creates temp directories.
 */
export async function hasBareCommit(
  gitDir: string,
  commit: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) return false;
  try {
    await access(join(gitDir, "HEAD"));
  } catch {
    return false;
  }
  try {
    const res = await spawnReadOnlyGit(
      gitDir,
      ["cat-file", "-e", `${commit}^{commit}`],
      1024,
      signal,
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Pure read-only listing of regular blob paths in `commit` under `prefixes`.
 * Never modifies `config`, never swallows errors, and propagates aborts/failures cleanly.
 */
export async function listBareBlobPaths(
  gitDir: string,
  commit: string,
  prefixes: string[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) {
    throw new AppError("INVALID_PARAMETER", "提交参数不合法。", 400);
  }
  try {
    await access(join(gitDir, "HEAD"));
  } catch {
    throw new AppError("GIT_READ_FAILED", "文档仓库缓存尚未就绪。", 503);
  }
  const args = ["ls-tree", "-r", "--full-tree", "-z", commit];
  if (prefixes.length) args.push("--", ...prefixes);
  const res = await spawnReadOnlyGit(gitDir, args, 32 * 1024 * 1024, signal);
  if (res.status !== 0) {
    throw new AppError(
      "GIT_READ_FAILED",
      "读取文档仓文件列表失败。",
      503,
      sanitizeLogDetail(res.stderr || `exit ${res.status}`),
    );
  }
  const paths = new Set<string>();
  let start = 0;
  while (start < res.stdout.length) {
    const nul = res.stdout.indexOf(0, start);
    if (nul < 0) break;
    const record = res.stdout.subarray(start, nul).toString("utf8");
    start = nul + 1;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const meta = record.slice(0, tab).trim().split(/\s+/);
    const path = record.slice(tab + 1);
    if (
      meta.length >= 3 &&
      meta[1] === "blob" &&
      ["100644", "100755"].includes(meta[0]!) &&
      safeRelativePath(path)
    ) {
      paths.add(path);
    }
  }
  return paths;
}

/**
 * Credential-free best-effort `git gc --auto` on a bare repository directory.
 * Never rewrites `config`, never uses network/credentials, and never throws.
 */
export async function runBareAutoGc(
  gitDir: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await access(join(gitDir, "HEAD"));
  } catch {
    return;
  }
  const args = [
    "-c",
    "protocol.allow=never",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "gc.auto=256",
    "-c",
    "maintenance.auto=false",
    "--literal-pathspecs",
    "-C",
    gitDir,
    "gc",
    "--auto",
  ];
  try {
    await exec("git", args, {
      env: readOnlyBareGitEnv(),
      encoding: "buffer",
      maxBuffer: 4 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
      signal,
    });
  } catch {
    // Best-effort maintenance only; never fail caller operations.
  }
}

export type TrailHistoryInfo = {
  createdAt?: string;
  creator?: TrailAuthor;
  collaborators: TrailAuthor[];
};

export type TrailHistoryCache = {
  schemaVersion: 1;
  repository: string;
  branch: string;
  commit: string;
  entries: Record<string, TrailHistoryInfo>;
};

const GITHUB_NOREPLY =
  /^(?:(\d+)\+)?([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)@users\.noreply\.github\.com$/i;

export function parseGitAuthor(name: string, email: string): TrailAuthor {
  const trimmedName = name.trim() || "Unknown";
  const match = GITHUB_NOREPLY.exec(email.trim());
  if (match) {
    return {
      name: trimmedName,
      ...(match[1] ? { subjectId: match[1] } : {}),
      login: match[2],
    };
  }
  return { name: trimmedName };
}

export function authorKeyOf(author: TrailAuthor): string {
  return author.subjectId
    ? `id:${author.subjectId}`
    : author.login
      ? `login:${author.login.toLowerCase()}`
      : `name:${author.name.toLowerCase()}`;
}

export function sortCollaborators(
  authors: Iterable<TrailAuthor>,
  creator?: TrailAuthor,
): TrailAuthor[] {
  const list = [...authors];
  if (creator) {
    const cKey = authorKeyOf(creator);
    list.sort((a, b) => {
      const ka = authorKeyOf(a);
      const kb = authorKeyOf(b);
      if (ka === cKey && kb !== cKey) return -1;
      if (kb === cKey && ka !== cKey) return 1;
      return 0;
    });
  }
  return list;
}

export function trailBucketFromDocPath(path: string): string | null {
  const parts = path.split("/");
  if (parts.length >= 3 && ["topics", "changes", "spikes"].includes(parts[0])) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (
    parts.length >= 4 &&
    parts[0] === "archive" &&
    ["topics", "changes", "spikes"].includes(parts[1])
  ) {
    // Strip YYYY-MM-DD- prefix to merge history across active -> archive move by kind + id.
    const rawId = parts[2].replace(/^\d{4}-\d{2}-\d{2}-/, "");
    return `${parts[1]}/${rawId}`;
  }
  return null;
}

type TreeEntry = {
  mode: string;
  type: string;
  sha: string;
  size: number;
  path: string;
};

function parseLsTreeZ(output: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  let start = 0;
  while (start < output.length) {
    const nul = output.indexOf(0, start);
    if (nul < 0) break;
    const record = output.subarray(start, nul).toString("utf8");
    start = nul + 1;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const meta = record.slice(0, tab).trim().split(/\s+/);
    const path = record.slice(tab + 1);
    if (meta.length < 4) continue;
    const [mode, type, sha, sizeRaw] = meta;
    const size = sizeRaw === "-" ? 0 : Number(sizeRaw);
    if (!Number.isFinite(size)) continue;
    entries.push({ mode, type, sha, size, path });
  }
  return entries;
}

type GitInvocation = {
  isolated: string;
  env: NodeJS.ProcessEnv;
  fullArgs: string[];
  signal: AbortSignal;
};

export class GitReader {
  directory: string;
  url: string;
  protocol: "https" | "file";
  private transport?: GitTransport;
  signal?: AbortSignal;
  openDocuments?: (
    config: WorkflowConfig["documentRepo"],
    signal: AbortSignal,
    options?: { forceAuth?: boolean },
  ) => Promise<{
    reader: GitReader;
    repositoryKey: string;
  }>;
  private initialization?: Promise<void>;

  constructor(
    directory: string,
    target: string | GitTransport,
    signal?: AbortSignal,
  ) {
    this.directory = directory;
    this.signal = signal;
    if (typeof target === "string") {
      this.url = target;
      this.protocol = target.startsWith("https://") ? "https" : "file";
    } else {
      this.transport = target;
      this.url = target.url;
      this.protocol = "https";
      const u = new URL(this.url);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !this.transport.username ||
        /[\x00-\x20\x7f:]/.test(this.transport.username)
      ) {
        throw new AppError("INVALID_TRANSPORT", "仓库传输配置不合法。", 400);
      }
    }
  }

  private config() {
    const url = this.url.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `[core]\nrepositoryformatversion = 0\nfilemode = true\nbare = true\n[remote "origin"]\nurl = "${url}"\n`;
  }

  async initialize(signal?: AbortSignal) {
    if (!this.initialization) {
      this.initialization = (async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        try {
          await access(join(this.directory, "HEAD"));
        } catch {
          await this.run(["init", "--bare", "."], signal);
          await writeFile(join(this.directory, "config"), this.config(), {
            mode: 0o600,
          });
        }
      })().catch((error) => {
        this.initialization = undefined;
        throw error;
      });
    }
    await this.initialization;
  }

  private async prepareGitInvocation(
    args: string[],
    signal?: AbortSignal,
  ): Promise<GitInvocation> {
    const combined = AbortSignal.any([
      ...(signal ? [signal] : []),
      ...(this.signal ? [this.signal] : []),
    ]);
    if (combined.aborted) {
      throw new AppError("GIT_READ_FAILED", "Git 读取已取消。", 503);
    }
    if (this.protocol === "https" && !this.transport) {
      throw new AppError(
        "TOKEN_REQUIRED",
        "请连接自己的代码托管账号后读取仓库。",
        401,
      );
    }
    const existingConfig = await readFile(
      join(this.directory, "config"),
      "utf8",
    ).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (existingConfig !== null && existingConfig !== this.config()) {
      await writeFile(join(this.directory, "config"), this.config(), {
        mode: 0o600,
      });
    }
    const isolated = await mkdtemp(join(tmpdir(), "openfolio-git-env-"));
    const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
    for (const key of [
      "PATH",
      "SystemRoot",
      "LANG",
      "LC_ALL",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "NO_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
      "no_proxy",
      "GIT_SSL_CAINFO",
      "GIT_SSL_CAPATH",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
    ]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    Object.assign(env, {
      HOME: isolated,
      XDG_CONFIG_HOME: isolated,
      CURL_HOME: isolated,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "/bin/false",
      SSH_ASKPASS: "/bin/false",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_TEMPLATE_DIR: isolated,
      GIT_LFS_SKIP_SMUDGE: "1",
    });
    const settings: [string, string][] = [
      ["credential.helper", ""],
      ["core.askPass", "/bin/false"],
      ["http.extraHeader", ""],
      ["http.sslVerify", "true"],
    ];
    if (this.transport) {
      settings.push([
        `http.${this.url}.extraHeader`,
        this.transport.secret.use(
          (token) =>
            `Authorization: Basic ${Buffer.from(`${this.transport!.username}:${token}`).toString("base64")}`,
        ),
      ]);
    }
    env.GIT_CONFIG_COUNT = String(settings.length);
    settings.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });

    const fullArgs = [
      "-C",
      this.directory,
      "--literal-pathspecs",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.allow=never",
      "-c",
      `protocol.${this.protocol}.allow=always`,
      "-c",
      "http.followRedirects=false",
      "-c",
      "credential.interactive=false",
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      ...args,
    ];

    return { isolated, env, fullArgs, signal: combined };
  }

  async run(
    args: string[],
    signal?: AbortSignal,
    maxBuffer = 32 * 1024 * 1024,
    input?: string | Buffer,
  ): Promise<Buffer> {
    const inv = await this.prepareGitInvocation(args, signal);
    try {
      const command = exec("git", inv.fullArgs, {
        env: inv.env,
        encoding: "buffer",
        maxBuffer,
        timeout: GIT_TIMEOUT_MS,
        signal: inv.signal,
      });
      command.child.stdin?.on("error", () => {});
      command.child.stdin?.end(input);
      const r = await command;
      return r.stdout;
    } catch (e) {
      const errObj = e as { code?: string; stderr?: Buffer | string; message?: string; killed?: boolean; signal?: string };
      if (errObj.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        throw new AppError(
          "GIT_LIMIT_EXCEEDED",
          "仓库读取内容超过限制，请检查资源限额配置。",
          503,
        );
      }
      const rawStderr =
        Buffer.isBuffer(errObj.stderr)
          ? errObj.stderr.toString("utf8")
          : typeof errObj.stderr === "string"
            ? errObj.stderr
            : errObj.killed || errObj.signal
              ? `killed (${errObj.signal ?? "timeout"})`
              : errObj.message;
      throw new AppError(
        "GIT_READ_FAILED",
        "Git 读取失败，请重试。",
        503,
        sanitizeLogDetail(rawStderr),
      );
    } finally {
      await rm(inv.isolated, { recursive: true, force: true }).catch(() => {});
    }
  }

  async runStream(
    args: string[],
    onRecord: (record: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const inv = await this.prepareGitInvocation(args, signal);
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), GIT_TIMEOUT_MS);
    const combined = AbortSignal.any([inv.signal, timeoutController.signal]);

    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn("git", inv.fullArgs, {
          env: inv.env,
          stdio: ["ignore", "pipe", "pipe"],
          signal: combined,
        });

        let carry: Buffer = Buffer.alloc(0);
        let settled = false;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        child.stdout.on("data", (chunk: Buffer) => {
          let offset = 0;
          while (offset < chunk.length) {
            const sep = chunk.indexOf(0x1e, offset);
            if (sep < 0) {
              carry =
                carry.length > 0
                  ? Buffer.concat([carry, chunk.subarray(offset)])
                  : Buffer.from(chunk.subarray(offset));
              break;
            }
            const piece =
              carry.length > 0
                ? Buffer.concat([carry, chunk.subarray(offset, sep)])
                : chunk.subarray(offset, sep);
            carry = Buffer.alloc(0);
            if (piece.length > 0) {
              try {
                onRecord(piece.toString("utf8"));
              } catch (err) {
                child.kill("SIGTERM");
                fail(err);
                return;
              }
            }
            offset = sep + 1;
          }
        });

        // Capture a bounded stderr snippet for server-side diagnostics while draining pipe.
        const errChunks: Buffer[] = [];
        let errBytes = 0;
        child.stderr.on("data", (chunk: Buffer) => {
          if (errBytes < 4096) {
            errChunks.push(chunk);
            errBytes += chunk.length;
          }
        });

        child.on("error", (err) => {
          fail(
            err instanceof AppError
              ? err
              : new AppError(
                  "GIT_READ_FAILED",
                  "Git 读取失败，请重试。",
                  503,
                  sanitizeLogDetail(err.message),
                ),
          );
        });

        child.on("close", (code, sig) => {
          if (settled) return;
          if (code === 0 && !sig && !combined.aborted) {
            if (carry.length > 0) {
              try {
                onRecord(carry.toString("utf8"));
              } catch (err) {
                fail(err);
                return;
              }
            }
            settled = true;
            resolve();
          } else {
            const stderrText = Buffer.concat(errChunks).toString("utf8");
            fail(
              new AppError(
                "GIT_READ_FAILED",
                combined.aborted ? "Git 读取已取消或超时。" : "Git 读取失败，请重试。",
                503,
                sanitizeLogDetail(stderrText || (sig ? `signal ${sig}` : `exit ${code}`)),
              ),
            );
          }
        });
      });
    } finally {
      clearTimeout(timer);
      await rm(inv.isolated, { recursive: true, force: true }).catch(() => {});
    }
  }

  async isAncestor(
    ancestorCommit: string,
    headCommit: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (
      !/^[a-f0-9]{40,64}$/.test(ancestorCommit) ||
      !/^[a-f0-9]{40,64}$/.test(headCommit)
    ) {
      return false;
    }
    const inv = await this.prepareGitInvocation(
      ["merge-base", "--is-ancestor", ancestorCommit, headCommit],
      signal,
    );
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), GIT_TIMEOUT_MS);
    const combined = AbortSignal.any([inv.signal, timeoutController.signal]);

    try {
      return await new Promise<boolean>((resolve, reject) => {
        const child = spawn("git", inv.fullArgs, {
          env: inv.env,
          stdio: ["ignore", "ignore", "ignore"],
          signal: combined,
        });
        let settled = false;
        child.on("error", () => {
          if (settled) return;
          settled = true;
          reject(
            new AppError("GIT_READ_FAILED", "Git 历史检查失败，请重试。", 503),
          );
        });
        child.on("close", (code, sig) => {
          if (settled) return;
          settled = true;
          if (combined.aborted || sig) {
            reject(
              new AppError("GIT_READ_FAILED", "Git 读取已取消或超时。", 503),
            );
            return;
          }
          if (code === 0) {
            resolve(true);
            return;
          }
          // 1 = not an ancestor; 128 = missing object / force-push pruned commit.
          if (code === 1 || code === 128) {
            resolve(false);
            return;
          }
          reject(
            new AppError("GIT_READ_FAILED", "Git 历史检查失败，请重试。", 503),
          );
        });
      });
    } finally {
      clearTimeout(timer);
      await rm(inv.isolated, { recursive: true, force: true }).catch(() => {});
    }
  }

  async fetchBranch(
    branch: string,
    options?: { shallow?: boolean; signal?: AbortSignal },
  ): Promise<string> {
    const shallow = Boolean(options?.shallow);
    const signal = options?.signal;
    await this.initialize(signal);
    const fetchArgs = ["fetch", "--no-tags", "--prune"];
    if (shallow) fetchArgs.push("--depth=1");
    fetchArgs.push("origin", `+refs/heads/${branch}:refs/heads/${branch}`);
    await this.run(fetchArgs, signal);
    const rev = (
      await this.run(
        ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`],
        signal,
      )
    )
      .toString("utf8")
      .trim();
    if (!/^[a-f0-9]{40,64}$/.test(rev)) {
      throw new AppError("GIT_READ_FAILED", `无法解析分支 ${branch} 的提交。`, 503);
    }
    return rev;
  }

  async readSingleFile(
    commit: string,
    path: string,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<Buffer | null> {
    const out = await this.run(
      ["ls-tree", "-l", "-z", commit, "--", path],
      signal,
    );
    const entries = parseLsTreeZ(out);
    const entry = entries.find((e) => e.path === path);
    if (!entry) return null;
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
      return null;
    }
    if (entry.size > maxBytes) {
      throw new AppError("LIMIT_EXCEEDED", `文件 ${path} 超过大小限制。`, 422);
    }
    const blobs = await readBlobs(this, new Map([[entry.sha, entry.size]]), signal);
    return blobs.get(entry.sha) ?? null;
  }

  async readWorkflow(
    commit: string,
    integrationBranch: string,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<WorkflowConfig> {
    const workflowBytes = await this.readSingleFile(
      commit,
      ".spectrail/workflow.json",
      maxBytes,
      signal,
    );
    if (!workflowBytes) {
      throw new AppError(
        "WORKFLOW_NOT_FOUND",
        `分支 ${integrationBranch} 缺少 .spectrail/workflow.json。`,
        409,
      );
    }
    let workflowRaw: unknown;
    try {
      workflowRaw = JSON.parse(workflowBytes.toString("utf8"));
    } catch {
      throw new AppError(
        "WORKFLOW_INVALID",
        ".spectrail/workflow.json 不是有效的 JSON。",
        422,
      );
    }
    const workflow = parseWorkflowV2(workflowRaw);
    if (!workflow) {
      throw new AppError(
        "WORKFLOW_INVALID",
        ".spectrail/workflow.json 不符合 SpecTrail v2 (schemaVersion: 2) 契约。",
        422,
      );
    }
    if (workflow.integrationBranch !== integrationBranch) {
      throw new AppError(
        "WORKFLOW_BRANCH_MISMATCH",
        `集成分支 ${integrationBranch} 与 workflow.json 声明 (${workflow.integrationBranch}) 不一致。`,
        409,
      );
    }
    return workflow;
  }

  async scanTree(
    source: "code" | "documents",
    branch: string,
    commit: string,
    prefixes: string[],
    limits: Limits,
    signal?: AbortSignal,
    budget?: { count: number; totalBytes: number; seenBlobs?: Set<string> },
  ): Promise<{
    documents: DocumentRef[];
    blobs: Map<string, Buffer>;
    allBlobPaths: Set<string>;
    diagnostics: Diagnostic[];
    markdownLinks: Map<string, { url: string; line: number }[]>;
  }> {
    const args = ["ls-tree", "-r", "-l", "--full-tree", "-z", commit];
    if (prefixes.length) args.push("--", ...prefixes);
    const out = await this.run(args, signal).catch(() => Buffer.alloc(0));
    const entries = parseLsTreeZ(out);

    const diagnostics: Diagnostic[] = [];
    const selected: { entry: TreeEntry; kind: DocumentRef["kind"] }[] = [];
    const allBlobPaths = new Set<string>();
    const blobSizes = new Map<string, number>();
    const tracker = budget ?? { count: 0, totalBytes: 0 };
    const seen = tracker.seenBlobs ?? new Set<string>();

    for (const entry of entries) {
      if (!safeRelativePath(entry.path)) continue;
      if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
        continue;
      }
      allBlobPaths.add(entry.path);

      const kind = classifyDocumentPath(source, entry.path);
      if (!kind) continue;

      if (++tracker.count > limits.documents) {
        throw new AppError("LIMIT_EXCEEDED", "仓库文档数量超过读取上限。", 422);
      }

      // HTML and unsupported Trail entries are never copied into disk blobs/:
      // HTML is served on demand from docs.git; unsupported is metadata-only.
      if (kind === "html" || kind === "unsupported") {
        selected.push({ entry, kind });
        continue;
      }

      const maxForKind =
        kind === "markdown"
          ? limits.markdownBytes
          : kind === "json"
            ? limits.jsonBytes
            : limits.imageBytes;

      if (entry.size > maxForKind) {
        selected.push({ entry, kind });
        continue;
      }

      if (!blobSizes.has(entry.sha)) {
        if (!seen.has(entry.sha)) {
          tracker.totalBytes += entry.size;
          if (tracker.totalBytes > limits.totalBytes) {
            throw new AppError("LIMIT_EXCEEDED", "仓库文档总体积超过读取上限。", 422);
          }
          seen.add(entry.sha);
        }
        blobSizes.set(entry.sha, entry.size);
      }
      selected.push({ entry, kind });
    }

    const blobs = await readBlobs(this, blobSizes, signal);
    const documents: DocumentRef[] = [];
    const markdownLinks = new Map<string, { url: string; line: number }[]>();

    for (const { entry, kind } of selected) {
      const built = buildDocumentRefFromBlob({
        source,
        branch,
        commit,
        path: entry.path,
        sha: entry.sha,
        size: entry.size,
        kind,
        limits,
        content: blobs.get(entry.sha),
      });
      documents.push(built.document);
      if (built.links) markdownLinks.set(entry.sha, built.links);
    }

    return { documents, blobs, allBlobPaths, diagnostics, markdownLinks };
  }

  /**
   * Lists all regular blob paths in `commit` under `prefixes` (pure read-only bare git).
   */
  async listBlobPaths(
    commit: string,
    prefixes: string[],
    signal?: AbortSignal,
  ): Promise<Set<string>> {
    return listBareBlobPaths(
      this.directory,
      commit,
      prefixes,
      signal ?? this.signal,
    );
  }

  /**
   * Computes exact changed file entries between two commits (`--no-renames` emits clean A/M/D/T entries).
   */
  async diffTree(
    baseCommit: string,
    headCommit: string,
    prefixes: string[],
    signal?: AbortSignal,
  ): Promise<
    Array<{
      status: "A" | "M" | "D" | "T";
      mode: string;
      sha: string;
      path: string;
    }>
  > {
    const args = ["diff-tree", "-r", "--raw", "--no-renames", "-z", baseCommit, headCommit];
    if (prefixes.length) args.push("--", ...prefixes);
    const out = await this.run(args, signal);
    const entries: Array<{
      status: "A" | "M" | "D" | "T";
      mode: string;
      sha: string;
      path: string;
    }> = [];
    let offset = 0;
    while (offset < out.length) {
      const nul1 = out.indexOf(0, offset);
      if (nul1 < 0) break;
      const header = out.subarray(offset, nul1).toString("utf8");
      offset = nul1 + 1;
      const nul2 = out.indexOf(0, offset);
      if (nul2 < 0) break;
      const path = out.subarray(offset, nul2).toString("utf8");
      offset = nul2 + 1;

      if (!header.startsWith(":")) continue;
      const parts = header.slice(1).trim().split(/\s+/);
      if (parts.length < 5) continue;
      const newMode = parts[1]!;
      const newSha = parts[3]!;
      const statusRaw = parts[4]![0];
      if (!["A", "M", "D", "T"].includes(statusRaw ?? "")) continue;
      if (!safeRelativePath(path)) continue;
      entries.push({
        status: statusRaw as "A" | "M" | "D" | "T",
        mode: newMode,
        sha: newSha,
        path,
      });
    }
    return entries;
  }

  /**
   * Reads exact blob byte sizes for a list of object SHAs via a single `git cat-file --batch-check`.
   */
  async readBlobSizes(
    shas: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, number>> {
    const unique = [...new Set(shas.filter((s) => /^[a-f0-9]{40,64}$/.test(s)))];
    const sizes = new Map<string, number>();
    if (!unique.length) return sizes;
    const out = await this.run(
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      signal,
      Math.max(64 * 1024, unique.length * 128),
      `${unique.join("\n")}\n`,
    );
    for (const line of out.toString("utf8").split("\n")) {
      if (!line) continue;
      const parts = line.trim().split(" ");
      if (parts.length !== 3 || parts[1] !== "blob") continue;
      const size = Number(parts[2]);
      if (Number.isFinite(size) && size >= 0) sizes.set(parts[0]!, size);
    }
    return sizes;
  }

  async hasCommit(commit: string, signal?: AbortSignal): Promise<boolean> {
    return hasBareCommit(this.directory, commit, signal ?? this.signal);
  }

  async runAutoGc(signal?: AbortSignal): Promise<void> {
    return runBareAutoGc(this.directory, signal ?? this.signal);
  }

  async readTrailHistory(
    commit: string,
    previous: TrailHistoryCache | null | undefined,
    options: { repository: string; branch: string; signal?: AbortSignal },
  ): Promise<TrailHistoryCache> {
    const { repository, branch, signal } = options;

    let incremental = false;
    if (
      previous &&
      previous.repository === repository &&
      previous.branch === branch
    ) {
      if (previous.commit === commit) {
        return previous;
      }
      incremental = await this.isAncestor(previous.commit, commit, signal);
    }

    const revRange = incremental ? `${previous!.commit}..${commit}` : commit;

    const delta = new Map<
      string,
      {
        createdAt?: string;
        creator?: TrailAuthor;
        authors: Map<string, TrailAuthor>;
      }
    >();

    // git log emits newest -> oldest, so the LAST commit touching a bucket in this range is its earliest in this range.
    await this.runStream(
      [
        "log",
        "--no-merges",
        "--format=%x1e%aI%x1f%aN%x1f%aE%x1f",
        "--name-only",
        "-z",
        revRange,
      ],
      (record) => {
        if (!record.trim()) return;
        const parts = record.split("\x1f");
        if (parts.length < 4) return;
        const [isoDate, rawName, rawEmail, rawFiles] = parts;
        const author = parseGitAuthor(rawName, rawEmail);
        const authorKey = authorKeyOf(author);
        const files = rawFiles
          .split("\0")
          .map((s) => s.trim())
          .filter(Boolean);
        const touched = new Set<string>();
        for (const file of files) {
          const bucket = trailBucketFromDocPath(file);
          if (bucket) touched.add(bucket);
        }
        for (const bucket of touched) {
          let entry = delta.get(bucket);
          if (!entry) {
            entry = { authors: new Map() };
            delta.set(bucket, entry);
          }
          entry.createdAt = isoDate.trim();
          entry.creator = author;
          if (!entry.authors.has(authorKey)) {
            entry.authors.set(authorKey, author);
          }
        }
      },
      signal,
    );

    const entries: Record<string, TrailHistoryInfo> = {};

    if (incremental && previous) {
      for (const [bucket, info] of Object.entries(previous.entries)) {
        entries[bucket] = {
          createdAt: info.createdAt,
          creator: info.creator,
          collaborators: [...info.collaborators],
        };
      }
      for (const [bucket, change] of delta) {
        const existing = entries[bucket];
        if (existing) {
          // Insert newer delta authors first, then previous collaborators, so non-creator
          // recency order matches a cold full newest->oldest `git log` traversal exactly.
          const merged = new Map<string, TrailAuthor>();
          for (const [k, author] of change.authors) {
            if (!merged.has(k)) merged.set(k, author);
          }
          for (const author of existing.collaborators) {
            const k = authorKeyOf(author);
            if (!merged.has(k)) merged.set(k, author);
          }
          entries[bucket] = {
            createdAt: existing.createdAt,
            creator: existing.creator,
            collaborators: sortCollaborators(merged.values(), existing.creator),
          };
        } else {
          entries[bucket] = {
            createdAt: change.createdAt,
            creator: change.creator,
            collaborators: sortCollaborators(
              change.authors.values(),
              change.creator,
            ),
          };
        }
      }
    } else {
      for (const [bucket, entry] of delta) {
        entries[bucket] = {
          createdAt: entry.createdAt,
          creator: entry.creator,
          collaborators: sortCollaborators(entry.authors.values(), entry.creator),
        };
      }
    }

    return {
      schemaVersion: 1,
      repository,
      branch,
      commit,
      entries,
    };
  }
}
