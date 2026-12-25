import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import {
  classifyGitError,
  getAheadBehind,
  getCurrentBranch,
  getDiffNameOnly,
  getDirtyEntries,
  getGitDir,
  getLocalRefSha,
  hasGitOperationInProgress,
  runGit,
} from "./git.ts";
import { withDocLock } from "./lock.ts";
import { isManagedMediaPath } from "./media.ts";
import { notifyOpenfolioSync, type NotifyOpenfolioOptions } from "./notify.ts";
import { MULTICA_CONFIG_FILENAME, validateMulticaConfig } from "./multica/config.ts";
import { isMulticaSyncError } from "./multica/lock.ts";
import {
  DEFAULT_MAX_TRAIL_SIZE_MB,
  PROTOTYPES_FILENAME,
  checkTrailSizeLimit,
  formatByteSize,
  validatePrototypesConfig,
  validatePrototypesFiles,
} from "./prototypes.ts";
import { parseArchiveDirName, validateChange, validateSpike, validateTopic } from "./schema.ts";
import { assertNoRelatedDirtyScopes, docPathToScope, scopeMatchesPath, type DocScope } from "./scope.ts";
import type { MediaCredentialStatus } from "./storage/types.ts";
import { DOCS_REL_DIR, moveDir, removeDir, writeJsonClean } from "./store.ts";
import { assertDocCheckoutHealthy } from "./sync.ts";
import type { ChangeState, PrototypesConfig } from "./types.ts";

const MAX_REBASE_RETRIES = 3;

function trailRelDirFromDocPath(relPath: string): string | null {
  const parts = relPath.split("/");
  if (parts.length >= 2 && (parts[0] === "topics" || parts[0] === "changes" || parts[0] === "spikes") && parts[1]) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (
    parts.length >= 3 &&
    parts[0] === "archive" &&
    (parts[1] === "topics" || parts[1] === "changes" || parts[1] === "spikes") &&
    parts[2]
  ) {
    return `archive/${parts[1]}/${parts[2]}`;
  }
  return null;
}

function isPrototypeTargetArea(relPath: string): boolean {
  return (
    relPath.startsWith("changes/") ||
    relPath.startsWith("spikes/") ||
    relPath.startsWith("archive/changes/") ||
    relPath.startsWith("archive/spikes/")
  );
}

function readHeadPrototypesConfig(docDir: string): { config: PrototypesConfig | null; error?: string } {
  const res = runGit(docDir, ["show", `HEAD:${PROTOTYPES_FILENAME}`], { allowNonZero: true });
  if (res.status !== 0 || !res.stdout.trim()) return { config: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.stdout);
  } catch (err: unknown) {
    return { config: null, error: `${PROTOTYPES_FILENAME}(HEAD): JSON 解析失败（${(err as Error).message}）` };
  }
  const issues = validatePrototypesConfig(parsed);
  if (issues.length > 0) {
    return { config: null, error: `${PROTOTYPES_FILENAME}(HEAD): ${issues.join("；")}` };
  }
  return { config: parsed as PrototypesConfig };
}

function validateDocJsonFile(docDir: string, relPath: string): string[] {
  const absPath = join(docDir, relPath);
  if (!existsSync(absPath)) return [];
  if (relPath === MULTICA_CONFIG_FILENAME) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(absPath, "utf8"));
    } catch (err: unknown) {
      return [`${relPath}: JSON 解析失败（${(err as Error).message}）`];
    }
    return validateMulticaConfig(parsed).map((e) => `${relPath}: ${e}`);
  }
  if (relPath === PROTOTYPES_FILENAME) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(absPath, "utf8"));
    } catch (err: unknown) {
      return [`${relPath}: JSON 解析失败（${(err as Error).message}）`];
    }
    const schemaIssues = validatePrototypesConfig(parsed);
    if (schemaIssues.length > 0) {
      return schemaIssues.map((e) => `${relPath}: ${e}`);
    }
    const fileIssues = validatePrototypesFiles(docDir, parsed as PrototypesConfig);
    return fileIssues.map((e) => `${relPath}: ${e}`);
  }

  const isArchive = relPath.startsWith("archive/");
  let validator: ((v: unknown) => string[]) | null = null;
  if (/^(?:archive\/)?topics\/[^/]+\/topic\.json$/.test(relPath)) validator = validateTopic;
  else if (/^(?:archive\/)?changes\/[^/]+\/change\.json$/.test(relPath)) validator = validateChange;
  else if (/^(?:archive\/)?spikes\/[^/]+\/spike\.json$/.test(relPath)) validator = validateSpike;
  if (!validator) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err: unknown) {
    return [`${relPath}: JSON 解析失败（${(err as Error).message}）`];
  }
  const issues = validator(parsed);
  if (issues.length === 0) {
    const status = (parsed as { status?: string }).status;
    if (!isArchive && status !== "active") {
      issues.push(`活跃目录中状态必须为 "active"，当前为 "${status ?? ""}"`);
    }
    if (isArchive && status === "active") {
      issues.push('归档目录中状态不能为 "active"');
    }
  }
  return issues.map((e) => `${relPath}: ${e}`);
}

