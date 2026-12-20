import "server-only";
import { parseMarkdown, resolveDocumentLink } from "../lib/markdown.ts";
import { KIND_LABELS, type DocumentRef } from "../lib/model.ts";
import {
  agentSharePath,
  sharePath,
  sharedReadUrl,
  sharedTrailFileUrl,
  type TrailShareTarget,
} from "../lib/share-link.ts";
import type { SharedTrail } from "../lib/shared-trail.ts";
import { AppError } from "./errors.ts";

export const AGENT_BODY_BYTES = 512 * 1024;

const PREFERRED_DOC_ORDER = [
  "summary.md",
  "overview.md",
  "requirement.md",
  "technical.md",
  "plan.md",
  "acceptance.md",
  "notes.md",
  "research.md",
];

type MarkdownNode = {
  type: string;
  url?: string;
  identifier?: string;
  children?: MarkdownNode[];
  position?: { start: { offset: number }; end: { offset: number } };
};

const safeLabel = (value: string) => value.replace(/[\[\]\\`\r\n]/g, " ");
const markdownUrl = (url: string) =>
  url.replace(/[()<>]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

function labelEnd(raw: string, definition: boolean): number | undefined {
  let depth = 1;
  let at = raw.startsWith("!") ? 2 : 1;
  for (; at < raw.length && depth; at++) {
    if (raw[at] === "\\") {
      at++;
      continue;
    }
    if (!definition && raw[at] === "`") {
      const run = raw.slice(at).match(/^`+/)![0];
      const close = raw.indexOf(run, at + run.length);
      if (close >= 0) {
        at = close + run.length - 1;
        continue;
      }
    }
    if (raw[at] === "[") depth++;
    if (raw[at] === "]") depth--;
  }
  return depth ? undefined : at;
}

function destination(
  raw: string,
  definition: boolean,
): { start: number; end: number } | undefined {
  let at = labelEnd(raw, definition);
  if (at === undefined || raw[at] !== (definition ? ":" : "(")) return;
  while (/\s/.test(raw[++at] ?? "") && at < raw.length) {}
  if (raw[at] === "<") {
    const start = ++at;
    while (at < raw.length) {
      if (raw[at] === "\\") at++;
      else if (raw[at] === ">") return { start, end: at };
      at++;
    }
    return undefined;
  }
  const start = at;
  let parens = 0;
  for (; at < raw.length; at++) {
    if (raw[at] === "\\") {
      at++;
      continue;
    }
    if (/\s/.test(raw[at])) break;
    if (raw[at] === "(") parens++;
    if (raw[at] === ")" && parens-- === 0) break;
  }
  return { start, end: at };
}

export async function renderAgentShare({
  data,
  target,
  origin,
  document: selected,
  readDocument,
}: {
  data: SharedTrail;
  target: TrailShareTarget;
  origin: string;
  document?: string;
  readDocument: (id: string) => Promise<Buffer>;
}): Promise<string> {
  const { trail, documents } = data;
  const prefix = `${trail.relDir}/`;
  const relative = (d: DocumentRef) =>
    d.path.startsWith(prefix) ? d.path.slice(prefix.length) : d.path;

  const firstLevelIds = new Set(trail.documents.map((d) => d.documentId));
  if (trail.stateDocumentId) firstLevelIds.add(trail.stateDocumentId);

  const texts = documents
    .filter(
      (d) =>
        firstLevelIds.has(d.id) &&
        (d.kind === "markdown" || d.kind === "json"),
    )
    .sort((a, b) => {
      const ra = relative(a);
      const rb = relative(b);
      const isStateA = a.id === trail.stateDocumentId ? 1 : 0;
      const isStateB = b.id === trail.stateDocumentId ? 1 : 0;
      if (isStateA !== isStateB) return isStateA - isStateB;
      const rank = (name: string) => {
        const i = PREFERRED_DOC_ORDER.indexOf(name);
        return i < 0 ? PREFERRED_DOC_ORDER.length : i;
      };
      return rank(ra) - rank(rb) || ra.localeCompare(rb, "en");
    });

  const chosen =
    selected === undefined
      ? undefined
      : texts.find((d) => relative(d) === selected);
  if (selected !== undefined && !chosen) {
    throw new AppError(
      "DOCUMENT_NOT_FOUND",
      "文档未包含在此 Trail 的文本分享中。",
      404,
    );
  }

  const absolute = (path: string) => new URL(path, origin).href;
  const textUrl = (d: DocumentRef, hash = "") =>
    absolute(
      agentSharePath(target, {
        document: relative(d),
        snapshot: data.snapshotId,
      }),
    ) + (hash ? `#${encodeURIComponent(hash)}` : "");
  const assetUrl = (d: DocumentRef) =>
    absolute(
      sharedReadUrl(
        target,
        `assets/${encodeURIComponent(d.id)}?snapshot=${encodeURIComponent(data.snapshotId)}`,
      ),
    );
  const htmlUrl = (relPath: string) =>
    absolute(sharedTrailFileUrl(target, data.snapshotId, relPath));

  function rewrite(body: string, from: DocumentRef): string {
    const edits: { start: number; end: number; url: string }[] = [];
    const missing = new Set<string>();
    const names = new Map<string, string>();
    const refName = (id: string) => {
      if (!names.has(id)) names.set(id, `of-${from.id}-${names.size + 1}`);
      return names.get(id)!;
    };

    function visit(node: MarkdownNode) {
      if (
        selected === undefined &&
        node.identifier &&
        node.position &&
        [
          "definition",
          "linkReference",
          "imageReference",
          "footnoteDefinition",
          "footnoteReference",
        ].includes(node.type)
      ) {
        const start = node.position.start.offset;
        const end = node.position.end.offset;
        const afterLabel = labelEnd(
          body.slice(start, end),
          node.type === "definition" || node.type.startsWith("footnote"),
        );
        if (afterLabel !== undefined) {
          edits.push(
            node.type.startsWith("footnote")
              ? {
                  start: start + 2,
                  end: start + afterLabel - 1,
                  url: refName(`footnote:${node.identifier}`),
                }
              : node.type === "definition"
                ? {
                    start: start + 1,
                    end: start + afterLabel - 1,
                    url: refName(node.identifier),
                  }
                : {
                    start: start + afterLabel,
                    end,
                    url: `[${refName(node.identifier)}]`,
                  },
          );
        }
      }
      if (
        ["link", "image", "definition"].includes(node.type) &&
        node.url !== undefined &&
        node.position
      ) {
        const link = resolveDocumentLink(from.path, node.url);
        if (link.kind !== "external") {
          const ref =
            link.kind === "internal"
              ? documents.find((d) => d.path === link.path)
              : undefined;
          let url: string | undefined;
          if (ref?.kind === "image") {
            url = assetUrl(ref);
          } else if (ref?.kind === "html") {
            url = htmlUrl(relative(ref));
          } else if (
            ref &&
            firstLevelIds.has(ref.id) &&
            (ref.kind === "markdown" || ref.kind === "json")
          ) {
            url = textUrl(ref, link.kind === "internal" ? link.hash : "");
          }
          if (!url) {
            missing.add(node.url);
            url = "#share-reference-unavailable";
          }
          const start = node.position.start.offset;
          const raw = body.slice(start, node.position.end.offset);
          const range = destination(raw, node.type === "definition");
          if (range) {
            edits.push({
              start: start + range.start,
              end: start + range.end,
              url: markdownUrl(url),
            });
          }
        }
      }
      node.children?.forEach(visit);
    }

    visit(parseMarkdown(body) as MarkdownNode);
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      body = body.slice(0, edit.start) + edit.url + body.slice(edit.end);
    }
    if (missing.size) {
      body += `\n\n引用说明：以下引用未包含在此 Trail 的分享范围内：${[...missing].map(safeLabel).join("、")}。\n`;
    }
    return body;
  }

  const lines = [
    `# ${safeLabel(trail.title)}\n`,
    `项目：${safeLabel(data.projectName)}  \n类型：${KIND_LABELS[trail.kind]}  \nTrail：${trail.archived ? trail.dirName : trail.id}  \n仓库：${target.repository}  \n集成分支：${safeLabel(data.integrationBranch)}  \n文档分支：${safeLabel(data.docBranch)}  \n文档提交：${data.docCommit ?? "未知"}  \n快照：${data.snapshotId}  \n采集时间：${data.capturedAt}\n`,
    `网页阅读：${absolute(sharePath(target))}  \n重新读取入口：${absolute(agentSharePath(target))}\n`,
    "本次返回使用同一快照；入口跟随已推送内容，分篇与附件链接固定于当前快照。若链接报告快照过期，请重新读取入口。图片和 HTML 页面仅提供引用链接。\n",
    "## 状态与协作上下文\n",
    trail.state
      ? `\`\`\`json\n${JSON.stringify(trail.state, null, 2)}\n\`\`\`\n`
      : "流程状态不可解析，请核对状态 JSON 与诊断信息。\n",
    ...trail.diagnostics.map((d) => `- 诊断：${safeLabel(d.message)}\n`),
  ];

  if (trail.kind === "change" && trail.pr) {
    lines.push(
      `PR 信息：\n\n\`\`\`json\n${JSON.stringify(trail.pr, null, 2)}\n\`\`\`\n`,
    );
  }
  if (trail.kind === "change" && trail.submodulePrs && Object.keys(trail.submodulePrs).length > 0) {
    lines.push(
      `子模块 PR 信息：\n\n\`\`\`json\n${JSON.stringify(trail.submodulePrs, null, 2)}\n\`\`\`\n`,
    );
  }
  if (trail.kind === "topic" && trail.prs.length > 0) {
    lines.push(
      `批次 PR 信息：\n\n\`\`\`json\n${JSON.stringify(trail.prs, null, 2)}\n\`\`\`\n`,
    );
  }
  if (trail.kind === "topic" && trail.submodulePrs && Object.keys(trail.submodulePrs).length > 0) {
    lines.push(
      `子模块批次 PR 信息：\n\n\`\`\`json\n${JSON.stringify(trail.submodulePrs, null, 2)}\n\`\`\`\n`,
    );
  }

  lines.push("## 材料目录\n");
  for (const d of texts) {
    lines.push(
      `- [${safeLabel(relative(d))}](${textUrl(d)})${d.readable ? "" : "（正文不可读）"}\n`,
    );
  }

  const oversized =
    !chosen &&
    texts.reduce((total, d) => total + d.bytes, 0) > AGENT_BODY_BYTES;
  if (oversized) {
    lines.push(
      "\n材料正文合计超过 512 KiB，本次未包含任何材料正文；以上目录列出全部分篇链接，请按需读取。\n",
    );
  } else {
    for (const d of chosen ? [chosen] : texts) {
      lines.push(
        `\n---\n\n## 文件：${safeLabel(relative(d))}\n\n来源路径：${safeLabel(d.path)}  \n分支：${safeLabel(d.branch)}  \n提交：${d.commit}\n`,
      );
      if (!d.readable) {
        lines.push("\n该材料正文不可读；未包含正文。\n");
        continue;
      }
      const body = (await readDocument(d.id)).toString("utf8");
      lines.push(
        d.kind === "json"
          ? `\n\`\`\`json\n${body}\n\`\`\`\n`
          : `\n${rewrite(body, d)}\n`,
      );
    }
  }

  const htmlDocs = documents.filter(
    (d) => firstLevelIds.has(d.id) && d.kind === "html",
  );
  const images = documents.filter((d) => d.kind === "image");
  if (htmlDocs.length || images.length || data.linkedPrototypes.length) {
    lines.push("\n## 附件、HTML 与原型引用\n");
    for (const d of htmlDocs) {
      lines.push(
        `- HTML [${safeLabel(relative(d))}](${markdownUrl(htmlUrl(relative(d)))})：交互页面需在浏览器中打开查看。\n`,
      );
    }
    for (const d of images) {
      lines.push(
        `- 图片 [${safeLabel(relative(d))}](${assetUrl(d)})：视觉内容未转写为文字。\n`,
      );
    }
    for (const proto of data.linkedPrototypes) {
      lines.push(
        `- 关联原型 ${safeLabel(proto.title)}（${proto.id} · ${proto.type} · 视口：${proto.viewports.join("/")}）\n`,
      );
    }
  }

  return lines.join("\n");
}
