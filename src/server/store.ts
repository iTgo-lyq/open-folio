import { integrationBatch } from "./integration-batch.ts";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  unlink,
  readdir,
  open,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AUTO_REFRESH_MS, primaryRecord } from "../lib/model.ts";
import type {
  Limits,
  DocumentStorageSource,
  ProjectConfig,
  ProjectSummary,
  ReleaseArchive,
  ReleaseVersionCache,
  Snapshot,
  Workbench,
} from "../lib/model.ts";
import { GitReader, hash, scanFingerprint } from "./git.ts";
import { indexChanges } from "./changes.ts";
import { indexBase } from "./indexer.ts";
import { AppError, publicError } from "./errors.ts";
import { prototypePolicy, resolvePreview } from "./previews.ts";
import { PullRequestCache } from "./pull-requests.ts";
import {
  INTEGRATION_VERSION,
  inspectExternalIntegration,
  inspectIntegration,
} from "../../.agents/skills/spec-trail/scripts/core/integration-records.mjs";
import {
  collectDelivery,
  hasReleaseOverride,
  type DeliveryReader,
} from "./delivery.ts";
import {
  collectReleaseArchives,
  traceReleaseArchives,
} from "./release-archives.ts";
import { collectReleaseVersions } from "./release-versions.ts";
import { IntegrationReader } from "./integration.ts";
import {
  prototypeCatalog,
  readCurrentPrototype,
  resolveCurrentPreview,
} from "./prototypes.ts";
import { checkPrototypeSource } from "./prototype-source.ts";

