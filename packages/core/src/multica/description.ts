import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangeState, EntityKind, SpikeState, TopicState } from "../types.ts";

export const MANAGED_SECTION_HEADING = "## SpecTrail";
export const MANAGED_SECTION_FOOTER = "*Managed by SpecTrail*";
export const ACCEPTANCE_HTML_FILENAME = "acceptance.html";
export const ACCEPTANCE_MD_FILENAME = "acceptance.md";
export const METADATA_KEY_ACCEPTANCE_SHA = "spectrail_acceptance_sha";
export const METADATA_KEY_ACCEPTANCE_CARD = "spectrail_acceptance_card";
export const METADATA_KEY_ACCEPTANCE_MD_SHA = "spectrail_acceptance_md_sha";
export const METADATA_KEY_ACCEPTANCE_MD_CARD = "spectrail_acceptance_md_card";

export interface AcceptanceDocSpec {
  readonly filename: typeof ACCEPTANCE_HTML_FILENAME | typeof ACCEPTANCE_MD_FILENAME;
  readonly format: "html" | "markdown";
  readonly shaMetadataKey: string;
  readonly cardMetadataKey: string;
}

export const ACCEPTANCE_DOC_SPECS: readonly AcceptanceDocSpec[] = [
  {
    filename: ACCEPTANCE_HTML_FILENAME,
    format: "html",
    shaMetadataKey: METADATA_KEY_ACCEPTANCE_SHA,
    cardMetadataKey: METADATA_KEY_ACCEPTANCE_CARD,
  },
  {
    filename: ACCEPTANCE_MD_FILENAME,
    format: "markdown",
    shaMetadataKey: METADATA_KEY_ACCEPTANCE_MD_SHA,
    cardMetadataKey: METADATA_KEY_ACCEPTANCE_MD_CARD,
  },
];

const MAX_SUMMARY_CHARS = 30_000;

export interface AcceptanceReportRenderItem {
  filename: string;
  openfolioUrl?: string | null;
  /** Either an already-uploaded Multica card line (`!file[<filename>](...)`) or a local placeholder `!file[<filename>](<absPath>)`. */
  attachmentLine?: string | null;
}

export interface ManagedDescriptionInput {
  kind: EntityKind;
  state: TopicState | ChangeState | SpikeState;
  trailAbsDir: string;
  summaryDocs: readonly string[];
  openfolioUrl?: string | null;
  acceptanceReports?: ReadonlyArray<AcceptanceReportRenderItem>;
}

export interface ManagedBlockMatch {
  startIndex: number;
  endIndex: number;
  block: string;
}

export function computeBufferSha256Short(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

function isExternalOrSpecialRef(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("data:") ||
    lower.startsWith("#") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("blob:")
  );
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
    if (!raw || isExternalOrSpecialRef(raw)) continue;
    refs.add(raw);
  }
  return [...refs];
}