function validateHeadPrototypesForTrailChanges(docDir: string, paths: readonly string[]): string[] {
  if (paths.includes(PROTOTYPES_FILENAME)) return [];
  const touchedEntities = new Set<string>();
  for (const relPath of paths) {
    if (!isPrototypeTargetArea(relPath)) continue;
    const sc = docPathToScope(relPath);
    if (sc && (sc.kind === "change" || sc.kind === "spike")) {
      touchedEntities.add(`${sc.kind}/${sc.id}`);
    }
  }
  if (touchedEntities.size === 0) return [];
  const head = readHeadPrototypesConfig(docDir);
  if (head.error) return [head.error];
  if (!head.config) return [];
  return validatePrototypesFiles(docDir, head.config, {
    filterLeaf: (leaf) => {
      if (leaf.source.kind === "url") return false;
      const parsed = parseArchiveDirName(leaf.source.id);
      const canonicalId = parsed ? parsed.id : leaf.source.id;
      return touchedEntities.has(`${leaf.source.kind}/${canonicalId}`);
    },
  }).map((e) => `${PROTOTYPES_FILENAME}: ${e}`);
}

function assertTrailSizesWithinLimit(
  docDir: string,
  paths: readonly string[],
  maxTrailSizeMb: number = DEFAULT_MAX_TRAIL_SIZE_MB,
): void {
  const trailDirs = new Set<string>();
  for (const relPath of paths) {
    const dir = trailRelDirFromDocPath(relPath);
    if (dir) trailDirs.add(dir);
  }
  for (const trailRelDir of trailDirs) {
    const check = checkTrailSizeLimit(docDir, trailRelDir, maxTrailSizeMb);
    if (!check.ok) {
      const topLines = check.topFiles.map(
        (f) => `  - ${DOCS_REL_DIR}/${trailRelDir}/${f.relPath}（${formatByteSize(f.bytes)}）`,
      );
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: [
          `Trail 目录 \`${DOCS_REL_DIR}/${trailRelDir}\` 总体积为 ${formatByteSize(check.totalBytes)}，超过上限 ${maxTrailSizeMb} MB，已拒绝发布。`,
          ...(topLines.length > 0 ? ["占用最大的文件：", ...topLines] : []),
          "请清理冗余大文件，或在 `.spectrail/workflow.json` 中调整 `maxTrailSizeMb`。",
        ].join("\n"),
      });
    }
  }
}

function isNonFfPushFailure(stderr: string, stdout: string): boolean {
  const text = `${stderr}\n${stdout}`.toLowerCase();
  return (
    text.includes("non-fast-forward") ||
    text.includes("fetch first") ||
    text.includes("stale info") ||
    text.includes("cannot lock ref")
  );
}

function rebaseOntoRemote(
  docDir: string,
  docBranch: string,
  allowAutostash: boolean,
  maxTrailSizeMb: number = DEFAULT_MAX_TRAIL_SIZE_MB,
): void {
  const remoteRef = `refs/remotes/origin/${docBranch}`;
  runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`]);

  if (hasGitOperationInProgress(docDir)) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: `文档仓 \`${DOCS_REL_DIR}\` 存在未完成的 Git 操作，无法自动变基，请先手动处理。`,
    });
  }

  const useAutostash = allowAutostash && getDirtyEntries(docDir).length > 0;
  const rebaseRes = runGit(docDir, useAutostash ? ["rebase", "--autostash", remoteRef] : ["rebase", remoteRef], {
    allowNonZero: true,
  });

  if (rebaseRes.status !== 0) {
    const conflicted = runGit(docDir, ["diff", "--name-only", "--diff-filter=U"], { allowNonZero: true })
      .stdout.split("\n")
      .filter(Boolean);
    let abortNote = "已中止变基并恢复现场（`git rebase --abort`）";
    if (hasGitOperationInProgress(docDir) === "rebase") {
      const abortRes = runGit(docDir, ["rebase", "--abort"], { allowNonZero: true });
      if (abortRes.status !== 0) {
        abortNote = `自动中止变基失败（${abortRes.stderr.trim()}），请手动在 \`${DOCS_REL_DIR}\` 执行 \`git rebase --abort\``;
      }
    }
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: [
        `并发发布自动变基时发生冲突，${abortNote}：`,
        ...(conflicted.length > 0
          ? conflicted.map((f) => `  - .spectrail/docs/${f}`)
          : ["  - 请检查 `.spectrail/docs` 冲突状态"]),
        "请在 `.spectrail/docs` 解决冲突后重新发布。",
      ].join("\n"),
    });
  }

  const unmergedAfter = runGit(docDir, ["diff", "--name-only", "--diff-filter=U"], { allowNonZero: true })
    .stdout.split("\n")
    .filter(Boolean);
  if (unmergedAfter.length > 0) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: [
        "自动变基恢复本地未提交改动时发生冲突，已停止推送：",
        ...unmergedAfter.map((f) => `  - .spectrail/docs/${f}`),
      ].join("\n"),
    });
  }

  const touched = getDiffNameOnly(docDir, `${remoteRef}..HEAD`);
  const schemaErrors: string[] = [];
  for (const relPath of touched) {
    schemaErrors.push(...validateDocJsonFile(docDir, relPath));
  }
  schemaErrors.push(...validateHeadPrototypesForTrailChanges(docDir, touched));
  if (schemaErrors.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `自动变基后 JSON Schema / 原型引用校验失败：\n${schemaErrors.map((e) => `  - ${e}`).join("\n")}`,
    });
  }
  assertTrailSizesWithinLimit(docDir, touched, maxTrailSizeMb);
}

