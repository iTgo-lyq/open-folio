import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  createMediaStorageAdapter,
  formatByteSize,
  getCurrentBranch,
  getRepoRoot,
  isSafeRelativePath,
  isSpecTrailError,
  mediaContentTypeForPath,
  parseScope,
  parseTrailFileFromDocDir,
  requireWorkflowConfig,
  resolvePrimaryWorktreeRoot,
  resolveRepoMediaPrefix,
  resolveTrailMediaTarget,
  type DocScope,
  type MediaStorageAdapter,
  type ResolvedTrailMediaTarget,
  type WorkflowConfig,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../args.js";
import { inferBranchScope, type CliRuntime, type CommandOutput } from "../context.js";

interface MediaWorkspaceContext {
  repoRoot: string;
  primaryRoot: string;
  docDir: string;
  branch: string | null;
  workflow: WorkflowConfig;
  repoPrefix: string;
  adapter: MediaStorageAdapter;
}

function prepareMediaWorkspace(cwd: string): MediaWorkspaceContext {
  const repoRoot = getRepoRoot(cwd);
  const primaryRoot = resolvePrimaryWorktreeRoot(repoRoot);
  const docDir = join(repoRoot, DOCS_REL_DIR);
  const branch = getCurrentBranch(repoRoot);
  const workflow = requireWorkflowConfig(repoRoot);

  if (!workflow.mediaStorage) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: "当前仓库 `.spectrail/workflow.json` 未配置 `mediaStorage`，无法使用 `cli media` 命令。",
    });
  }

  const adapter = createMediaStorageAdapter(workflow.mediaStorage, primaryRoot);
  const repoPrefix = resolveRepoMediaPrefix(repoRoot, primaryRoot, workflow.mediaStorage);

  return { repoRoot, primaryRoot, docDir, branch, workflow, repoPrefix, adapter };
}

function assertMediaCredentials(adapter: MediaStorageAdapter): void {
  const status = adapter.checkCredentials();
  if (!status.configured) {
    throw new SpecTrailError({
      code: "AUTH_ERROR",
      message: status.hint ?? `对象存储（${adapter.provider}）本地凭据未就绪，请先向用户确认主工作区 \`${status.primaryEnvPath}\` 配置。`,
    });
  }
}

function displayLocalPath(cwd: string, rawArg: string, absPath: string): string {
  const rel = relative(resolve(cwd), absPath);
  if (rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("/")) {
    return rel.split(sep).join("/");
  }
  return rawArg;
}

function assertUploadableFile(absPath: string, displayPath: string): void {
  if (!existsSync(absPath)) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `文件不存在：\`${displayPath}\``,
    });
  }
  const st = lstatSync(absPath);
  if (st.isSymbolicLink()) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `不支持上传符号链接：\`${displayPath}\``,
    });
  }
  if (!st.isFile()) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `上传目标必须为普通文件：\`${displayPath}\``,
    });
  }
}

function scopesConflict(explicitScope: DocScope, parsedDocScope: DocScope): boolean {
  if (explicitScope.kind !== parsedDocScope.kind) return true;
  if (explicitScope.id !== parsedDocScope.id) return true;
  if (explicitScope.explicitArchive && !parsedDocScope.explicitArchive) return true;
  if (explicitScope.explicitArchive && parsedDocScope.explicitArchive && explicitScope.target !== parsedDocScope.target) {
    return true;
  }
  return false;
}

interface PlannedUploadItem {
  rawArg: string;
  absPath: string;
  displayPath: string;
  key: string;
  contentType: string;
  scopeRaw: string | null;
  keyPrefix: string | null;
}

