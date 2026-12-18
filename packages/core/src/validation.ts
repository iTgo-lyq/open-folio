export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidHttpUrlNoCredentials(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function isSafeRelativePath(value: unknown): value is string {
  if (!isNonEmptyString(value) || value !== value.trim()) return false;
  if (value.startsWith("/") || value.includes("\\") || /^[a-zA-Z]:/.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const parts = value.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return true;
}

export function splitRelativeTarget(raw: string): { filePath: string; suffix: string } {
  const qIdx = raw.indexOf("?");
  const hIdx = raw.indexOf("#");
  let cut = -1;
  if (qIdx >= 0 && hIdx >= 0) cut = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) cut = qIdx;
  else if (hIdx >= 0) cut = hIdx;
  if (cut < 0) return { filePath: raw, suffix: "" };
  return { filePath: raw.slice(0, cut), suffix: raw.slice(cut) };
}

export function isSafeRelativeTarget(value: unknown): value is string {
  if (!isNonEmptyString(value) || value !== value.trim() || value.length > 512) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const { filePath } = splitRelativeTarget(value);
  return isSafeRelativePath(filePath);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, errors: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) errors.push(`存在未定义字段 "${key}"`);
  }
}