export interface PublishMediaGateOptions {
  provider: string;
  credentials: MediaCredentialStatus;
}

function computeGitBlobSha1(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function collectDeletedHeadBlobShas(docDir: string, matchedPaths: readonly string[]): Set<string> {
  const deletedPaths = matchedPaths.filter((relPath) => !existsSync(join(docDir, relPath)));
  const shas = new Set<string>();
  if (deletedPaths.length === 0) return shas;

  const hasHead = runGit(docDir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { allowNonZero: true }).status === 0;
  if (!hasHead) return shas;

  const res = runGit(docDir, ["ls-tree", "-z", "HEAD", "--", ...deletedPaths], { allowNonZero: true });
  if (res.status !== 0 || !res.stdout) return shas;

  for (const entry of res.stdout.split("\0")) {
    if (!entry) continue;
    const tabIdx = entry.indexOf("\t");
    if (tabIdx <= 0) continue;
    const meta = entry.slice(0, tabIdx).split(/\s+/);
    if (meta[1] === "blob" && meta[2]) {
      shas.add(meta[2]);
    }
  }
  return shas;
}

function findBlockedDirtyMedia(
  docDir: string,
  matchedPaths: readonly string[],
): Array<{ relPath: string; bytes: number }> {
  const candidates: Array<{ relPath: string; absPath: string }> = [];
  for (const relPath of matchedPaths) {
    if (!isManagedMediaPath(relPath)) continue;
    const absPath = join(docDir, relPath);
    if (!existsSync(absPath)) continue;
    try {
      if (!lstatSync(absPath).isFile()) continue;
    } catch {
      continue;
    }
    candidates.push({ relPath, absPath });
  }
  if (candidates.length === 0) return [];

  const deletedBlobShas = collectDeletedHeadBlobShas(docDir, matchedPaths);
  const blocked: Array<{ relPath: string; bytes: number }> = [];
  for (const c of candidates) {
    const bytes = readFileSync(c.absPath);
    if (deletedBlobShas.size > 0 && deletedBlobShas.has(computeGitBlobSha1(bytes))) {
      continue;
    }
    blocked.push({ relPath: c.relPath, bytes: bytes.length });
  }
  return blocked;
}

function findBlockedUnpushedMedia(docDir: string, docBranch: string): string[] {
  const hasHead = runGit(docDir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { allowNonZero: true }).status === 0;
  if (!hasHead) return [];

  const remoteRef = `refs/remotes/origin/${docBranch}`;
  const hasRemote = runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], {
    allowNonZero: true,
  }).status === 0;

  let res;
  if (hasRemote) {
    if (getAheadBehind(docDir, "HEAD", remoteRef, true).ahead <= 0) return [];
    // Use three-dot merge-base diff so remote deletions/modifications on a diverged branch
    // are never misattributed to local HEAD before auto-rebase runs.
    res = runGit(docDir, ["diff", "--name-only", "-M", "--diff-filter=AM", "-z", `${remoteRef}...HEAD`], {
      allowNonZero: true,
    });
  } else {
    res = runGit(docDir, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], { allowNonZero: true });
  }
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0 && isManagedMediaPath(p));
}

function shellQuoteArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function assertMediaGatePassed(
  docDir: string,
  docBranch: string,
  matchedPaths: readonly string[],
  mediaGate: PublishMediaGateOptions,
): void {
  const dirtyBlocked = findBlockedDirtyMedia(docDir, matchedPaths);
  const unpushedBlocked = findBlockedUnpushedMedia(docDir, docBranch);
  if (dirtyBlocked.length === 0 && unpushedBlocked.length === 0) return;

  const lines: string[] = ["检测到待发布范围包含二进制媒体静态资源，已阻止发布以防文档仓膨胀："];
  if (dirtyBlocked.length > 0) {
    lines.push("待提交媒体文件：");
    for (const f of dirtyBlocked) {
      lines.push(`  - ${DOCS_REL_DIR}/${f.relPath}（${formatByteSize(f.bytes)}）`);
    }
  }
  if (unpushedBlocked.length > 0) {
    lines.push("未推送本地提交中包含的媒体文件：");
    for (const relPath of unpushedBlocked) {
      lines.push(`  - ${DOCS_REL_DIR}/${relPath}`);
    }
    lines.push("提示：未推送提交已携带上述二进制对象，请修改/回退对应提交后再推送，或在确认后显式加 `--allow-media`。");
  }

  let nextCommand: string | undefined;
  if (dirtyBlocked.length > 0) {
    const uploadArgs = dirtyBlocked.map((f) => shellQuoteArg(`${DOCS_REL_DIR}/${f.relPath}`)).join(" ");
    nextCommand = `cli media upload ${uploadArgs} --rm`;
    lines.push(`建议操作：先执行 \`${nextCommand}\` 上传至对象存储，再将文档中的相对引用替换为返回的公开 URL。`);
  }

  if (!mediaGate.credentials.configured) {
    lines.push("");
    lines.push(
      mediaGate.credentials.hint ??
        `对象存储（${mediaGate.provider}）本地凭据未就绪，请先向用户确认主工作区 \`${mediaGate.credentials.primaryEnvPath}\` 配置；严禁 Agent 未经用户确认擅自加 \`--allow-media\` 跳过检查。`,
    );
  } else {
    lines.push("如确有必要直接提交进文档仓，可显式追加 `--allow-media` 强制跳过本次检查。");
  }

  throw new SpecTrailError({
    code: "GATE_FAILED",
    message: lines.join("\n"),
    nextCommand: mediaGate.credentials.configured ? nextCommand : undefined,
  });
}

export interface BeforeCommitHookResult {
  modifiedPaths?: string[];
  warnings?: string[];
}

export type BeforeCommitHook = (
  matchedPaths: readonly string[],
) => Promise<BeforeCommitHookResult | void> | BeforeCommitHookResult | void;

export interface PublishDocOptions {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  scopes: DocScope[];
  message?: string;
  /** Exact relative directory prefixes (e.g., `["changes/foo", "archive/changes/2026-12-16-foo"]`) for archive/unarchive. */
  explicitPathPrefixes?: string[];
  maxTrailSizeMb?: number;
  mediaGate?: PublishMediaGateOptions;
  allowMedia?: boolean;
  /** Runs inside doc lock after local validation passes and before `git add`/`git commit`. */
  beforeCommit?: BeforeCommitHook;
  /** Optional OpenFolio sync notification triggered silently AFTER doc lock releases on successful push. */
  notifyOpenfolio?: NotifyOpenfolioOptions;
}

export interface PublishDocResult {
  scopes: string[];
  committed: boolean;
  pushed: boolean;
  commitSha: string;
  fileCount: number;
  branch: string;
  rebasedRetries: number;
  warnings: string[];
}

