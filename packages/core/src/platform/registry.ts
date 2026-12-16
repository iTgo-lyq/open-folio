import { SpecTrailError } from "../errors.ts";
import { githubAdapter } from "./github.ts";
import type { PlatformContext, PrPlatformAdapter, PrStateResult } from "./types.ts";

/**
 * Default ordered list of PR platform adapters.
 * Downstream forks can prepend or replace entries here without modifying any CLI command.
 */
export const DEFAULT_PLATFORM_ADAPTERS: readonly PrPlatformAdapter[] = [githubAdapter];

export class PlatformRegistry {
  private readonly adapters: PrPlatformAdapter[];

  constructor(adapters: readonly PrPlatformAdapter[] = DEFAULT_PLATFORM_ADAPTERS) {
    this.adapters = [...adapters];
  }

  register(adapter: PrPlatformAdapter): void {
    this.adapters.unshift(adapter);
  }

  resolve(prUrl: string): PrPlatformAdapter {
    const matched = this.adapters.find((adapter) => adapter.matches(prUrl));
    if (!matched) {
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        message: `未找到支持该 PR 链接的平台适配器：${prUrl}`,
      });
    }
    return matched;
  }

  async getPrState(prUrl: string, ctx: PlatformContext): Promise<PrStateResult> {
    return this.resolve(prUrl).getPrState(prUrl, ctx);
  }

  async setPrDraft(prUrl: string, draft: boolean, ctx: PlatformContext): Promise<void> {
    return this.resolve(prUrl).setPrDraft(prUrl, draft, ctx);
  }
}

export function createDefaultPlatformRegistry(): PlatformRegistry {
  return new PlatformRegistry(DEFAULT_PLATFORM_ADAPTERS);
}