function planTrailUploadItem(
  ctx: MediaWorkspaceContext,
  cwd: string,
  rawArg: string,
  explicitScope: DocScope | null,
  customPath: string | undefined,
): PlannedUploadItem {
  const absPath = resolve(cwd, rawArg);
  const displayPath = displayLocalPath(cwd, rawArg, absPath);
  assertUploadableFile(absPath, displayPath);

  if (customPath !== undefined && !isSafeRelativePath(customPath)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--path 必须为合法相对路径：\`${customPath}\``,
    });
  }

  const parsedFromDoc = parseTrailFileFromDocDir(ctx.docDir, absPath);
  let targetScope: DocScope | null = null;
  let relInsideTrail: string;

  if (parsedFromDoc) {
    if (explicitScope && scopesConflict(explicitScope, parsedFromDoc.scope)) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `文件 \`${displayPath}\` 属于 \`${parsedFromDoc.scope.raw}\`，与显式传入的 \`--scope ${explicitScope.raw}\` 不一致。`,
      });
    }
    // Always preserve the concrete doc-dir scope (e.g. `archive/changes/2025-01-01-foo` stays pinned to its archive date).
    targetScope = parsedFromDoc.scope;
    relInsideTrail = customPath ?? parsedFromDoc.trailRelPath;
  } else {
    targetScope = explicitScope ?? inferBranchScope(ctx.branch);
    if (!targetScope) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `无法自动推导 \`${displayPath}\` 所属 Trail，请显式传入 \`--scope <change|topic|spike>/<id>\`。`,
      });
    }
    const baseName = basename(absPath);
    relInsideTrail = customPath ?? `assets/${baseName}`;
  }

  if (!isSafeRelativePath(relInsideTrail)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `目标 Trail 相对路径非法：\`${relInsideTrail}\``,
    });
  }

  const trail: ResolvedTrailMediaTarget = resolveTrailMediaTarget(ctx.docDir, ctx.repoPrefix, targetScope);
  return {
    rawArg,
    absPath,
    displayPath,
    key: `${trail.keyPrefix}${relInsideTrail}`,
    contentType: mediaContentTypeForPath(absPath),
    scopeRaw: trail.scopeRaw,
    keyPrefix: trail.keyPrefix,
  };
}

async function runUpload(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    scope: { type: "string" },
    path: { type: "string" },
    rm: { type: "boolean" },
  });

  if (parsed.positionals.length === 0) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "缺少待上传文件路径（用法：`cli media upload <file...> [--scope <kind/id>] [--path <rel>] [--rm]`）。",
    });
  }

  const scopeRaw = getStringFlag(parsed, "scope");
  const customPath = getStringFlag(parsed, "path");
  const removeAfter = getBoolFlag(parsed, "rm");

  if (parsed.positionals.length > 1 && customPath !== undefined) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "批量上传多个文件时不能同时指定 `--path`，请分别上传或省略 `--path`。",
    });
  }

  const explicitScope = scopeRaw ? parseScope(scopeRaw) : null;
  const ctx = prepareMediaWorkspace(runtime.cwd);
  assertMediaCredentials(ctx.adapter);

  const planned: PlannedUploadItem[] = [];
  const seenKeys = new Set<string>();
  for (const rawArg of parsed.positionals) {
    const item = planTrailUploadItem(ctx, runtime.cwd, rawArg, explicitScope, customPath);
    if (seenKeys.has(item.key)) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `本次批量上传存在重复目标对象路径：\`${item.key}\`（请检查同名文件或拆开上传）。`,
      });
    }
    seenKeys.add(item.key);
    planned.push(item);
  }

  const uploaded: Array<{
    localPath: string;
    key: string;
    url: string;
    size: number;
    contentType?: string;
    etag?: string;
    removed: boolean;
  }> = [];
  const completedSteps: string[] = [];

  for (const item of planned) {
    try {
      const bytes = readFileSync(item.absPath);
      const info = await ctx.adapter.upload({
        key: item.key,
        body: bytes,
        contentType: item.contentType,
        overwrite: false,
      });
      let removed = false;
      if (removeAfter) {
        unlinkSync(item.absPath);
        removed = true;
      }
      uploaded.push({
        localPath: item.displayPath,
        key: info.key,
        url: info.url,
        size: info.size,
        contentType: info.contentType,
        etag: info.etag,
        removed,
      });
      completedSteps.push(`uploaded ${item.displayPath} -> ${info.url}${removed ? " (removed local)" : ""}`);
    } catch (err: unknown) {
      if (completedSteps.length > 0) {
        if (isSpecTrailError(err)) {
          throw new SpecTrailError({
            code: err.code,
            message: err.message,
            retryable: err.retryable,
            exitCode: err.exitCode,
            completedSteps: [...completedSteps, ...(err.completedSteps ?? [])],
            nextCommand: err.nextCommand,
          });
        }
        throw new SpecTrailError({
          code: "NETWORK_ERROR",
          message: (err as Error)?.message ?? String(err),
          completedSteps,
        });
      }
      throw err;
    }
  }

  const uniqueScopes = [...new Set(planned.map((p) => p.scopeRaw).filter(Boolean))];
  const uniquePrefixes = [...new Set(planned.map((p) => p.keyPrefix).filter(Boolean))];
  const lines = [
    `已上传 ${uploaded.length} 个媒体文件（provider: \`${ctx.adapter.provider}\`）：`,
    ...uploaded.map(
      (u) =>
        `- \`${u.localPath}\` -> ${u.url}（${formatByteSize(u.size)}${u.removed ? "，已删除本地文件" : ""}）`,
    ),
    "请将文档/原型中的相对引用替换为上述公开 URL。",
  ];

  return {
    text: lines.join("\n"),
    json: {
      provider: ctx.adapter.provider,
      scope: uniqueScopes.length === 1 ? uniqueScopes[0] : uniqueScopes,
      prefix: uniquePrefixes.length === 1 ? uniquePrefixes[0] : uniquePrefixes,
      uploaded,
    },
  };
}

