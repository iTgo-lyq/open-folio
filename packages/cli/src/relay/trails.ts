import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMulticaIssueUrl,
  getMulticaEntityConfig,
  listMulticaIssuesByProperty,
  readMulticaConfig,
  updateMulticaIssueDescription,
  type EntityKind,
  type MulticaConfig,
  type MulticaIssueRef,
} from "@open-folio/core";

const MULTICA_TIMEOUT_MS = 15_000;
const TRAIL_REF_RE = /^(topic|change|spike)\/([A-Za-z0-9._-]+)$/;
const RELATED_TRAILS_HEADING_RE = /^##\s+(?:Related Trails|关联任务)\s*$/m;
const NEXT_H2_RE = /^##\s+/m;

export interface ResolvedPropertyRow {
  property_id?: string;
  name?: string;
  type?: string;
  value?: unknown;
  display?: string;
}

export interface ResolvedMulticaIssue {
  id: string;
  identifier: string;
  workspace_id: string | null;
  description: string;
  description_revision: number | null;
  boundTrail: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function kindToDirPlural(kind: EntityKind): string {
  if (kind === "topic") return "topics";
  if (kind === "change") return "changes";
  return "spikes";
}

function buildGlobalFlags(config: MulticaConfig): string[] {
  const flags = ["--server-url", config.serverUrl, "--workspace-id", config.workspaceId];
  if (config.profile) flags.push("--profile", config.profile);
  return flags;
}

export function extractBoundTrailFromProperties(
  properties: unknown,
  bindingProperty: string,
): string | null {
  const target = bindingProperty.trim();
  const targetLower = target.toLowerCase();

  if (Array.isArray(properties)) {
    for (const raw of properties) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as ResolvedPropertyRow;
      const idMatch = typeof row.property_id === "string" && row.property_id === target;
      const nameMatch = typeof row.name === "string" && row.name.trim().toLowerCase() === targetLower;
      if (!idMatch && !nameMatch) continue;
      if (typeof row.value === "string" && row.value.trim()) return row.value.trim();
      if (typeof row.display === "string" && row.display.trim()) return row.display.trim();
    }
    return null;
  }

  // Defensive fallback if an older server returns a plain map keyed by property id/name.
  if (properties && typeof properties === "object") {
    const map = properties as Record<string, unknown>;
    for (const [k, v] of Object.entries(map)) {
      if ((k === target || k.toLowerCase() === targetLower) && typeof v === "string" && v.trim()) {
        return v.trim();
      }
    }
  }
  return null;
}

export function getMulticaIssueResolved(
  config: MulticaConfig,
  issueId: string,
  cwd: string,
): { found: boolean; issue?: ResolvedMulticaIssue; error?: string } {
  const args = [
    ...buildGlobalFlags(config),
    "issue",
    "get",
    issueId,
    "--resolve-properties",
    "--output",
    "json",
  ];
  let stdout = "";
  try {
    stdout = execFileSync("multica", args, {
      cwd,
      encoding: "utf8",
      timeout: MULTICA_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string | Buffer; status?: number };
    const stderrText =
      typeof e.stderr === "string"
        ? e.stderr.trim()
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString("utf8").trim()
          : "";
    const msg = stderrText || e.message;
    if (e.status === 5 || /not found|未找到|404/i.test(msg)) {
      return { found: false };
    }
    return { found: false, error: msg };
  }

  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const id = typeof parsed.id === "string" ? parsed.id : "";
    const identifier = typeof parsed.identifier === "string" ? parsed.identifier : issueId;
    if (!id) return { found: false, error: "multica issue get returned missing id." };
    const workspaceId = typeof parsed.workspace_id === "string" ? parsed.workspace_id : null;
    if (workspaceId && workspaceId !== config.workspaceId) {
      return { found: false };
    }
    const boundTrail = extractBoundTrailFromProperties(parsed.properties, config.bindingProperty);
    return {
      found: true,
      issue: {
        id,
        identifier,
        workspace_id: workspaceId,
        description: typeof parsed.description === "string" ? parsed.description : "",
        description_revision:
          typeof parsed.description_revision === "number" ? parsed.description_revision : null,
        boundTrail,
      },
    };
  } catch (err) {
    return { found: false, error: `Failed to parse multica issue JSON: ${(err as Error).message}` };
  }
}

