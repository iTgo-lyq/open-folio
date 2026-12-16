import type { ErrorCode, StructuredErrorPayload } from "./types.ts";

export interface SpecTrailErrorOptions {
  code: ErrorCode;
  message: string;
  retryable?: boolean;
  exitCode?: 1 | 2;
  completedSteps?: string[];
  nextCommand?: string;
}

export class SpecTrailError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly exitCode: 1 | 2;
  readonly completedSteps?: string[];
  readonly nextCommand?: string;

  constructor(options: SpecTrailErrorOptions) {
    super(options.message);
    this.name = "SpecTrailError";
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.exitCode = options.exitCode ?? 1;
    this.completedSteps = options.completedSteps;
    this.nextCommand = options.nextCommand;
  }

  toPayload(): StructuredErrorPayload {
    const error: StructuredErrorPayload["error"] = {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.completedSteps && this.completedSteps.length > 0) {
      error.completedSteps = this.completedSteps;
    }
    if (this.nextCommand) {
      error.nextCommand = this.nextCommand;
    }
    return { ok: false, error };
  }
}

export function isSpecTrailError(err: unknown): err is SpecTrailError {
  return err instanceof SpecTrailError;
}
