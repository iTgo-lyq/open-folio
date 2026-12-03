import { canonicalGitHubRepository } from "../core/routing.mjs";

export const id = "github";

export function parseRepository(address) {
  const url = canonicalGitHubRepository(address);
  if (!url) return null;
  return {
    instance: "github.com",
    fullName: url.slice("https://github.com/".length),
    cloneUrl: address,
  };
}

export { githubPullRequests as readPullRequests, githubRepositoryIdentity as repositoryIdentity } from "../core/github-prs.mjs";

export function normalizePullRequestEvent(event) {
  const repoId = value => Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  const target = (ref) => ({
    repositoryId: repoId(ref?.repo?.id),
    ref: ref?.ref,
    sha: ref?.sha,
  });
  return {
    repositoryId: repoId(event?.repository?.id),
    head: target(event?.pull_request?.head),
    base: target(event?.pull_request?.base),
  };
}
