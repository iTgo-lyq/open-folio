import "server-only";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  DocumentRef,
  DocumentStorageSource,
  Limits,
  ProjectConfig,
  PullRequestInfo,
  Snapshot,
} from "../lib/model.ts";
import { AppError, publicError } from "./errors.ts";
import { GitReader, hash, scanFingerprint } from "./git.ts";
import { collectRegisteredPrUrls, indexSpecs, indexTrails } from "./trails.ts";

const snapshotPattern = /^[a-f0-9-]{36}$/;

type RefreshContext = {
  signal: AbortSignal;
  beforePublish: () => Promise<void>;
  resolvePullRequests?: (urls: string[]) => Promise<Map<string, PullRequestInfo>>;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

async function atomic(path: string, data: string | Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export function sanitizeEmbedUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const u = new URL(input);
    if (u.username || u.password) return undefined;
    if (u.protocol === "https:") return u.href;
    if (
      u.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    ) {
      return u.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function sanitizePullMap(
  raw: Map<string, PullRequestInfo>,
): Map<string, PullRequestInfo> {
  const clean = new Map<string, PullRequestInfo>();
  for (const [k, pr] of raw) {
    const embedUrl = sanitizeEmbedUrl(pr.embedUrl);
    clean.set(k, {
      ...pr,
      embedUrl,
    });
  }
  return clean;
}

function withoutDocuments(
  snapshot: Snapshot,
  storage: DocumentStorageSource,
): Snapshot {
  const message =
    "独立文档仓库暂不可读取，请检查当前 Token 权限或重新读取项目。";
  return {
    ...snapshot,
    documentStorage: {
      repository: storage.repository,
      branch: storage.branch,
      message,
    },
    documents: snapshot.documents.filter((d) => d.source === "code"),
    topics: [],
    changes: [],
    spikes: [],
    specRelatedTrails: {},
    diagnostics: [
      ...snapshot.diagnostics.filter((row) => row.code !== "DOCUMENT_STORAGE"),
      {
        code: "DOCUMENT_STORAGE",
        severity: "warning",
        message,
      },
    ],
  };
}

const storeGlobals = globalThis as typeof globalThis & {
  folioStorePendingV2?: Map<string, Promise<Snapshot>>;
  folioStoreErrorsV2?: Map<string, { code: string; message: string; at: string }>;
};

export class SnapshotStore {
  readonly root: string;
  readonly cacheIdentity: string;
  private readerFactory: (directory: string, project: ProjectConfig) => GitReader;
  private authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>;
  private lock?: Promise<void>;

  constructor(
    root: string,
    readerFactory: (directory: string, project: ProjectConfig) => GitReader,
    cacheIdentity: string,
    authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>,
  ) {
    this.root = root;
    this.readerFactory = readerFactory;
    this.cacheIdentity = cacheIdentity;
    this.authorizeDocuments = authorizeDocuments;
  }

  private storeKey() {
    return `${this.root}/${this.cacheIdentity}`;
  }

  private pendingMap() {
    return (storeGlobals.folioStorePendingV2 ??= new Map());
  }

  private errorMap() {
    return (storeGlobals.folioStoreErrorsV2 ??= new Map());
  }

  directory() {
    return join(this.root, this.cacheIdentity);
  }

  private async acquire() {
    if (!this.lock) {
      this.lock = (async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        const path = join(this.root, "writer.lock");
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const f = await open(path, "wx", 0o600);
            await f.writeFile(String(process.pid));
            await f.close();
            return;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
            const pid = Number(await readFile(path, "utf8").catch(() => ""));
            if (pid === process.pid) return;
            if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) {
              throw new AppError(
                "STORE_LOCKED",
                "数据目录正由其他服务占用，请保持单实例运行。",
                503,
              );
            }
            await unlink(path).catch(() => {});
          }
        }
      })().catch((e) => {
        this.lock = undefined;
        throw e;
      });
    }
    await this.lock;
  }

  async currentId(): Promise<string | null> {
    try {
      const raw = JSON.parse(
        await readFile(join(this.directory(), "current.json"), "utf8"),
      ) as { id?: string };
      return raw.id && snapshotPattern.test(raw.id) ? raw.id : null;
    } catch {
      return null;
    }
  }

  async loadSnapshot(snapshotId?: string): Promise<Snapshot | null> {
    const id = snapshotId ?? (await this.currentId());
    if (!id) return null;
    if (!snapshotPattern.test(id)) {
      throw new AppError("INVALID_SNAPSHOT", "快照标识不合法。", 400);
    }
    try {
      const raw = await readFile(
        join(this.directory(), "snapshots", `${id}.json`),
        "utf8",
      );
      return JSON.parse(raw) as Snapshot;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        if (snapshotId) {
          throw new AppError(
            "SNAPSHOT_EXPIRED",
            "该快照已过期或被清理，请刷新读取最新版本。",
            410,
          );
        }
        return null;
      }
      throw new AppError("SNAPSHOT_UNREADABLE", "无法读取已缓存快照。", 503);
    }
  }

  private async authorizedSnapshot(snapshot: Snapshot): Promise<Snapshot> {
    if (!this.authorizeDocuments || snapshot.documentStorage.message) {
      return snapshot;
    }
    try {
      await this.authorizeDocuments(snapshot.documentStorage);
      return snapshot;
    } catch (e) {
      if (
        e instanceof AppError &&
        ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(e.code)
      ) {
        throw e;
      }
      return withoutDocuments(snapshot, snapshot.documentStorage);
    }
  }

  async workbench(snapshotId?: string) {
    const raw = await this.loadSnapshot(snapshotId);
    const snapshot = raw ? await this.authorizedSnapshot(raw) : null;
    const key = this.storeKey();
    const lastError = this.errorMap().get(key);
    return {
      snapshot,
      refresh: {
        refreshing: this.pendingMap().has(key),
        checkedAt: snapshot?.checkedAt ?? snapshot?.capturedAt,
        error: lastError?.message,
        errorCode: lastError?.code,
      },
    };
  }

  async document(
    docId: string,
    snapshotId: string,
  ): Promise<{ document: DocumentRef; body: Buffer }> {
    const raw = await this.loadSnapshot(snapshotId);
    if (!raw) {
      throw new AppError("SNAPSHOT_EXPIRED", "指定快照不存在，请刷新。", 410);
    }
    const snapshot = await this.authorizedSnapshot(raw);
    const doc = snapshot.documents.find((d) => d.id === docId);
    if (!doc) {
      throw new AppError("DOCUMENT_NOT_FOUND", "文档不存在或无权读取。", 404);
    }
    if (!doc.readable) {
      throw new AppError("DOCUMENT_UNREADABLE", "该文档不可读取。", 422);
    }
    const blobPath = join(this.directory(), "blobs", doc.blob);
    try {
      const body = await readFile(blobPath);
      return { document: doc, body };
    } catch {
      throw new AppError(
        "BLOB_MISSING",
        "文档缓存已失效，请刷新重新读取。",
        410,
      );
    }
  }

  async refresh(
    project: ProjectConfig,
    limits: Limits,
    context: RefreshContext,
  ): Promise<Snapshot> {
    const key = this.storeKey();
    const existing = this.pendingMap().get(key);
    if (existing) return existing;

    const task = this.doRefresh(project, limits, context)
      .then((snap) => {
        this.errorMap().delete(key);
        return snap;
      })
      .catch((error) => {
        const pub = publicError(error);
        this.errorMap().set(key, {
          code: pub.code,
          message: pub.message,
          at: new Date().toISOString(),
        });
        throw error;
      })
      .finally(() => {
        if (this.pendingMap().get(key) === task) {
          this.pendingMap().delete(key);
        }
      });

    this.pendingMap().set(key, task);
    return task;
  }

  private async doRefresh(
    project: ProjectConfig,
    limits: Limits,
    context: RefreshContext,
  ): Promise<Snapshot> {
    await this.acquire();
    const dir = this.directory();
    const gitDir = join(dir, "repo.git");
    const blobsDir = join(dir, "blobs");
    const snapshotsDir = join(dir, "snapshots");
    await mkdir(blobsDir, { recursive: true, mode: 0o700 });
    await mkdir(snapshotsDir, { recursive: true, mode: 0o700 });

    const previous = await this.loadSnapshot();
    const reader = this.readerFactory(gitDir, project);
    const collected = await reader.collect(
      project.integrationBranch,
      limits,
      previous
        ? {
            codeCommit: previous.codeCommit,
            docCommit: previous.documentStorage.commit,
            scanFingerprint: previous.scanFingerprint,
          }
        : undefined,
      context.signal,
    );

    const now = new Date().toISOString();

    // Even if git commits did not change, re-resolve PR statuses so merged/draft changes reflect immediately.
    if (collected.unchanged && previous) {
      const prUrls = new Set<string>();
      for (const c of previous.changes) {
        if (c.state?.pr) prUrls.add(c.state.pr);
        for (const u of c.state?.previousPrs ?? []) prUrls.add(u);
      }
      for (const t of previous.topics) {
        for (const u of t.state?.prs ?? []) prUrls.add(u);
      }

      let prMap = new Map<string, PullRequestInfo>();
      let prChanged = false;
      if (prUrls.size > 0 && context.resolvePullRequests) {
        prMap = sanitizePullMap(await context.resolvePullRequests([...prUrls]));
        const updatedTopics = previous.topics.map((t) => ({
          ...t,
          prs: (t.state?.prs ?? []).map(
            (url) => prMap.get(url) ?? t.prs.find((p) => p.url === url) ?? { url, diffUrl: `${url}/files`, state: "unknown" as const },
          ),
        }));
        const updatedChanges = previous.changes.map((c) => ({
          ...c,
          pr: c.state?.pr
            ? (prMap.get(c.state.pr) ?? c.pr ?? { url: c.state.pr, diffUrl: `${c.state.pr}/files`, state: "unknown" as const })
            : undefined,
          previousPrs: (c.state?.previousPrs ?? []).map(
            (url) =>
              prMap.get(url) ??
              c.previousPrs.find((p) => p.url === url) ?? { url, diffUrl: `${url}/files`, state: "unknown" as const },
          ),
        }));
        prChanged =
          hash(JSON.stringify([updatedTopics, updatedChanges])) !==
          hash(JSON.stringify([previous.topics, previous.changes]));
        if (prChanged) {
          await context.beforePublish();
          const nextSnap: Snapshot = {
            ...previous,
            id: randomUUID(),
            capturedAt: now,
            checkedAt: now,
            topics: updatedTopics,
            changes: updatedChanges,
          };
          await this.publishSnapshot(dir, snapshotsDir, nextSnap);
          return nextSnap;
        }
      }

      const checked: Snapshot = { ...previous, checkedAt: now };
      await atomic(join(snapshotsDir, `${previous.id}.json`), JSON.stringify(checked));
      return checked;
    }

    // Write new blobs
    for (const [sha, buf] of collected.blobs) {
      const target = join(blobsDir, sha);
      try {
        await writeFile(target, buf, { flag: "wx", mode: 0o600 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }

    // Resolve registered PR URLs
    const prUrls = collectRegisteredPrUrls(collected.documents, collected.blobs);
    const pullRequests =
      prUrls.length > 0 && context.resolvePullRequests
        ? sanitizePullMap(await context.resolvePullRequests(prUrls))
        : new Map<string, PullRequestInfo>();

    const specs = indexSpecs(collected.documents, collected.workflow.specsPath);
    const indexed = indexTrails({
      documents: collected.documents,
      blobs: collected.blobs,
      specs,
      specsPath: collected.workflow.specsPath,
      trailHistory: collected.trailHistory,
      pullRequests,
    });

    await context.beforePublish();

    const snapshot: Snapshot = {
      id: randomUUID(),
      schemaVersion: 2,
      projectId: project.id,
      projectName: project.name,
      repositoryUrl: project.repositoryUrl,
      integrationBranch: collected.workflow.integrationBranch,
      releaseBranch: collected.workflow.releaseBranch,
      specsPath: collected.workflow.specsPath,
      openfolioUrl: collected.workflow.openfolioUrl,
      codeCommit: collected.codeCommit,
      documentStorage: collected.documentStorage,
      capturedAt: now,
      checkedAt: now,
      scanFingerprint: scanFingerprint(limits),
      documents: collected.documents,
      specs,
      topics: indexed.topics,
      changes: indexed.changes,
      spikes: indexed.spikes,
      specRelatedTrails: indexed.specRelatedTrails,
      diagnostics: collected.diagnostics,
    };

    await this.publishSnapshot(dir, snapshotsDir, snapshot);
    return snapshot;
  }

  private async publishSnapshot(
    dir: string,
    snapshotsDir: string,
    snapshot: Snapshot,
  ) {
    await atomic(
      join(snapshotsDir, `${snapshot.id}.json`),
      JSON.stringify(snapshot),
    );
    await atomic(join(dir, "current.json"), JSON.stringify({ id: snapshot.id }));
    await this.pruneSnapshots(snapshotsDir, snapshot.id);
  }

  private async pruneSnapshots(snapshotsDir: string, keepCurrentId: string) {
    try {
      const files = (await readdir(snapshotsDir)).filter((f) =>
        f.endsWith(".json"),
      );
      if (files.length <= 3) return;
      const entries: { file: string; id: string; capturedAt: string }[] = [];
      for (const file of files) {
        const id = file.slice(0, -5);
        try {
          const raw = JSON.parse(
            await readFile(join(snapshotsDir, file), "utf8"),
          ) as { capturedAt?: string };
          entries.push({ file, id, capturedAt: raw.capturedAt ?? "" });
        } catch {
          entries.push({ file, id, capturedAt: "" });
        }
      }
      entries.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
      const keep = new Set<string>([keepCurrentId]);
      for (const e of entries) {
        if (keep.size >= 3) break;
        keep.add(e.id);
      }
      for (const e of entries) {
        if (!keep.has(e.id)) {
          await unlink(join(snapshotsDir, e.file)).catch(() => {});
        }
      }
    } catch {
      // Best-effort cleanup only.
    }
  }
}
