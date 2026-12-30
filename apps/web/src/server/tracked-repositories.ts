import "server-only";
import type { RefreshCandidate } from "./background-refresh.ts";
import { repositoryKey } from "./providers/types.ts";
import type { Repositories } from "./repositories.ts";

export type TrackedRepositoryMatch = {
  repoKey: string;
  branch: string;
  candidates: RefreshCandidate[];
};

/**
 * Matches a normalized HTTPS repository URL (and optional integrationBranch) against
 * repositories already discovered and tracked in this OpenFolio instance.
 * Purely local metadata lookup: never probes external Git hosting providers.
 */
export async function findTrackedRepositories(
  service: Repositories,
  repositoryUrl: URL,
  integrationBranch?: string,
): Promise<TrackedRepositoryMatch[]> {
  const parsedSources = service.sessions.registry.parseRepositoryUrl(
    repositoryUrl.href,
  );
  if (!parsedSources.length) return [];

  const rawBindings = await service.sessions.repositoryBindings();
  const bindings = [...rawBindings].sort((a, b) =>
    a.workspaceId.localeCompare(b.workspaceId),
  );
  const matchedTargets = new Map<
    string,
    TrackedRepositoryMatch & { seenWorkspaces: Set<string> }
  >();

  for (const binding of bindings) {
    const source = parsedSources.find(
      (item: { providerId: string; instanceId: string; fullName: string }) =>
        item.providerId === binding.providerId &&
        item.instanceId === binding.instanceId,
    );
    if (!source) continue;
    const known = await service.discoveries.knownRepositories(
      binding.workspaceId,
    );
    for (const found of known) {
      const r = found.repository;
      if (r.archived || binding.untrackedRepositories?.[found.key]) continue;
      if (
        r.providerId === binding.providerId &&
        r.instanceId === binding.instanceId &&
        r.fullName.toLowerCase() === source.fullName &&
        repositoryKey(r) === found.key &&
        (!integrationBranch || found.integrationBranch === integrationBranch)
      ) {
        const targetId = `${found.key}\0${found.integrationBranch}`;
        let entry = matchedTargets.get(targetId);
        if (!entry) {
          entry = {
            repoKey: found.key,
            branch: found.integrationBranch,
            candidates: [],
            seenWorkspaces: new Set(),
          };
          matchedTargets.set(targetId, entry);
        }
        if (!entry.seenWorkspaces.has(binding.workspaceId)) {
          entry.seenWorkspaces.add(binding.workspaceId);
          entry.candidates.push({ binding, repository: found });
        }
      }
    }
  }

  return [...matchedTargets.values()].map(({ repoKey, branch, candidates }) => ({
    repoKey,
    branch,
    candidates,
  }));
}