export async function publishDocScopes(options: PublishDocOptions): Promise<PublishDocResult> {
  const {
    docDir,
    docBranch,
    docRepository,
    scopes,
    message,
    explicitPathPrefixes,
    maxTrailSizeMb = DEFAULT_MAX_TRAIL_SIZE_MB,
    mediaGate,
    allowMedia = false,
    beforeCommit,
    notifyOpenfolio,
  } = options;

  const result = await withDocLock(docDir, async () => {
    assertDocCheckoutHealthy(docDir, docBranch, docRepository);

    const dirtyPaths = getDirtyEntries(docDir).map((e) => e.path);
    const isMatched = (p: string) =>
      explicitPathPrefixes
        ? explicitPathPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))
        : scopes.some((s) => scopeMatchesPath(s, p, docDir));
    let matchedPaths = dirtyPaths.filter(isMatched);

    assertNoRelatedDirtyScopes(docDir, scopes, message, explicitPathPrefixes);

    if (mediaGate && !allowMedia) {
      assertMediaGatePassed(docDir, docBranch, matchedPaths, mediaGate);
    }

    let committed = false;
    let fileCount = 0;
    const warnings: string[] = [];

    if (matchedPaths.length > 0) {
      if (!message || !message.trim()) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: "文档仓存在未提交改动，请传 `-m <说明>` 提供提交信息。",
        });
      }
      const schemaErrors: string[] = [];
      for (const relPath of matchedPaths) {
        schemaErrors.push(...validateDocJsonFile(docDir, relPath));
      }
      schemaErrors.push(...validateHeadPrototypesForTrailChanges(docDir, matchedPaths));
      if (schemaErrors.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `文档仓 JSON / 原型引用校验失败，已中止发布：\n${schemaErrors.map((e) => `  - ${e}`).join("\n")}`,
        });
      }
      assertTrailSizesWithinLimit(docDir, matchedPaths, maxTrailSizeMb);

      if (beforeCommit) {
        const hookRes = await beforeCommit(matchedPaths);
        if (hookRes?.warnings && hookRes.warnings.length > 0) {
          warnings.push(...hookRes.warnings);
        }
        if (hookRes?.modifiedPaths && hookRes.modifiedPaths.length > 0) {
          const merged = new Set(matchedPaths);
          const recheckErrors: string[] = [];
          for (const relPath of hookRes.modifiedPaths) {
            merged.add(relPath);
            recheckErrors.push(...validateDocJsonFile(docDir, relPath));
          }
          if (recheckErrors.length > 0) {
            throw new SpecTrailError({
              code: "GATE_FAILED",
              message: `同步回写后文档仓 JSON 校验失败，已中止发布：\n${recheckErrors.map((e) => `  - ${e}`).join("\n")}`,
            });
          }
          matchedPaths = [...merged];
        }
      }

      runGit(docDir, ["add", "-A", "--", ...matchedPaths]);
      runGit(docDir, ["commit", "-m", message.trim(), "--", ...matchedPaths]);
      committed = true;
      fileCount = matchedPaths.length;
    }

    const remoteRef = `refs/remotes/origin/${docBranch}`;
    const hasUnpushed = (): boolean => {
      const hasRemote = runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], {
        allowNonZero: true,
      }).status === 0;
      if (!hasRemote) return true;
      return getAheadBehind(docDir, "HEAD", remoteRef, true).ahead > 0;
    };

    if (!committed && !hasUnpushed()) {
      const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
      return {
        scopes: scopes.map((s) => s.raw),
        committed: false,
        pushed: false,
        commitSha: sha,
        fileCount: 0,
        branch: docBranch,
        rebasedRetries: 0,
        warnings,
      };
    }

    let rebasedRetries = 0;
    for (let attempt = 0; attempt <= MAX_REBASE_RETRIES; attempt++) {
      const pushRes = runGit(docDir, ["push", "--porcelain", "origin", `HEAD:refs/heads/${docBranch}`], {
        allowNonZero: true,
      });
      if (pushRes.status === 0) {
        runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
          allowNonZero: true,
        });
        const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
        return {
          scopes: scopes.map((s) => s.raw),
          committed,
          pushed: true,
          commitSha: sha,
          fileCount,
          branch: docBranch,
          rebasedRetries,
          warnings,
        };
      }

      const isNonFf = isNonFfPushFailure(pushRes.stderr, pushRes.stdout);
      if (!isNonFf || attempt === MAX_REBASE_RETRIES) {
        const code = isNonFf ? "DOC_CONFLICT" : classifyGitError(pushRes.stderr);
        throw new SpecTrailError({
          code,
          retryable: code === "NETWORK_ERROR" || isNonFf,
          message: `推送文档仓失败：${pushRes.stderr.trim() || pushRes.stdout.trim() || "远端拒绝"}`,
        });
      }

      rebaseOntoRemote(docDir, docBranch, true, maxTrailSizeMb);
      rebasedRetries++;
    }

    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      retryable: true,
      message: "文档仓并发推送重试次数已耗尽，请稍后重试 `cli doc publish`。",
    });
  });

  if (result.pushed && notifyOpenfolio) {
    await notifyOpenfolioSync(notifyOpenfolio);
  }
  return result;
}

export async function autoCommitAndPush(
  docDir: string,
  docBranch: string,
  scopes: DocScope[],
  message: string,
  explicitPathPrefixes?: string[],
  docRepository?: string,
  maxTrailSizeMb?: number,
  beforeCommit?: BeforeCommitHook,
  notifyOpenfolio?: NotifyOpenfolioOptions,
): Promise<PublishDocResult> {
  return publishDocScopes({
    docDir,
    docBranch,
    docRepository,
    scopes,
    message,
    explicitPathPrefixes,
    maxTrailSizeMb,
    beforeCommit,
    notifyOpenfolio,
  });
}

