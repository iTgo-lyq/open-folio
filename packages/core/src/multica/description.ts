import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangeState, EntityKind, SpikeState, TopicState } from "../types.ts";

export const MANAGED_SECTION_HEADING = "## SpecTrail";
export const MANAGED_SECTION_FOOTER = "*Managed by SpecTrail*";
export const ACCEPTANCE_HTML_FILENAME = "acceptance.html";
export const METADATA_KEY_ACCEPTANCE_SHA = "spectrail_acceptance_sha";
export const METADATA_KEY_ACCEPTANCE_CARD = "spectrail_acceptance_card";

const MAX_SUMMARY_CHARS = 30_000;

export interface ManagedDescriptionInput {
  kind: EntityKind;
  state: TopicState | ChangeState | SpikeState;
  trailAbsDir: string;
  summaryDocs: readonly string[];
  openfolioUrl?: string | null;
  acceptanceHtmlOpenfolioUrl?: string | null;
  /** Either an already-uploaded Multica card line (`!file[acceptance.html](...)`) or a local placeholder `[acceptance.html](<absPath>)`. */
  acceptanceAttachmentLine?: string | null;
}

export interface ManagedBlockMatch {
  startIndex: number;
  endIndex: number;
  block: string;
}

export function computeFileSha256Short(absPath: string): string {
  const bytes = readFileSync(absPath);
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/**
 * Scans an HTML document for relative local resource references (`src` / `href`)
 * that cannot load inside Multica's opaque-origin `srcDoc` iframe preview.
 */
export function findLocalRelativeAssetRefs(html: string): string[] {
  const refs = new Set<string>();
  const attrRe = /<(?:img|script|link|source|video|audio)\b[^>]*?\b(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(html)) !== null) {
    const raw = (m[1] ?? m[2] ?? "").trim();
    if (!raw) continue;
    if (
      raw.startsWith("http://") ||
      raw.startsWith("https://") ||
      raw.startsWith("//") ||
      raw.startsWith("data:") ||
      raw.startsWith("#") ||
      raw.startsWith("mailto:") ||
      raw.startsWith("javascript:") ||
      raw.startsWith("blob:")
    ) {
      continue;
    }
    refs.add(raw);
  }
  return [...refs];
}

