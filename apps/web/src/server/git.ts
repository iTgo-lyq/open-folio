import "server-only";
import { execFile } from "node:child_process";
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
import type {
  Diagnostic,
  DocumentRef,
  DocumentStorageSource,
  Limits,
  TrailAuthor,
  WorkflowConfig,
} from "../lib/model.ts";
import { inspectMarkdown } from "../lib/markdown.ts";
import { AppError } from "./errors.ts";
import { isSvgImage } from "./svg.ts";
import { readBlobs } from "./git-objects.ts";
import { parseWorkflowV2 } from "./schema.ts";
import type { GitTransport } from "./providers/types.ts";

const exec = promisify(execFile);

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export const scanFingerprint = (limits: Limits) =>
  hash(JSON.stringify(["spectrail-v2-scan-1", limits]));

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

function safeRelativePath(p: string): boolean {
  if (!p || /[\\\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split("/").every((part) => part && part !== "." && part !== "..");
}

function fileExtension(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"]);

export type TrailHistoryInfo = {
  createdAt?: string;
  creator?: TrailAuthor;
  collaborators: TrailAuthor[];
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

function trailBucketFromDocPath(path: string): string | null {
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

export type CollectedSnapshotData = {
  workflow: WorkflowConfig;
  codeCommit: string;
  documentStorage: DocumentStorageSource;
  documents: DocumentRef[];
  blobs: Map<string, Buffer>;
  trailHistory: Map<string, TrailHistoryInfo>;
  diagnostics: Diagnostic[];
  unchanged: boolean;
};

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

export class GitReader {
  directory: string;
  url: string;
  protocol: "https" | "file";
  private transport?: GitTransport;
  signal?: AbortSignal;
  openDocuments?: (
    config: WorkflowConfig["documentRepo"],
    signal: AbortSignal,
  ) => Promise<{
    reader: GitReader;
    repositoryKey: string;
    reauthorize?: () => Promise<void>;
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

  async run(
    args: string[],
    signal?: AbortSignal,
    maxBuffer = 32 * 1024 * 1024,
    input?: string | Buffer,
  ): Promise<Buffer> {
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
    try {
      const command = exec(
        "git",
        [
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
        ],
        {
          env,
          encoding: "buffer",
          maxBuffer,
          timeout: 120_000,
          signal: combined,
        },
      );
      command.child.stdin?.on("error", () => {});
      command.child.stdin?.end(input);
      const r = await command;
      return r.stdout;
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        throw new AppError(
          "GIT_LIMIT_EXCEEDED",
          "仓库读取内容超过限制，请检查资源限额配置。",
          503,
        );
      }
      throw new AppError("GIT_READ_FAILED", "Git 读取失败，请重试。", 503);
    } finally {
      await rm(isolated, { recursive: true, force: true }).catch(() => {});
    }
  }

  async fetchBranch(branch: string, signal?: AbortSignal): Promise<string> {
    await this.initialize(signal);
    await this.run(
      [
        "fetch",
        "--no-tags",
        "--prune",
        "origin",
        `+refs/heads/${branch}:refs/heads/${branch}`,
      ],
      signal,
    );
    const rev = (
      await this.run(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], signal)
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

  async scanTree(
    source: "code" | "documents",
    branch: string,
    commit: string,
    prefixes: string[],
    limits: Limits,
    signal?: AbortSignal,
    budget?: { count: number; totalBytes: number },
  ): Promise<{
    documents: DocumentRef[];
    blobs: Map<string, Buffer>;
    diagnostics: Diagnostic[];
  }> {
    const args = ["ls-tree", "-r", "-l", "--full-tree", "-z", commit];
    if (prefixes.length) args.push("--", ...prefixes);
    const out = await this.run(args, signal).catch(() => Buffer.alloc(0));
    const entries = parseLsTreeZ(out);

    const diagnostics: Diagnostic[] = [];
    const selected: { entry: TreeEntry; kind: DocumentRef["kind"] }[] = [];
    const blobSizes = new Map<string, number>();
    const tracker = budget ?? { count: 0, totalBytes: 0 };

    for (const entry of entries) {
      if (!safeRelativePath(entry.path)) continue;
      if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
        continue;
      }
      const ext = fileExtension(entry.path);
      let kind: DocumentRef["kind"] = "unsupported";
      if (ext === ".md") kind = "markdown";
      else if (ext === ".json") kind = "json";
      else if (IMAGE_EXTS.has(ext)) kind = "image";
      else continue;

      if (++tracker.count > limits.documents) {
        throw new AppError("LIMIT_EXCEEDED", "仓库文档数量超过读取上限。", 422);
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
        tracker.totalBytes += entry.size;
        if (tracker.totalBytes > limits.totalBytes) {
          throw new AppError("LIMIT_EXCEEDED", "仓库文档总体积超过读取上限。", 422);
        }
        blobSizes.set(entry.sha, entry.size);
      }
      selected.push({ entry, kind });
    }

    const blobs = await readBlobs(this, blobSizes, signal);
    const documents: DocumentRef[] = [];

    for (const { entry, kind } of selected) {
      const id = documentId(source, branch, entry.path);
      const baseName = entry.path.slice(entry.path.lastIndexOf("/") + 1);
      const maxForKind =
        kind === "markdown"
          ? limits.markdownBytes
          : kind === "json"
            ? limits.jsonBytes
            : limits.imageBytes;

      if (entry.size > maxForKind) {
        documents.push({
          id,
          branch,
          commit,
          path: entry.path,
          blob: entry.sha,
          bytes: entry.size,
          kind,
          title: baseName,
          headings: [],
          readable: false,
          diagnostics: [
            {
              code: "FILE_TOO_LARGE",
              severity: "warning",
              path: entry.path,
              message: `文件体积 (${entry.size} B) 超过限制 (${maxForKind} B)。`,
            },
          ],
          source,
        });
        continue;
      }

      const content = blobs.get(entry.sha);
      if (!content) continue;

      if (kind === "image") {
        const mime = imageMime(content);
        if (!mime) {
          documents.push({
            id,
            branch,
            commit,
            path: entry.path,
            blob: entry.sha,
            bytes: entry.size,
            kind: "unsupported",
            title: baseName,
            headings: [],
            readable: false,
            diagnostics: [
              {
                code: "IMAGE_INVALID",
                severity: "warning",
                path: entry.path,
                message: "图片格式校验未通过，已跳过预览。",
              },
            ],
            source,
          });
          continue;
        }
        documents.push({
          id,
          branch,
          commit,
          path: entry.path,
          blob: entry.sha,
          bytes: entry.size,
          kind: "image",
          mime,
          title: baseName,
          headings: [],
          readable: true,
          diagnostics: [],
          source,
        });
        continue;
      }

      if (kind === "json") {
        documents.push({
          id,
          branch,
          commit,
          path: entry.path,
          blob: entry.sha,
          bytes: entry.size,
          kind: "json",
          title: baseName,
          headings: [],
          readable: true,
          diagnostics: [],
          source,
        });
        continue;
      }

      // Markdown
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(content);
      } catch {
        documents.push({
          id,
          branch,
          commit,
          path: entry.path,
          blob: entry.sha,
          bytes: entry.size,
          kind: "markdown",
          title: baseName,
          headings: [],
          readable: false,
          diagnostics: [
            {
              code: "INVALID_UTF8",
              severity: "warning",
              path: entry.path,
              message: "文档不是有效的 UTF-8 文本。",
            },
          ],
          source,
        });
        continue;
      }

      const inspected = inspectMarkdown(text);
      documents.push({
        id,
        branch,
        commit,
        path: entry.path,
        blob: entry.sha,
        bytes: entry.size,
        kind: "markdown",
        title: inspected.title || baseName,
        headings: inspected.headings,
        readable: true,
        diagnostics: [],
        source,
      });
    }

    return { documents, blobs, diagnostics };
  }

  async readTrailHistory(
    commit: string,
    signal?: AbortSignal,
  ): Promise<Map<string, TrailHistoryInfo>> {
    const out = await this.run(
      [
        "log",
        "--no-merges",
        "--format=%x1e%aI%x1f%aN%x1f%aE%x1f",
        "--name-only",
        "-z",
        commit,
      ],
      signal,
      64 * 1024 * 1024,
    ).catch(() => Buffer.alloc(0));

    const history = new Map<
      string,
      {
        createdAt?: string;
        creator?: TrailAuthor;
        authors: Map<string, TrailAuthor>;
      }
    >();

    const text = out.toString("utf8");
    const records = text.split("\x1e");
    // git log emits newest -> oldest, so the LAST commit touching a bucket is its creator/createdAt.
    for (const record of records) {
      if (!record.trim()) continue;
      const parts = record.split("\x1f");
      if (parts.length < 4) continue;
      const [isoDate, rawName, rawEmail, rawFiles] = parts;
      const author = parseGitAuthor(rawName, rawEmail);
      const authorKey =
        author.subjectId
          ? `id:${author.subjectId}`
          : author.login
            ? `login:${author.login.toLowerCase()}`
            : `name:${author.name.toLowerCase()}`;
      const files = rawFiles.split("\0").map((s) => s.trim()).filter(Boolean);
      const touched = new Set<string>();
      for (const file of files) {
        const bucket = trailBucketFromDocPath(file);
        if (bucket) touched.add(bucket);
      }
      for (const bucket of touched) {
        let entry = history.get(bucket);
        if (!entry) {
          entry = { authors: new Map() };
          history.set(bucket, entry);
        }
        entry.createdAt = isoDate.trim();
        entry.creator = author;
        if (!entry.authors.has(authorKey)) {
          entry.authors.set(authorKey, author);
        }
      }
    }

    const result = new Map<string, TrailHistoryInfo>();
    for (const [bucket, entry] of history) {
      const list = [...entry.authors.values()];
      // Put creator first when present
      if (entry.creator) {
        const cKey = entry.creator.subjectId ?? entry.creator.login ?? entry.creator.name;
        list.sort((a, b) => {
          const ka = a.subjectId ?? a.login ?? a.name;
          const kb = b.subjectId ?? b.login ?? b.name;
          if (ka === cKey && kb !== cKey) return -1;
          if (kb === cKey && ka !== cKey) return 1;
          return 0;
        });
      }
      result.set(bucket, {
        createdAt: entry.createdAt,
        creator: entry.creator,
        collaborators: list,
      });
    }
    return result;
  }

  async collect(
    integrationBranch: string,
    limits: Limits,
    previous?: {
      codeCommit: string;
      docCommit?: string;
      scanFingerprint: string;
    },
    signal?: AbortSignal,
  ): Promise<CollectedSnapshotData> {
    const codeCommit = await this.fetchBranch(integrationBranch, signal);
    const workflowBytes = await this.readSingleFile(
      codeCommit,
      ".spectrail/workflow.json",
      limits.jsonBytes,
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

    const diagnostics: Diagnostic[] = [];
    const budget = { count: 0, totalBytes: 0 };

    // Open document repository via same provider/token
    let docCommit: string | undefined;
    let docRepoKey: string | undefined;
    let docError: string | undefined;
    let docReader: GitReader | undefined;

    if (this.openDocuments) {
      try {
        const opened = await this.openDocuments(
          workflow.documentRepo,
          signal ?? new AbortController().signal,
        );
        docReader = opened.reader;
        docRepoKey = opened.repositoryKey;
        docCommit = await docReader.fetchBranch(
          workflow.documentRepo.branch,
          signal,
        );
      } catch (e) {
        if (
          e instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
        ) {
          throw e;
        }
        docError =
          e instanceof AppError
            ? e.message
            : "独立文档仓库暂不可读取，请检查 Token 权限或仓库地址。";
        diagnostics.push({
          code: "DOCUMENT_STORAGE",
          severity: "warning",
          message: docError,
        });
      }
    }

    const fp = scanFingerprint(limits);
    if (
      previous &&
      previous.scanFingerprint === fp &&
      previous.codeCommit === codeCommit &&
      previous.docCommit === docCommit &&
      !docError
    ) {
      return {
        workflow,
        codeCommit,
        documentStorage: {
          repository: workflow.documentRepo.repository,
          branch: workflow.documentRepo.branch,
          repositoryKey: docRepoKey,
          commit: docCommit,
        },
        documents: [],
        blobs: new Map(),
        trailHistory: new Map(),
        diagnostics,
        unchanged: true,
      };
    }

    // Scan code repo Specs
    const codeScan = await this.scanTree(
      "code",
      integrationBranch,
      codeCommit,
      [workflow.specsPath],
      limits,
      signal,
      budget,
    );

    const allDocuments = [...codeScan.documents];
    const allBlobs = new Map(codeScan.blobs);
    diagnostics.push(...codeScan.diagnostics);

    let trailHistory = new Map<string, TrailHistoryInfo>();

    // Scan doc repo Trails
    if (docReader && docCommit) {
      const docScan = await docReader.scanTree(
        "documents",
        workflow.documentRepo.branch,
        docCommit,
        ["topics", "changes", "spikes", "archive"],
        limits,
        signal,
        budget,
      );
      allDocuments.push(...docScan.documents);
      for (const [sha, buf] of docScan.blobs) allBlobs.set(sha, buf);
      diagnostics.push(...docScan.diagnostics);
      trailHistory = await docReader.readTrailHistory(docCommit, signal);
    }

    return {
      workflow,
      codeCommit,
      documentStorage: {
        repository: workflow.documentRepo.repository,
        branch: workflow.documentRepo.branch,
        repositoryKey: docRepoKey,
        commit: docCommit,
        ...(docError ? { message: docError } : {}),
      },
      documents: allDocuments,
      blobs: allBlobs,
      trailHistory,
      diagnostics,
      unchanged: false,
    };
  }
}
