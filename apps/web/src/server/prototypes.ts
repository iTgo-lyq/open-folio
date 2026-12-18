import "server-only";
import {
  splitRelativeTarget,
  type ChangeRecord,
  type Diagnostic,
  type DocumentRef,
  type IndexedPrototypeLeafNode,
  type IndexedPrototypeNode,
  type PrototypesIndex,
  type PrototypeViewportError,
  type PrototypeViewportKey,
  type SpikeRecord,
  type TrailPrototypeRef,
} from "../lib/model.ts";
import { parsePrototypesV2, type RawPrototypeNode } from "./schema.ts";

const VIEWPORT_KEYS: readonly PrototypeViewportKey[] = ["pc", "ipad", "mobile"];
const ARCHIVE_ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function indexPrototypes(input: {
  documents: DocumentRef[];
  blobs: Map<string, Buffer>;
  allDocBlobPaths: ReadonlySet<string>;
  changes: ChangeRecord[];
  spikes: SpikeRecord[];
}): PrototypesIndex | undefined {
  const protoDoc = input.documents.find(
    (d) => d.source === "documents" && d.path === "prototypes.json",
  );
  if (!protoDoc) return undefined;

  if (!protoDoc.readable) {
    return {
      schemaVersion: 2,
      nodes: [],
      trailPrototypes: {},
      diagnostics:
        protoDoc.diagnostics.length > 0
          ? protoDoc.diagnostics
          : [
              {
                code: "PROTOTYPES_UNREADABLE",
                severity: "warning",
                path: "prototypes.json",
                message: "prototypes.json 不可读取（可能超过文件体积上限）。",
              },
            ],
    };
  }

  const buf = input.blobs.get(protoDoc.blob);
  if (!buf) {
    return {
      schemaVersion: 2,
      nodes: [],
      trailPrototypes: {},
      diagnostics: [
        {
          code: "PROTOTYPES_UNREADABLE",
          severity: "warning",
          path: "prototypes.json",
          message: "prototypes.json 内容缺失，请刷新仓库。",
        },
      ],
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(buf.toString("utf8"));
  } catch {
    return {
      schemaVersion: 2,
      nodes: [],
      trailPrototypes: {},
      diagnostics: [
        {
          code: "PROTOTYPES_JSON_INVALID",
          severity: "warning",
          path: "prototypes.json",
          message: "prototypes.json 不是合法的 JSON 格式。",
        },
      ],
    };
  }

  const validated = parsePrototypesV2(parsedRaw);
  if (!validated.ok) {
    return {
      schemaVersion: 2,
      nodes: [],
      trailPrototypes: {},
      diagnostics: validated.issues.map((msg) => ({
        code: "PROTOTYPES_SCHEMA_INVALID",
        severity: "warning" as const,
        path: "prototypes.json",
        message: msg,
      })),
    };
  }

  const diagnostics: Diagnostic[] = [];
  const trailPrototypes: Record<string, TrailPrototypeRef[]> = {};

  const resolveTrail = (
    kind: "change" | "spike",
    sourceId: string,
  ): { record?: ChangeRecord | SpikeRecord; error?: string } => {
    const pool = kind === "change" ? input.changes : input.spikes;
    if (ARCHIVE_ID_RE.test(sourceId)) {
      const hit = pool.find((r) => r.archived && r.dirName === sourceId);
      if (hit) return { record: hit };
      return {
        error: `归档 ${kind === "change" ? "Change" : "Spike"} "${sourceId}" 不存在。`,
      };
    }
    const active = pool.find((r) => !r.archived && r.id === sourceId);
    if (active) return { record: active };
    const archivedMatches = pool.filter((r) => r.archived && r.id === sourceId);
    if (archivedMatches.length === 1) {
      return { record: archivedMatches[0] };
    }
    if (archivedMatches.length > 1) {
      return {
        error: `简写 ID "${sourceId}" 命中多个归档目录（${archivedMatches.map((m) => m.dirName).join("、")}），请在 prototypes.json 中改写为完整 YYYY-MM-DD-<id>。`,
      };
    }
    return {
      error: `未找到对应的 ${kind === "change" ? "Change" : "Spike"} "${sourceId}"。`,
    };
  };

  const mapNode = (raw: RawPrototypeNode): IndexedPrototypeNode => {
    if ("children" in raw) {
      return {
        kind: "group",
        id: raw.id,
        title: raw.title,
        ...(raw.description ? { description: raw.description } : {}),
        children: raw.children.map(mapNode),
      };
    }

    const leaf: IndexedPrototypeLeafNode = {
      kind: "leaf",
      id: raw.id,
      title: raw.title,
      ...(raw.description ? { description: raw.description } : {}),
      type: raw.type,
      source: raw.source,
      viewports: raw.viewports,
    };

    if (raw.source.kind !== "url") {
      const resolved = resolveTrail(raw.source.kind, raw.source.id);
      if (!resolved.record) {
        leaf.sourceError = resolved.error ?? "未找到来源 Trail。";
        diagnostics.push({
          code: "PROTOTYPE_SOURCE_MISSING",
          severity: "warning",
          path: "prototypes.json",
          message: `原型 "${raw.id}"：${leaf.sourceError}`,
        });
      } else {
        const rec = resolved.record;
        leaf.trailKey = rec.key;
        leaf.trailRelDir = rec.relDir;
        leaf.trailTitle = rec.title;
        leaf.trailArchived = rec.archived;

        const configuredVps = VIEWPORT_KEYS.filter((k) => Boolean(raw.viewports[k]));
        const list = trailPrototypes[rec.key] ?? [];
        list.push({
          id: raw.id,
          title: raw.title,
          type: raw.type,
          viewports: configuredVps,
        });
        trailPrototypes[rec.key] = list;

        const vpErrors: Partial<Record<PrototypeViewportKey, PrototypeViewportError>> = {};
        for (const vp of configuredVps) {
          const vpTarget = raw.viewports[vp]!;
          if (typeof vpTarget === "string") {
            const { filePath } = splitRelativeTarget(vpTarget);
            const fullDocPath = `${rec.relDir}/${filePath}`;
            if (!input.allDocBlobPaths.has(fullDocPath)) {
              const msg = `目标文件不存在（${fullDocPath}）。`;
              vpErrors[vp] = msg;
              diagnostics.push({
                code: "PROTOTYPE_FILE_MISSING",
                severity: "warning",
                path: fullDocPath,
                message: `原型 "${raw.id}"（${vp}）：${msg}`,
              });
            }
          } else {
            const themedErr: { light?: string; dark?: string } = {};
            for (const theme of ["light", "dark"] as const) {
              const { filePath } = splitRelativeTarget(vpTarget[theme]);
              const fullDocPath = `${rec.relDir}/${filePath}`;
              if (!input.allDocBlobPaths.has(fullDocPath)) {
                const msg = `目标文件不存在（${fullDocPath}）。`;
                themedErr[theme] = msg;
                diagnostics.push({
                  code: "PROTOTYPE_FILE_MISSING",
                  severity: "warning",
                  path: fullDocPath,
                  message: `原型 "${raw.id}"（${vp}.${theme}）：${msg}`,
                });
              }
            }
            if (themedErr.light || themedErr.dark) {
              vpErrors[vp] = themedErr;
            }
          }
        }
        if (Object.keys(vpErrors).length > 0) {
          leaf.viewportErrors = vpErrors;
        }
      }
    }

    return leaf;
  };

  const nodes = validated.data.nodes.map(mapNode);
  return {
    schemaVersion: 2,
    nodes,
    trailPrototypes,
    diagnostics,
  };
}
