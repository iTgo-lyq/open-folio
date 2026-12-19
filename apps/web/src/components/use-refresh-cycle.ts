"use client";
import { useEffect, useRef } from "react";
import { AUTO_REFRESH_MS } from "@/lib/model";

export type LoadOutcome = "cached" | "refreshed" | "failed" | "aborted";

export function useRefreshCycle({
  enabled,
  cycleKey,
  load,
  onReset,
  onCleanup,
}: {
  enabled: boolean;
  cycleKey: string;
  load: (triggerRefresh: boolean, automatic: boolean) => Promise<LoadOutcome>;
  onReset?: () => void;
  onCleanup?: () => void;
}) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;
  const onCleanupRef = useRef(onCleanup);
  onCleanupRef.current = onCleanup;

  useEffect(() => {
    if (!enabled) {
      onCleanupRef.current?.();
      onResetRef.current?.();
      return;
    }

    onResetRef.current?.();

    let active = true;
    let initialPhase: "loading" | "refreshing" | "done" = "loading";
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!active) return;
        if (document.visibilityState === "visible") {
          void loadRef.current(true, true).finally(() => {
            if (active) schedule();
          });
        } else {
          schedule();
        }
      }, AUTO_REFRESH_MS);
    };

    const runInitial = async () => {
      const outcome = await loadRef.current(false, false);
      if (!active) return;
      if (outcome === "cached" && document.visibilityState === "visible") {
        initialPhase = "refreshing";
        await loadRef.current(true, true);
      }
      if (!active) return;
      initialPhase = "done";
      schedule();
    };
    void runInitial();

    const onVisible = () => {
      if (
        !active ||
        document.visibilityState !== "visible" ||
        initialPhase !== "done"
      ) {
        return;
      }
      clearTimeout(timer);
      void loadRef.current(true, true).finally(() => {
        if (active) schedule();
      });
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      onCleanupRef.current?.();
    };
  }, [enabled, cycleKey]);
}