async function runUpdate(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    scope: { type: "string" },
    path: { type: "string" },
    key: { type: "string" },
    rm: { type: "boolean" },
  });

  if (parsed.positionals.length === 0) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "缺少待更新文件路径（用法：`cli media update <file> [--scope <kind/id>] [--path <rel>] [--key <key>] [--rm]`）。",
    });
  }
  assertNoExtraPositionals(parsed, 1);

  const rawArg = parsed.positionals[0]!;
  const scopeRaw = getStringFlag(parsed, "scope");
  const customPath = getStringFlag(parsed, "path");
  const explicitKey = getStringFlag(parsed, "key");
  const removeAfter = getBoolFlag(parsed, "rm");

  if (explicitKey !== undefined && (scopeRaw !== undefined || customPath !== undefined)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "`--key` 与 `--scope` / `--path` 互斥，请二选一。",
    });
  }

  const ctx = prepareMediaWorkspace(runtime.cwd);
  assertMediaCredentials(ctx.adapter);

  let item: PlannedUploadItem;
  if (explicitKey !== undefined) {
    if (!isSafeRelativePath(explicitKey)) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `--key 必须为合法相对对象路径：\`${explicitKey}\``,
      });
    }
    const absPath = resolve(runtime.cwd, rawArg);
    const displayPath = displayLocalPath(runtime.cwd, rawArg, absPath);
    assertUploadableFile(absPath, displayPath);
    item = {
      rawArg,
      absPath,
      displayPath,
      key: explicitKey,
      contentType: mediaContentTypeForPath(absPath),
      scopeRaw: null,
      keyPrefix: null,
    };
  } else {
    const explicitScope = scopeRaw ? parseScope(scopeRaw) : null;
    item = planTrailUploadItem(ctx, runtime.cwd, rawArg, explicitScope, customPath);
  }

  const bytes = readFileSync(item.absPath);
  const info = await ctx.adapter.upload({
    key: item.key,
    body: bytes,
    contentType: item.contentType,
    overwrite: true,
  });

  let removed = false;
  if (removeAfter) {
    unlinkSync(item.absPath);
    removed = true;
  }

  const lines = [
    `已覆盖更新媒体对象（provider: \`${ctx.adapter.provider}\`）：`,
    `- \`${item.displayPath}\` -> ${info.url}（${formatByteSize(info.size)}${removed ? "，已删除本地文件" : ""}）`,
    `- Key：\`${info.key}\``,
  ];

  return {
    text: lines.join("\n"),
    json: {
      provider: ctx.adapter.provider,
      scope: item.scopeRaw,
      updated: {
        localPath: item.displayPath,
        key: info.key,
        url: info.url,
        size: info.size,
        contentType: info.contentType,
        etag: info.etag,
        removed,
      },
    },
  };
}

