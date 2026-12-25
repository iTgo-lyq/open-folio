import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Heading } from "./model.ts";

type AstNode = {
  type: string;
  value?: string;
  depth?: number;
  url?: string;
  identifier?: string;
  children?: AstNode[];
  position?: { start: { line: number } };
  data?: Record<string, unknown>;
};

export function markdownWithoutFrontMatter(body: string): string {
  const opening = /^\uFEFF?---[ \t]*(?:\r\n?|\n)/.exec(body);
  if (!opening) return body;
  const rest = body.slice(opening[0].length);
  const closing = /(?:^|[\r\n])---[ \t]*(?=[\r\n]|$)/.exec(rest);
  if (!closing) return body;
  const block = rest.slice(0, closing.index);
  const lines = block.split(/\r\n?|\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  if (!lines.length || !lines.some((l) => /^[A-Za-z0-9_.-]+\s*:/.test(l))) {
    return body;
  }
  const end = opening[0].length + closing.index + closing[0].length;
  return body.slice(0, end).replace(/[^\r\n]/g, " ") + body.slice(end);
}

export const parseMarkdown = (body: string) =>
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .parse(markdownWithoutFrontMatter(body));

export const nodeText = (node: AstNode): string =>
  node.value ?? (node.children ?? []).map(nodeText).join("");

export function headingId(text: string, seen: Map<string, number>): string {
  const base =
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-") || "section";
  let id = base;
  let n = 0;
  while (seen.has(id)) id = `${base}-${++n}`;
  seen.set(id, 1);
  return id;
}

export function inspectMarkdown(body: string) {
  const tree = parseMarkdown(body) as AstNode;
  const headings: Heading[] = [];
  const links: { url: string; line: number }[] = [];
  const definitions = new Map<string, string>();
  function collect(n: AstNode) {
    if (
      n.type === "definition" &&
      n.identifier &&
      n.url &&
      !definitions.has(n.identifier)
    ) {
      definitions.set(n.identifier, n.url);
    }
    n.children?.forEach(collect);
  }
  collect(tree);
  const seen = new Map<string, number>();
  function visit(n: AstNode) {
    if (n.type === "heading") {
      headings.push({
        id: headingId(nodeText(n), seen),
        text: nodeText(n),
        depth: n.depth!,
        line: n.position?.start.line ?? 1,
      });
    }
    if ((n.type === "link" || n.type === "image") && n.url) {
      links.push({ url: n.url, line: n.position?.start.line ?? 1 });
    }
    if (
      (n.type === "linkReference" || n.type === "imageReference") &&
      n.identifier &&
      definitions.has(n.identifier)
    ) {
      links.push({
        url: definitions.get(n.identifier)!,
        line: n.position?.start.line ?? 1,
      });
    }
    n.children?.forEach(visit);
  }
  visit(tree);
  const title =
    headings.find((heading) => heading.depth === 1)?.text ?? headings[0]?.text;
  return { title, headings, links, tree };
}

/**
 * Strips inline Markdown syntax from a heading line to match remark `nodeText(heading)`
 * so heading text and generated anchor IDs stay in parity with `remarkHeadings`.
 */
function stripInlineMarkdownForHeading(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;

  const parseSegment = (str: string): string => stripInlineMarkdownForHeading(str);

  while (i < len) {
    const ch = input[i]!;

    // Backslash escape of ASCII punctuation
    if (ch === "\\" && i + 1 < len && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(input[i + 1]!)) {
      out += input[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code span: one or more backticks matched by exact same count
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < len && input[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      let closeIdx = input.indexOf(delim, i + ticks);
      while (
        closeIdx !== -1 &&
        ((closeIdx > 0 && input[closeIdx - 1] === "`") ||
          input[closeIdx + ticks] === "`")
      ) {
        closeIdx = input.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        let content = input.slice(i + ticks, closeIdx);
        if (
          content.length >= 2 &&
          content.startsWith(" ") &&
          content.endsWith(" ") &&
          content.trim().length > 0
        ) {
          content = content.slice(1, -1);
        }
        out += content;
        i = closeIdx + ticks;
        continue;
      }
      out += delim;
      i += ticks;
      continue;
    }

    // Image ![alt](...) or ![alt][ref] -> remark nodeText omits image alt (image has no children/value)
    if (ch === "!" && input[i + 1] === "[") {
      const closeBracket = findMatchingBracket(input, i + 1);
      if (closeBracket !== -1) {
        if (input[closeBracket + 1] === "(") {
          const closeParen = findMatchingParen(input, closeBracket + 1);
          if (closeParen !== -1) {
            i = closeParen + 1;
            continue;
          }
        } else if (input[closeBracket + 1] === "[") {
          const closeRef = input.indexOf("]", closeBracket + 2);
          if (closeRef !== -1) {
            i = closeRef + 1;
            continue;
          }
        }
      }
    }

    // Link [label](url) or [label][ref]
    if (ch === "[") {
      const closeBracket = findMatchingBracket(input, i);
      if (closeBracket !== -1) {
        if (input[closeBracket + 1] === "(") {
          const closeParen = findMatchingParen(input, closeBracket + 1);
          if (closeParen !== -1) {
            out += parseSegment(input.slice(i + 1, closeBracket));
            i = closeParen + 1;
            continue;
          }
        } else if (input[closeBracket + 1] === "[") {
          const closeRef = input.indexOf("]", closeBracket + 2);
          if (closeRef !== -1) {
            out += parseSegment(input.slice(i + 1, closeBracket));
            i = closeRef + 1;
            continue;
          }
        }
      }
    }

    // Autolink <https://...>
    if (ch === "<") {
      const closeAngle = input.indexOf(">", i + 1);
      if (closeAngle !== -1) {
        const inner = input.slice(i + 1, closeAngle);
        if (/^[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*$/.test(inner)) {
          out += inner;
          i = closeAngle + 1;
          continue;
        }
      }
    }

    // Strong / Emphasis / Strikethrough delimiters: **, __, ~~, *, _
    if (
      (ch === "*" || ch === "_" || ch === "~") &&
      (input[i + 1] === ch || ch === "*" || ch === "_")
    ) {
      const isDouble = input[i + 1] === ch;
      if (ch === "~" && !isDouble) {
        out += ch;
        i++;
        continue;
      }
      const delim = isDouble ? ch + ch : ch;
      // Avoid stripping intraword underscores like foo_bar_baz (CommonMark rule)
      const prevChar = i > 0 ? input[i - 1]! : "";
      const nextChar = input[i + delim.length] ?? "";
      const intrawordUnderscore =
        ch === "_" &&
        /[A-Za-z0-9]/.test(prevChar) &&
        /[A-Za-z0-9]/.test(nextChar);
      if (!intrawordUnderscore && nextChar && !/\s/.test(nextChar)) {
        const closeIdx = findClosingEmphasis(input, i + delim.length, delim, ch === "_");
        if (closeIdx !== -1) {
          out += parseSegment(input.slice(i + delim.length, closeIdx));
          i = closeIdx + delim.length;
          continue;
        }
      }
    }

    out += ch;
    i++;
  }
  return out;
}

function findMatchingBracket(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const c = str[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      const end = str.indexOf("`", i + 1);
      if (end !== -1) i = end;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const c = str[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingEmphasis(
  str: string,
  startIdx: number,
  delim: string,
  forbidTrailingWord: boolean,
): number {
  const len = delim.length;
  for (let i = startIdx; i <= str.length - len; i++) {
    if (str[i] === "\\") {
      i++;
      continue;
    }
    if (str[i] === "`") {
      let ticks = 1;
      while (i + ticks < str.length && str[i + ticks] === "`") ticks++;
      const end = str.indexOf("`".repeat(ticks), i + ticks);
      if (end !== -1) {
        i = end + ticks - 1;
        continue;
      }
    }
    if (str.slice(i, i + len) === delim) {
      const prev = i > startIdx ? str[i - 1]! : "";
      const next = str[i + len] ?? "";
      if (!prev || /\s/.test(prev)) continue;
      if (forbidTrailingWord && /[A-Za-z0-9]/.test(next)) continue;
      return i;
    }
  }
  return -1;
}

function stripInlineCodeSpans(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\") {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (line[i] === "`") {
      let ticks = 1;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      let closeIdx = line.indexOf(delim, i + ticks);
      while (
        closeIdx !== -1 &&
        ((closeIdx > 0 && line[closeIdx - 1] === "`") ||
          line[closeIdx + ticks] === "`")
      ) {
        closeIdx = line.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        out += " ";
        i = closeIdx + ticks;
        continue;
      }
    }
    out += line[i]!;
    i++;
  }
  return out;
}

/**
 * Single-pass lightweight Markdown metadata extractor for server-side indexing.
 * Extracts title, headings (with IDs matching `remarkHeadings`), and links without
 * allocating a full unified/remark AST per file.
 */
export function fastInspectMarkdown(body: string): {
  title: string | undefined;
  headings: Heading[];
  links: { url: string; line: number }[];
} {
  const clean = markdownWithoutFrontMatter(body);
  const lines = clean.split(/\r\n?|\n/);
  const headings: Heading[] = [];
  const links: { url: string; line: number }[] = [];
  const defs = new Map<string, string>();
  const refUsages: { id: string; line: number }[] = [];
  const seenHeading = new Map<string, number>();

  let fenceChar = "";
  let fenceLen = 0;

  // Track candidate paragraph line for Setext headings (only when directly followed by === or ---)
  let prevParagraphLine: string | null = null;
  let prevParagraphLineNo = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    const trimmed = line.trimStart();
    const indent = line.length - trimmed.length;

    // Fenced code blocks (0-3 leading spaces)
    if (indent <= 3) {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fenceMatch) {
        const ch = fenceMatch[1]![0]!;
        const len = fenceMatch[1]!.length;
        if (!fenceChar) {
          // CommonMark: backtick info string cannot contain backticks
          const info = trimmed.slice(len);
          if (ch !== "`" || !info.includes("`")) {
            fenceChar = ch;
            fenceLen = len;
            prevParagraphLine = null;
            continue;
          }
        } else if (
          ch === fenceChar &&
          len >= fenceLen &&
          trimmed.slice(len).trim() === ""
        ) {
          fenceChar = "";
          fenceLen = 0;
          prevParagraphLine = null;
          continue;
        }
      }
    }
    if (fenceChar) continue;

    if (!trimmed) {
      prevParagraphLine = null;
      continue;
    }

    // Setext heading underline (=== or ---) directly after a plain paragraph line
    if (prevParagraphLine !== null && indent <= 3) {
      const setext = /^(=+|-+)[ \t]*$/.exec(trimmed);
      if (setext) {
        const depth = setext[1]![0] === "=" ? 1 : 2;
        const text = stripInlineMarkdownForHeading(prevParagraphLine.trim()).trim();
        headings.push({
          id: headingId(text, seenHeading),
          text,
          depth,
          line: prevParagraphLineNo,
        });
        prevParagraphLine = null;
        continue;
      }
    }

    // Reference link definition: [id]: url
    if (indent <= 3) {
      const defMatch = /^\[([^\]]+)\]:[ \t]*(?:<([^>\s]+)>|([^\s]+))/.exec(trimmed);
      if (defMatch) {
        const id = defMatch[1]!.trim().replace(/\s+/g, " ").toLowerCase();
        const url = defMatch[2] ?? defMatch[3]!;
        if (id && url && !defs.has(id)) defs.set(id, url);
        prevParagraphLine = null;
        continue;
      }
    }

    // ATX heading: #{1,6} (followed by space/tab or end of line)
    if (indent <= 3) {
      const hMatch = /^(#{1,6})(?:[ \t]+(.*?)|[ \t]*)$/.exec(trimmed);
      if (hMatch) {
        const depth = hMatch[1]!.length;
        let rawContent = (hMatch[2] ?? "").trim();
        // Strip optional closing sequence of # preceded by space/tab
        rawContent = rawContent.replace(/(?:^|[ \t])#+[ \t]*$/, "").trim();
        const text = stripInlineMarkdownForHeading(rawContent).trim();
        headings.push({
          id: headingId(text, seenHeading),
          text,
          depth,
          line: lineNo,
        });
        prevParagraphLine = null;
        // Also extract links that appear inside headings
        if (rawContent.includes("](") || rawContent.includes("][")) {
          extractLinksFromLine(rawContent, lineNo, links, refUsages);
        }
        continue;
      }
    }

    // Links on regular lines
    if (line.includes("](") || line.includes("][")) {
      extractLinksFromLine(line, lineNo, links, refUsages);
    }

    // Update candidate paragraph line for Setext headings
    if (
      indent <= 3 &&
      !/^(?:>|[-+*][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$|\|)/.test(trimmed)
    ) {
      prevParagraphLine =
        prevParagraphLine !== null
          ? `${prevParagraphLine}\n${line.trim()}`
          : line.trim();
      if (prevParagraphLineNo === 0 || !prevParagraphLine.includes("\n")) {
        prevParagraphLineNo = lineNo;
      }
    } else {
      prevParagraphLine = null;
    }
  }

  for (const r of refUsages) {
    const url = defs.get(r.id);
    if (url) links.push({ url, line: r.line });
  }

  const title =
    headings.find((heading) => heading.depth === 1)?.text ?? headings[0]?.text;
  return { title, headings, links };
}

function extractLinksFromLine(
  line: string,
  lineNo: number,
  links: { url: string; line: number }[],
  refUsages: { id: string; line: number }[],
): void {
  const noCode = stripInlineCodeSpans(line);
  let i = 0;
  while (i < noCode.length) {
    if (noCode[i] === "\\") {
      i += 2;
      continue;
    }
    const isImg = noCode[i] === "!" && noCode[i + 1] === "[";
    if (isImg || noCode[i] === "[") {
      const bracketStart = isImg ? i + 1 : i;
      const closeBracket = findMatchingBracket(noCode, bracketStart);
      if (closeBracket !== -1) {
        if (noCode[closeBracket + 1] === "(") {
          const closeParen = findMatchingParen(noCode, closeBracket + 1);
          if (closeParen !== -1) {
            const rawTarget = noCode.slice(closeBracket + 2, closeParen).trim();
            const url = parseLinkDestination(rawTarget);
            if (url) links.push({ url, line: lineNo });
            i = closeParen + 1;
            continue;
          }
        } else if (noCode[closeBracket + 1] === "[") {
          const closeRef = noCode.indexOf("]", closeBracket + 2);
          if (closeRef !== -1) {
            const rawRef = noCode.slice(closeBracket + 2, closeRef).trim();
            const label = rawRef || noCode.slice(bracketStart + 1, closeBracket).trim();
            const id = label.replace(/\s+/g, " ").toLowerCase();
            if (id) refUsages.push({ id, line: lineNo });
            i = closeRef + 1;
            continue;
          }
        }
      }
    }
    i++;
  }
}

function parseLinkDestination(raw: string): string {
  if (!raw) return "";
  if (raw.startsWith("<")) {
    const end = raw.indexOf(">");
    return end > 1 ? raw.slice(1, end).trim() : "";
  }
  const spaceIdx = raw.search(/\s/);
  return spaceIdx === -1 ? raw : raw.slice(0, spaceIdx);
}

export function remarkHeadings() {
  return (tree: unknown) => {
    const seen = new Map<string, number>();
    function visit(n: AstNode) {
      if (n.type === "heading") {
        n.data = {
          ...n.data,
          hProperties: { id: headingId(nodeText(n), seen) },
        };
      }
      n.children?.forEach(visit);
    }
    visit(tree as AstNode);
  };
}

export type ResolvedLink =
  | { kind: "internal"; path: string; hash: string }
  | { kind: "external"; url: string }
  | { kind: "invalid" };

export function resolveExternalHttpsImageUrl(raw: string): string | undefined {
  if (!raw || /[\u0000-\u001f]/.test(raw)) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

export function resolveDocumentLink(
  from: string,
  href: string,
  allowedPrefix?: string,
): ResolvedLink {
  try {
    if (/^https?:\/\//i.test(href)) {
      const url = new URL(href);
      return !url.username && !url.password
        ? { kind: "external", url: url.href }
        : { kind: "invalid" };
    }
    if (
      /^[a-z][a-z0-9+.-]*:|^\/\//i.test(href) ||
      /[\\\u0000-\u001f]/.test(href)
    ) {
      return { kind: "invalid" };
    }
    const hashAt = href.indexOf("#");
    const raw = hashAt < 0 ? href : href.slice(0, hashAt);
    const hash = hashAt < 0 ? "" : decodeURIComponent(href.slice(hashAt + 1));
    const decoded = decodeURIComponent(raw);
    if (
      /[\\\u0000-\u001f?]/.test(decoded) ||
      /%[0-9a-f]{2}/i.test(decoded) ||
      /[\u0000-\u001f]/.test(hash)
    ) {
      return { kind: "invalid" };
    }
    const full = !decoded
      ? from
      : decoded.startsWith("/")
        ? decoded.slice(1)
        : from.slice(0, from.lastIndexOf("/") + 1) + decoded;
    const stack: string[] = [];
    for (const part of full.split("/")) {
      if (part === "..") {
        if (!stack.length) return { kind: "invalid" };
        stack.pop();
      } else if (part && part !== ".") {
        stack.push(part);
      }
    }
    const path = stack.join("/");
    if (!path) return { kind: "invalid" };
    if (allowedPrefix) {
      const prefix = allowedPrefix.replace(/\/+$/, "");
      if (path !== prefix && !path.startsWith(`${prefix}/`)) {
        return { kind: "invalid" };
      }
    }
    return { kind: "internal", path, hash };
  } catch {
    return { kind: "invalid" };
  }
}
