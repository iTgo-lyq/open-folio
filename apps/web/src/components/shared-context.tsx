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
  SHARE_READING_KEYS,
  shareParams,
  shareReadingParams,
  sharedReadUrl,
  sharedTrailFileUrl,
  type TrailShareTarget,
} from "@/lib/share-link";
import type { SharedTrail, SharedTrailRelations } from "@/lib/shared-trail";
import { api, ApiError } from "./api";
import {
  WorkspaceContext,
  type Query,
  type WorkspaceValue,
} from "./context";
import { ReadingCache } from "./reading-cache";

const ALLOWED_READING_KEYS = new Set<string>(SHARE_READING_KEYS);
const TERMINAL_UNAVAILABLE = new Set([
  "SHARE_UNAVAILABLE",
  "INVALID_PARAMETER",
  "SHARE_BRANCH_REQUIRED",
  "SHARE_SOURCE_UNAVAILABLE",
  "SHARE_LINK_NOT_FOUND",
]);

function sharedSnapshot(value: SharedTrail, target: TrailShareTarget): Snapshot {
  return {
    id: value.snapshotId,
    schemaVersion: 2,
    projectId: target.shortId ?? shareParams(target).toString(),
    projectName: value.projectName,
    repositoryUrl: target.repository,
    integrationBranch: value.integrationBranch,
    releaseBranch: "",
    specsPath: value.specsPath,
    openfolioUrl: "",
    codeCommit: value.codeCommit,
    documentStorage: {
      repository: "",
      branch: value.docBranch,
      commit: value.docCommit,
    },
    capturedAt: value.capturedAt,
    scanFingerprint: "",
    documents: value.documents,
    specs: [],
    topics: value.trail.kind === "topic" ? [value.trail] : [],
    changes: value.trail.kind === "change" ? [value.trail] : [],
    spikes: value.trail.kind === "spike" ? [value.trail] : [],
    specRelatedTrails: {},
    ...(value.linkedPrototypes.length
      ? {
          prototypes: {
            schemaVersion: 2,
            nodes: [],
            trailPrototypes: { [value.trail.key]: value.linkedPrototypes },
            diagnostics: [],
          },
        }
      : {}),
    diagnostics: [],
  };
}

