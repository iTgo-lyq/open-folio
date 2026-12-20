import { z } from "zod";
import {
  normalizeSpecsPath,
  validBranchName,
  validSpecsPath,
} from "../lib/collaboration.ts";
import {
  splitRelativeTarget,
  type ChangeState,
  type PrototypeViewportTarget,
  type SpikeState,
  type TopicState,
  type WorkflowConfig,
} from "../lib/model.ts";

const kebabId = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const httpUrl = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
    } catch {
      return false;
    }
  });

const nonEmptyText = z.string().trim().min(1).max(1000);

function isCanonicalSubmodulePath(value: string): boolean {
  if (!value || value !== value.trim() || value.length > 512) return false;
  if (value.startsWith("/") || value.startsWith("./") || value.endsWith("/") || value.includes("\\")) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

const canonicalSubmodulePath = z.string().refine(isCanonicalSubmodulePath, {
  message: "必须为规范化子模块相对路径。",
});

const uniqueHttpUrlArray = z
  .array(httpUrl)
  .max(200)
  .refine((arr) => new Set(arr).size === arr.length, { message: "存在重复的 PR URL。" });

const workflowSubmodulesSchema = z
  .object({
    enabled: z.boolean(),
    ignore: z
      .array(canonicalSubmodulePath)
      .max(200)
      .refine((arr) => new Set(arr).size === arr.length, { message: "ignore 存在重复路径。" })
      .optional(),
    branches: z.record(canonicalSubmodulePath, z.string().refine(validBranchName)).optional(),
  })
  .strict();

const submodulePrStateSchema = z
  .object({
    pr: httpUrl,
    previousPrs: uniqueHttpUrlArray.optional(),
  })
  .strict();

const multicaIssueRefSchema = z
  .object({
    id: z.string().min(1).max(128).refine((v) => v === v.trim()),
    identifier: z.string().min(1).max(64).refine((v) => v === v.trim()),
    url: httpUrl,
  })
  .strict();

export const workflowV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    integrationBranch: z.string().refine(validBranchName),
    releaseBranch: z.string().refine(validBranchName),
    openfolioUrl: httpUrl,
    specsPath: z.string().refine(validSpecsPath).transform(normalizeSpecsPath),
    maxTrailSizeMb: z.number().finite().positive().max(500).optional(),
    mediaStorage: z
      .object({
        provider: z.string().trim().min(1).max(120),
      })
      .passthrough()
      .optional(),
    submodules: workflowSubmodulesSchema.optional(),
    documentRepo: z
      .object({
        repository: z.string().trim().min(1).max(2048),
        branch: z.string().refine(validBranchName),
      })
      .strict(),
  })
  .strict()
  .refine((data) => data.integrationBranch !== data.releaseBranch, {
    message: "integrationBranch 与 releaseBranch 不能相同。",
  });

export function parseWorkflowV2(raw: unknown): WorkflowConfig | null {
  const result = workflowV2Schema.safeParse(raw);
  return result.success ? result.data : null;
}

export const topicStateSchema: z.ZodType<TopicState> = z
  .object({
    schemaVersion: z.literal(2),
    id: kebabId,
    title: nonEmptyText,
    branch: z.string().refine(validBranchName).optional(),
    milestone: nonEmptyText,
    status: z.enum(["active", "archived", "cancelled"]),
    prs: z.array(httpUrl).max(200).optional(),
    submodulePrs: z.record(canonicalSubmodulePath, uniqueHttpUrlArray).optional(),
    cancelReason: z.string().trim().min(1).max(2000).optional(),
    multica: multicaIssueRefSchema.optional(),
  })
  .strict();

