export const SUGGESTED_INTEGRATION_BRANCH = "develop";

export function validBranchName(value: string): boolean {
  if (!value || value.length > 255) return false;
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.startsWith(".") ||
    value.endsWith(".") ||
    value.endsWith(".lock") ||
    value.includes("..") ||
    value.includes("//") ||
    value.includes("@{") ||
    /[\u0000-\u0020\u007f~^:?*\[\\]/.test(value)
  ) {
    return false;
  }
  return value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function normalizeSpecsPath(value: string): string {
  return value.replace(/^\/+/, "").replace(/\/+$/, "");
}

export function validSpecsPath(value: string): boolean {
  const normalized = normalizeSpecsPath(value);
  if (!normalized || normalized.length > 255) return false;
  if (/[\\\u0000-\u001f\u007f]/.test(normalized)) return false;
  return normalized.split("/").every((part) => part && part !== "." && part !== "..");
}

export function canonicalGitHubRepository(input: string): string | null {
  const trimmed = input.trim();
  const ssh = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(trimmed);
  if (ssh) return `https://github.com/${ssh[1]}`;
  const sshUrl = /^ssh:\/\/git@github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshUrl) return `https://github.com/${sshUrl[1]}`;
  try {
    const u = new URL(trimmed);
    if (
      u.protocol === "https:" &&
      u.hostname.toLowerCase() === "github.com" &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash
    ) {
      const path = u.pathname.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
      if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) {
        return `https://github.com/${path}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}
