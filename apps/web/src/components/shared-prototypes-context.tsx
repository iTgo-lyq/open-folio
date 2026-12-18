"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "@open-folio/ui/components/ui/toast";
import { AUTO_REFRESH_MS, type Snapshot } from "@/lib/model";
import {
  PROTOTYPE_SHARE_READING_KEYS,
  isPrototypeViewport,
  prototypeReadingParams,
  sharedPrototypeFileUrl,
  sharedPrototypeIndexUrl,
  type PrototypeShareLocation,
  type PrototypeShareTarget,
} from "@/lib/share-link";
import type { SharedPrototypes } from "@/lib/shared-prototypes";
import { api, ApiError } from "./api";
import {
  WorkspaceContext,
  type Query,
  type WorkspaceValue,
} from "./context";
import { ReadingCache } from "./reading-cache";

const ALLOWED_KEYS = new Set<string>(PROTOTYPE_SHARE_READING_KEYS);
const TERMINAL_UNAVAILABLE = new Set([
  "SHARE_UNAVAILABLE",
  "INVALID_PARAMETER",
  "SHARE_BRANCH_REQUIRED",
  "SHARE_SOURCE_UNAVAILABLE",
  "SHARE_LINK_NOT_FOUND",
]);

function sharedPrototypesSnapshot(
  value: SharedPrototypes,
  shortId: string,
  repository: string,
): Snapshot {
  return {
    id: value.snapshotId,
    schemaVersion: 2,
    projectId: shortId,
    projectName: value.projectName,
    repositoryUrl: repository,
    integrationBranch: value.integrationBranch,
    releaseBranch: "",
    specsPath: "",
    openfolioUrl: "",
    codeCommit: "",
    documentStorage: {
      repository: "",
      branch: value.docBranch,
      commit: value.docCommit ?? undefined,
    },
    capturedAt: value.capturedAt,
    scanFingerprint: "",
    documents: [],
    specs: [],
    topics: [],
    changes: [],
    spikes: [],
    specRelatedTrails: {},
    prototypes: value.prototypes,
    diagnostics: [],
  };
}