export const changeStateSchema: z.ZodType<ChangeState> = z
  .object({
    schemaVersion: z.literal(2),
    id: kebabId,
    title: nonEmptyText,
    topic: kebabId.optional(),
    parent: kebabId.optional(),
    children: z.array(kebabId).max(200).optional(),
    spikes: z.array(kebabId).max(100).optional(),
    dependsOn: z.array(kebabId).max(200).optional(),
    branch: z.string().refine(validBranchName),
    stage: z.enum(["discuss", "execute", "accept", "archive"]),
    substage: z.enum(["agent"]).optional(),
    status: z.enum(["active", "archived", "merged", "cancelled"]),
    pr: httpUrl.optional(),
    previousPrs: z.array(httpUrl).max(100).optional(),
    submodulePrs: z.record(canonicalSubmodulePath, submodulePrStateSchema).optional(),
    types: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    urgency: z.enum(["urgent", "high", "normal", "low"]).optional(),
    cancelReason: z.string().trim().min(1).max(2000).optional(),
    multica: multicaIssueRefSchema.optional(),
  })
  .strict()
  .refine((data) => !data.substage || data.status === "active", {
    message: '仅 status 为 "active" 时允许设置 substage',
  });

export const spikeStateSchema: z.ZodType<SpikeState> = z
  .object({
    schemaVersion: z.literal(2),
    id: kebabId,
    title: nonEmptyText,
    topic: kebabId.optional(),
    change: kebabId.optional(),
    branch: z
      .string()
      .refine((v) => validBranchName(v) && v.startsWith("spike/")),
    status: z.enum(["active", "settled", "dropped"]),
    summary: z.string().trim().min(1).max(4000).optional(),
    multica: multicaIssueRefSchema.optional(),
  })
  .strict();

export type RawPrototypeViewportKey = "pc" | "ipad" | "mobile";

export type RawPrototypeSource =
  | { kind: "change"; id: string }
  | { kind: "spike"; id: string }
  | { kind: "url" };

export type RawPrototypeGroupNode = {
  id: string;
  title: string;
  description?: string;
  children: RawPrototypeNode[];
};

export type RawPrototypeLeafNode = {
  id: string;
  title: string;
  description?: string;
  type: "image" | "html";
  source: RawPrototypeSource;
  viewports: Partial<Record<RawPrototypeViewportKey, PrototypeViewportTarget>>;
};

export type RawPrototypeNode = RawPrototypeGroupNode | RawPrototypeLeafNode;

export type RawPrototypesConfig = {
  schemaVersion: 2;
  nodes: RawPrototypeNode[];
};

const MAX_PROTOTYPE_DEPTH = 16;
const MAX_PROTOTYPE_NODES = 500;
const ARCHIVE_ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROTOTYPE_SOURCE_ID = z
  .string()
  .min(1)
  .max(140)
  .refine((v) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) || ARCHIVE_ID_RE.test(v));