export function resolveTrailMulticaRef(
  docDir: string,
  trailRef: string,
): { valid: boolean; kind?: EntityKind; trailRef?: string; multica?: MulticaIssueRef; error?: string } {
  const match = TRAIL_REF_RE.exec(trailRef.trim());
  if (!match || trailRef.includes("..")) {
    return {
      valid: false,
      error: `Invalid trail ref "${trailRef}": expected <topic|change|spike>/<id>.`,
    };
  }
  const kind = match[1] as EntityKind;
  const id = match[2]!;
  const plural = kindToDirPlural(kind);
  const jsonName = `${kind}.json`;

  const candidatePaths: string[] = [];
  const activeJson = join(docDir, plural, id, jsonName);
  if (existsSync(activeJson)) {
    candidatePaths.push(activeJson);
  } else {
    const archiveDir = join(docDir, "archive", plural);
    if (existsSync(archiveDir)) {
      const archivePattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${escapeRegExp(id)}$`);
      const matches = readdirSync(archiveDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && archivePattern.test(d.name))
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a));
      for (const dirName of matches) {
        const archivedJson = join(archiveDir, dirName, jsonName);
        if (existsSync(archivedJson)) candidatePaths.push(archivedJson);
      }
    }
  }

  for (const jsonPath of candidatePaths) {
    try {
      const state = JSON.parse(readFileSync(jsonPath, "utf8")) as Record<string, unknown>;
      const m = state.multica as Record<string, unknown> | undefined;
      if (
        m &&
        typeof m.id === "string" &&
        m.id.trim() &&
        typeof m.identifier === "string" &&
        m.identifier.trim() &&
        typeof m.url === "string" &&
        m.url.trim()
      ) {
        return {
          valid: true,
          kind,
          trailRef: `${kind}/${id}`,
          multica: { id: m.id.trim(), identifier: m.identifier.trim(), url: m.url.trim() },
        };
      }
      return { valid: true, kind, trailRef: `${kind}/${id}` };
    } catch {
      // ignore malformed trail file
    }
  }

  return { valid: true, kind, trailRef: `${kind}/${id}` };
}

function lookupTrailIssueByPropertyFallback(
  config: MulticaConfig,
  kind: EntityKind,
  trailRef: string,
  cwd: string,
): { multica?: MulticaIssueRef; warning?: string } {
  const entityCfg = getMulticaEntityConfig(config, kind);
  if (!entityCfg) return {};
  try {
    const matches = listMulticaIssuesByProperty(config, entityCfg.projectId, trailRef, {
      includeClosed: true,
      cwd,
    });
    if (matches.length === 0) return {};
    const openMatch = matches.find(
      (m) => m.status_category !== "closed" && m.status !== "cancelled" && m.status !== "done",
    );
    const chosen = openMatch ?? matches[0]!;
    return {
      multica: {
        id: chosen.id,
        identifier: chosen.identifier,
        url: buildMulticaIssueUrl(config, chosen.id),
      },
    };
  } catch (err) {
    return { warning: (err as Error).message };
  }
}

export function appendRelatedTrailCard(
  description: string,
  trailRef: string,
  trailIssue: MulticaIssueRef,
): { changed: boolean; description: string } {
  const normalized = description.replace(/\r\n/g, "\n");
  if (normalized.includes(`mention://issue/${trailIssue.id}`)) {
    return { changed: false, description: normalized };
  }

  const bulletLine = `- [${trailIssue.identifier}](mention://issue/${trailIssue.id}) · \`${trailRef}\``;
  const headingMatch = RELATED_TRAILS_HEADING_RE.exec(normalized);

  if (!headingMatch) {
    const trimmedEnd = normalized.trimEnd();
    const next = trimmedEnd
      ? `${trimmedEnd}\n\n## Related Trails\n\n${bulletLine}\n`
      : `## Related Trails\n\n${bulletLine}\n`;
    return { changed: true, description: next };
  }

  const sectionStart = headingMatch.index + headingMatch[0].length;
  const rest = normalized.slice(sectionStart);
  const nextH2 = NEXT_H2_RE.exec(rest);
  const sectionEnd = nextH2 ? sectionStart + nextH2.index : normalized.length;

  const beforeSection = normalized.slice(0, sectionStart);
  const sectionBody = normalized.slice(sectionStart, sectionEnd).trimEnd();
  const afterSection = normalized.slice(sectionEnd);

  const updatedBody = sectionBody ? `${sectionBody}\n${bulletLine}` : `\n\n${bulletLine}`;
  const separator = afterSection ? `\n\n${afterSection.replace(/^\n+/, "")}` : "\n";
  return {
    changed: true,
    description: `${beforeSection}${updatedBody}${separator}`,
  };
}

export function inspectMulticaContext(
  cwd: string,
  issueId?: string,
): {
  multica: {
    configured: boolean;
    workspaceId?: string;
    bindingProperty?: string;
    warning?: string;
  };
  issue?: {
    id: string;
    identifier: string;
    sameWorkspace: boolean;
    isTrailIssue: boolean;
    boundTrail: string | null;
    warning?: string;
  };
} {
  const docDir = join(cwd, ".spectrail", "docs");
  const cfgRes = readMulticaConfig(docDir);
  if (!cfgRes.exists) {
    return { multica: { configured: false } };
  }
  if ("error" in cfgRes) {
    return {
      multica: {
        configured: false,
        warning: cfgRes.error,
      },
    };
  }
  const config = cfgRes.config;
  const multica = {
    configured: true,
    workspaceId: config.workspaceId,
    bindingProperty: config.bindingProperty,
  };
  if (!issueId) {
    return { multica };
  }

  const fetched = getMulticaIssueResolved(config, issueId, cwd);
  if (!fetched.found || !fetched.issue) {
    return {
      multica,
      issue: {
        id: issueId,
        identifier: issueId,
        sameWorkspace: false,
        isTrailIssue: false,
        boundTrail: null,
        ...(fetched.error ? { warning: fetched.error } : {}),
      },
    };
  }

  return {
    multica,
    issue: {
      id: fetched.issue.id,
      identifier: fetched.issue.identifier,
      sameWorkspace: true,
      isTrailIssue: fetched.issue.boundTrail !== null,
      boundTrail: fetched.issue.boundTrail,
    },
  };
}

export function linkTrailToConversationIssue(params: {
  cwd: string;
  issueId: string;
  trailRef: string;
}): Record<string, unknown> {
  const docDir = join(params.cwd, ".spectrail", "docs");
  const cfgRes = readMulticaConfig(docDir);
  if (!cfgRes.exists) {
    return { ok: true, action: "skipped", reason: "multica_not_configured" };
  }
  if ("error" in cfgRes) {
    return {
      ok: true,
      action: "skipped",
      reason: "multica_config_invalid",
      warning: cfgRes.error,
    };
  }
  const config = cfgRes.config;

  const trailRes = resolveTrailMulticaRef(docDir, params.trailRef);
  if (!trailRes.valid) {
    return { ok: false, error: trailRes.error };
  }
  let trailIssue = trailRes.multica;
  let lookupWarning: string | undefined;
  if (!trailIssue && trailRes.kind && trailRes.trailRef) {
    // Worktree-published Trails update the remote doc repo without pulling primary <cwd>/.spectrail/docs/.
    // Fall back to read-only Multica Custom Property lookup (zero local git mutations).
    const fallback = lookupTrailIssueByPropertyFallback(
      config,
      trailRes.kind,
      trailRes.trailRef,
      params.cwd,
    );
    trailIssue = fallback.multica;
    lookupWarning = fallback.warning;
  }
  if (!trailIssue) {
    return {
      ok: true,
      action: "skipped",
      reason: "trail_not_synced",
      trail: trailRes.trailRef,
      ...(lookupWarning ? { warning: lookupWarning } : {}),
    };
  }

  const convRes = getMulticaIssueResolved(config, params.issueId, params.cwd);
  if (!convRes.found || !convRes.issue) {
    return {
      ok: true,
      action: "skipped",
      reason: "different_workspace_or_not_found",
      ...(convRes.error ? { warning: convRes.error } : {}),
    };
  }
  const convIssue = convRes.issue;

  if (convIssue.id === trailIssue.id || convIssue.boundTrail !== null) {
    return {
      ok: true,
      action: "skipped",
      reason: "trail_issue",
      boundTrail: convIssue.boundTrail ?? trailRes.trailRef,
    };
  }

  const updated = appendRelatedTrailCard(convIssue.description, trailRes.trailRef!, trailIssue);
  if (!updated.changed) {
    return {
      ok: true,
      action: "already_linked",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue,
    };
  }

  try {
    updateMulticaIssueDescription(config, convIssue.id, updated.description, {
      baseRevision: convIssue.description_revision,
      cwd: params.cwd,
    });
    return {
      ok: true,
      action: "linked",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue,
    };
  } catch (err) {
    return {
      ok: true,
      action: "failed_non_blocking",
      issueId: convIssue.id,
      trail: trailRes.trailRef,
      trailIssue,
      warning: (err as Error).message,
    };
  }
}
