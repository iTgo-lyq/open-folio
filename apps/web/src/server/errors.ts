class AppErrorClass extends Error {
  code: string;
  status: number;
  retryAfter?: string;
  /** Internal server-side sanitized diagnostic detail; never exposed by publicError/HTTP JSON. */
  causeDetail?: string;
  constructor(code: string, message: string, status = 503, causeDetail?: string) {
    super(message);
    this.code = code;
    this.status = status;
    if (causeDetail) this.causeDetail = causeDetail;
  }
}

const globals = globalThis as typeof globalThis & {
  folioAppErrorClass?: typeof AppErrorClass;
};

export const AppError = (globals.folioAppErrorClass ??= AppErrorClass);
export type AppError = AppErrorClass;

export function publicError(e: unknown): AppError {
  return e instanceof AppError
    ? e
    : new AppError(
        "INTERNAL_ERROR",
        "读取暂时失败，请重试或检查服务运行环境。",
      );
}

const CALLER_SCOPED_ERROR_CODES = new Set([
  "TOKEN_INVALID",
  "TOKEN_REQUIRED",
  "IDENTITY_CHANGED",
  "READ_DENIED",
  "DISCOVERY_DENIED",
  "REPOSITORY_MISMATCH",
  "REPOSITORY_NOT_TRACKED",
  "SESSION_REQUIRED",
  "CONNECTION_NOT_FOUND",
  "SESSION_CHANGED",
  "RATE_LIMITED",
]);

export function isCallerScopedError(error: unknown): boolean {
  return (
    error instanceof AppError && CALLER_SCOPED_ERROR_CODES.has(error.code)
  );
}