export function SharedPrototypesProvider({
  target,
  children,
}: {
  target: PrototypeShareTarget & { shortId: string };
  children: ReactNode;
}) {
  const { shortId, repository } = target;
  const savedP = target.location?.p;
  const savedVp = target.location?.vp;
  const savedLocation = useMemo<PrototypeShareLocation>(
    () => ({
      ...(savedP ? { p: savedP } : {}),
      ...(savedVp ? { vp: savedVp } : {}),
    }),
    [savedP, savedVp],
  );

  const cache = useMemo(() => new ReadingCache(), [shortId]);
  const computeInitialQuery = useCallback((): Query => {
    if (typeof window === "undefined") {
      const initial: Query = {};
      if (savedP) initial.p = savedP;
      if (savedVp) initial.vp = savedVp;
      return initial;
    }
    return Object.fromEntries(
      prototypeReadingParams(
        new URLSearchParams(window.location.search),
        savedLocation,
      ),
    );
  }, [savedP, savedVp, savedLocation]);

  const [urlQuery, setUrlQuery] = useState<Query>(computeInitialQuery);
  const urlQueryRef = useRef<Query>(urlQuery);
  const [data, setData] = useState<Snapshot | null>(null);
  const [spacePath, setSpacePath] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);

  const activeToastId = useRef<string | null>(null);
  const notice = useCallback((text: string) => {
    if (activeToastId.current) {
      toast.close(activeToastId.current);
      activeToastId.current = null;
    }
    if (text) activeToastId.current = toast.add({ title: text });
  }, []);

  const readUrl = useCallback(
    () => sharedPrototypeIndexUrl(shortId),
    [shortId],
  );

  const trailFileUrl = useCallback(
    (leafId: string, relFilePath: string) => {
      if (!data?.id) return "";
      return sharedPrototypeFileUrl(shortId, data.id, leafId, relFilePath);
    },
    [shortId, data?.id],
  );

  const nav = useCallback(
    (patch: Record<string, string | null | undefined>, replace = false) => {
      // Derive from active effective query state; never re-merge saved target.location during imperative nav.
      const prev = urlQueryRef.current;
      const params = new URLSearchParams();
      for (const key of PROTOTYPE_SHARE_READING_KEYS) {
        const cur = prev[key];
        if (cur) params.set(key, cur);
      }

      let touched = false;
      const switchingNode =
        Object.hasOwn(patch, "p") && (patch.p || undefined) !== prev.p;
      if (switchingNode && !Object.hasOwn(patch, "vp")) {
        params.delete("vp");
      }

      for (const [key, value] of Object.entries(patch)) {
        if (!ALLOWED_KEYS.has(key)) continue;
        touched = true;
        if (value === null || value === undefined || value === "") {
          params.delete(key);
        } else if (key === "vp") {
          if (isPrototypeViewport(value)) params.set(key, value);
          else params.delete(key);
        } else {
          params.set(key, value);
        }
      }
      if (!touched) return;

      const nextSearch = params.toString();
      const nextUrl = nextSearch
        ? `${window.location.pathname}?${nextSearch}`
        : window.location.pathname;
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (nextUrl !== currentUrl) {
        if (replace) window.history.replaceState(null, "", nextUrl);
        else window.history.pushState(null, "", nextUrl);
      }
      const nextQuery = Object.fromEntries(params.entries());
      urlQueryRef.current = nextQuery;
      setUrlQuery(nextQuery);
    },
    [],
  );

  const seq = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (triggerRefresh: boolean, automatic: boolean) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const currentSeq = ++seq.current;

      if (triggerRefresh) setRefreshing(true);
      else setLoading(true);

      try {
        const value = await api<SharedPrototypes>(
          sharedPrototypeIndexUrl(shortId, { refresh: triggerRefresh }),
          { signal: controller.signal },
        );
        if (currentSeq !== seq.current) return;
        const nextSnap = sharedPrototypesSnapshot(value, shortId, repository);
        setSpacePath(value.spacePath);
        setData((prev) => (prev?.id === nextSnap.id ? prev : nextSnap));
        setError("");
        setErrorCode("");
        if (triggerRefresh && !automatic) {
          setRefreshVersion((v) => v + 1);
        }
      } catch (e) {
        if (currentSeq !== seq.current || (e as Error).name === "AbortError") {
          return;
        }
        if (e instanceof ApiError) {
          setError(e.message);
          setErrorCode(e.code);
          if (TERMINAL_UNAVAILABLE.has(e.code)) {
            cache.clear();
            setData(null);
          }
        } else {
          setError("网络暂时不可用，请重试。");
          setErrorCode("NETWORK_ERROR");
        }
      } finally {
        if (currentSeq === seq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [shortId, repository, cache],
  );

  useEffect(() => {
    let active = true;
    const syncFromLocation = () => {
      const next = Object.fromEntries(
        prototypeReadingParams(
          new URLSearchParams(window.location.search),
          savedLocation,
        ),
      );
      urlQueryRef.current = next;
      setUrlQuery(next);
    };
    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    void load(false, false);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!active) return;
        if (document.visibilityState === "visible") {
          void load(true, true).finally(schedule);
        } else {
          schedule();
        }
      }, AUTO_REFRESH_MS);
    };
    schedule();

    const onVisible = () => {
      if (active && document.visibilityState === "visible") {
        void load(true, true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controllerRef.current?.abort();
      window.removeEventListener("popstate", syncFromLocation);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [shortId, savedLocation, load]);

  const refresh = useCallback(
    async (automatic = false) => {
      await load(true, automatic);
    },
    [load],
  );

  const openDocument = useCallback(() => {
    notice("只读原型分享仅包含原型目录内容。");
  }, [notice]);

  const openTrail = useCallback(() => {
    notice("请通过顶部仓库链接进入工作台查看来源 Trail。");
  }, [notice]);

  const openPrototype = useCallback(
    (prototypeId: string) => {
      nav({ p: prototypeId, vp: null });
    },
    [nav],
  );

  const contextValue = useMemo<WorkspaceValue>(
    () => ({
      q: urlQuery,
      nav,
      projects: [],
      projectId: shortId,
      repositoryWebUrl: repository,
      sharing: true,
      spacePath,
      data,
      loading,
      refreshing,
      error,
      errorCode,
      notice,
      refresh,
      selectRepository: () => {},
      readUrl,
      trailFileUrl,
      openDocument,
      openTrail,
      openPrototype,
      revealVersion: 0,
      refreshVersion,
      cache,
    }),
    [
      urlQuery,
      nav,
      shortId,
      repository,
      spacePath,
      data,
      loading,
      refreshing,
      error,
      errorCode,
      notice,
      refresh,
      readUrl,
      trailFileUrl,
      openDocument,
      openTrail,
      openPrototype,
      refreshVersion,
      cache,
    ],
  );

  return (
    <WorkspaceContext.Provider value={contextValue}>
      {children}
    </WorkspaceContext.Provider>
  );
}
