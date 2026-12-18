import { SpecTrailError } from "../errors.ts";
import type { MediaStorageConfig } from "../types.ts";
import { isNonEmptyString, isPlainObject } from "../validation.ts";
import {
  createR2MediaStorageAdapter,
  validateR2MediaStorageConfig,
  type R2MediaStorageConfig,
} from "./r2.ts";
import type { MediaStorageAdapter } from "./types.ts";

export * from "./types.ts";
export { loadPrimaryWorkspaceEnv, loadWorkspaceEnv, parseDotEnv } from "./env.ts";
export { createR2MediaStorageAdapter, validateR2MediaStorageConfig, type R2MediaStorageConfig } from "./r2.ts";

/**
 * Validates `workflow.json.mediaStorage` by delegating provider-specific fields
 * to the corresponding provider implementation. Downstream forks replacing the
 * storage backend only need to edit `packages/core/src/storage/`.
 */
export function validateMediaStorageConfig(value: unknown): string[] {
  if (!isPlainObject(value)) return ["mediaStorage 必须为对象"];
  if (!isNonEmptyString(value.provider)) {
    return ["mediaStorage.provider 必须为非空字符串"];
  }
  switch (value.provider) {
    case "r2":
      return validateR2MediaStorageConfig(value);
    default:
      return [`不支持的 mediaStorage.provider "${value.provider}"（内置支持：r2）`];
  }
}

/**
 * Creates a media storage adapter with primary-workspace env bound internally.
 */
export function createMediaStorageAdapter(
  config: MediaStorageConfig,
  primaryRoot: string,
  processEnv?: NodeJS.ProcessEnv,
): MediaStorageAdapter {
  switch (config.provider) {
    case "r2":
      return createR2MediaStorageAdapter(config as R2MediaStorageConfig, primaryRoot, processEnv);
    default:
      throw new SpecTrailError({
        code: "CONFIG_ERROR",
        message: `不支持的 mediaStorage.provider "${config.provider}"（内置支持：r2）`,
      });
  }
}
