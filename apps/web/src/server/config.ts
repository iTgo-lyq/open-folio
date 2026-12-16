import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_LIMITS } from "../lib/model.ts";
import type { AppConfig, Limits } from "../lib/model.ts";
import { AppError } from "./errors.ts";

const configSchema = z
  .object({
    schemaVersion: z.literal(2),
    limits: z
      .object(
        Object.fromEntries(
          Object.keys(DEFAULT_LIMITS).map((k) => [
            k,
            z.number().int().positive().safe().optional(),
          ]),
        ),
      )
      .strict()
      .optional(),
  })
  .strict();

export function parseConfig(value: unknown): AppConfig {
  const result = configSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(
      "CONFIG_INVALID",
      "配置仅支持 schemaVersion: 2 和正整数资源限制。",
    );
  }
  return result.data as AppConfig;
}

export const dataDirectory = () =>
  resolve(
    /* turbopackIgnore: true */ process.env.OPENFOLIO_DATA_DIR ||
      `${homedir()}/.local/share/open-folio-v2`,
  );

export const configPath = () =>
  resolve(
    /* turbopackIgnore: true */ process.env.OPENFOLIO_CONFIG ||
      join(dataDirectory(), "config.json"),
  );

const serialize = (config: AppConfig) => `${JSON.stringify(config, null, 2)}\n`;
const isMissing = (e: unknown) =>
  (e as NodeJS.ErrnoException).code === "ENOENT";

async function initialize(path: string) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(tmp, serialize({ schemaVersion: 2 }), {
      flag: "wx",
      mode: 0o600,
    });
    await link(tmp, path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
  } catch {
    throw new AppError(
      "CONFIG_UNWRITABLE",
      "无法创建配置文件，请检查配置目录的写入权限。",
    );
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function readConfig(): Promise<AppConfig> {
  const path = configPath();
  let body: string;
  try {
    body = await readFile(path, "utf8").catch(async (e: unknown) => {
      if (!isMissing(e)) throw e;
      await initialize(path);
      return readFile(path, "utf8");
    });
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(
      "CONFIG_UNREADABLE",
      "无法读取配置文件，请检查配置路径和读取权限。",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new AppError(
      "CONFIG_INVALID_JSON",
      "配置文件不是有效 JSON，请修复文件后重新加载。",
    );
  }
  return parseConfig(value);
}

export const limitsFor = (config: AppConfig): Limits => ({
  ...DEFAULT_LIMITS,
  ...config.limits,
});