function readSummaryBody(input: ManagedDescriptionInput): { sourceLabel?: string; body: string } | null {
  if (input.kind === "spike") {
    const spike = input.state as SpikeState;
    if (spike.summary?.trim()) {
      return { sourceLabel: "结论摘要", body: spike.summary.trim() };
    }
  }
  for (const filename of input.summaryDocs) {
    const abs = join(input.trailAbsDir, filename);
    if (!existsSync(abs)) continue;
    try {
      if (!lstatSync(abs).isFile()) continue;
      const content = readFileSync(abs, "utf8").trim();
      if (content) {
        return { sourceLabel: filename, body: content };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function truncateSummary(body: string, openfolioUrl?: string | null): string {
  if (body.length <= MAX_SUMMARY_CHARS) return body;
  const suffix = openfolioUrl
    ? `\n\n…（内容过长已截断，完整文档请查看 [OpenFolio](${openfolioUrl})）`
    : "\n\n…（内容过长已截断）";
  return `${body.slice(0, MAX_SUMMARY_CHARS)}${suffix}`;
}

/**
 * Prevents embedded body text from accidentally terminating the managed block early.
 */
function sanitizeEmbeddedManagedMarkers(body: string): string {
  return body
    .replace(/^([ \t]*)[_*]Managed by SpecTrail[_*]([ \t]*\r?)$/gm, "$1Managed by SpecTrail$2")
    .replace(/^([ \t]*)## SpecTrail([ \t]*\r?)$/gm, "$1### SpecTrail$2");
}

export function buildManagedDescriptionBlock(input: ManagedDescriptionInput): string {
  const lines: string[] = [MANAGED_SECTION_HEADING, ""];

  const metaLines: string[] = [];
  if (input.openfolioUrl) {
    metaLines.push(`- **OpenFolio**：[查看 Trail 详情](${input.openfolioUrl})`);
  }
  if (input.kind === "topic") {
    const topic = input.state as TopicState;
    metaLines.push(`- **里程碑**：${topic.milestone}`);
    if (topic.branch) metaLines.push(`- **分支**：\`${topic.branch}\``);
    if (topic.prs && topic.prs.length > 0) {
      metaLines.push(`- **批次 PR**：${topic.prs.join("、")}`);
    }
    if (topic.submodulePrs && Object.keys(topic.submodulePrs).length > 0) {
      for (const [subPath, urls] of Object.entries(topic.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        if (urls.length > 0) metaLines.push(`- **子模块 \`${subPath}\` 批次 PR**：${urls.join("、")}`);
      }
    }
    if (topic.cancelReason) metaLines.push(`- **取消原因**：${topic.cancelReason}`);
  } else if (input.kind === "change") {
    const ch = input.state as ChangeState;
    metaLines.push(`- **分支**：\`${ch.branch}\``);
    if (ch.topic) metaLines.push(`- **Topic**：\`${ch.topic}\``);
    if (ch.parent) metaLines.push(`- **父 Change**：\`${ch.parent}\``);
    if (ch.pr) metaLines.push(`- **PR**：${ch.pr}`);
    if (ch.submodulePrs && Object.keys(ch.submodulePrs).length > 0) {
      for (const [subPath, sub] of Object.entries(ch.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        metaLines.push(`- **子模块 \`${subPath}\` PR**：${sub.pr}`);
      }
    }
    if (ch.cancelReason) metaLines.push(`- **取消原因**：${ch.cancelReason}`);
  } else {
    const sp = input.state as SpikeState;
    metaLines.push(`- **分支**：\`${sp.branch}\``);
    if (sp.change) metaLines.push(`- **关联 Change**：\`${sp.change}\``);
    if (sp.topic) metaLines.push(`- **Topic**：\`${sp.topic}\``);
  }
  if (metaLines.length > 0) {
    lines.push(...metaLines);
  }

  const summary = readSummaryBody(input);
  if (summary) {
    lines.push("", `### 摘要（${summary.sourceLabel}）`, "");
    const safeBody = sanitizeEmbeddedManagedMarkers(truncateSummary(summary.body, input.openfolioUrl));
    lines.push(safeBody);
  }

  if (input.kind === "change" && (input.acceptanceHtmlOpenfolioUrl || input.acceptanceAttachmentLine)) {
    lines.push("", "### 验收报告", "");
    if (input.acceptanceHtmlOpenfolioUrl) {
      lines.push(`- **OpenFolio 在线查看**：[acceptance.html](${input.acceptanceHtmlOpenfolioUrl})`);
    }
    if (input.acceptanceAttachmentLine) {
      lines.push("", input.acceptanceAttachmentLine);
    }
  }

  lines.push("", MANAGED_SECTION_FOOTER);
  return lines.join("\n").trim();
}

/**
 * Finds the TipTap-safe managed block (`## SpecTrail` ... `*Managed by SpecTrail*`) inside an issue description.
 * Also matches `_Managed by SpecTrail_` (TipTap/markdown italic alias) and falls back to EOF if footer was removed.
 */
export function findManagedBlock(description: string): ManagedBlockMatch | null {
  const headingMatch = /^## SpecTrail[ \t]*\r?$/m.exec(description);
  if (!headingMatch || headingMatch.index === undefined) return null;

  const startIndex = headingMatch.index;
  const afterHeading = description.slice(startIndex + headingMatch[0].length);
  const footerMatch = /^[_*]Managed by SpecTrail[_*][ \t]*\r?$/m.exec(afterHeading);

  const endIndex = footerMatch && footerMatch.index !== undefined
    ? startIndex + headingMatch[0].length + footerMatch.index + footerMatch[0].length
    : description.length;

  return {
    startIndex,
    endIndex,
    block: description.slice(startIndex, endIndex),
  };
}

export function spliceManagedBlock(
  existingDescription: string | null | undefined,
  newBlock: string,
): { fullDescription: string; existingBlock: string | null; changed: boolean } {
  const current = existingDescription ?? "";
  const match = findManagedBlock(current);
  if (match) {
    const normalizedOld = match.block.trim();
    const normalizedNew = newBlock.trim();
    if (normalizedOld === normalizedNew) {
      return { fullDescription: current, existingBlock: match.block, changed: false };
    }
    const before = current.slice(0, match.startIndex);
    const after = current.slice(match.endIndex);
    return {
      fullDescription: `${before}${normalizedNew}${after}`,
      existingBlock: match.block,
      changed: true,
    };
  }

  const trimmed = current.trimEnd();
  if (!trimmed) {
    return { fullDescription: newBlock.trim(), existingBlock: null, changed: true };
  }
  return {
    fullDescription: `${trimmed}\n\n${newBlock.trim()}`,
    existingBlock: null,
    changed: true,
  };
}

/**
 * Extracts the Multica-rewritten attachment link/card line for `acceptance.html` from a description returned after upload.
 * Supports both relative server paths (`/api/attachments/...`) and external CDN URLs (`https://...`),
 * while skipping excluded URLs (such as the OpenFolio share link or the unrewritten local path).
 */
export function extractUploadedAcceptanceCard(
  description: string | null | undefined,
  options: { filename?: string; excludeUrls?: ReadonlyArray<string | null | undefined> } = {},
): string | null {
  if (!description) return null;
  const filename = options.filename ?? ACCEPTANCE_HTML_FILENAME;
  const excluded = new Set(
    (options.excludeUrls ?? []).filter((u): u is string => typeof u === "string" && u.length > 0),
  );
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cardRe = new RegExp(`(!?file\\[${escaped}\\]|\\[${escaped}\\])\\(([^)\\s]+)\\)`, "gi");

  const scan = (text: string): string | null => {
    let fallbackLink: string | null = null;
    cardRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = cardRe.exec(text)) !== null) {
      const prefix = m[1] ?? "";
      const target = m[2] ?? "";
      if (!target || excluded.has(target)) continue;
      if (!target.startsWith("http://") && !target.startsWith("https://") && !target.startsWith("/")) {
        continue;
      }
      if (/^!?file\[/i.test(prefix)) {
        return m[0];
      }
      if (!fallbackLink) {
        fallbackLink = m[0];
      }
    }
    return fallbackLink;
  };

  const block = findManagedBlock(description)?.block;
  if (block) {
    const inBlock = scan(block);
    if (inBlock) return inBlock;
  }
  return scan(description);
}
