"use client";

import { Files } from "lucide-react";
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
  variant?: "compact" | "detailed" | "archive";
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
        "inline-flex shrink-0 whitespace-nowrap text-xs/none",
        variant === "detailed"
          ? "items-baseline gap-2.5"
          : "items-center gap-1.5",
        variant === "archive" &&
          "@3xl:col-span-3 @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-0",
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
          <span
            className={cn(
              "inline-flex items-center gap-[3px] font-mono tabular-nums text-muted-foreground",
              variant === "archive" &&
                "@3xl:col-start-1 @3xl:justify-between @3xl:pl-2",
            )}
          >
            <Files className="size-3 shrink-0" aria-hidden="true" />
            <span className="[text-box:trim-both_cap_alphabetic]">
              {pr.changedFiles}
            </span>
          </span>
        ))}
      {hasLines && (
        <span
          className={cn(
            "inline-flex items-center gap-1 font-mono tabular-nums",
            variant === "archive" &&
              "@3xl:col-span-2 @3xl:col-start-2 @3xl:grid @3xl:grid-cols-subgrid @3xl:gap-0 @3xl:text-right",
          )}
        >
          {hasAdditions && (
            <span
              className={cn(
                "text-success",
                variant !== "detailed" && "[text-box:trim-both_cap_alphabetic]",
                variant === "archive" && "@3xl:col-start-1 @3xl:pl-2",
              )}
            >
              +{pr.additions}
            </span>
          )}
          {hasDeletions && (
            <span
              className={cn(
                "text-destructive",
                variant !== "detailed" && "[text-box:trim-both_cap_alphabetic]",
                variant === "archive" && "@3xl:col-start-2 @3xl:pl-1.5",
              )}
            >
              -{pr.deletions}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
