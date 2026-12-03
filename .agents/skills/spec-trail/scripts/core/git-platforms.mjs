import { validRepositoryAddress } from "./routing.mjs";
import * as github from "../platforms/github.mjs";

const platforms = [github];

export function platformRepository(address) {
  if (!validRepositoryAddress(address)) return null;
  const matches = platforms.flatMap((platform) => {
    const identity = platform.parseRepository(address);
    return identity ? [{ ...identity, platform }] : [];
  });
  if (matches.length > 1) throw Error("Multiple Git platforms accept this repository address.");
  return matches[0] ?? null;
}

export function samePlatformInstance(a, b) {
  return !!a && !!b && a.platform.id === b.platform.id && a.instance === b.instance;
}

export function samePlatformRepository(a, b) {
  return samePlatformInstance(a, b) && a.fullName === b.fullName;
}

export function originUrls(git, key) {
  try {
    return git(["config", "--get-all", "remote.origin." + key]).split("\n");
  } catch (error) {
    if (error.status !== 1) throw error;
    return [];
  }
}

export function codeRepositoryPlatform(repo) {
  const urls = originUrls(repo.git, "url");
  if (urls.length > 1) throw Error("Configure one code origin URL.");
  return platformRepository(urls[0]);
}

export function readPlatformPullRequests(repo, base) {
  const source = codeRepositoryPlatform(repo);
  if (!source && repo.config?.changeStorage)
    throw Error("No registered Git platform accepts the code origin.");
  const platform = source?.platform ?? github;
  return platform.readPullRequests(repo, base);
}