export function SharedProvider({
  target,
  children,
}: {
  target: TrailShareTarget;
  children: ReactNode;
}) {
  const scopeId = target.shortId ?? shareParams(target).toString();
  const cache = useMemo(() => new ReadingCache(), [scopeId]);
  const [urlQuery, setUrlQuery] = useState<Query>(() => {
    if (typeof window === "undefined") return target.location ?? {};
    return Object.fromEntries(
      shareReadingParams(
        new URLSearchParams(window.location.search),
        target.location,
      ),
    );
  });
  const [sheetState, setSheetState] = useState<{ doc?: string; da?: string }>({});
  const [data, setData] = useState<Snapshot | null>(null);
  const [sharedRelations, setSharedRelations] = useState<
    SharedTrailRelations | undefined
  >(undefined);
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
    (path: string) => {
      if (path === "workbench") return sharedReadUrl(target, "trail");
      return sharedReadUrl(target, path);
    },
    [target],
  );

  const trailFileUrl = useCallback(
    (_trailRelDir: string, relFilePath: string) => {
      if (!data?.id) return "";
      return sharedTrailFileUrl(target, data.id, relFilePath);
    },
    [target, data?.id],
  );

  const nav = useCallback(
    (patch: Record<string, string | null | undefined>, replace = false) => {
      if (Object.hasOwn(patch, "doc") || Object.hasOwn(patch, "da")) {
        setSheetState((prev) => ({
          doc: Object.hasOwn(patch, "doc") ? (patch.doc || undefined) : prev.doc,
          da: Object.hasOwn(patch, "da") ? (patch.da || undefined) : prev.da,
        }));
      }

      const params = shareReadingParams(
        new URLSearchParams(window.location.search),
        target.location,
      );
      let touchedReadingKey = false;
      for (const [key, value] of Object.entries(patch)) {
        if (!ALLOWED_READING_KEYS.has(key)) continue;
        touchedReadingKey = true;
        if (value === null || value === undefined || value === "") {
          if (key === "tdoc" && target.location?.tdoc) {
            params.set("tdoc", "__overview__");
          } else {
            params.delete(key);
          }
        } else {
          params.set(key, value);
        }
      }
      if (!touchedReadingKey) return;

      for (const key of [...params.keys()]) {
        if (!ALLOWED_READING_KEYS.has(key)) params.delete(key);
      }
      if (!target.shortId) {
        for (const [key, value] of shareParams(target)) {
          params.set(key, value);
        }
      }
      const nextSearch = params.toString();
      const nextUrl = nextSearch
        ? `${window.location.pathname}?${nextSearch}`
        : window.location.pathname;
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (nextUrl !== currentUrl) {
        if (replace) window.history.replaceState(null, "", nextUrl);
        else window.history.pushState(null, "", nextUrl);
      }
      setUrlQuery(
        Object.fromEntries(
          [...params.entries()].filter(([k]) => ALLOWED_READING_KEYS.has(k)),
        ),
      );
    },
    [target],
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

      const apply = async (path: string) => {
        const value = await api<SharedTrail>(sharedReadUrl(target, path), {
          signal: controller.signal,
        });
        if (currentSeq !== seq.current) return;
        const nextSnap = sharedSnapshot(value, target);
        await cache.prepare(nextSnap, readUrl, controller.signal);
        if (currentSeq !== seq.current) return;
        setSpacePath(value.spacePath);
        setSharedRelations(value.relations);
        setData((prev) => (prev?.id === nextSnap.id ? prev : nextSnap));
        setError("");
        setErrorCode("");
      };

      try {
        if (triggerRefresh) {
          await apply("trail?refresh=1");
        } else {
          await apply("trail");
        }
        if (triggerRefresh && !automatic && currentSeq === seq.current) {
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
    [target, cache, readUrl],
  );

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const syncFromLocation = () =>
      setUrlQuery(
        Object.fromEntries(
          shareReadingParams(
            new URLSearchParams(window.location.search),
            target.location,
          ),
        ),
      );
    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    void loadRef.current(false, false);

    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.visibilityState === "visible") {
          void loadRef.current(true, true).finally(schedule);
        } else {
          schedule();
        }
      }, AUTO_REFRESH_MS);
    };
    schedule();

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void loadRef.current(true, true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      clearTimeout(timer);
      controllerRef.current?.abort();
      window.removeEventListener("popstate", syncFromLocation);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [scopeId, target]);

  const refresh = useCallback(
    async (automatic = false) => {
      await load(true, automatic);
    },
    [load],
  );

  const openDocument = useCallback(
    (docId: string, anchor?: string) => {
      if (!data) return;
      const trail = data.topics[0] ?? data.changes[0] ?? data.spikes[0];
      if (!trail) return;
      if (trail.stateDocumentId === docId) {
        setSheetState({});
        nav({ tdoc: "__state__", anchor: anchor || null, raw: null });
        return;
      }
      const firstLevel = trail.documents.find((d) => d.documentId === docId);
      if (firstLevel) {
        setSheetState({});
        nav({ tdoc: firstLevel.relPath, anchor: anchor || null, raw: null });
        return;
      }
      const inShare = data.documents.find((d) => d.id === docId);
      if (!inShare) {
        notice("这份材料未包含在此分享范围内。");
        return;
      }
      setSheetState({ doc: docId, da: anchor || undefined });
    },
    [data, nav, notice],
  );

  const openTrail = useCallback(() => {
    notice("只读分享仅包含当前 Trail 内容。");
  }, [notice]);

  const openPrototype = useCallback(() => {
    notice("请通过顶部仓库链接进入工作台查看关联原型。");
  }, [notice]);

  const mergedQuery: Query = useMemo(() => {
    const trail = data?.topics[0] ?? data?.changes[0] ?? data?.spikes[0];
    return {
      ...urlQuery,
      ...(trail ? { trail: trail.key } : {}),
      ...(sheetState.doc ? { doc: sheetState.doc } : {}),
      ...(sheetState.da ? { da: sheetState.da } : {}),
    };
  }, [urlQuery, data, sheetState]);

  const contextValue = useMemo<WorkspaceValue>(
    () => ({
      q: mergedQuery,
      nav,
      projects: [],
      projectId: scopeId,
      repositoryWebUrl: target.repository,
      sharing: true,
      spacePath,
      sharedRelations,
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
      mergedQuery,
      nav,
      scopeId,
      target.repository,
      spacePath,
      sharedRelations,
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
