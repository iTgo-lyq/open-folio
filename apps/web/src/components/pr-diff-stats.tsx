"use client";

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
  showFiles = false,
  className,
}: {
  pr: Pick<PullRequestInfo, "additions" | "deletions" | "changedFiles">;
  showFiles?: boolean;
  className?: string;
}) {
  const hasFiles = Boolean(showFiles && pr.changedFiles !== undefined);
  const hasAdditions = pr.additions !== undefined;
  const hasDeletions = pr.deletions !== undefined;

  if (!hasFiles && !hasAdditions && !hasDeletions) {
    return null;
  }

  const label = formatDiffSummary(pr);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px]",
        className,
      )}
      title={label}
      aria-label={label}
    >
      {hasFiles && (
        <span className="tabular-nums">{pr.changedFiles} 个文件</span>
      )}
      {hasAdditions && (
        <span className="font-mono tabular-nums text-success">
          +{pr.additions}
        </span>
      )}
      {hasDeletions && (
        <span className="font-mono tabular-nums text-destructive">
          -{pr.deletions}
        </span>
      )}
    </span>
  );
}
