import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { access, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  SHARE_READING_KEYS,
  isPrototypeShareTarget,
  isSafeWorkbenchDocName,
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
    mode: z.literal("workbench").optional(),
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

const SHORT_ID_RE = /^[A-Za-z0-9_-]{22}$/;

type PreparedRecord = {
  value: z.infer<typeof targetSchema>;
  body: string;
  id: string;
};

function serializeTarget(
  target: ShareTarget,
  location?: ShareLocation | PrototypeShareLocation,
  mode?: "workbench",
): PreparedRecord {
  let candidate: unknown;
  if (isPrototypeShareTarget(target)) {
    if (mode === "workbench") {
      throw new AppError("INVALID_PARAMETER", "原型不支持工作台短链。", 400);
    }
    const loc = (location ?? {}) as PrototypeShareLocation;
    const cleanLocation: PrototypeShareLocation = {};
    if (loc.p) cleanLocation.p = loc.p;
    if (loc.vp) cleanLocation.vp = loc.vp;
    candidate = {
      repository: target.repository,
      kind: "prototypes",
      integrationBranch: target.integrationBranch,
      ...(Object.keys(cleanLocation).length ? { location: cleanLocation } : {}),
    };
  } else {
    const loc = (location ?? {}) as ShareLocation;
    const cleanLocation: Record<string, string> = {};
    if (mode === "workbench") {
      if (loc.tdoc !== undefined) {
        if (!isSafeWorkbenchDocName(loc.tdoc)) {
          throw new AppError("INVALID_PARAMETER", "文档名称不合法。", 400);
        }
        cleanLocation.tdoc = loc.tdoc;
      }
    } else {
      for (const key of SHARE_READING_KEYS) {
        const value = loc[key];
        if (value) cleanLocation[key] = value;
      }
    }
    candidate = {
      ...Object.fromEntries(shareParams(target)),
      ...(mode === "workbench" ? { mode: "workbench" } : {}),
      ...(Object.keys(cleanLocation).length ? { location: cleanLocation } : {}),
    };
  }

  const parsed = targetSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new AppError("INVALID_PARAMETER", "分享阅读位置不合法。", 400);
  }
  const value = parsed.data;
  const body = JSON.stringify(value) + "\n";
  const id = createHash("sha256").update(body).digest("base64url").slice(0, 22);
  return { value, body, id };
}

// Durable content-addressed short links, independent of rebuildable repository caches.
export class ShareLinks {
  readonly directory: string;
  constructor(root = dataDirectory()) {
    this.directory = join(root, "share-links");
  }

  private async persist(record: PreparedRecord): Promise<ShareTarget & { shortId: string }> {
    const path = join(this.directory, `${record.id}.json`);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `${record.id}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, record.body, { flag: "wx", mode: 0o600 });
      await link(temporary, path).catch(
        async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          if ((await readFile(path, "utf8")) !== record.body) {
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
    return { ...record.value, shortId: record.id };
  }

  private async readRaw(id: string): Promise<z.infer<typeof targetSchema>> {
    if (!SHORT_ID_RE.test(id)) throw missing();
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
    return parsed.data;
  }

  computeShortId(
    target: TrailShareTarget,
    location?: ShareLocation,
    mode?: "workbench",
  ): string {
    return serializeTarget(target, location, mode).id;
  }

  async has(id: string): Promise<boolean> {
    if (!SHORT_ID_RE.test(id)) return false;
    try {
      await access(join(this.directory, `${id}.json`));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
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
    const record = serializeTarget(target, location);
    return this.persist(record);
  }

  async prepareWorkbench(
    target: TrailShareTarget,
    location?: Pick<ShareLocation, "tdoc">,
  ): Promise<TrailShareTarget & { shortId: string; mode: "workbench" }> {
    const record = serializeTarget(target, location, "workbench");
    const saved = await this.persist(record);
    return saved as TrailShareTarget & { shortId: string; mode: "workbench" };
  }

  /** Reads a read-only share short link (`/s/[id]`). Rejects workbench-mode links. */
  async read(id: string): Promise<ShareTarget & { shortId: string }> {
    const data = await this.readRaw(id);
    if (data.kind !== "prototypes" && data.mode === "workbench") {
      throw missing();
    }
    return { ...data, shortId: id };
  }

  /** Reads a workbench short link (`/w/[id]`). Rejects read-only share and prototype links. */
  async readWorkbench(
    id: string,
  ): Promise<TrailShareTarget & { shortId: string; mode: "workbench" }> {
    const data = await this.readRaw(id);
    if (data.kind === "prototypes" || data.mode !== "workbench") {
      throw missing();
    }
    return { ...data, mode: "workbench", shortId: id };
  }
}
