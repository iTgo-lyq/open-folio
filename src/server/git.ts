import { readBlobs } from "./git-objects.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  chmod,
  access,
  readFile,
  writeFile,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import type { GitTransport } from "./providers/types.ts";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type {
  Branch,
  DocumentRef,
  Limits,
  Snapshot,
  Diagnostic,
  ChangeRoute,
  DocumentStorageSource,
} from "../lib/model.ts";
import { inspectMarkdown } from "../lib/markdown.ts";
import { AppError } from "./errors.ts";
import { isSvgImage } from "./svg.ts";
import {
  changeSchema,
  workflowCoreSchema,
  codeWorkflowValue,
} from "./schema.ts";
import {
  routeCatalog,
  changeLocation,
  validBranchName,
  parentBranch,
  parentArchive,
  sourceOwnership,
  matchesCancellation,
  resolvePlanningRoute,
  planningRecord,
} from "../../.agents/skills/spec-trail/scripts/core/routing.mjs";
import { INTEGRATION_VERSION } from "../../.agents/skills/spec-trail/scripts/core/integration-records.mjs";
const exec = promisify(execFile);
const submoduleReads = new Map<string, Promise<void>>();
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
// Bump the version when scanning or indexing semantics change.
export const scanFingerprint = (limits: Limits) =>
  hash(JSON.stringify([20, limits]));
export const documentId = (branch: string, path: string) =>
  hash(`${branch}\0${path}`).slice(0, 32);
const safePath = (s: string) =>
  s.startsWith("docs/project/") &&
  !/[\\\u0000-\u001f\u007f]/.test(s) &&
  s.split("/").every((p) => p && p !== "." && p !== "..");
export function imageMime(b: Buffer): string | undefined {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString()))
    return "image/gif";
  if (
    b.subarray(0, 4).toString() === "RIFF" &&
    b.subarray(8, 12).toString() === "WEBP"
  )
    return "image/webp";
  if (
    b.subarray(4, 8).toString() === "ftyp" &&
    ["avif", "avis"].includes(b.subarray(8, 12).toString())
  )
    return "image/avif";
  if (isSvgImage(b)) return "image/svg+xml";
}
type CollectedData = Pick<
  Snapshot,
  | "integrationBranch"
  | "branches"
  | "routes"
  | "sourceDiagnostics"
  | "integrations"
  | "documents"
  | "documentStorage"
