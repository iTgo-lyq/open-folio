import { z } from "zod";
import {
  normalizeSpecsPath,
  validBranchName,
  validSpecsPath,
} from "../lib/collaboration.ts";
import type {
  ChangeState,
  SpikeState,
  TopicState,
  WorkflowConfig,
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

export const workflowV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    integrationBranch: z.string().refine(validBranchName),
    releaseBranch: z.string().refine(validBranchName),
    openfolioUrl: httpUrl,
    specsPath: z.string().refine(validSpecsPath).transform(normalizeSpecsPath),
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
    cancelReason: z.string().trim().min(1).max(2000).optional(),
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
    status: z.enum(["active", "archived", "merged", "cancelled"]),
    pr: httpUrl.optional(),
    previousPrs: z.array(httpUrl).max(100).optional(),
    types: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    urgency: z.enum(["urgent", "high", "normal", "low"]).optional(),
    cancelReason: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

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
  })
  .strict();
