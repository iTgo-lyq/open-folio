"use client";
import { Button } from "@open-folio/ui/components/ui/button";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import type { PrototypeShareTarget } from "@/lib/share-link";
import { useWorkspace } from "./context";
import { Empty } from "./document";
import Prototypes from "./prototypes";
import { PublicShell } from "./public-shell";
import { SharedPrototypesProvider } from "./shared-prototypes-context";
import {
  SharedSyncErrorBanner,
  SharedSyncStatusPopover,
} from "./shared-sync-status";

export default function SharedPrototypesPage({
  initialTarget,
}: {
  initialTarget: PrototypeShareTarget & { shortId: string };
}) {
  return (
    <TooltipProvider delay={300}>
      <SharedPrototypesProvider key={initialTarget.shortId} target={initialTarget}>
        <SharedPrototypesReader target={initialTarget} />
      </SharedPrototypesProvider>
      <Toaster />
    </TooltipProvider>
  );
}

function SharedPrototypesReader({
  target,
}: {
  target: PrototypeShareTarget & { shortId: string };
}) {
  const { data, spacePath, loading, refreshing, refresh, error } =
    useWorkspace();
  const title = target.repository
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/\.git$/, "");

  return (
    <PublicShell
      title={title}
      titleHref={spacePath}
      label="只读分享"
      actions={
        data && (
          <SharedSyncStatusPopover
            capturedAt={data.capturedAt}
            description="正在浏览最新可读的原型目录。"
            error={error}
            refreshing={refreshing}
            onRefresh={() => void refresh()}
          />
        )
      }
    >
      {!data ? (
        <div className="min-h-0 flex-1 overflow-auto pt-[var(--bar-h)]">
          <Empty
            title={loading ? "正在读取原型分享…" : error || "内容不存在或暂不可读"}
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
            <SharedSyncErrorBanner
              error={error}
              refreshing={refreshing}
              onRefresh={() => void refresh()}
            />
          )}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              error && "[--bar-h:0px]",
            )}
          >
            <Prototypes />
          </div>
        </>
      )}
    </PublicShell>
  );
}
