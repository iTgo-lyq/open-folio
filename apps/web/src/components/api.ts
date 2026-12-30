export class ApiError extends Error {
  code: string;
  retryAfter?: string;
  constructor(code: string, message: string, retryAfter?: string) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

let personalRevision: number | undefined;
export function setPersonalRevision(revision?: number) {
  personalRevision = revision;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (
    (path.startsWith("/api/session") ||
      path.startsWith("/api/connections") ||
      path.startsWith("/api/accounts") ||
      path.startsWith("/api/share-links") ||
      path.startsWith("/api/workbench-links") ||
      (init?.method &&
        !["GET", "HEAD"].includes(init.method) &&
        path.startsWith("/api/repositories/"))) &&
    personalRevision !== undefined &&
    !headers.has("X-OpenFolio-Revision")
  ) {
    headers.set("X-OpenFolio-Revision", String(personalRevision));
  }
  const response = await fetch(path, {
    ...init,
    headers,
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) {
    if (
      typeof window !== "undefined" &&
      (path.startsWith("/api/repositories/") ||
        path.startsWith("/api/repositories?")) &&
      !init?.signal?.aborted &&
      [
        "TOKEN_INVALID",
        "SESSION_REQUIRED",
        "READ_DENIED",
        "IDENTITY_CHANGED",
        "REPOSITORY_MISMATCH",
        "CONNECTION_CHANGED",
        "CONNECTION_NOT_FOUND",
      ].includes(data.error?.code)
    ) {
      window.dispatchEvent(
        new CustomEvent("openfolio-read-denied", {
          detail: {
            path,
            code: data.error?.code,
            message: data.error?.message,
          },
        }),
      );
    }
    throw new ApiError(
      data.error?.code ?? "FAILED",
      data.error?.message ?? "读取失败，请重试。",
      data.error?.retryAfter,
    );
  }
  return data;
}
