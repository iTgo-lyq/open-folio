import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  SHARE_READING_KEYS,
  isPrototypeShareTarget,
  shareParams,
  type PrototypeShareLocation,
  type PrototypeShareTarget,
  type ShareLocation,
  type ShareTarget,
  type TrailShareTarget,
} from "../lib/share-link.ts";
import { dataDirectory } from "./config.ts";
import { AppError } from "./errors.ts";

const trailTargetSchema = z
  .object({
    repository: z.string().url(),
    kind: z.enum(["topic", "change", "spike"]),
    trail: z.string().min(1).max(200),
    integrationBranch: z.string().min(1).max(256),
    location: z
      .record(z.enum(SHARE_READING_KEYS), z.string().min(1).max(4096))
      .optional(),
  })
  .strict();

const prototypeLocationSchema = z
  .object({
    p: z.string().min(1).max(200).optional(),
    vp: z.enum(["pc", "ipad", "mobile"]).optional(),
  })
  .strict();

const prototypeTargetSchema = z
  .object({
    repository: z.string().url(),
    kind: z.literal("prototypes"),
    integrationBranch: z.string().min(1).max(256),
    location: prototypeLocationSchema.optional(),
  })
  .strict();

const targetSchema = z.discriminatedUnion("kind", [
  trailTargetSchema,
  prototypeTargetSchema,
]);

const missing = () =>
  new AppError("SHARE_LINK_NOT_FOUND", "分享链接不存在。", 404);

// Durable content-addressed short links, independent of rebuildable repository caches.
export class ShareLinks {
  readonly directory: string;
  constructor(root = dataDirectory()) {
    this.directory = join(root, "share-links");
  }

  async prepare(
    target: TrailShareTarget,
    location?: ShareLocation,
  ): Promise<TrailShareTarget & { shortId: string }>;
  async prepare(
    target: PrototypeShareTarget,
    location?: PrototypeShareLocation,
  ): Promise<PrototypeShareTarget & { shortId: string }>;
  async prepare(
    target: ShareTarget,
    location?: ShareLocation | PrototypeShareLocation,
  ): Promise<ShareTarget & { shortId: string }> {
    let candidate: unknown;
    if (isPrototypeShareTarget(target)) {
      const loc = (location ?? {}) as PrototypeShareLocation;
      const cleanLocation: PrototypeShareLocation = {};
      if (loc.p) cleanLocation.p = loc.p;
      if (loc.vp) cleanLocation.vp = loc.vp;
      candidate = {
        repository: target.repository,
        kind: "prototypes",
        integrationBranch: target.integrationBranch,
        ...(Object.keys(cleanLocation).length
          ? { location: cleanLocation }
          : {}),
      };
    } else {
      const loc = (location ?? {}) as ShareLocation;
      const cleanLocation: Record<string, string> = {};
      for (const key of SHARE_READING_KEYS) {
        const value = loc[key];
        if (value) cleanLocation[key] = value;
      }
      candidate = {
        ...Object.fromEntries(shareParams(target)),
        ...(Object.keys(cleanLocation).length
          ? { location: cleanLocation }
          : {}),
      };
    }

    const parsed = targetSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new AppError("INVALID_PARAMETER", "分享阅读位置不合法。", 400);
    }
    const value = parsed.data;
    const body = JSON.stringify(value) + "\n";
    const id = createHash("sha256")
      .update(body)
      .digest("base64url")
      .slice(0, 22);
    const path = join(this.directory, `${id}.json`);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `${id}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
      await link(temporary, path).catch(
        async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          if ((await readFile(path, "utf8")) !== body) {
            throw new AppError(
              "SHARE_LINK_CONFLICT",
              "分享链接保存失败，请稍后重试。",
              500,
            );
          }
        },
      );
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    return { ...value, shortId: id };
  }

  async read(id: string): Promise<ShareTarget & { shortId: string }> {
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) throw missing();
    let body: string;
    try {
      body = await readFile(join(this.directory, `${id}.json`), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw missing();
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      throw missing();
    }
    const parsed = targetSchema.safeParse(raw);
    if (!parsed.success) throw missing();
    return { ...parsed.data, shortId: id };
  }
}
