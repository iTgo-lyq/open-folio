"use client";
import { useEffect, useState } from "react";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import {
  isEntityKind,
  shareParams,
  type ShareTarget,
} from "@/lib/share-link";
import { useWorkspace } from "./context";
import { Empty } from "./document";
import { PublicShell } from "./public-shell";
import { DocumentSheet } from "./reading-document";
import { SharedProvider } from "./shared-context";
import { TrailDetail } from "./trail-detail";

export default function SharedTrailPage({
  initialTarget,
}: {
  initialTarget?: ShareTarget;
}) {
  const [target, setTarget] = useState<ShareTarget | null>(
    initialTarget ?? null,
  );
  const [invalidQuery, setInvalidQuery] = useState(false);

  useEffect(() => {
    if (initialTarget) return;
    const read = () => {
      const q = new URLSearchParams(window.location.search);
      const rawKind = q.get("kind");
      const repository = q.get("repository") ?? "";
      const trail = q.get("trail") ?? "";
      if (!repository || !trail || !isEntityKind(rawKind)) {
        setInvalidQuery(true);
        setTarget(null);
        return;
      }
      setInvalidQuery(false);
      const next: ShareTarget = {
        repository,
        kind: rawKind,
        trail,
        ...(q.has("integrationBranch")
          ? { integrationBranch: q.get("integrationBranch")! }
          : {}),
      };
      setTarget((prev) =>
        prev && shareParams(prev).toString() === shareParams(next).toString()
          ? prev
          : next,
      );
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [initialTarget]);

  return (
    <TooltipProvider delay={300}>
      {invalidQuery ? (
        <PublicShell title="分享链接无效" label="只读分享">
          <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
            <Empty title="分享链接参数不完整">
              <p>请向分享者确认链接，需包含有效的 repository、kind 与 trail 参数。</p>
            </Empty>
          </div>
        </PublicShell>
      ) : !target ? (
        <PublicShell title="正在读取分享…" label="只读分享">
          <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
            <Empty title="正在读取分享…" />
          </div>
        </PublicShell>
      ) : (
        <SharedProvider
          key={target.shortId ?? shareParams(target).toString()}
          target={target}
        >
          <SharedReader target={target} />
        </SharedProvider>
      )}
      <Toaster />
    </TooltipProvider>
  );
}

function SharedReader({ target }: { target: ShareTarget }) {
  const { data, spacePath, loading, refreshing, refresh, error } =
    useWorkspace();
  const title = target.repository
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/\.git$/, "");
  const activeTrail = data?.topics[0] ?? data?.changes[0] ?? data?.spikes[0];

  return (
    <PublicShell
      title={title}
      titleHref={spacePath}
      label="只读分享"
      actions={
        data && (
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
                  {error
                    ? `同步失败：${error}`
                    : "正在阅读最新可读的 Trail 材料。"}
                </p>
                <p className="m-0 text-xs text-muted-foreground tabular-nums">
                  最近读取：
                  <time dateTime={data.capturedAt}>
                    {new Date(data.capturedAt).toLocaleString("zh-CN", {
                      hour12: false,
                    })}
                  </time>
                </p>
                <div className="pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={refreshing}
                    onClick={() => void refresh()}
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
        )
      }
    >
      {!data || !activeTrail ? (
        <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
          <Empty
            title={loading ? "正在读取分享…" : error || "内容不存在或暂不可读"}
          >
            {!loading && (
              <>
                <p>请向分享者确认链接，或稍后重试。</p>
                <Button
                  variant="outline"
                  disabled={refreshing}
                  onClick={() => void refresh()}
                >
                  {refreshing && <Spinner data-icon="inline-start" />}
                  {refreshing ? "正在重试…" : "重试"}
                </Button>
              </>
            )}
          </Empty>
        </div>
      ) : (
        <>
          {error && (
            <div className="px-4 pt-[calc(var(--bar-h)+8px)] pb-2">
              <Alert variant="warning" role="alert">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    同步失败：{error}（当前显示上次读取内容）
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={refreshing}
                    onClick={() => void refresh()}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          )}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              error && "[--bar-h:0px]",
            )}
          >
            <TrailDetail trailRef={activeTrail.key} />
          </div>
        </>
      )}
      {data && <DocumentSheet />}
    </PublicShell>
  );
}