function isSafeRelativeFilePath(value: string): boolean {
  if (!value || value !== value.trim()) return false;
  if (value.startsWith("/") || value.includes("\\") || /^[a-zA-Z]:/.test(value)) {
    return false;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function isSafeRelativeFileTarget(value: string): boolean {
  if (!value || value !== value.trim() || value.length > 512) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const { filePath } = splitRelativeTarget(value);
  return isSafeRelativeFilePath(filePath);
}

const safeRelativeTarget = z
  .string()
  .min(1)
  .max(512)
  .refine(isSafeRelativeFileTarget);

const rawTrailViewportTarget = z.union([
  safeRelativeTarget,
  z
    .object({
      light: safeRelativeTarget,
      dark: safeRelativeTarget,
    })
    .strict(),
]);

const rawUrlViewportTarget = z.union([
  httpUrl,
  z
    .object({
      light: httpUrl,
      dark: httpUrl,
    })
    .strict(),
]);

const rawViewportsTrailSchema = z
  .object({
    pc: rawTrailViewportTarget.optional(),
    ipad: rawTrailViewportTarget.optional(),
    mobile: rawTrailViewportTarget.optional(),
  })
  .strict()
  .refine((v) => Boolean(v.pc || v.ipad || v.mobile), {
    message: "viewports 至少需要配置 pc / ipad / mobile 中的一项。",
  });

const rawViewportsUrlSchema = z
  .object({
    pc: rawUrlViewportTarget.optional(),
    ipad: rawUrlViewportTarget.optional(),
    mobile: rawUrlViewportTarget.optional(),
  })
  .strict()
  .refine((v) => Boolean(v.pc || v.ipad || v.mobile), {
    message: "viewports 至少需要配置 pc / ipad / mobile 中的一项。",
  });

const rawPrototypeLeafSchema: z.ZodType<RawPrototypeLeafNode> = z.union([
  z
    .object({
      id: kebabId,
      title: nonEmptyText,
      description: z.string().max(2000).optional(),
      type: z.enum(["image", "html"]),
      source: z
        .object({
          kind: z.enum(["change", "spike"]),
          id: PROTOTYPE_SOURCE_ID,
        })
        .strict(),
      viewports: rawViewportsTrailSchema,
    })
    .strict(),
  z
    .object({
      id: kebabId,
      title: nonEmptyText,
      description: z.string().max(2000).optional(),
      type: z.enum(["image", "html"]),
      source: z
        .object({
          kind: z.literal("url"),
        })
        .strict(),
      viewports: rawViewportsUrlSchema,
    })
    .strict(),
]);

const rawPrototypeNodeSchema: z.ZodType<RawPrototypeNode> = z.lazy(() =>
  z.union([
    z
      .object({
        id: kebabId,
        title: nonEmptyText,
        description: z.string().max(2000).optional(),
        children: z.array(rawPrototypeNodeSchema),
      })
      .strict(),
    rawPrototypeLeafSchema,
  ]),
);

const rawPrototypesV2Schema: z.ZodType<RawPrototypesConfig> = z
  .object({
    schemaVersion: z.literal(2),
    nodes: z.array(rawPrototypeNodeSchema),
  })
  .strict();

export function parsePrototypesV2(
  raw: unknown,
): { ok: true; data: RawPrototypesConfig } | { ok: false; issues: string[] } {
  // Check depth & total node count before recursive Zod validation to prevent stack exhaustion.
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rootNodes = (raw as { nodes?: unknown }).nodes;
    if (Array.isArray(rootNodes)) {
      let count = 0;
      const checkBounds = (nodes: unknown[], depth: number): string | null => {
        if (depth > MAX_PROTOTYPE_DEPTH) {
          return `prototypes.json 嵌套层级超过上限（最大 ${MAX_PROTOTYPE_DEPTH} 层）。`;
        }
        for (const item of nodes) {
          count++;
          if (count > MAX_PROTOTYPE_NODES) {
            return `prototypes.json 节点总数超过上限（最大 ${MAX_PROTOTYPE_NODES} 个）。`;
          }
          if (
            typeof item === "object" &&
            item !== null &&
            !Array.isArray(item) &&
            Array.isArray((item as { children?: unknown }).children)
          ) {
            const err = checkBounds((item as { children: unknown[] }).children, depth + 1);
            if (err) return err;
          }
        }
        return null;
      };
      const boundErr = checkBounds(rootNodes, 1);
      if (boundErr) return { ok: false, issues: [boundErr] };
    }
  }

  const parsed = rawPrototypesV2Schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 8).map((i) => {
      const p = i.path.length ? `${i.path.join(".")}: ` : "";
      return `${p}${i.message}`;
    });
    return { ok: false, issues };
  }

  const seenIds = new Set<string>();
  const dupIssues: string[] = [];
  const checkUnique = (nodes: RawPrototypeNode[]) => {
    for (const node of nodes) {
      if (seenIds.has(node.id)) {
        dupIssues.push(`节点 id "${node.id}" 重复（全树必须唯一）。`);
      } else {
        seenIds.add(node.id);
      }
      if ("children" in node) checkUnique(node.children);
    }
  };
  checkUnique(parsed.data.nodes);
  if (dupIssues.length > 0) return { ok: false, issues: dupIssues };

  return { ok: true, data: parsed.data };
}
