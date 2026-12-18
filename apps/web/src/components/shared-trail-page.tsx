"use client";
import { useEffect, useState } from "react";
import { Button } from "@open-folio/ui/components/ui/button";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import {
  isEntityKind,
  shareParams,
  type TrailShareTarget,
} from "@/lib/share-link";
import { useWorkspace } from "./context";
import { Empty } from "./document";
import { PublicShell } from "./public-shell";
import { DocumentSheet } from "./reading-document";
import { SharedProvider } from "./shared-context";
import {
  SharedSyncErrorBanner,
  SharedSyncStatusPopover,
} from "./shared-sync-status";
import { TrailDetail } from "./trail-detail";

export default function SharedTrailPage({
  initialTarget,
}: {
  initialTarget?: TrailShareTarget;
}) {
  const [target, setTarget] = useState<TrailShareTarget | null>(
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
      const next: TrailShareTarget = {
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

function SharedReader({ target }: { target: TrailShareTarget }) {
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
          <SharedSyncStatusPopover
            capturedAt={data.capturedAt}
            description="正在阅读最新可读的 Trail 材料。"
            error={error}
            refreshing={refreshing}
            onRefresh={() => void refresh()}
          />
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
            <TrailDetail trailRef={activeTrail.key} />
          </div>
        </>
      )}
      {data && <DocumentSheet />}
    </PublicShell>
  );
}
