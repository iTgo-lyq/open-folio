import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  docPathToScope,
  syncMulticaChangeStatusFastPath,
  syncMulticaEntities,
  type BeforeCommitHook,
  type MulticaSyncContext,
  type MulticaSyncTarget,
} from "@open-folio/core";

const KIND_PLURAL = {
  topic: "topics",
  change: "changes",
  spike: "spikes",
} as const;

function deriveTargetsFromMatchedPaths(docDir: string, matchedPaths: readonly string[]): MulticaSyncTarget[] {
  const targets: MulticaSyncTarget[] = [];
  const seen = new Set<string>();
  for (const relPath of matchedPaths) {
    const sc = docPathToScope(relPath);
    if (!sc || sc.kind === "prototypes" || sc.kind === "multica") continue;
    // Check that the owning Trail's state JSON still exists on disk:
    // - Syncs in-Trail file deletions (e.g. removing acceptance.html or summary.md)
    // - Skips deleted or moved-away Trails (e.g. active -> archive move or cancel --mode delete)
    const plural = KIND_PLURAL[sc.kind];
    const trailJsonPath = sc.explicitArchive
      ? join(docDir, "archive", plural, sc.target, `${sc.kind}.json`)
      : join(docDir, plural, sc.target, `${sc.kind}.json`);
    if (!existsSync(trailJsonPath)) continue;
    const key = `${sc.kind}:${sc.explicitArchive ? "archive" : "active"}:${sc.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ kind: sc.kind, target: sc.target });
  }
  return targets;
}

export function buildMulticaPublishBeforeCommit(ctx: MulticaSyncContext): BeforeCommitHook {
  return async (matchedPaths) => {
    const targets = deriveTargetsFromMatchedPaths(ctx.docDir, matchedPaths);
    if (targets.length === 0) return;
    const res = await syncMulticaEntities(ctx, targets);
    return {
      modifiedPaths: res.modifiedPaths,
      warnings: res.warnings,
    };
  };
}

export function buildMulticaTargetsBeforeCommit(
  ctx: MulticaSyncContext,
  targets: readonly MulticaSyncTarget[],
): BeforeCommitHook {
  return async () => {
    const res = await syncMulticaEntities(ctx, targets);
    return {
      modifiedPaths: res.modifiedPaths,
      warnings: res.warnings,
    };
  };
}

export function buildMulticaStageFastBeforeCommit(ctx: MulticaSyncContext, changeId: string): BeforeCommitHook {
  return async () => {
    const res = await syncMulticaChangeStatusFastPath(ctx, changeId);
    return {
      modifiedPaths: res.modifiedPaths,
      warnings: res.warnings,
    };
  };
}

export function reloadJsonIfExists<T>(absJsonPath: string, fallback: T): T {
  try {
    if (!existsSync(absJsonPath)) return fallback;
    return JSON.parse(readFileSync(absJsonPath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function appendMulticaWarnings(lines: string[], warnings: readonly string[] | undefined): void {
  if (!warnings || warnings.length === 0) return;
  for (const w of warnings) {
    lines.push(`- 警告：${w}`);
  }
}