export interface ExtraFileRewrite {
  relPath: string;
  originalContent: string;
  nextContent: string;
  /** Allow rewriting a file that already has a pre-validated local diff (e.g., parent children after local create). */
  allowDirty?: boolean;
}

function dedupeDocScopes(scopes: DocScope[]): DocScope[] {
  const seen = new Set<string>();
  const out: DocScope[] = [];
  for (const s of scopes) {
    if (!seen.has(s.raw)) {
      seen.add(s.raw);
      out.push(s);
    }
  }
  return out;
}

/**
 * Transactional Trail move + publish helper shared by `change archive`, `change stage` (unarchive), and `change rename`.
 * Checks related dirty scopes & extra rewritten files BEFORE moving; if publishing fails before local commit,
 * restores original JSON, directory, and any uncommitted extra rewrites.
 */
export async function moveAndPublishTrail<T extends object>(options: {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  scope: DocScope;
  extraScopes?: DocScope[];
  fromRelDir: string;
  toRelDir: string;
  jsonFileName: string;
  originalState: T;
  nextState: T;
  commitMessage: string;
  maxTrailSizeMb?: number;
  extraFileRewrites?: ExtraFileRewrite[];
  mediaGate?: PublishMediaGateOptions;
  beforeCommit?: BeforeCommitHook;
  notifyOpenfolio?: NotifyOpenfolioOptions;
}): Promise<PublishDocResult> {
  const {
    docDir,
    docBranch,
    docRepository,
    scope,
    extraScopes = [],
    fromRelDir,
    toRelDir,
    jsonFileName,
    originalState,
    nextState,
    commitMessage,
    maxTrailSizeMb,
    extraFileRewrites = [],
    mediaGate,
    beforeCommit,
    notifyOpenfolio,
  } = options;

  const extraPaths = extraFileRewrites.map((r) => r.relPath);
  const preDirty = new Set(getDirtyEntries(docDir).map((e) => e.path));
  for (const rw of extraFileRewrites) {
    if (!rw.allowDirty && preDirty.has(rw.relPath)) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `检测到 \`${DOCS_REL_DIR}/${rw.relPath}\` 存在未提交本地改动，请先发布或清理后再执行当前操作。`,
        nextCommand: rw.relPath === PROTOTYPES_FILENAME ? 'cli doc publish --scope prototypes -m "docs: update prototypes"' : undefined,
      });
    }
  }

  const scopes = dedupeDocScopes([
    scope,
    ...extraScopes,
    ...(extraPaths.includes(PROTOTYPES_FILENAME)
      ? [
          {
            kind: "prototypes" as const,
            target: "prototypes",
            id: "prototypes",
            explicitArchive: false,
            raw: "prototypes",
          },
        ]
      : []),
  ]);
  const explicitPrefixes = [fromRelDir, toRelDir, ...extraPaths];
  assertNoRelatedDirtyScopes(docDir, scopes, commitMessage, explicitPrefixes);

  const fromAbs = join(docDir, fromRelDir);
  const toAbs = join(docDir, toRelDir);
  const fromJsonAbs = join(fromAbs, jsonFileName);
  const toJsonAbs = join(toAbs, jsonFileName);
  const headBefore = getLocalRefSha(docDir, "HEAD");

  let wroteJson = false;
  let moved = false;
  const writtenExtras: ExtraFileRewrite[] = [];
  try {
    writeJsonClean(fromJsonAbs, nextState);
    wroteJson = true;
    moveDir(fromAbs, toAbs);
    moved = true;
    for (const rw of extraFileRewrites) {
      writeFileSync(join(docDir, rw.relPath), rw.nextContent, "utf8");
      writtenExtras.push(rw);
    }
    return await publishDocScopes({
      docDir,
      docBranch,
      docRepository,
      scopes,
      message: commitMessage,
      explicitPathPrefixes: explicitPrefixes,
      maxTrailSizeMb,
      mediaGate,
      beforeCommit,
      notifyOpenfolio,
    });
  } catch (err: unknown) {
    const committedLocally = getLocalRefSha(docDir, "HEAD") !== headBefore;
    if (!committedLocally) {
      if (moved && existsSync(toAbs) && !existsSync(fromAbs)) {
        try {
          writeJsonClean(toJsonAbs, originalState);
          moveDir(toAbs, fromAbs);
        } catch {
          // preserve original error
        }
      } else if (!moved && wroteJson && existsSync(fromAbs)) {
        try {
          writeJsonClean(fromJsonAbs, originalState);
        } catch {
          // preserve original error
        }
      }
      for (const rw of writtenExtras) {
        try {
          writeFileSync(join(docDir, rw.relPath), rw.originalContent, "utf8");
        } catch {
          // preserve original error
        }
      }
      runGit(docDir, ["reset", "--", ...explicitPrefixes], { allowNonZero: true });
    }
    throw err;
  }
}