const snapshotPattern = /^[a-f0-9-]{36}$/;
type RefreshContext = {
  signal: AbortSignal;
  beforePublish: () => Promise<void>;
  automatic?: boolean;
  onCurrent?: (snapshot: Snapshot) => void;
  delivery?: DeliveryReader;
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
    documents: snapshot.documents.filter(
      (document) =>
        !document.source &&
        !/^docs\/project\/(?:changes|archive)\//.test(document.path),
    ),
    changes: [],
    routes: [],
    deliveryByChange: {},
    releaseArchives: {},
    branches: snapshot.branches.filter(
      (branch) =>
        branch.name === snapshot.integrationBranch ||
        branch.name === snapshot.releaseBranch,
    ),
    integrations: {
      ...snapshot.integrations,
      complete: false,
      records: {},
      issues: [],
    },
    diagnostics: [
      ...snapshot.diagnostics.filter((row) => row.code !== "DOCUMENT_STORAGE"),
      {
        code: "DOCUMENT_STORAGE",
        severity: "warning" as const,
        message,
      },
    ],
  };
}
export class SnapshotStore {
  root: string;
  private pending = new Map<string, Promise<Snapshot>>();
  private lock?: Promise<void>;
  private readerFactory: (
    directory: string,
    project: ProjectConfig,
  ) => GitReader;
  private cacheIdentity: string;
  private authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>;
  constructor(
    root: string,
    readerFactory: (directory: string, p: ProjectConfig) => GitReader,
    cacheIdentity: string,
    authorizeDocuments?: (source: DocumentStorageSource) => Promise<void>,
  ) {
    this.root = root;
    this.readerFactory = readerFactory;
    this.cacheIdentity = cacheIdentity;
    this.authorizeDocuments = authorizeDocuments;
  }
  fingerprint() {
    return hash(JSON.stringify([4, this.cacheIdentity]));
  }
  directory() {
    return join(this.root, this.cacheIdentity);
  }
  private async acquire() {
    if (!this.lock)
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
            const pid = Number(await readFile(path, "utf8"));
            if (pid === process.pid) return;
            if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid))
              throw new AppError(
                "CACHE_LOCKED",
                "缓存正由另一服务使用，请使用单实例或独立数据目录。",
              );
            await unlink(path);
          }
        }
        throw new AppError("CACHE_LOCKED", "无法取得缓存写入锁。");
      })().catch((e) => {
        this.lock = undefined;
        throw e;
      });
    await this.lock;
  }
  async snapshot(p: ProjectConfig, id?: string): Promise<Snapshot> {
    const dir = this.directory();
    if (id && !snapshotPattern.test(id))
      throw new AppError("INVALID_PARAMETER", "快照参数不合法。", 400);
    let target = id;
    if (!target) {
      try {
        target = (await readFile(join(dir, "current"), "utf8")).trim();
      } catch {
        throw new AppError(
          "NO_SNAPSHOT",
          "还没有成功读取的版本，请读取中心仓库。",
          503,
        );
      }
    }
    if (!snapshotPattern.test(target))
      throw new AppError("CACHE_INVALID", "缓存版本不兼容，请重新读取。");
    let s: Snapshot;
    try {
      s = JSON.parse(
        await readFile(join(dir, "snapshots", `${target}.json`), "utf8"),
      ) as Snapshot;
      if (
        s.cacheSchemaVersion !== 11 ||
        !s.integrations ||
        s.integrationBranch !== p.integrationBranch ||
        !Array.isArray(s.routes) ||
        !Array.isArray(s.sourceDiagnostics) ||
        s.id !== target ||
        s.projectId !== p.id ||
        s.fingerprint !== this.fingerprint()
      )
        throw new Error();
      if (s.currentPrototype.source?.links.length) {
        try {
          await checkPrototypeSource(
            this.readerFactory(join(dir, "git"), p),
            s.currentPrototype.source,
            AbortSignal.timeout(30_000),
          );
        } catch (error) {
          s.currentPrototype = {
            ...s.currentPrototype,
            entries: [],
            issues: [],
            message:
              error instanceof AppError
                ? error.message
                : "子模块原型来源不可读。",
          };
        }
      }
    } catch {
      throw new AppError(
        id ? "SNAPSHOT_EXPIRED" : "CACHE_INVALID",
        id
          ? "当前版本已过期，请切换到最新读取版本。"
          : "缓存版本不可读，请重新读取。",
        id ? 410 : 503,
      );
    }
    if (id) {
      const current = (
        await readFile(join(dir, "current"), "utf8").catch(() => "")
      ).trim();
      if (current !== id && snapshotPattern.test(current)) {
        const latest = await readFile(
          join(dir, "snapshots", current + ".json"),
          "utf8",
        )
          .then((body) => JSON.parse(body) as Snapshot)
          .catch(() => undefined);
        const a = s.documentStorage,
          b = latest?.documentStorage;
        if (
          (a || b) &&
          (!a ||
            !b ||
            a.repository !== b.repository ||
            a.branch !== b.branch ||
            a.repositoryKey !== b.repositoryKey)
        )
          return withoutDocuments(s, b ?? a!);
      }
    }
    return this.authorizedSnapshot(s);
  }
  async snapshotIncludingDocumentRevision(
    p: ProjectConfig,
    expected: string,
    signal: AbortSignal,
  ) {
    const snapshot = await this.snapshot(p).catch((error) => {
      if (
        error instanceof AppError &&
        ["NO_SNAPSHOT", "CACHE_INVALID"].includes(error.code)
      )
        return null;
      throw error;
    });
    const storage = snapshot?.documentStorage;
    if (
      !snapshot ||
      !storage?.commit ||
      !storage.repositoryKey ||
      storage.message
    )
      return null;
    if (storage.commit === expected) return snapshot;
    const code = this.readerFactory(join(this.directory(), "git"), p);
    const documents = await code.openDocuments?.(storage, signal);
    if (!documents || documents.repositoryKey !== storage.repositoryKey)
      return null;
    const contained = await documents.reader.ancestor(
      expected,
      storage.commit,
      signal,
    );
    signal.throwIfAborted();
    return contained ? snapshot : null;
  }

  async authorizedSnapshot(s: Snapshot) {
    if (s.documentStorage?.repositoryKey) {
      try {
        if (!this.authorizeDocuments)
          return withoutDocuments(s, s.documentStorage);
        await this.authorizeDocuments(s.documentStorage);
      } catch (error) {
        if (
          error instanceof AppError &&
          ["TOKEN_INVALID", "IDENTITY_CHANGED", "SESSION_REQUIRED"].includes(
            error.code,
          )
        )
          throw error;
        return withoutDocuments(s, s.documentStorage);
      }
    }
    return s;
  }
  async summary(p: ProjectConfig): Promise<ProjectSummary> {
    const summary: ProjectSummary = { id: p.id, name: p.name };
    try {
      const s = await this.snapshot(p);
      Object.assign(summary, {
        snapshotId: s.id,
        capturedAt: s.capturedAt,
        integrationBranch: s.integrationBranch,
      });
    } catch {}
    try {
      summary.lastError = (
        JSON.parse(
          await readFile(join(this.directory(), "last-error.json"), "utf8"),
        ) as { message: string }
      ).message;
    } catch {}
    return summary;
  }
  refresh(
    p: ProjectConfig,
    limits: Limits,
    context?: RefreshContext,
  ): Promise<Snapshot> {
    const key = this.directory(),
      existing = this.pending.get(key);
    if (existing) return existing;
    const promise = this.collect(p, limits, context).finally(() =>
      this.pending.delete(key),
    );
    this.pending.set(key, promise);
    return promise;
  }
  private async collect(
    p: ProjectConfig,
    limits: Limits,
    context?: RefreshContext,
  ) {
    const dir = this.directory();
    const parallel = new AbortController();
    let prWork: Promise<unknown> | undefined;
    let prDenied: unknown;
    try {
      await this.acquire();
      const previous = await this.snapshot(p).catch(() => undefined);
      const checked = await readFile(join(dir, "last-checked.json"), "utf8")
        .then(
          (body) =>
            JSON.parse(body) as {
              snapshotId: string;
              at: number;
              deliveryLastSuccess?: string;
            },
        )
        .catch(() => undefined);
      if (
        context?.automatic &&
        previous &&
        !previous.historyPending &&
        previous.integrations.version === INTEGRATION_VERSION &&
        previous.scanFingerprint === scanFingerprint(limits) &&
        checked?.snapshotId === previous.id &&
        Date.now() - checked.at >= 0 &&
        Date.now() - checked.at < AUTO_REFRESH_MS
      )
        return previous;
      await mkdir(join(dir, "snapshots"), { recursive: true, mode: 0o700 });
      await mkdir(join(dir, "blobs"), { recursive: true, mode: 0o700 });
      const signal = AbortSignal.any([
        AbortSignal.timeout(limits.refreshMs),
        parallel.signal,
        ...(context ? [context.signal] : []),
      ]);
      const reader = this.readerFactory(join(dir, "git"), p);
      const persisted = new Set<string>();
      const prCache = context?.delivery
        ? await PullRequestCache.load(
            join(dir, "pull-requests.json"),
            limits.totalBytes,
          ).catch((error) => {
            if (
              error instanceof AppError &&
              ["PR_CACHE_INVALID", "PR_CACHE_LIMIT"].includes(error.code)
            )
              return new PullRequestCache(limits.totalBytes);
            throw error;
          })
        : undefined;
      if (prCache && context?.delivery) {
        // One repository catalog query overlaps Git I/O; delivery reuses the same promise.
        prWork = prCache
          .query(context.delivery, p.integrationBranch, signal)
          .catch((error) => {
            if (
              error instanceof AppError &&
              ["TOKEN_INVALID", "READ_DENIED", "IDENTITY_CHANGED"].includes(
                error.code,
              )
            ) {
              prDenied = error;
              parallel.abort();
            }
          });
      }
      const data = await reader.collect(
        limits,
        signal,
        p.integrationBranch,
        previous
          ? {
              snapshot: previous,
              readBlob: async (blob) => {
                const body = await readFile(join(dir, "blobs", blob));
                persisted.add(blob);
                return body;
              },
            }
          : undefined,
      );
      const base = indexBase(data, p);
      const changes =
        data.unchanged && previous
          ? data.documentStorage
            ? previous.changes.map((change) => ({
                ...change,
                relations: change.relations.map((relation) => ({
                  ...relation,
                })),
              }))
            : previous.changes
          : await indexChanges(data, reader, signal);
      const releaseTagsPath = join(dir, "release-tags.json");
      const releaseTags = await readFile(releaseTagsPath, "utf8")
        .then((body) => JSON.parse(body) as ReleaseVersionCache["tags"])
        .then((tags) =>
          typeof tags?.checkedAt === "number" &&
          Array.isArray(tags.commits) &&
          tags.versions &&
          typeof tags.versions === "object"
            ? tags
            : undefined,
        )
        .catch(() => undefined);
      const priorArchives =
        !data.documentStorage &&
        !previous?.documentStorage &&
        previous?.scanFingerprint === scanFingerprint(limits) &&
        JSON.stringify(previous.releaseSource) ===
          JSON.stringify(data.releaseSource)
          ? previous.releaseArchives
          : undefined;
      let releaseArchives = data.documentStorage
        ? {}
        : priorArchives &&
            JSON.stringify(
              previous?.changes.map((change) => change.id).sort(),
            ) === JSON.stringify(changes.map((change) => change.id).sort()) &&
            Object.values(priorArchives).every(
              (record) => record.status === "invalid" || record.introduction,
            )
          ? priorArchives
          : await collectReleaseArchives(
              reader,
              data.releaseSource,
              changes.map((change) => change.id),
              limits,
              signal,
              { history: false, blobs: data.blobs },
            );
      // Introductions depend only on the release commit; new registrations reuse them.
      for (const [id, record] of Object.entries(releaseArchives)) {
        const introduction = priorArchives?.[id]?.introduction;
        if (record.status === "found" && !record.introduction && introduction)
          releaseArchives[id] = { ...record, introduction };
      }
      const main = data.branches.find(
        (b) => b.name === data.integrationBranch,
      )?.commit;
      const prototypeLimits = {
        ...limits,
        totalBytes: Math.max(
          0,
          limits.totalBytes -
            [...data.blobs.values()].reduce((sum, b) => sum + b.length, 0),
        ),
      };
      const s: Snapshot = {
        cacheSchemaVersion: 11,
        integrations: data.integrations,
        releaseSource: data.releaseSource,
        releaseArchives,
        deliveryByChange: Object.fromEntries(
          changes.map((change) => [
            change.id,
            {
              stage:
                !data.documentStorage &&
                (releaseArchives[change.id]?.status === "found" ||
                  hasReleaseOverride(change, data.integrationBranch))
                  ? "releaseMerged"
                  : "unknown",
              changePrs: [],
              releasePrs: [],
              diagnostics: [],
              stale: true,
            },
          ]),
        ),
        integrationBranch: data.integrationBranch,
        routes: data.routes,
        sourceDiagnostics: data.sourceDiagnostics,
        ...(data.documentStorage
          ? { documentStorage: data.documentStorage }
          : {}),
        scanFingerprint: scanFingerprint(limits),
        currentPrototype:
          previous?.scanFingerprint === scanFingerprint(limits) &&
          previous.integrationBranch === data.integrationBranch &&
          previous.currentPrototype.revision === main &&
          !previous.currentPrototype.message &&
          (previous.currentPrototype.manifestBytes ?? 0) <=
            prototypeLimits.totalBytes
            ? previous.currentPrototype
            : !base.specBranch
              ? {
                  revision: main ?? null,
                  entries: [],
                  issues: [],
                  message:
                    "集成分支来源尚未就绪，请完成 Setup 后读取当前页面。",
                }
              : await readCurrentPrototype(
                  reader,
                  main,
                  prototypeLimits,
                  signal,
                ),
        prototype: prototypePolicy(data),
        id: randomUUID(),
        projectId: p.id,
        fingerprint: this.fingerprint(),
        capturedAt: new Date().toISOString(),
        branches: data.branches,
        documents: data.documents,
        changes,
        ...base,
        diagnostics: [
          ...base.diagnostics,
          ...(data.documentStorage?.message
            ? [
                {
                  code: "DOCUMENT_STORAGE",
                  severity: "warning" as const,
                  message: data.documentStorage.message,
                },
              ]
            : []),
        ],
      };
      const publish = async (
        snapshot: Snapshot,
        saveCaches?: () => Promise<void>,
      ) => {
        for (const [blob, body] of data.blobs) {
          signal.throwIfAborted();
          if (!persisted.has(blob)) {
            await atomic(join(dir, "blobs", blob), body);
            persisted.add(blob);
          }
        }
        signal.throwIfAborted();
        await context?.beforePublish();
        if (snapshot.documentStorage?.repositoryKey) {
          const permitted = await this.authorizedSnapshot(snapshot);
          if (!permitted.documentStorage?.repositoryKey)
            throw new AppError(
              "DOCUMENT_STORAGE",
              "独立文档仓库权限在刷新时失效。",
              403,
            );
        }
        signal.throwIfAborted();
        // Platform data read with this credential persists only after the permission check.
        await saveCaches?.();
        await atomic(
          join(dir, "snapshots", `${snapshot.id}.json`),
          JSON.stringify(snapshot),
        );
        await atomic(join(dir, "current"), snapshot.id);
      };
      if (!previous) {
        const initial = { ...s, historyPending: true };
        await publish(initial);
        context?.onCurrent?.(initial);
        s.id = randomUUID();
      }
      if (data.releaseSource.commit && !data.documentStorage)
        releaseArchives = await traceReleaseArchives(
          reader,
          data.releaseSource.commit,
          releaseArchives,
          signal,
        );
      const versionsFor = (archives: Record<string, ReleaseArchive>) =>
        collectReleaseVersions(
          reader,
          Object.values(archives).flatMap((record) =>
            record.introduction ? [record.introduction] : [],
          ),
          limits,
          signal,
          {
            files:
              previous?.scanFingerprint === scanFingerprint(limits)
                ? (previous.releaseVersions?.files ?? {})
                : {},
            ...(releaseTags ? { tags: releaseTags } : {}),
          },
        );
      let releaseVersions = await versionsFor(releaseArchives);
      // Tag freshness lives beside the snapshot so a TTL check alone never publishes one.
      const saveCaches = async () => {
        if (prCache)
          await atomic(join(dir, "pull-requests.json"), prCache.serialize());
        if (releaseVersions.cache.tags)
          await atomic(
            releaseTagsPath,
            JSON.stringify(releaseVersions.cache.tags),
          );
      };
      let integrationRecords:
        | Awaited<ReturnType<typeof integrationBatch>>
        | undefined;
      let integrationBatchUnavailable = false;
      const ancestors = new Map<string, Promise<Set<string>>>();
      const branchTips = Object.fromEntries(
        data.branches.map((b) => [b.name, b.commit]),
      );
      const ancestor = async (before: string, after: string) => {
        if (before === after) return true;
        let history = ancestors.get(after);
        if (!history) {
          history = reader
            .run(["rev-list", after], signal)
            .then((body) => new Set(body.toString().trim().split("\n")));
          ancestors.set(after, history);
        }
        return (await history).has(before);
      };
      const primary = new Map(
        changes.map((change) => [change.id, primaryRecord(change)]),
      );
      let releaseLine: Promise<Set<string>> | undefined;
      const samePreviousSource =
        (!data.documentStorage && !previous?.documentStorage) ||
        (!!data.documentStorage &&
          !!previous?.documentStorage &&
          data.documentStorage.repositoryKey ===
            previous?.documentStorage?.repositoryKey &&
          data.documentStorage.branch === previous?.documentStorage?.branch &&
          data.documentStorage.repository ===
            previous?.documentStorage?.repository);
      const delivery = await collectDelivery({
        changes,
        integrationTip: data.integrations.tip,
        branchTips,
        prepareIntegrations: data.documentStorage
          ? undefined
          : async (commits) => {
              const cached = new Set(
                Object.values(
                  samePreviousSource &&
                    previous?.integrations.version === INTEGRATION_VERSION
                    ? previous.integrations.records
                    : {},
                ).flatMap((record) =>
                  record.status === "found" ? [record.commit] : [],
                ),
              );
              integrationRecords = await integrationBatch(
                reader,
                commits.filter((commit) => !cached.has(commit)),
                signal,
              ).catch(() => {
                integrationBatchUnavailable = true;
                return new Map();
              });
            },
        readIntegration: (commit, id) => {
          const prior =
            samePreviousSource &&
            previous?.integrations?.version === INTEGRATION_VERSION
              ? previous.integrations.records[id]
              : undefined;
          if (data.documentStorage) {
            const record = primary.get(id);
            const candidate = record?.state?.closure.archive?.codeCommit;
            if (!record?.validCompleted || !candidate)
              return Promise.resolve({
                status: "invalid",
                message: "缺少固定代码提交的文档归档。",
              });
            if (
              prior?.status === "found" &&
              prior.commit === commit &&
              prior.source === candidate &&
              prior.archivePath === record.directory
            )
              return Promise.resolve(prior);
            return inspectExternalIntegration(
              (args) => reader.run(args, signal),
              commit,
              candidate,
              record.directory,
            );
          }
          const batch = integrationRecords?.get(commit)?.get(id);
          if (batch) return Promise.resolve(batch);
          return prior?.status === "found" && prior.commit === commit
            ? Promise.resolve(prior)
            : integrationBatchUnavailable
              ? Promise.resolve({
                  status: "unavailable" as const,
                  message: "合入提交暂不可读取。",
                })
              : inspectIntegration(
                  (args) => reader.run(args, signal),
                  commit,
                  id,
                );
        },
        integrationBranch: data.integrationBranch,
        releaseSource: data.releaseSource,
        releaseArchives,
        releaseVersions: releaseVersions.versions,
        externalRelease: data.documentStorage
          ? async (merge, releaseMerges) => {
              const releaseTip = data.releaseSource.commit;
              if (!releaseTip || !releaseMerges.length) return undefined;
              releaseLine ??= reader
                .run(["rev-list", "--first-parent", releaseTip], signal)
                .then((body) => new Set(body.toString().trim().split("\n")));
              const line = await releaseLine;
              const introduced = [];
              for (const boundary of releaseMerges) {
                if (
                  line.has(boundary) &&
                  (await ancestor(merge, boundary)) &&
                  !(await ancestor(merge, boundary + "^1"))
                )
                  introduced.push(boundary);
              }
              return introduced.length === 1 ? introduced[0] : undefined;
            }
          : undefined,
        previous: samePreviousSource ? previous?.deliveryByChange : undefined,
        reader: context?.delivery,
        cache: prCache,
        signal,
        ancestor,
      });
      if (data.documentStorage) {
        releaseArchives = delivery.externalReleaseArchives;
        releaseVersions = await versionsFor(releaseArchives);
        for (const change of changes) {
          const record = primary.get(change.id);
          const state = record?.state;
          const head =
            state?.closure.archive?.codeCommit ??
            (state ? branchTips[state.branch] : undefined);
          for (const relation of change.relations) {
            const integrated = delivery.integrations.records[relation.target];
            relation.ancestry =
              relation.process === "satisfied" &&
              head &&
              integrated?.status === "found" &&
              (await ancestor(integrated.commit, head).catch(() => false))
                ? "found"
                : "unknown";
          }
          for (const pr of delivery.deliveryByChange[change.id]?.releasePrs ??
            []) {
            const version =
              pr.mergeCommit &&
              releaseVersions.versions[pr.mergeCommit]?.version;
            if (version) pr.version = version;
          }
        }
      }
      const deliveryLastSuccess = delivery.complete
        ? new Date().toISOString()
        : checked?.deliveryLastSuccess;
      const markChecked = (id: string) =>
        atomic(
          join(dir, "last-checked.json"),
          JSON.stringify({
            snapshotId: id,
            at: Date.now(),
            deliveryLastSuccess,
          }),
        );
      if (
        data.unchanged &&
        previous &&
        JSON.stringify(delivery.integrations) ===
          JSON.stringify(previous.integrations) &&
        JSON.stringify(delivery.deliveryByChange) ===
          JSON.stringify(previous.deliveryByChange) &&
        JSON.stringify(releaseArchives) ===
          JSON.stringify(previous.releaseArchives) &&
        JSON.stringify(releaseVersions.cache.files) ===
          JSON.stringify(previous.releaseVersions?.files) &&
        (!data.documentStorage ||
          JSON.stringify(changes.map((change) => change.relations)) ===
            JSON.stringify(previous.changes.map((change) => change.relations)))
      ) {
        signal.throwIfAborted();
        await context?.beforePublish();
        signal.throwIfAborted();
        await saveCaches();
        await markChecked(previous.id);
        await unlink(join(dir, "last-error.json")).catch(() => {});
        return previous;
      }
      s.integrations = delivery.integrations;
      s.releaseArchives = releaseArchives;
      s.releaseVersions = { files: releaseVersions.cache.files };
      s.deliveryByChange = delivery.deliveryByChange;
      await publish(s, saveCaches);
      await markChecked(s.id).catch(() => {});
      await unlink(join(dir, "last-error.json")).catch(() => {});
      // Cleanup must never turn a published refresh into a reported failure.
      await this.prune(dir, s.id).catch(() => {});
      return s;
    } catch (e) {
      const error = publicError(prDenied ?? e);
      await atomic(
        join(dir, "last-error.json"),
        JSON.stringify({ message: error.message }),
      ).catch(() => {});
      throw error;
    } finally {
      parallel.abort();
      await prWork;
    }
  }
  private async prune(dir: string, current: string) {
    const files = (await readdir(join(dir, "snapshots"))).filter(
      (f) => snapshotPattern.test(f.slice(0, -5)) && f.endsWith(".json"),
    );
    const snapshots: { file: string; value: Snapshot }[] = [];
    for (const file of files) {
      let value: Snapshot | undefined;
      try {
        value = JSON.parse(
          await readFile(join(dir, "snapshots", file), "utf8"),
        ) as Snapshot;
      } catch {}
      if (
        !value ||
        value.cacheSchemaVersion !== 11 ||
        !value.integrations ||
        Object.hasOwn(value, "archiveRefs") ||
        Object.hasOwn(value, "archivePins")
      ) {
        if (file !== `${current}.json`)
          await unlink(join(dir, "snapshots", file));
        continue;
      }
      snapshots.push({ file, value });
    }
    snapshots.sort(
      (a, b) =>
        Number(b.value.id === current) - Number(a.value.id === current) ||
        b.value.capturedAt.localeCompare(a.value.capturedAt),
    );
    for (const old of snapshots.slice(3))
      await unlink(join(dir, "snapshots", old.file));
    const used = new Set(
      snapshots
        .slice(0, 3)
        .flatMap((s) =>
          s.value.documents.filter((d) => d.readable).map((d) => d.blob),
        ),
    );
    for (const blob of await readdir(join(dir, "blobs")))
      if (/^[a-f0-9]{40,64}$/.test(blob) && !used.has(blob))
        await unlink(join(dir, "blobs", blob));
  }
  async workbench(p: ProjectConfig, id?: string): Promise<Workbench> {
    const s = await this.snapshot(p, id),
      selectedBranch = s.specBranch;
    const checked = await readFile(
      join(this.directory(), "last-checked.json"),
      "utf8",
    )
      .then(
        (body) =>
          JSON.parse(body) as {
            snapshotId: string;
            deliveryLastSuccess?: string;
          },
      )
      .catch(() => undefined);
    return {
      ...s,
      deliveryLastSuccess:
        checked?.snapshotId === s.id ? checked.deliveryLastSuccess : undefined,
      specs: s.specs.filter((v) => v.branch === selectedBranch),
      selectedBranch,
      projectName: p.name,
    };
  }
  async prototypes(p: ProjectConfig, snapshotId?: string) {
    const latest = await this.snapshot(p);
    const source = snapshotId ? await this.snapshot(p, snapshotId) : latest;
    return prototypeCatalog(source, latest.prototype);
  }
  async integration(
    p: ProjectConfig,
    id: string,
    snapshotId: string,
    scope: "merged" | "workbench" = "merged",
  ) {
    return new IntegrationReader(
      this.readerFactory(join(this.directory(), "git"), p),
      await this.snapshot(p, snapshotId),
      id,
      scope,
    );
  }
  async currentPreview(
    p: ProjectConfig,
    revision: string | undefined,
    limits: Limits,
    snapshotId?: string,
    entry?: string,
    selectedOnly = false,
  ) {
    const latest = await this.snapshot(p);
    const source =
      snapshotId && !revision ? await this.snapshot(p, snapshotId) : latest;
    return resolveCurrentPreview(
      this.readerFactory(join(this.directory(), "git"), p),
      latest,
      source,
      revision,
      limits,
      entry,
      selectedOnly,
    );
  }

  async preview(
    p: ProjectConfig,
    change: string,
    revision: string | undefined,
    limits: Limits,
    snapshotId?: string,
    entry?: string,
    selectedOnly = false,
    purpose: "read" | "publish" = "read",
  ) {
    const latest = await this.snapshot(p);
    if (latest.documentStorage && purpose === "publish")
      throw new AppError(
        "DOCUMENT_PROTOTYPE_UNSUPPORTED",
        "独立文档模式暂不支持固定 Change 原型。",
        422,
      );
    const source =
      snapshotId &&
      snapshotId !== latest.id &&
      (latest.documentStorage || !revision)
        ? await this.snapshot(p, snapshotId)
        : latest;
    const reader = this.readerFactory(join(this.directory(), "git"), p);
    return resolvePreview(
      reader,
      latest,
      source,
      change,
      revision,
      limits,
      entry,
      selectedOnly,
    );
  }
  async document(p: ProjectConfig, id: string, snapshot: string) {
    const s = await this.snapshot(p, snapshot),
      document = s.documents.find((d) => d.id === id);
    if (!document)
      throw new AppError("DOCUMENT_NOT_FOUND", "文档不在当前项目版本中。", 404);
    if (!document.readable)
      throw new AppError(
        "DOCUMENT_UNREADABLE",
        document.diagnostics[0]?.message ?? "该文件格式不支持预览。",
        400,
      );
    const body = await readFile(
      join(this.directory(), "blobs", document.blob),
    ).catch(() => {
      throw new AppError("CACHE_INVALID", "正文缓存不可读，请重新读取。");
    });
    return { document, body };
  }
}