function stripMarkdownCode(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (!fenceChar) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
      if (openMatch) {
        const marker = openMatch[1]!;
        const rest = line.slice(openMatch[0].length);
        // Per CommonMark, backtick fence info strings cannot contain backticks.
        if (marker[0] !== "`" || !rest.includes("`")) {
          fenceChar = marker[0] as "`" | "~";
          fenceLen = marker.length;
          continue;
        }
      }
      // Strip matched inline code spans on a single line (backtick-count-aware so an unmatched backtick never eats text).
      out.push(line.replace(/(`+)[^\n]*?\1/g, ""));
    } else {
      const closeRe = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  return out.join("\n");
}

/**
 * Scans a Markdown document for relative local image/media references (`![...](...)` and embedded
 * HTML `<img|video|audio|source src="...">`) outside code blocks/spans, ignoring regular doc links
 * like `[acceptance.html](./acceptance.html)`.
 */
export function findMarkdownLocalRelativeMediaRefs(markdown: string): string[] {
  const cleaned = stripMarkdownCode(markdown);
  const refs = new Set<string>();

  const mdImageRe = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'(][^)\n]*)?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdImageRe.exec(cleaned)) !== null) {
    const raw = (m[1] ?? m[2] ?? "").trim();
    if (!raw || isExternalOrSpecialRef(raw)) continue;
    refs.add(raw);
  }

  const htmlMediaRe = /<(?:img|video|audio|source)\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  while ((m = htmlMediaRe.exec(cleaned)) !== null) {
    const raw = (m[1] ?? m[2] ?? "").trim();
    if (!raw || isExternalOrSpecialRef(raw)) continue;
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

export function formatPrMarkdownLink(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  const pullMatch = /\/pull\/(\d+)(?:[/?#].*)?$/i.exec(trimmed);
  if (pullMatch?.[1]) {
    return `[#${pullMatch[1]}](${trimmed})`;
  }
  const mrMatch = /\/merge_requests\/(\d+)(?:[/?#].*)?$/i.exec(trimmed);
  if (mrMatch?.[1]) {
    return `[!${mrMatch[1]}](${trimmed})`;
  }
  return `[查看 PR](${trimmed})`;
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
      metaLines.push(`- **批次 PR**：${topic.prs.map(formatPrMarkdownLink).join("、")}`);
    }
    if (topic.submodulePrs && Object.keys(topic.submodulePrs).length > 0) {
      for (const [subPath, urls] of Object.entries(topic.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        if (urls.length > 0) {
          metaLines.push(`- **子模块 \`${subPath}\` 批次 PR**：${urls.map(formatPrMarkdownLink).join("、")}`);
        }
      }
    }
    if (topic.cancelReason) metaLines.push(`- **取消原因**：${topic.cancelReason}`);
  } else if (input.kind === "change") {
    const ch = input.state as ChangeState;
    metaLines.push(`- **分支**：\`${ch.branch}\``);
    if (ch.topic) metaLines.push(`- **Topic**：\`${ch.topic}\``);
    if (ch.parent) metaLines.push(`- **父 Change**：\`${ch.parent}\``);
    if (ch.pr) metaLines.push(`- **PR**：${formatPrMarkdownLink(ch.pr)}`);
    if (ch.submodulePrs && Object.keys(ch.submodulePrs).length > 0) {
      for (const [subPath, sub] of Object.entries(ch.submodulePrs).sort(([a], [b]) => a.localeCompare(b))) {
        metaLines.push(`- **子模块 \`${subPath}\` PR**：${formatPrMarkdownLink(sub.pr)}`);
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

  const acceptanceItems = (input.acceptanceReports ?? []).filter(
    (item) => Boolean(item.openfolioUrl || item.attachmentLine),
  );
  if (input.kind === "change" && acceptanceItems.length > 0) {
    lines.push("", "### 验收报告");
    const openfolioLinks = acceptanceItems
      .filter((item): item is AcceptanceReportRenderItem & { openfolioUrl: string } => Boolean(item.openfolioUrl))
      .map((item) => `[${item.filename}](${item.openfolioUrl})`);
    if (openfolioLinks.length > 0) {
      lines.push("", `- **OpenFolio 在线查看**：${openfolioLinks.join(" · ")}`);
    }
    for (const item of acceptanceItems) {
      if (item.attachmentLine) {
        lines.push("", item.attachmentLine);
      }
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

export function extractUrlFromAcceptanceCard(card: string | null | undefined): string | null {
  if (!card) return null;
  const m = /!?file\[[^\]]+\]\(([^)\s]+)\)|\[[^\]]+\]\(([^)\s]+)\)/i.exec(card);
  const url = (m?.[1] ?? m?.[2] ?? "").trim();
  return url || null;
}

/**
 * Extracts the Multica-rewritten attachment link/card line for an acceptance file from a description returned after upload.
 * Supports both relative server paths (`/api/attachments/...`) and external CDN URLs (`https://...`),
 * while skipping excluded URLs (such as the OpenFolio share link, unrewritten local path, or stale cached card URL).
 * When a managed block exists, restricts scanning to the last `### 验收报告` subsection and falls back only
 * to text appended after the managed block so references in `### 摘要` can never poison extraction.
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

  const scan = (text: string, preferLast = false): string | null => {
    let matchedCard: string | null = null;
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
        if (!preferLast) return m[0];
        matchedCard = m[0];
      } else if (!fallbackLink || preferLast) {
        fallbackLink = m[0];
      }
    }
    return matchedCard ?? fallbackLink;
  };

  const managed = findManagedBlock(description);
  if (managed) {
    const headingRe = /^### 验收报告[ \t]*\r?$/gm;
    let lastHeadingIdx = -1;
    let hm: RegExpExecArray | null;
    while ((hm = headingRe.exec(managed.block)) !== null) {
      lastHeadingIdx = hm.index;
    }
    if (lastHeadingIdx >= 0) {
      const inAcceptanceSection = scan(managed.block.slice(lastHeadingIdx));
      if (inAcceptanceSection) return inAcceptanceSection;
    }
    const tail = description.slice(managed.endIndex);
    // Multica appends non-inlined attachments chronologically at the end, so prefer the last match.
    return tail ? scan(tail, true) : null;
  }
  return scan(description);
}
