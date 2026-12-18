import "server-only";
import { GitHubProvider } from "./github.ts";
import { ProviderError, type RepositoryProvider } from "./types.ts";

export class ProviderRegistry {
  #providers: Map<string, RepositoryProvider>;
  constructor(providers: RepositoryProvider[]) {
    this.#providers = new Map(providers.map((p) => [p.id, p]));
    if (this.#providers.size !== providers.length) {
      throw new Error("Duplicate provider registration");
    }
  }
  get(id: string): RepositoryProvider {
    const provider = this.#providers.get(id);
    if (!provider) {
      throw new ProviderError(
        "PROVIDER_UNSUPPORTED",
        "暂不支持此代码托管服务。",
        400,
      );
    }
    return provider;
  }
  describe() {
    return [...this.#providers.values()].map((p) => p.describeConnection());
  }
  parseRepositoryUrl(
    input: string,
  ): Array<{ providerId: string; instanceId: string; fullName: string }> {
    const matches: Array<{
      providerId: string;
      instanceId: string;
      fullName: string;
    }> = [];
    for (const provider of this.#providers.values()) {
      try {
        const parsed = provider.parseRepositoryUrl(input);
        const descriptor = provider.describeConnection();
        matches.push({
          providerId: descriptor.id,
          instanceId: descriptor.instance,
          fullName: parsed.fullName.toLowerCase(),
        });
      } catch {
        // Provider does not own this URL
      }
    }
    return matches;
  }
}

export const providers = new ProviderRegistry([new GitHubProvider()]);