async function runList(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    scope: { type: "string" },
    prefix: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const scopeRaw = getStringFlag(parsed, "scope");
  const explicitPrefix = getStringFlag(parsed, "prefix");
  if (scopeRaw !== undefined && explicitPrefix !== undefined) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "`--prefix` 与 `--scope` 互斥，请二选一。",
    });
  }

  const ctx = prepareMediaWorkspace(runtime.cwd);
  assertMediaCredentials(ctx.adapter);

  let prefix: string;
  if (explicitPrefix !== undefined) {
    const trimmed = explicitPrefix.replace(/\/+$/, "");
    if (!trimmed || !isSafeRelativePath(trimmed)) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `--prefix 必须为合法相对对象前缀：\`${explicitPrefix}\``,
      });
    }
    prefix = explicitPrefix.endsWith("/") ? `${trimmed}/` : trimmed;
  } else {
    const targetScope = scopeRaw ? parseScope(scopeRaw) : inferBranchScope(ctx.branch);
    if (targetScope) {
      const trail = resolveTrailMediaTarget(ctx.docDir, ctx.repoPrefix, targetScope);
      prefix = trail.keyPrefix;
    } else {
      prefix = `${ctx.repoPrefix}/`;
    }
  }

  const objects = await ctx.adapter.list(prefix);
  const lines =
    objects.length === 0
      ? [`前缀 \`${prefix}\` 下暂无媒体对象。`]
      : [
          `前缀 \`${prefix}\` 共 ${objects.length} 个媒体对象：`,
          ...objects.map((o) => `- \`${o.key}\`（${formatByteSize(o.size)}） ${o.url}`),
        ];

  return {
    text: lines.join("\n"),
    json: {
      provider: ctx.adapter.provider,
      prefix,
      count: objects.length,
      objects,
    },
  };
}

async function runInfo(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    scope: { type: "string" },
  });

  if (parsed.positionals.length === 0) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "缺少查询目标（用法：`cli media info <path|key> [--scope <kind/id>]`）。",
    });
  }
  assertNoExtraPositionals(parsed, 1);

  const targetArg = parsed.positionals[0]!;
  const scopeRaw = getStringFlag(parsed, "scope");
  const explicitScope = scopeRaw ? parseScope(scopeRaw) : null;

  const ctx = prepareMediaWorkspace(runtime.cwd);
  assertMediaCredentials(ctx.adapter);

  let key: string;
  const parsedFromDoc = parseTrailFileFromDocDir(ctx.docDir, resolve(runtime.cwd, targetArg));
  if (parsedFromDoc) {
    if (explicitScope && scopesConflict(explicitScope, parsedFromDoc.scope)) {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `路径 \`${targetArg}\` 属于 \`${parsedFromDoc.scope.raw}\`，与显式传入的 \`--scope ${explicitScope.raw}\` 不一致。`,
      });
    }
    const trail = resolveTrailMediaTarget(ctx.docDir, ctx.repoPrefix, parsedFromDoc.scope);
    key = `${trail.keyPrefix}${parsedFromDoc.trailRelPath}`;
  } else if (!explicitScope && targetArg.startsWith(`${ctx.repoPrefix}/`) && isSafeRelativePath(targetArg)) {
    key = targetArg;
  } else {
    const inferredScope = explicitScope ?? inferBranchScope(ctx.branch);
    if (inferredScope && isSafeRelativePath(targetArg)) {
      const trail = resolveTrailMediaTarget(ctx.docDir, ctx.repoPrefix, inferredScope);
      key = `${trail.keyPrefix}${targetArg}`;
    } else if (isSafeRelativePath(targetArg)) {
      key = targetArg;
    } else {
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: `非法媒体查询路径或对象键：\`${targetArg}\``,
      });
    }
  }

  const info = await ctx.adapter.info(key);
  if (!info) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `远端不存在媒体对象：\`${key}\``,
    });
  }

  const lines = [
    `媒体对象 \`${info.key}\``,
    `- URL：${info.url}`,
    `- 大小：${formatByteSize(info.size)}`,
    ...(info.contentType ? [`- 类型：${info.contentType}`] : []),
    ...(info.etag ? [`- ETag：${info.etag}`] : []),
    ...(info.lastModified ? [`- 更新时间：${info.lastModified}`] : []),
  ];

  return {
    text: lines.join("\n"),
    json: {
      provider: ctx.adapter.provider,
      object: info,
    },
  };
}

export async function runMedia(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  switch (subcommand) {
    case "upload":
      return runUpload(argv, runtime);
    case "update":
      return runUpdate(argv, runtime);
    case "list":
      return runList(argv, runtime);
    case "info":
      return runInfo(argv, runtime);
    default:
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: subcommand
          ? `未知 media 子命令：${subcommand}（支持：upload | update | list | info）。`
          : "缺少 media 子命令（支持：upload | update | list | info）。",
      });
  }
}