/**
 * Transactional Trail delete + publish helper used by `change cancel --mode delete` when the branch is untouched.
 * Moves the Trail to a same-filesystem temporary directory under `.git/` before publishing, so pre-commit failures
 * restore the Trail without cross-device EXDEV issues; purely local unpublished drafts skip `publishDocScopes`.
 */
export async function deleteAndPublishTrail(options: {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  scopes: DocScope[];
  targetRelDir: string;
  commitMessage: string;
  maxTrailSizeMb?: number;
  extraFileRewrites?: ExtraFileRewrite[];
  beforeCommit?: BeforeCommitHook;
  notifyOpenfolio?: NotifyOpenfolioOptions;
}): Promise<PublishDocResult> {
  const {
    docDir,
    docBranch,
    docRepository,
    scopes: inputScopes,
    targetRelDir,
    commitMessage,
    maxTrailSizeMb,
    extraFileRewrites = [],
    beforeCommit,
    notifyOpenfolio,
  } = options;

  assertDocCheckoutHealthy(docDir, docBranch, docRepository);

  const extraPaths = extraFileRewrites.map((r) => r.relPath);
  const preDirty = new Set(getDirtyEntries(docDir).map((e) => e.path));
  for (const rw of extraFileRewrites) {
    if (!rw.allowDirty && preDirty.has(rw.relPath)) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `检测到 \`${DOCS_REL_DIR}/${rw.relPath}\` 存在未提交本地改动，请先发布或清理后再执行当前操作。`,
      });
    }
  }

  const scopes = dedupeDocScopes(inputScopes);
  const explicitPrefixes = [targetRelDir, ...extraPaths];
  assertNoRelatedDirtyScopes(docDir, scopes, commitMessage, explicitPrefixes);

  const targetAbs = join(docDir, targetRelDir);
  const headBefore = getLocalRefSha(docDir, "HEAD");
  const backupRoot = mkdtempSync(join(getGitDir(docDir), "spectrail-del-"));
  const backupAbs = join(backupRoot, "trail");

  let movedToBackup = false;
  const writtenExtras: ExtraFileRewrite[] = [];
  try {
    if (existsSync(targetAbs)) {
      moveDir(targetAbs, backupAbs);
      movedToBackup = true;
    }
    for (const rw of extraFileRewrites) {
      writeFileSync(join(docDir, rw.relPath), rw.nextContent, "utf8");
      writtenExtras.push(rw);
    }

    const matchingDirty = getDirtyEntries(docDir)
      .map((e) => e.path)
      .filter((p) => explicitPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)));

    if (matchingDirty.length === 0) {
      const sha = headBefore ? headBefore.slice(0, 7) : "";
      return {
        scopes: scopes.map((s) => s.raw),
        committed: false,
        pushed: false,
        commitSha: sha,
        fileCount: 0,
        branch: docBranch,
        rebasedRetries: 0,
        warnings: [],
      };
    }

    return await publishDocScopes({
      docDir,
      docBranch,
      docRepository,
      scopes,
      message: commitMessage,
      explicitPathPrefixes: explicitPrefixes,
      maxTrailSizeMb,
      beforeCommit,
      notifyOpenfolio,
    });
  } catch (err: unknown) {
    const committedLocally = getLocalRefSha(docDir, "HEAD") !== headBefore;
    if (!committedLocally) {
      if (movedToBackup && existsSync(backupAbs) && !existsSync(targetAbs)) {
        try {
          moveDir(backupAbs, targetAbs);
        } catch {
          // preserve original error
        }
      }
      for (const rw of writtenExtras) {
        try {
          writeFileSync(join(docDir, rw.relPath), rw.originalContent, "utf8");
        } catch {
          // preserve original error
        }
      }
      runGit(docDir, ["reset", "--", ...explicitPrefixes], { allowNonZero: true });
    }
    throw err;
  } finally {
    removeDir(backupRoot);
  }
}

export interface SingleArchiveMergeResult {
  outcome: "merged" | "skipped_dirty" | "skipped_diverged" | "skipped_changed" | "local_only" | "failed";
  warning?: string;
}

