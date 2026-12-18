"use client";

import { FileDiff } from "lucide-react";
import { cn } from "@open-folio/ui/lib/utils";
import type { PullRequestInfo } from "../lib/model";

function formatDiffSummary(
  pr: Pick<PullRequestInfo, "additions" | "deletions" | "changedFiles">,
): string {
  const parts: string[] = [];
  if (pr.changedFiles !== undefined) {
    parts.push(`变更 ${pr.changedFiles} 个文件`);
  }
  const lineParts: string[] = [];
  if (pr.additions !== undefined) lineParts.push(`+${pr.additions}`);
  if (pr.deletions !== undefined) lineParts.push(`-${pr.deletions}`);
  if (lineParts.length > 0) {
    parts.push(`${lineParts.join(" / ")} 行`);
  }
  return parts.join("，");
}

export function PrDiffStats({
  pr,
  variant = "compact",
  className,
}: {
  pr: Pick<PullRequestInfo, "additions" | "deletions" | "changedFiles">;
  variant?: "compact" | "detailed";
  className?: string;
}) {
  const hasFiles = pr.changedFiles !== undefined;
  const hasAdditions = pr.additions !== undefined;
  const hasDeletions = pr.deletions !== undefined;
  const hasLines = hasAdditions || hasDeletions;

  if (!hasFiles && !hasLines) {
    return null;
  }

  const label = formatDiffSummary(pr);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap",
        variant === "detailed" ? "gap-2.5 text-xs" : "gap-1.5 text-[11px]",
        className,
      )}
      title={label}
      aria-label={label}
    >
      {hasFiles &&
        (variant === "detailed" ? (
          <span className="tabular-nums text-muted-foreground">
            {pr.changedFiles} 个文件
          </span>
        ) : (
          <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-muted-foreground">
            <FileDiff className="size-3 shrink-0" aria-hidden="true" />
            <span>{pr.changedFiles}</span>
          </span>
        ))}
      {hasLines && (
        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
          {hasAdditions && <span className="text-success">+{pr.additions}</span>}
          {hasDeletions && (
            <span className="text-destructive">-{pr.deletions}</span>
          )}
        </span>
      )}
    </span>
  );
}
