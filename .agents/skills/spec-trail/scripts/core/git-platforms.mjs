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