function submodulePrMapEqual(
  current: ChangeState["submodulePrs"],
  expected: Record<string, string> | undefined,
): boolean {
  const curEntries = Object.entries(current ?? {}).map(([k, v]) => [k, v.pr] as const).sort(([a], [b]) => a.localeCompare(b));
  const expEntries = Object.entries(expected ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (curEntries.length !== expEntries.length) return false;
  for (let i = 0; i < curEntries.length; i++) {
    if (curEntries[i]![0] !== expEntries[i]![0] || curEntries[i]![1] !== expEntries[i]![1]) {
      return false;
    }
  }
  return true;
}

/**
 * Used by `cli status` to synchronously flip a single archived Change to `status: "merged"`.
 * Re-reads the file under lock to prevent clobbering concurrent edits, and never runs `--autostash` on dirty trees.
 */
export async function commitAndPushSingleArchiveMerge(
  docDir: string,
  docBranch: string,
  relJsonPath: string,
  expectedId: string,
  expectedPr: string,
  commitMessage: string,
  expectedSubmodulePrs?: Record<string, string>,
  beforeCommit?: (freshState: ChangeState) => void,
): Promise<SingleArchiveMergeResult> {
  try {
    return await withDocLock(docDir, () => {
      if (hasGitOperationInProgress(docDir) || getCurrentBranch(docDir) !== docBranch) {
        return { outcome: "skipped_diverged", warning: `文档仓状态异常，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      if (getDirtyEntries(docDir).some((e) => e.path === relJsonPath)) {
        return { outcome: "skipped_dirty", warning: `跳过自动标记 ${expectedId} 为 merged（该归档文件本地有未提交改动）。` };
      }

      const remoteRef = `refs/remotes/origin/${docBranch}`;
      if (
        runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], { allowNonZero: true }).status !==
        0
      ) {
        return { outcome: "skipped_diverged", warning: `文档仓缺少远端跟踪分支，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      const { ahead, behind } = getAheadBehind(docDir, "HEAD", remoteRef, true);
      if (ahead > 0 || behind > 0) {
        return { outcome: "skipped_diverged", warning: `文档仓尚未同步，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      const absJsonPath = join(docDir, relJsonPath);
      if (!existsSync(absJsonPath)) return { outcome: "skipped_changed" };

      let freshState: ChangeState;
      try {
        freshState = JSON.parse(readFileSync(absJsonPath, "utf8")) as ChangeState;
      } catch {
        return { outcome: "failed", warning: `归档文件 ${relJsonPath} JSON 损坏，无法自动标记 merged。` };
      }
      if (
        freshState.id !== expectedId ||
        freshState.status !== "archived" ||
        freshState.pr !== expectedPr ||
        !submodulePrMapEqual(freshState.submodulePrs, expectedSubmodulePrs)
      ) {
        return { outcome: "skipped_changed" };
      }

      beforeCommit?.(freshState);

      writeJsonClean(absJsonPath, { ...freshState, status: "merged" as const });
      const commitRes = runGit(docDir, ["commit", "--only", "-m", commitMessage, "--", relJsonPath], {
        allowNonZero: true,
      });
      if (commitRes.status !== 0) {
        writeJsonClean(absJsonPath, freshState);
        return { outcome: "failed", warning: `自动提交 ${expectedId} 的 merged 状态失败：${commitRes.stderr.trim()}` };
      }

      for (let attempt = 0; attempt <= 2; attempt++) {
        const pushRes = runGit(docDir, ["push", "--porcelain", "origin", `HEAD:refs/heads/${docBranch}`], {
          allowNonZero: true,
        });
        if (pushRes.status === 0) {
          runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
            allowNonZero: true,
          });
          return { outcome: "merged" };
        }
        const isNonFf = isNonFfPushFailure(pushRes.stderr, pushRes.stdout);
        if (!isNonFf || attempt === 2 || getDirtyEntries(docDir).length > 0) {
          return {
            outcome: "local_only",
            warning: `已将 ${expectedId} 标记为 merged（本地提交），但推送远端失败：${pushRes.stderr.trim() || pushRes.stdout.trim()}`,
          };
        }
        const fRes = runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
          allowNonZero: true,
        });
        if (fRes.status !== 0) {
          return { outcome: "local_only", warning: `已将 ${expectedId} 标记为 merged（本地提交），但拉取远端重试失败：${fRes.stderr.trim()}` };
        }
        const rbRes = runGit(docDir, ["rebase", remoteRef], { allowNonZero: true });
        if (rbRes.status !== 0) {
          if (hasGitOperationInProgress(docDir) === "rebase") {
            runGit(docDir, ["rebase", "--abort"], { allowNonZero: true });
          }
          return { outcome: "local_only", warning: `自动变基推送 ${expectedId} 的 merged 状态冲突，请稍后手动处理或运行 \`cli doc publish\`。` };
        }
      }
      return { outcome: "local_only", warning: `已将 ${expectedId} 标记为 merged（本地提交），但推送远端失败。` };
    });
  } catch (err: unknown) {
    if (isMulticaSyncError(err)) throw err;
    return { outcome: "failed", warning: `自动更新 ${expectedId} 为 merged 失败：${(err as Error).message}` };
  }
}
