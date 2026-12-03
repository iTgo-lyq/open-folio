import { readFileSync } from "node:fs";

export const id = "sample";

export function parseRepository(address) {
  const match = /^https:\/\/(sample\.test|other\.sample\.test)\/((?:team\/workspace\/)?[a-z-]+)$/.exec(address);
  if (!match) return null;
  const [, instance, fullName] = match;
  return { instance, fullName, cloneUrl: address };
}

export function normalizePullRequestEvent(event) {
  const reference = (ref) => ({
    repositoryId: ref?.repository,
    ref: ref?.branch,
    sha: ref?.revision,
  });
  return {
    repositoryId: event?.repository,
    head: reference(event?.request?.source),
    base: reference(event?.request?.target),
  };
}

export function readPullRequests(_repo, base) {
  const requests = JSON.parse(readFileSync(process.env.FIXTURE_PULLS, "utf8"));
  if (!Array.isArray(requests)) throw Error("Sample PR collection is incomplete.");
  return {
    repositoryId: "sample-repository",
    pullRequests: requests.filter((request) => request.target.branch === base).map((request) => {
      const { head, base } = normalizePullRequestEvent({ request });
      return {
        number: request.number,
        state: request.status,
        mergeCommit: request.merge,
        draft: request.draft,
        autoMerge: request.autoMerge,
        head: { repositoryId: head.repositoryId, branch: head.ref, commit: head.sha },
        base: { repositoryId: base.repositoryId, branch: base.ref, commit: base.sha },
      };
    }),
  };
}

export function repositoryIdentity() {
  if (process.env.FIXTURE_IDENTITY_UNAVAILABLE) throw Error("Sample identity unavailable.");
  return { repositoryId: "sample-repository", fullName: "team/workspace/my-code" };
}
