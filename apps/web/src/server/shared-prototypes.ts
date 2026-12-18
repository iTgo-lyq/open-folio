import "server-only";
import {
  splitRelativeTarget,
  type IndexedPrototypeLeafNode,
  type IndexedPrototypeNode,
  type PrototypeViewportError,
  type PrototypeViewportKey,
  type Snapshot,
} from "../lib/model.ts";
import type { SharedPrototypes } from "../lib/shared-prototypes.ts";
import { AppError } from "./errors.ts";

const VIEWPORT_KEYS: readonly PrototypeViewportKey[] = ["pc", "ipad", "mobile"];
const FORBIDDEN_ROOT_STATE_FILES = new Set([
  "change.json",
  "topic.json",
  "spike.json",
]);

export function findPrototypeNode(
  nodes: readonly IndexedPrototypeNode[],
  id: string,
): IndexedPrototypeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind === "group") {
      const hit = findPrototypeNode(node.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

function sanitizeViewportErrors(
  raw: Partial<Record<PrototypeViewportKey, PrototypeViewportError>> | undefined,
): Partial<Record<PrototypeViewportKey, PrototypeViewportError>> | undefined {
  if (!raw) return undefined;
  const out: Partial<Record<PrototypeViewportKey, PrototypeViewportError>> = {};
  for (const vp of VIEWPORT_KEYS) {
    const entry = raw[vp];
    if (!entry) continue;
    if (typeof entry === "string") {
      out[vp] = "目标文件暂不可用。";
    } else {
      const themed: { light?: string; dark?: string } = {};
      if (entry.light) themed.light = "浅色目标文件暂不可用。";
      if (entry.dark) themed.dark = "深色目标文件暂不可用。";
      if (themed.light || themed.dark) out[vp] = themed;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function sanitizeNode(node: IndexedPrototypeNode): IndexedPrototypeNode {
  if (node.kind === "group") {
    return {
      kind: "group",
      id: node.id,
      title: node.title,
      ...(node.description ? { description: node.description } : {}),
      children: node.children.map(sanitizeNode),
    };
  }

  const sanitizedErrors = sanitizeViewportErrors(node.viewportErrors);
  if (node.source.kind === "url") {
    return {
      kind: "leaf",
      id: node.id,
      title: node.title,
      ...(node.description ? { description: node.description } : {}),
      type: node.type,
      source: { kind: "url" },
      viewports: node.viewports,
      ...(sanitizedErrors ? { viewportErrors: sanitizedErrors } : {}),
    };
  }

  // Strip internal Trail key/id/title/archived/dir paths; use public leaf.id as proxy scope.
  return {
    kind: "leaf",
    id: node.id,
    title: node.title,
    ...(node.description ? { description: node.description } : {}),
    type: node.type,
    source: { kind: node.source.kind, id: "" },
    viewports: node.viewports,
    ...(node.sourceError
      ? { sourceError: "原型来源暂不可用。" }
      : node.trailRelDir
        ? { trailRelDir: node.id }
        : { sourceError: "原型来源暂不可用。" }),
    ...(sanitizedErrors ? { viewportErrors: sanitizedErrors } : {}),
  };
}

// Whitelist projection of prototypes.json; never expose Trail internals, Specs, or Diagnostics paths.
export function projectPrototypes(
  snapshot: Snapshot,
  projectName: string,
): SharedPrototypes {
  if (snapshot.documentStorage.message || !snapshot.documentStorage.commit) {
    throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
  }
  if (!snapshot.prototypes || snapshot.prototypes.nodes.length === 0) {
    throw new AppError(
      "SHARE_SOURCE_UNAVAILABLE",
      "该仓库暂未配置可分享的原型目录。",
      404,
    );
  }

  return {
    snapshotId: snapshot.id,
    capturedAt: snapshot.capturedAt,
    projectName,
    integrationBranch: snapshot.integrationBranch,
    docBranch: snapshot.documentStorage.branch,
    docCommit: snapshot.documentStorage.commit,
    prototypes: {
      schemaVersion: 2,
      nodes: snapshot.prototypes.nodes.map(sanitizeNode),
      trailPrototypes: {},
      diagnostics: [],
    },
  };
}

function collectLeafImageFilePaths(leaf: IndexedPrototypeLeafNode): Set<string> {
  const paths = new Set<string>();
  for (const vp of VIEWPORT_KEYS) {
    const target = leaf.viewports[vp];
    if (!target) continue;
    if (typeof target === "string") {
      paths.add(splitRelativeTarget(target).filePath);
    } else {
      paths.add(splitRelativeTarget(target.light).filePath);
      paths.add(splitRelativeTarget(target.dark).filePath);
    }
  }
  return paths;
}

export function resolveSharedPrototypeFile(
  snapshot: Snapshot,
  leafId: string,
  relFilePath: string,
): { fullDocPath: string } {
  if (snapshot.documentStorage.message || !snapshot.documentStorage.commit) {
    throw new AppError("READ_DENIED", "当前工作台无权读取文档仓库。", 403);
  }
  if (!snapshot.prototypes) {
    throw new AppError("NOT_FOUND", "原型资源不存在。", 404);
  }
  const node = findPrototypeNode(snapshot.prototypes.nodes, leafId);
  if (
    !node ||
    node.kind !== "leaf" ||
    node.source.kind === "url" ||
    node.sourceError ||
    !node.trailRelDir
  ) {
    throw new AppError("NOT_FOUND", "原型资源不存在。", 404);
  }

  const lower = relFilePath.toLowerCase();
  if (
    FORBIDDEN_ROOT_STATE_FILES.has(lower) ||
    lower.endsWith(".md") ||
    lower.endsWith(".markdown")
  ) {
    // Distinct non-auth error code so readSharedTarget does not misclassify as lost workspace auth.
    throw new AppError(
      "SHARE_FILE_FORBIDDEN",
      "该文件未包含在原型分享范围内。",
      403,
    );
  }

  if (node.type === "image") {
    const allowed = collectLeafImageFilePaths(node);
    if (!allowed.has(relFilePath)) {
      throw new AppError("NOT_FOUND", "图片未包含在该原型分享范围内。", 404);
    }
  }

  return { fullDocPath: `${node.trailRelDir}/${relFilePath}` };
}
