"use client";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";

export function SharedSyncStatusPopover({
  capturedAt,
  description,
  error,
  refreshing,
  onRefresh,
}: {
  capturedAt: string;
  description: string;
  error: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex items-center gap-0.5">
      <Popover>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={
                      error
                        ? "同步状态：同步失败"
                        : refreshing
                          ? "同步状态：正在同步"
                          : "同步状态：已同步"
                    }
                  />
                }
              />
            }
          >
            {refreshing ? (
              <RefreshCw className="animate-spin" aria-hidden="true" />
            ) : error ? (
              <TriangleAlert
                className="text-destructive"
                aria-hidden="true"
              />
            ) : (
              <Check className="text-success" aria-hidden="true" />
            )}
          </TooltipTrigger>
          <TooltipContent>
            {error ? "同步失败" : refreshing ? "正在同步…" : "已同步"}
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          aria-label="分享同步状态"
          align="end"
          className="w-[280px] gap-2.5"
        >
          <PopoverTitle>自动跟随已推送内容</PopoverTitle>
          <p className="m-0 text-xs text-foreground-secondary">
            {error ? `同步失败：${error}` : description}
          </p>
          <p className="m-0 text-xs text-muted-foreground tabular-nums">
            最近读取：
            <time dateTime={capturedAt}>
              {new Date(capturedAt).toLocaleString("zh-CN", {
                hour12: false,
              })}
            </time>
          </p>
          <div className="pt-1">
            <Button
              size="sm"
              variant="outline"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCw
                data-icon="inline-start"
                className={cn(refreshing && "animate-spin")}
                aria-hidden="true"
              />
              {refreshing ? "正在同步…" : "检查更新"}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function SharedSyncErrorBanner({
  error,
  refreshing,
  onRefresh,
}: {
  error: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="px-4 pt-[calc(var(--bar-h)+8px)] pb-2">
      <Alert variant="warning" role="alert">
        <TriangleAlert aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>同步失败：{error}（当前显示上次读取内容）</span>
          <Button
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={onRefresh}
          >
            重试
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}