> & {
  documentReader?: GitReader;
  blobs: Map<string, Buffer>;
  unchanged: boolean;
  releaseSource: import("../lib/model.ts").ReleaseSource;
};
export class GitReader {
  directory: string;
  url: string;
  protocol: "https" | "file";
  private transport?: GitTransport;
  signal?: AbortSignal;
  openDocuments?: (
    config: DocumentStorageSource,
    signal: AbortSignal,
  ) => Promise<{
    reader: GitReader;
    repositoryKey: string;
    reauthorize?: () => Promise<void>;
  }>;
  submodule?: (
    url: string,
    commit: string,
    path: string,
    signal: AbortSignal,
    force?: boolean,
    required?: boolean,
  ) => Promise<GitReader>;
  async openSubmodule(
    url: string,
    commit: string,
    path: string,
    signal: AbortSignal,
    force = false,
    required = true,
  ) {
    if (!this.submodule)
      throw new AppError(
        "SUBMODULE_UNAVAILABLE",
        `子模块 ${path} 未配置可用的仓库读取连接。`,
        403,
      );
    return this.submodule(url, commit, path, signal, force, required);
  }
  private initialization?: Promise<void>;
  async initialize(signal: AbortSignal) {
    if (!this.initialization)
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
    await this.initialization;
  }
  async ensureCommit(commit: string, signal: AbortSignal) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
      throw new AppError("SUBMODULE_VERSION", "子模块版本不是固定提交。", 422);
    const previous = submoduleReads.get(this.directory);
    const next = (async () => {
      await previous?.catch(() => {});
      signal.throwIfAborted();
      await this.initialize(signal);
      try {
        if (
          (await this.run(["cat-file", "-t", commit], signal))
            .toString()
            .trim() === "commit"
        )
          return;
      } catch {
        signal.throwIfAborted();
      }
      await this.run(
        ["fetch", "--no-tags", "--no-recurse-submodules", "origin", commit],
        signal,
      );
      if (
        (await this.run(["cat-file", "-t", commit], signal))
          .toString()
          .trim() !== "commit"
      )
        throw new AppError(
          "SUBMODULE_VERSION",
          "子模块指定对象不是提交。",
          422,
        );
    })();
    submoduleReads.set(this.directory, next);
    try {
      await next;
    } finally {
      if (submoduleReads.get(this.directory) === next)
        submoduleReads.delete(this.directory);
    }
  }
  constructor(
    directory: string,
    source: string | GitTransport,
    protocol: "https" | "file" = "https",
  ) {
    this.directory = directory;
    this.url = typeof source === "string" ? source : source.url;
    this.protocol = protocol;
    if (typeof source !== "string") this.transport = source;
    if (/[\x00-\x1f\x7f]/.test(this.url))
      throw new AppError("INVALID_TRANSPORT", "仓库地址不合法。", 400);
    if (protocol === "https" && this.transport) {
      const u = new URL(this.url);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !this.transport.username ||
        /[\x00-\x20\x7f:]/.test(this.transport.username)
      )
        throw new AppError("INVALID_TRANSPORT", "仓库传输配置不合法。", 400);
    }
  }
  private config() {
    const url = this.url.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `[core]\nrepositoryformatversion = 0\nfilemode = true\nbare = true\n[remote "origin"]\nurl = "${url}"\n`;
  }
  async run(
    args: string[],
    signal?: AbortSignal,
    inputLimit = 16 * 1024 * 1024,
    input?: string | Buffer,
  ): Promise<Buffer> {
    signal = AbortSignal.any([
      ...(signal ? [signal] : []),
      ...(this.signal ? [this.signal] : []),
    ]);
    if (signal.aborted)
      throw new AppError("GIT_READ_FAILED", "Git 读取已取消。", 503);
    if (this.protocol === "https" && !this.transport)
      throw new AppError(
        "TOKEN_REQUIRED",
        "请连接自己的代码托管账号后读取仓库。",
        401,
      );
    const config = await readFile(join(this.directory, "config"), "utf8").catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return null;
        throw e;
      },
    );
    if (config !== null && config !== this.config())
      throw new AppError(
        "GIT_CONFIG_UNTRUSTED",
        "仓库缓存配置不兼容，请重新建立个人缓存。",
      );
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
    ])
      if (process.env[key] !== undefined) env[key] = process.env[key];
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
    if (this.transport)
      settings.push([
        `http.${this.url}.extraHeader`,
        this.transport.secret.use(
          (token) =>
            `Authorization: Basic ${Buffer.from(`${this.transport!.username}:${token}`).toString("base64")}`,
        ),
      ]);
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
          maxBuffer: inputLimit,
          timeout: 120_000,
          signal,
        },
      );
      // A killed or failed child closes stdin early; the command promise reports the failure.
      command.child.stdin?.on("error", () => {});
      command.child.stdin?.end(input);
      const r = await command;
      return r.stdout;
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
        throw new AppError(
          "GIT_OUTPUT_LIMIT",
          "Git 读取结果超过展示上限，未返回完整内容。",
          422,
        );
      if (args[0] === "merge-base" && (e as { code?: number }).code === 1)
        return Buffer.from("not-ancestor");
      throw new AppError(
        "GIT_READ_FAILED",
        signal?.aborted
          ? "读取已取消或超时，请重试。"
          : "仓库读取失败，请检查当前连接的权限、网络或存储空间。",
      );
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  }
  async remoteRefs(signal: AbortSignal) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    return (
      await this.run(["ls-remote", "--symref", this.url, "HEAD"], signal)
    ).toString();
  }
  async collect(
    limits: Limits,
    signal: AbortSignal,
    integrationBranch: string,
    cache?: { snapshot: Snapshot; readBlob: (blob: string) => Promise<Buffer> },
    routingAttempt = 0,
  ): Promise<CollectedData> {
    if (!validBranchName(integrationBranch))
      throw new AppError("INVALID_PARAMETER", "请指定有效的集成分支。", 400);
    if (
      cache?.snapshot.scanFingerprint !== scanFingerprint(limits) ||
      cache?.snapshot.integrationBranch !== integrationBranch
    )
      cache = undefined;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      await access(join(this.directory, "HEAD"));
    } catch {
      await this.run(["init", "--bare", "."], signal);
      await writeFile(join(this.directory, "config"), this.config(), {
        mode: 0o600,
      });
      await chmod(join(this.directory, "config"), 0o600);
    }
    // The Store holds its cache writer lock. Retired tags are no longer a
    // source; remove only the old private namespace with expected object IDs.
    const retired = (
      await this.run(
        [
          "for-each-ref",
          "--format=%(objectname)%09%(refname)",
          "refs/openfolio/archive-v2/",
        ],
        signal,
      )
    )
      .toString()
      .trim();
    for (const row of retired ? retired.split("\n") : []) {
      const [oid, ref] = row.split("\t");
      if (
        !/^[a-f0-9]{40,64}$/.test(oid) ||
        !ref?.startsWith("refs/openfolio/archive-v2/")
      )
        throw new AppError(
          "CACHE_INVALID",
          "旧原型缓存引用不合法，请检查缓存。",
          503,
        );
      await this.run(["update-ref", "-d", ref, oid], signal);
    }
    const previous = cache?.snapshot;
    const branches: Branch[] = [];
    const sourceDiagnostics: Diagnostic[] = [];
    let integrations: Snapshot["integrations"] = {
      version: INTEGRATION_VERSION,
      tip: null,
      complete: false,
      records: {},
      issues: [],
      message: "协作来源尚未就绪。",
    };
    let routes: ChangeRoute[] = [];
    let documentStorage: DocumentStorageSource | undefined;
    let documentReader: GitReader | undefined;
    let releaseSource: import("../lib/model.ts").ReleaseSource = {
      branch: null,
      commit: null,
    };
    const diagnostic = (message: string, code = "SETUP_REQUIRED") =>
      sourceDiagnostics.push({ code, message, severity: "warning" });
    const exact = async (names: string[]) => {
      if (!names.length) return new Map<string, string>();
      const rows = (
        await this.run(["ls-remote", "origin", ...names], signal)
      ).toString();
      const requested = new Set(names);
      return new Map(
        rows.split("\n").flatMap((row) => {
          const [commit, ref] = row.split("\t");
          return requested.has(ref) && /^[a-f0-9]{40,64}$/.test(commit)
            ? [[ref, commit] as [string, string]]
            : [];
        }),
      );
    };
    const fetched = new Map<string, string>();
    const fetchBatch = async (
      names: string[],
      advertised: Map<string, string>,
    ) => {
      const refs = names
        .map((name) => `refs/heads/${name}`)
        .filter((ref) => advertised.has(ref));
      if (!refs.length) return false;
      const localRefs = () =>
        this.run(
          [
            "for-each-ref",
            "--format=%(objecttype)%09%(objectname)%09%(refname)",
            ...refs.map((ref) =>
              ref.replace("refs/heads/", "refs/remotes/origin/"),
            ),
          ],
          signal,
        ).then(
          (body) =>
            new Map(
              body
                .toString()
                .trim()
                .split("\n")
                .flatMap((row) => {
                  const [type, commit, ref] = row.split("\t");
                  return type === "commit"
                    ? [
                        [
                          ref.replace("refs/remotes/origin/", "refs/heads/"),
                          commit,
                        ],
                      ]
                    : [];
                }),
            ),
        );
      let local = await localRefs();
      const changed = refs.filter(
        (ref) => local.get(ref) !== advertised.get(ref),
      );
      if (changed.length) {
        // One writer updates all requested refs together; never run concurrent fetches here.
        await this.run(
          [
            "fetch",
            "--atomic",
            "--no-tags",
            "--no-recurse-submodules",
            "origin",
            ...changed.map(
              (ref) =>
                `+${ref}:${ref.replace("refs/heads/", "refs/remotes/origin/")}`,
            ),
          ],
          signal,
        );
        local = await localRefs();
      }
      for (const ref of refs) {
        const commit = local.get(ref);
        if (!commit)
          throw new AppError(
            "GIT_READ_FAILED",
            "远端分支未能读取为有效提交。",
            503,
          );
        fetched.set(ref, commit);
      }
      return changed.length > 0;
    };
    const fetchRef = async (
      remote: string,
      local: string,
      advertised: string,
    ) => {
      const prepared = fetched.get(remote);
      if (prepared) return prepared;
      // Missing live advertisements never consult residual local refs.
      const found = (
        await this.run(
          ["for-each-ref", "--format=%(objectname)%09%(refname)", local],
          signal,
        )
      )
        .toString()
        .trim()
        .split("\n")
        .some((row) => row === `${advertised}\t${local}`);
      if (!found)
        await this.run(
          [
            "fetch",
            "--no-tags",
            "--no-recurse-submodules",
            "origin",
            `+${remote}:${local}`,
          ],
          signal,
        );
      try {
        return (
          await this.run(["rev-parse", "--verify", `${local}^{commit}`], signal)
        )
          .toString()
          .trim();
      } catch (error) {
        if (remote.startsWith("refs/tags/")) return "";
        throw error;
      }
    };
    const source = async (name: string, advertised?: string) => {
      const existing = branches.find((b) => b.name === name);
      if (existing) return existing;
      if (!advertised) return null;
      if (branches.length >= limits.branches)
        throw new AppError(
          "SOURCE_LIMIT",
          "指定来源数量超过配置限制，已保留上次快照。",
        );
      const branch = {
        name,
        commit: await fetchRef(
          `refs/heads/${name}`,
          `refs/remotes/origin/${name}`,
          advertised,
        ),
      };
      branches.push(branch);
      return branch;
    };
    const documents: DocumentRef[] = [],
      blobs = new Map<string, Buffer>();
    let total = 0;
    const sourceTrees = new Map<string, string>();
    const documentKeys = new Set<string>();
    const documentsByPath = new Map<string, DocumentRef>();
    const collectSource = async (
      branch: Branch,
      scope: string[],
      ids?: string[],
      catalogOnly = false,
      external?: GitReader,
    ) => {
      const selectedIds = ids ? new Set(ids) : undefined;
      const selected = (path: string) =>
        (!catalogOnly ||
          !/^docs\/project\/(changes|archive)\//.test(path) ||
          !!changeLocation(path)) &&
        scope.some(
          (prefix) =>
            path === prefix ||
            (prefix.endsWith("/") && path.startsWith(prefix)),
        ) &&
        (!selectedIds ||
          selectedIds.has(
            /^docs\/project\/(?:changes\/|archive\/[^/]{10}-)([a-z0-9-]+)\//.exec(
              path,
            )?.[1] ?? "",
          ));
      const prior = external
        ? previous?.documentStorage
        : previous?.branches.find((b) => b.name === branch.name);
      const priorIds = previous?.routes
        .filter((r) => r.branch === branch.name)
        .map((r) => r.id)
        .sort();
      if (
        cache &&
        prior?.commit === branch.commit &&
        (external
          ? previous?.documentStorage?.repositoryKey ===
              documentStorage?.repositoryKey &&
            previous?.documentStorage?.branch === branch.name
          : (branch.name === integrationBranch) ===
              (branch.name === previous!.integrationBranch) &&
            (!ids ||
              JSON.stringify(ids.toSorted()) === JSON.stringify(priorIds)))
      ) {
        for (const doc of previous!.documents.filter(
          (d) =>
            !!d.source === !!external &&
            d.branch === branch.name &&
            selected(d.path),
        )) {
          signal.throwIfAborted();
          if (documentKeys.has(`${doc.branch}:${doc.path}`)) continue;
          if (documents.length >= limits.documents)
            throw new AppError(
              "SOURCE_LIMIT",
              "文档条目超过配置限制，已保留上次快照。",
            );
          documents.push(doc);
          documentKeys.add(`${doc.branch}:${doc.path}`);
          documentsByPath.set(`${doc.branch}:${doc.path}`, doc);
          if (
            doc.kind === "unsupported" ||
            doc.diagnostics.some((d) =>
              ["FILE_MODE", "FILE_SIZE"].includes(d.code),
            ) ||
            blobs.has(doc.blob)
          )
            continue;
          total += doc.bytes;
          if (total > limits.totalBytes)
            throw new AppError(
              "SOURCE_LIMIT",
              "正文总量超过配置限制，已保留上次快照。",
            );
          blobs.set(
            doc.blob,
            await cache
              .readBlob(doc.blob)
              .catch(() =>
                (external ?? this).run(
                  ["cat-file", "blob", doc.blob],
                  signal,
                  doc.bytes + 1024,
                ),
              ),
          );
        }
        return;
      }
      const treeKey = `${branch.name}:${branch.commit}`;
      const raw =
        sourceTrees.get(treeKey) ??
        (
          await (external ?? this).run(
            [
              "ls-tree",
              "-rlz",
              "--full-tree",
              branch.commit,
              "--",
              ...scope.map((path) =>
                external ? path.slice("docs/project/".length) : path,
              ),
            ],
            signal,
          )
        ).toString("utf8");
      if (scope.includes("docs/project/")) sourceTrees.set(treeKey, raw);
      const pendingDocuments: DocumentRef[] = [];
      const needed = new Map<string, number>();
      for (const row of raw.split("\0")) {
        if (!row) continue;
        const tab = row.indexOf("\t"),
          [mode, kind, blob, sizeText] = row.slice(0, tab).trim().split(/\s+/),
          path = (external ? "docs/project/" : "") + row.slice(tab + 1);
        if (!safePath(path)) continue;
        if (!selected(path) || documentKeys.has(`${branch.name}:${path}`))
          continue;
        if (documents.length >= limits.documents)
          throw new AppError(
            "SOURCE_LIMIT",
            "文档条目超过配置限制，已保留上次快照。",
          );
        const doc: DocumentRef = {
          id: documentId(
            external
              ? documentStorage!.repositoryKey + ":" + branch.name
              : branch.name,
            path,
          ),
          branch: branch.name,
          commit: branch.commit,
          path,
          blob,
          bytes: 0,
          kind: path.endsWith(".md")
            ? "markdown"
            : path.endsWith(".json")
              ? "json"
              : /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path)
                ? "image"
                : "unsupported",
          title: path.split("/").at(-1)!,
          headings: [],
          readable: false,
          diagnostics: [],
          ...(external ? { source: "documents" as const } : {}),
        };
        documents.push(doc);
        documentKeys.add(`${branch.name}:${path}`);
        documentsByPath.set(`${branch.name}:${path}`, doc);
        if (kind !== "blob" || !["100644", "100755"].includes(mode)) {
          doc.diagnostics.push({
            code: "FILE_MODE",
            message: "符号链接和子模块不参与文档读取。",
            path,
            severity: "warning",
          });
          continue;
        }
        if (doc.kind === "unsupported") continue;
        const size = Number(sizeText);
        doc.bytes = size;
        const max =
          doc.kind === "markdown"
            ? limits.markdownBytes
            : doc.kind === "json"
              ? limits.jsonBytes
              : limits.imageBytes;
        if (!Number.isSafeInteger(size) || size > max) {
          doc.diagnostics.push({
            code: "FILE_SIZE",
            message: "文件超过预览大小限制。",
            path,
            severity: "warning",
          });
          continue;
        }
        if (!blobs.has(blob) && !needed.has(blob)) {
          total += size;
          if (total > limits.totalBytes)
            throw new AppError(
              "SOURCE_LIMIT",
              "正文总量超过配置限制，已保留上次快照。",
            );
          needed.set(blob, size);
        }
        pendingDocuments.push(doc);
      }
      for (const [blob, body] of await readBlobs(
        external ?? this,
        needed,
        signal,
      ))
        blobs.set(blob, body);
      for (const doc of pendingDocuments) {
        const { blob, path } = doc;
        const buffer = blobs.get(blob)!;
        if (doc.kind === "image") {
          doc.mime = imageMime(buffer);
          doc.readable = !!doc.mime;
          if (!doc.readable)
            doc.diagnostics.push({
              code: "IMAGE_FORMAT",
              message:
                "图片格式无效或不受支持；SVG 需为 UTF-8 XML，且不含 DTD 或处理指令。",
              path,
              severity: "warning",
            });
        } else {
          try {
            const body = new TextDecoder("utf-8", { fatal: true }).decode(
              buffer,
            );
            if (doc.kind === "markdown") {
              const info = inspectMarkdown(body);
              doc.title =
                info.title ??
                path
                  .replace(/^docs\/project\/specs\//, "")
                  .replace(/\/spec.md$/, "");
              doc.headings = info.headings;
            }
            doc.readable = true;
          } catch {
            doc.diagnostics.push({
              code: "TEXT_ENCODING",
              message: "文件不是有效 UTF-8 文本。",
              path,
              severity: "warning",
            });
          }
        }
      }
    };
    const readJson = (branch: string, path: string) => {
      const doc = documentsByPath.get(`${branch}:${path}`);
      if (!doc?.readable) throw Error(`无法读取 ${branch}:${path}`);
      return JSON.parse(blobs.get(doc.blob)!.toString());
    };
    const finish = () => {
      branches.sort((a, b) => a.name.localeCompare(b.name));
      const same =
        previous &&
        previous.integrationBranch === integrationBranch &&
        JSON.stringify(previous.branches) === JSON.stringify(branches) &&
        JSON.stringify(previous.routes) === JSON.stringify(routes) &&
        JSON.stringify(previous.documentStorage) ===
          JSON.stringify(documentStorage) &&
        JSON.stringify(previous.releaseSource) ===
          JSON.stringify(releaseSource) &&
        JSON.stringify(previous.sourceDiagnostics) ===
          JSON.stringify(sourceDiagnostics);
      return {
        integrationBranch,
        releaseSource,
        branches,
        routes,
        sourceDiagnostics,
        integrations,
        ...(documentStorage ? { documentStorage, documentReader } : {}),
        documents,
        blobs,
        unchanged: !!same,
      };
    };
    const documentProbe = async (config: DocumentStorageSource) => {
      let opened:
        | Awaited<ReturnType<NonNullable<GitReader["openDocuments"]>>>
        | undefined;
      try {
        if (!this.openDocuments)
          throw new AppError(
            "DOCUMENT_SOURCE_UNAVAILABLE",
            "未配置独立文档仓库读取连接。",
            403,
          );
        opened = await this.openDocuments(config, signal);
        const reader = opened.reader;
        await reader.initialize(signal);
        const ref = `refs/heads/${config.branch}`;
        const [commit, branch] = (
          await reader.run(["ls-remote", "origin", ref], signal)
        )
          .toString()
          .trim()
          .split("\t");
        if (branch !== ref || !/^[a-f0-9]{40,64}$/.test(commit))
          throw new AppError(
            "DOCUMENT_BRANCH_MISSING",
            "独立文档仓库的配置分支不存在。",
            404,
          );
        return { opened, commit, ref };
      } catch (error) {
        return { opened, error };
      }
    };
    const cachedDocumentSource = previous?.documentStorage;
    // Speculate only on the previously authorized connection. The current
    // workflow must still select the same source before using the result.
    const cachedDocumentProbe =
      cachedDocumentSource?.commit &&
      cachedDocumentSource.repositoryKey &&
      !cachedDocumentSource.message
        ? documentProbe(cachedDocumentSource)
        : undefined;
    const collaborationRef = `refs/heads/${integrationBranch}`;
    const initialRefs = new Set([collaborationRef]);
    if (cachedDocumentProbe && previous) {
      if (previous.releaseSource?.branch)
        initialRefs.add(`refs/heads/${previous.releaseSource.branch}`);
      for (const { name } of previous.branches)
        initialRefs.add(`refs/heads/${name}`);
      for (const route of previous.routes)
        if (route.kind === "target" && route.ownerBranch)
          initialRefs.add(`refs/heads/${route.ownerBranch}`);
    }
    const initial = await exact([...initialRefs]);
    const collab = await source(
      integrationBranch,
      initial.get(collaborationRef),
    );
    if (!collab) {
      diagnostic(`集成分支 ${integrationBranch} 不存在，请修复 Setup。`);
      return finish();
    }
    await collectSource(collab, ["docs/project/workflow.json"]);
    let workflow;
    let invalidDocumentConfig = false;
    try {
      const config = readJson(collab.name, "docs/project/workflow.json");
      const parsed = workflowCoreSchema.safeParse(config);
      workflow = parsed.success
        ? parsed.data
        : workflowCoreSchema.parse(codeWorkflowValue(config));
      invalidDocumentConfig = !parsed.success;
      if (workflow.integrationBranch !== integrationBranch) throw Error();
    } catch {
      diagnostic(
        "所选集成分支与 workflow.json 配置不一致或配置无效，请修复 Setup。",
      );
      return finish();
    }
    await collectSource(
      collab,
      [
        workflow.changeStorage || invalidDocumentConfig
          ? "docs/project/specs/"
          : "docs/project/",
      ],
      undefined,
      true,
    );
    releaseSource = { branch: workflow.releaseBranch, commit: null };
    if (invalidDocumentConfig) {
      sourceDiagnostics.push({
        code: "DOCUMENT_STORAGE",
        severity: "warning",
        message: "独立文档仓库配置无效，请检查 changeStorage。",
        path: "docs/project/workflow.json",
      });
      return finish();
    }
    // PR records determine integrations after the known Change catalog is loaded.
    // Fetch complete Git history so PR ancestry and immutable diffs can be verified.
    if (
      (await this.run(["rev-parse", "--is-shallow-repository"], signal))
        .toString()
        .trim() === "true"
    ) {
      await this.run(
        [
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          "--unshallow",
          "origin",
          `refs/heads/${integrationBranch}`,
        ],
        signal,
      );
    }
    integrations.tip = collab.commit;
    if (workflow.changeStorage) {
      documentStorage = { ...workflow.changeStorage };
      const priorStorage = cache?.snapshot.documentStorage;
      const priorKey =
        priorStorage?.repository === documentStorage.repository &&
        priorStorage.branch === documentStorage.branch
          ? priorStorage.repositoryKey
          : undefined;
      let opened:
        | Awaited<ReturnType<NonNullable<GitReader["openDocuments"]>>>
        | undefined;
      try {
        const probe =
          cachedDocumentProbe &&
          priorStorage?.repository === documentStorage.repository &&
          priorStorage.branch === documentStorage.branch
            ? await cachedDocumentProbe
            : await documentProbe({
                ...documentStorage,
                repositoryKey: priorKey,
              });
        opened = probe.opened;
        if ("error" in probe) throw probe.error;
        const reader = probe.opened.reader;
        const branchRef = probe.ref;
        const tracking = `refs/remotes/origin/${documentStorage.branch}`;
        const existing = (
          await reader.run(
            ["for-each-ref", "--format=%(objectname)", tracking],
            signal,
          )
        )
          .toString()
          .trim();
        if (existing !== probe.commit)
          await reader.run(
            [
              "fetch",
              "--no-tags",
              "--no-recurse-submodules",
              "origin",
              `+${branchRef}:${tracking}`,
            ],
            signal,
          );
        const commit = (
          await reader.run(["rev-parse", `${tracking}^{commit}`], signal)
        )
          .toString()
          .trim();
        const root = (await reader.run(["ls-tree", "-z", commit], signal))
          .toString()
          .split("\0")
          .filter(Boolean);
        if (
          root.some(
            (row) => !/^040000 tree [a-f0-9]+\t(?:changes|archive)$/.test(row),
          )
        )
          throw new AppError(
            "DOCUMENT_LAYOUT",
            "独立文档仓库根目录只接受 changes/ 和 archive/。",
            422,
          );
        Object.assign(documentStorage, {
          repositoryKey: probe.opened.repositoryKey,
          commit,
        });
        documentReader = reader;
      } catch (error) {
        signal.throwIfAborted();
        if (
          error instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(error.code)
        )
          throw error;
        if (
          error instanceof AppError &&
          error.code === "GIT_READ_FAILED" &&
          opened?.reauthorize
        ) {
          const authorized = await opened.reauthorize().then(
            () => true,
            (authorizationError) => {
              if (
                authorizationError instanceof AppError &&
                ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(
                  authorizationError.code,
                )
              )
                throw authorizationError;
              return false;
            },
          );
          if (
            authorized &&
            priorStorage?.commit &&
            priorStorage.repositoryKey === opened.repositoryKey &&
            priorStorage.repository === documentStorage.repository &&
            priorStorage.branch === documentStorage.branch &&
            (await opened.reader
              .run(
                ["cat-file", "-e", priorStorage.commit + "^{commit}"],
                signal,
              )
              .then(
                () => true,
                () => false,
              ))
          ) {
            Object.assign(documentStorage, {
              repositoryKey: opened.repositoryKey,
              commit: priorStorage.commit,
            });
            documentReader = opened.reader;
          }
        }
        documentStorage.message = documentReader
          ? "独立文档仓库刷新失败，暂时显示上次已读取的文档提交。"
          : error instanceof AppError && error.code.startsWith("DOCUMENT_")
            ? error.message
            : "独立文档仓库暂不可读取，请检查当前 Token 权限与远端分支。";
      }
      const archivedCandidates = new Map<string, string>();
      const cancelledWithPreviews = new Set<string>();
      if (documentReader && documentStorage.commit) {
        const branch = documentStorage.branch;
        await collectSource(
          { name: branch, commit: documentStorage.commit },
          ["docs/project/changes/", "docs/project/archive/"],
          undefined,
          false,
          documentReader,
        );
        const entries = documents
          .filter((d) => d.source === "documents")
          .flatMap((d) => {
            const path = d.path.slice("docs/project/".length);
            const location = changeLocation(path, true);
            if (!location) return [];
            try {
              const state = readJson(d.branch, d.path);
              if (
                location.archived &&
                state.status === "completed" &&
                typeof state.closure?.archive?.codeCommit === "string"
              )
                archivedCandidates.set(
                  location.id,
                  state.closure.archive.codeCommit,
                );
              if (
                location.archived &&
                state.status === "cancelled" &&
                Array.isArray(state.previews) &&
                state.previews.length
              )
                cancelledWithPreviews.add(location.id);
              return [{ path, state }];
            } catch {
              return [{ path, state: null, error: "文档 JSON 不可读。" }];
            }
          });
        routes = routeCatalog(
          entries,
          integrationBranch,
          workflow.releaseBranch,
          true,
        ).map((route) => ({
          ...route,
          entryPath: "docs/project/" + route.entryPath,
          ownerBranch: route.branch ?? undefined,
          branch: route.errors.length ? null : branch,
        }));
      }
      // Integrated archive candidates are reachable from the collaboration
      // tip. Keep live owners, parent targets, and archives awaiting code.
      const parentIds = new Set(
        routes.flatMap((route) => (route.parent ? [route.parent] : [])),
      );
      const integrated = archivedCandidates.size
        ? await this.run(["rev-list", collab.commit], signal)
            .then((body) => new Set(body.toString().trim().split("\n")))
            .catch(() => {
              signal.throwIfAborted();
              return new Set<string>();
            })
        : new Set<string>();
      const names = [
        ...new Set([
          workflow.releaseBranch,
          ...routes.flatMap((route) => {
            if (!route.ownerBranch || route.ownerBranch === integrationBranch)
              return [];
            const candidate = archivedCandidates.get(route.id);
            return route.kind === "target" ||
              parentIds.has(route.id) ||
              cancelledWithPreviews.has(route.id) ||
              (candidate && !integrated.has(candidate))
              ? [route.ownerBranch]
              : [];
          }),
        ]),
      ];
      const codeRefs = names.map((name) => `refs/heads/${name}`);
      const sameHeads =
        cachedDocumentSource?.commit &&
        !documentStorage.message &&
        documentStorage.commit === cachedDocumentSource.commit &&
        documentStorage.repositoryKey === cachedDocumentSource.repositoryKey &&
        documentStorage.branch === cachedDocumentSource.branch &&
        collab.commit === previous?.integrations.tip;
      const available =
        sameHeads && codeRefs.every((ref) => initialRefs.has(ref))
          ? initial
          : await exact([collaborationRef, ...codeRefs]);
      const collaborationUnchanged =
        available.get(collaborationRef) === collab.commit;
      const fetchedCode =
        collaborationUnchanged && (await fetchBatch(names, available));
      if (
        !collaborationUnchanged ||
        (fetchedCode &&
          (await exact([collaborationRef])).get(collaborationRef) !==
            collab.commit)
      ) {
        if (routingAttempt < 2)
          return this.collect(
            limits,
            signal,
            integrationBranch,
            cache,
            routingAttempt + 1,
          );
        throw new AppError(
          "SOURCE_CHANGED",
          "协作入口在读取中持续变化，请重试。",
          503,
        );
      }
      for (const name of names)
        await source(name, available.get(`refs/heads/${name}`));
      releaseSource.commit =
        fetched.get(`refs/heads/${workflow.releaseBranch}`) ?? null;
      if (!releaseSource.commit)
        releaseSource.message = "发布分支尚不存在，发布结果待核实。";
      return finish();
    }
    routes = routeCatalog(
      documents
        .filter((d) => d.branch === integrationBranch && changeLocation(d.path))
        .map((d) => {
          try {
            return { path: d.path, state: readJson(d.branch, d.path) };
          } catch {
            return { path: d.path, state: null, error: "入口 JSON 不可读。" };
          }
        }),
      integrationBranch,
      workflow.releaseBranch,
    ) as ChangeRoute[];
    const routingIdentity = JSON.stringify(routes);
    const centralIds = routes
      .filter((r) => r.branch === integrationBranch && !r.errors.length)
      .map((r) => r.id);
    if (centralIds.length)
      await collectSource(
        collab,
        ["docs/project/changes/", "docs/project/archive/"],
        centralIds,
      );
    const targets = [
      ...new Set(
        routes
          .filter((r) => r.kind === "target" && !r.errors.length)
          .map((r) => r.branch!),
      ),
    ].sort();
    if (targets.length + branches.length > limits.branches)
      throw new AppError(
        "SOURCE_LIMIT",
        "指定来源数量超过配置限制，已保留上次快照。",
      );
    const releaseRef = `refs/heads/${workflow.releaseBranch}`;
    let refs = new Map<string, string>();
    try {
      refs = await exact([
        releaseRef,
        ...targets.map((name) => `refs/heads/${name}`),
      ]);
    } catch (error) {
      signal.throwIfAborted();
      if (targets.length) throw error;
      releaseSource.message = "发布分支暂不可读取，发布结果待核实。";
    }
    try {
      await fetchBatch([workflow.releaseBranch, ...targets], refs);
      releaseSource.commit = fetched.get(releaseRef) ?? null;
      if (!releaseSource.commit && !releaseSource.message)
        releaseSource.message = "发布分支尚不存在，发布结果待核实。";
    } catch (error) {
      signal.throwIfAborted();
      if (!refs.has(releaseRef)) throw error;
      // The optional release source must not prevent readable working sources from loading.
      // Retry only the required sources as one batch, preserving the old failure boundary.
      releaseSource.message = "发布分支暂不可读取，发布结果待核实。";
      await fetchBatch(targets, refs);
    }
    const parentIds = new Set(
      routes
        .filter((r) => r.kind === "target")
        .map((r) => r.parent)
        .filter(Boolean),
    );
    const parentNames = new Set(
      routes
        .filter((r) => parentIds.has(r.id) && r.kind === "target")
        .map((r) => r.branch!),
    );
    const catalogAt = async (commit: string, entries: boolean, id?: string) => {
      const rows = (
        await this.run(
          [
            "ls-tree",
            "-rlz",
            "--full-tree",
            commit,
            "--",
            "docs/project/workflow.json",
            ...(entries
              ? ["docs/project/changes/", "docs/project/archive/"]
              : []),
          ],
          signal,
        )
      )
        .toString()
        .split("\0");
      let config: unknown;
      const records: { path: string; state: unknown; error?: string }[] = [];
      for (const row of rows) {
        const tab = row.indexOf("\t");
        if (tab < 0) continue;
        const path = row.slice(tab + 1),
          isConfig = path === "docs/project/workflow.json";
        const location = changeLocation(path);
        if (!isConfig && (!location || (id && location.id !== id))) continue;
        if (id && isConfig) continue;
        const [mode, kind, blob, size] = row.slice(0, tab).trim().split(/\s+/);
        let state: unknown = null,
          error;
        try {
          if (
            kind !== "blob" ||
            !["100644", "100755"].includes(mode) ||
            !Number.isSafeInteger(Number(size)) ||
            Number(size) > limits.jsonBytes
          )
            throw Error();
          const cached = blobs.get(blob);
          state = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              cached ??
                (await this.run(
                  ["cat-file", "blob", blob],
                  signal,
                  limits.jsonBytes + 1024,
                )),
            ),
          );
        } catch {
          error = "入口 JSON 不可读。";
        }
        if (isConfig) config = state;
        else records.push({ path, state, ...(error ? { error } : {}) });
      }
      return { config, records };
    };
    const loadTargets = async (names: string[], parents = false) => {
      for (const name of names) {
        const targetRoutes = routes.filter(
          (r) => r.branch === name && !r.errors.length,
        );
        if (!targetRoutes.length) continue;
        const target = await source(name, refs.get(`refs/heads/${name}`));
        const ids = targetRoutes.map((r) => r.id);
        if (parents)
          ids.push(
            ...routes
              .filter((r) => r.parent && ids.includes(r.parent))
              .map((r) => r.id),
          );
        if (target)
          await collectSource(
            target,
            ["docs/project/changes/", "docs/project/archive/"],
            ids,
          );
        // Residual tracking metadata is evidence of prior ownership only. It is
        // never collected or served as a current source after remote deletion.
        const trackingRef = `refs/remotes/origin/${name}`;
        const trackingCommit = target
          ? undefined
          : (
              await this.run(
                [
                  "for-each-ref",
                  "--format=%(objectname)%09%(refname)",
                  trackingRef,
                ],
                signal,
              )
            )
              .toString()
              .trim()
              .split("\n")
              .flatMap((row) => {
                const [commit, ref] = row.split("\t");
                return ref === trackingRef ? [commit] : [];
              })[0];
        for (const route of targetRoutes) {
          const previousGroup = previous?.changes.find(
            (group) => group.id === route.id,
          );
          const wasOwned = previousGroup?.candidates.some(
            (candidate) =>
              candidate.key === previousGroup.primary &&
              candidate.branch === name &&
              candidate.owner === name,
          );
          const ownership = sourceOwnership(
            sourceRecords(name),
            route.id,
            name,
          );
          const entry = sourceRecords(integrationBranch).find(
            (row) => row.id === route.id,
          );
          const workRecord = sourceRecords(name).find(
            (row) => row.id === route.id,
          );
          if (
            target &&
            [entry?.state?.status, workRecord?.state?.status].includes(
              "cancelled",
            ) &&
            (ownership !== "owned" ||
              !matchesCancellation(entry?.state, workRecord))
          ) {
            route.errors.push("协作分支的取消标记与工作分支归档不一致。");
            continue;
          }
          const historicalOwnership = trackingCommit
            ? sourceOwnership(
                (await catalogAt(trackingCommit, true, route.id)).records.map(
                  (row) => ({
                    ...changeLocation(row.path)!,
                    ...row,
                  }),
                ),
                route.id,
                name,
              )
            : "unclaimed";
          if (!target && (wasOwned || historicalOwnership !== "unclaimed")) {
            route.errors.push(
              `登记的远端工作分支 ${name} 不存在；不采用集中旧副本。`,
            );
            continue;
          }
          const resolved = resolvePlanningRoute(
            route,
            entry?.state,
            ownership,
            integrationBranch,
          );
          Object.assign(route, resolved);
          if (route.kind === "planning")
            await collectSource(collab, ["docs/project/changes/"], [route.id]);
          else if (!target)
            route.errors.push(
              `登记的远端工作分支 ${name} 不存在；不采用集中旧副本。`,
            );
        }
      }
    };
    const sourceRecords = (name: string) =>
      documents.flatMap((d) => {
        const location = changeLocation(d.path);
        if (d.branch !== name || !location) return [];
        try {
          return [
            {
              ...location,
              path: d.path,
              state: readJson(name, d.path),
              error: undefined as string | undefined,
            },
          ];
        } catch {
          return [
            {
              ...location,
              path: d.path,
              state: null,
              error: "来源 JSON 不可读",
            },
          ];
        }
      });
    await loadTargets([...parentNames], true);
    for (const route of routes.filter(
      (r) => r.kind === "target" && r.parent && !r.errors.length,
    )) {
      try {
        const parentRoute = routes.find((r) => r.id === route.parent);
        const centralChild = sourceRecords(integrationBranch).find(
          (row) => row.id === route.id,
        )?.state;
        if (centralChild?.status === "cancelled") continue;
        if (
          parentRoute?.kind === "planning" &&
          planningRecord(centralChild) &&
          !refs.has(`refs/heads/${route.branch}`)
        )
          continue;
        if (
          !parentRoute?.branch ||
          parentRoute.parent ||
          parentRoute.errors.length
        )
          throw Error("父 Change 来源不可读或存在嵌套关系。");
        const parentRows = sourceRecords(parentRoute.branch).filter(
          (r) => r.id === route.parent,
        );
        if (parentRows.length !== 1) throw Error("父 Change 来源不唯一。");
        const parent = changeSchema.parse(parentRows[0].state);
        const child = sourceRecords(integrationBranch).find(
          (r) => r.id === route.id,
        )!.state;
        parentBranch(child, parent, integrationBranch, workflow.releaseBranch);
        const archive = parentArchive(
          sourceRecords(parentRoute.branch),
          child,
          parent,
        );
        if (archive) {
          changeSchema.parse(archive.state);
          route.ownerBranch = route.branch!;
          route.branch = parentRoute.branch;
          route.kind = "archive";
        }
      } catch (error) {
        route.errors.push(
          error instanceof Error ? error.message : "父 Change 归档无法读取。",
        );
      }
    }
    await loadTargets(targets.filter((name) => !parentNames.has(name)));
    // Recheck only the selected collaboration source and its routing.
    const finalCollabCommit = (
      await exact([`refs/heads/${integrationBranch}`])
    ).get(`refs/heads/${integrationBranch}`);
    let changed = !finalCollabCommit;
    if (!changed && finalCollabCommit !== collab.commit) {
      const commit = await fetchRef(
        `refs/heads/${collab.name}`,
        `refs/remotes/origin/${collab.name}`,
        finalCollabCommit!,
      );
      const current = await catalogAt(commit, true),
        probe = workflowCoreSchema.safeParse(current.config);
      changed =
        !probe.success ||
        JSON.stringify(probe.data) !== JSON.stringify(workflow) ||
        JSON.stringify(
          routeCatalog(
            current.records,
            integrationBranch,
            workflow.releaseBranch,
          ),
        ) !== routingIdentity;
    }
    if (changed) {
      if (routingAttempt < 2)
        return this.collect(
          limits,
          signal,
          integrationBranch,
          cache,
          routingAttempt + 1,
        );
      throw new AppError(
        "SOURCE_CHANGED",
        "协作入口或配置在读取中持续变化，请重试；上次快照已保留。",
      );
    }
    return finish();
  }
  // Inspect additions across all parents: merge resolutions can introduce records too.
  // Group active and archived paths by stable ID so moving a Change never resets it.
  // 首次加入 change.json 的时间与作者；作者邮箱仅供服务端识别身份与显示名。
  async changeCreations(
    commits: string[],
    signal?: AbortSignal,
    external = false,
  ) {
    const created = new Map<
      string,
      { time: number; author: { name: string; email: string } }
    >();
    if (!commits.length) return created;
    const history = await this.run(
      [
        "log",
        "--full-history",
        "--root",
        "-m",
        "--no-renames",
        "--diff-filter=A",
        "--format=%x00%ct%x00%an%x00%ae",
        "--name-only",
        ...new Set(commits),
        "--",
        ...["changes", "archive"].map(
          (name) => (external ? "" : "docs/project/") + name,
        ),
      ],
      signal,
    );
    let time = NaN,
      author = { name: "", email: "" };
    for (const line of history.toString().split("\n")) {
      if (line.startsWith("\0")) {
        const [, seconds, name = "", email = ""] = line.split("\0");
        time = Number(seconds) * 1000;
        author = { name, email };
        continue;
      }
      const location = changeLocation(line, external);
      if (!location || !Number.isFinite(time)) continue;
      const prior = created.get(location.id);
      if (!prior || time < prior.time)
        created.set(location.id, { time, author });
    }
    return created;
  }
  // Batch by source tip, restricting each Change to its own readable history.
  // Merge-only operators are not authors; underlying ordinary commits remain.
  async changeParticipants(
    sources: ReadonlyMap<string, string[]>,
    signal?: AbortSignal,
    external = false,
  ) {
    const authors = new Map<
      string,
      Map<string, { time: number; author: { name: string; email: string } }>
    >();
    const tips = new Map<string, Set<string>>();
    for (const [id, commits] of sources)
      for (const commit of commits) {
        const ids = tips.get(commit) ?? new Set<string>();
        ids.add(id);
        tips.set(commit, ids);
      }
    for (const [commit, ids] of tips) {
      const history = await this.run(
        [
          "log",
          "--full-history",
          "--no-merges",
          "--no-renames",
          "-z",
          "--format=%x00%H%x00%ct%x00%an%x00%ae%x00",
          "--name-only",
          commit,
          "--",
          ...["changes", "archive"].map(
            (name) => (external ? "" : "docs/project/") + name,
          ),
        ],
        signal,
      );
      for (const section of history
        .toString()
        .split(/\0(?=[a-f0-9]{40,64}\0)/)
        .slice(1)) {
        const [, seconds, name, email, ...paths] = section.split("\0");
        const time = Number(seconds) * 1000;
        if (!Number.isFinite(time)) continue;
        for (const path of paths) {
          const match =
            /^docs\/project\/(?:changes\/|archive\/\d{4}-\d{2}-\d{2}-)([a-z0-9]+(?:-[a-z0-9]+)*)\/.+/.exec(
              (external ? "docs/project/" : "") + path.replace(/^\n/, ""),
            );
          if (!match || !ids.has(match[1])) continue;
          const members = authors.get(match[1]) ?? new Map();
          authors.set(match[1], members);
          const key = email.trim().toLowerCase() || name.trim();
          const prior = members.get(key);
          if (!prior || time < prior.time)
            members.set(key, { time, author: { name, email } });
        }
      }
    }
    return new Map(
      [...authors].map(([id, members]) => [id, [...members.values()]]),
    );
  }
  async ancestor(base: string, tip: string, signal?: AbortSignal) {
    if (base === tip) return true;
    try {
      return (
        (await this.run(["merge-base", "--is-ancestor", base, tip], signal))
          .length === 0
      );
    } catch {
      return false;
    }
  }
}
