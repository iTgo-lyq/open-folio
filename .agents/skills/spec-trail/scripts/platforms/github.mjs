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
