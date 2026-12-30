import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  getCurrentBranch,
  getRepoRoot,
  loadStore,
  parseArchiveDirName,
  requireWorkflowConfig,
  resolveEffectiveOpenfolioUrl,
  resolveOpenfolioLink,
  runGit,
  type EntityKind,
} from "@open-folio/core";
import {
  assertNoExtraPositionals,
  getBoolFlag,
  getStringFlag,
  parseFlags,
} from "../args.js";
import { inferBranchEntity, type CliRuntime, type CommandOutput } from "../context.js";

const KIND_LABELS: Record<EntityKind, string> = {
  topic: "Topic",
  change: "Change",
  spike: "Spike",
};

const VALID_KINDS = new Set<EntityKind>(["topic", "change", "spike"]);

function inferKindFromLocalDocs(docDir: string, trailRef: string): EntityKind | null {
  if (!existsSync(docDir)) return null;
  try {
    const store = loadStore(docDir);
    const matches = new Set<EntityKind>();
    const archived = parseArchiveDirName(trailRef);
    if (archived) {
      if (store.archivedTopics.some((t) => t.dirName === trailRef)) matches.add("topic");
      if (store.archivedChanges.some((c) => c.dirName === trailRef)) matches.add("change");
      if (store.archivedSpikes.some((s) => s.dirName === trailRef)) matches.add("spike");
    } else {
      if (store.activeTopics.some((t) => t.id === trailRef)) matches.add("topic");
      if (store.activeChanges.some((c) => c.id === trailRef)) matches.add("change");
      if (store.activeSpikes.some((s) => s.id === trailRef)) matches.add("spike");
      if (matches.size === 0) {
        if (store.archivedTopics.some((t) => t.id === trailRef)) matches.add("topic");
        if (store.archivedChanges.some((c) => c.id === trailRef)) matches.add("change");
        if (store.archivedSpikes.some((s) => s.id === trailRef)) matches.add("spike");
      }
    }
    return matches.size === 1 ? [...matches][0]! : null;
  } catch {
    return null;
  }
}

export async function runLink(
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    kind: { type: "string" },
    doc: { type: "string" },
    share: { type: "boolean" },
    offline: { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 0);

  const rawId = getStringFlag(parsed, "id")?.trim() || undefined;
  const rawKind = getStringFlag(parsed, "kind")?.trim() || undefined;
  const doc = getStringFlag(parsed, "doc")?.trim() || undefined;
  const shareMode = getBoolFlag(parsed, "share");
  const offline = getBoolFlag(parsed, "offline");

  if (rawKind && !VALID_KINDS.has(rawKind as EntityKind)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--kind 必须为 change | topic | spike，收到 "${rawKind}"。`,
    });
  }

  const repoRoot = getRepoRoot(runtime.cwd);
  const workflow = requireWorkflowConfig(repoRoot);

  const branch = getCurrentBranch(repoRoot);
  const inferred = inferBranchEntity(branch);
  const trail = rawId ?? inferred?.id;
  if (!trail) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "在非 change/<id>、topic/<id> 或 spike/<id> 分支下运行时，必须显式传入 `--id <id>`。",
    });
  }

  let kind: EntityKind | undefined = rawKind as EntityKind | undefined;
  if (!kind && inferred && inferred.id === trail) {
    kind = inferred.kind;
  }
  if (!kind) {
    const fromDocs = inferKindFromLocalDocs(join(repoRoot, DOCS_REL_DIR), trail);
    if (fromDocs) kind = fromDocs;
  }
  if (!kind) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无法自动识别 \`${trail}\` 的类型，请显式传入 \`--kind change|topic|spike\`。`,
    });
  }

  const remoteRes = runGit(repoRoot, ["remote", "get-url", "origin"], { allowNonZero: true });
  if (remoteRes.status !== 0 || !remoteRes.stdout.trim()) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      message: "当前仓库未配置 `origin` 远端地址，无法生成 OpenFolio 链接。",
    });
  }

  const effectiveOpenfolio = resolveEffectiveOpenfolioUrl(repoRoot, workflow.openfolioUrl);
  const resolved = await resolveOpenfolioLink({
    openfolioUrl: effectiveOpenfolio.url,
    openfolioUrlSource: effectiveOpenfolio.source,
    repositoryUrl: remoteRes.stdout.trim(),
    integrationBranch: workflow.integrationBranch,
    kind,
    trail,
    document: doc,
    mode: shareMode ? "share" : "workbench",
    offline,
  });

  const targetTitle = `${KIND_LABELS[kind]} \`${trail}\`${doc ? ` · ${doc}` : ""}`;
  const lines = shareMode
    ? [
        `OpenFolio 只读分享链接（${targetTitle}）`,
        `- 网页链接：${resolved.webUrl}`,
        `- Agent 文本：${resolved.agentUrl}`,
      ]
    : [
        `OpenFolio 工作台链接（${targetTitle}）`,
        `- 工作台链接：${resolved.webUrl}`,
      ];

  return {
    text: lines.join("\n"),
    json: {
      mode: resolved.mode,
      shortened: resolved.shortened,
      kind,
      trail,
      integrationBranch: workflow.integrationBranch,
      repository: resolved.repository,
      webUrl: resolved.webUrl,
      ...(resolved.agentUrl ? { agentUrl: resolved.agentUrl } : {}),
      ...(doc ? { document: doc } : {}),
    },
  };
}
