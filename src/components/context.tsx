"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useMemo,
  useState,
} from "react";
import type { DocumentRef, ProjectSummary, Workbench } from "@/lib/model";
import { SUGGESTED_INTEGRATION_BRANCH } from "@/lib/collaboration";
import { AUTO_REFRESH_MS } from "@/lib/model";
import { NETWORK_ERROR } from "@/lib/sync-status";
import { documentReadingTarget } from "@/lib/change-reading";
import {
  linkedChangeRefresh,
  linkedDocumentRevision,
  repairReadingLocation,
} from "@/lib/reading-location";
import type { RepositoryIdentity } from "@/server/providers/types";
import { api, ApiError } from "./api";
import { ReadingCache, type DocumentValue } from "./reading-cache";
import { usePersonal } from "./personal-context";
export { api, ApiError } from "./api";
export type Query = Record<string, string>;
export type ReadingContext = {
  cache: ReadingCache;
  sharing?: boolean;
  spacePath?: string;
  readScope?: string;
  q: Query;
  revealVersion: number;
  nav: (patch: Record<string, string | null>, replace?: boolean) => void;
  projects: ProjectSummary[];
  projectId: string;
  data: Workbench | null;
  repository?: RepositoryIdentity;
  loading: boolean;
  refreshing: boolean;
  error: string;
  /** 最近一次错误的分类码：接口错误码、网络失败为 NETWORK，否则省略。 */
  errorCode?: string;
  refresh: () => Promise<void>;
  locked: boolean;
  openDocument: (id: string, anchor?: string, raw?: boolean) => void;
  notice: (message: string) => void;
  message: string;
  readUrl: (path: string) => string;
  selectRepository: (
    key: string,
    repository?: RepositoryIdentity,
    integrationBranch?: string,
  ) => void;
};
export const ReadingProvider = createContext<ReadingContext | null>(null);
const Context = ReadingProvider;
export const useWorkspace = () => useContext(Context)!;
function errorCodeOf(cause: unknown) {
  if (cause instanceof ApiError) return cause.code;
  return cause instanceof TypeError ? NETWORK_ERROR : "FAILED";
}
export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const personal = usePersonal();
  const [q, setQ] = useState<Query>({}),
    [ready, setReady] = useState(false),
    [revealVersion, setRevealVersion] = useState(0),
    [loaded, setLoaded] = useState<{
      key: string;
      value: Workbench & { repository?: RepositoryIdentity };
    } | null>(null),
    [loading, setLoading] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [failure, setFailure] = useState({ message: "", code: "", identity: "" }),
    [message, setMessage] = useState("");
  const setError = (message: string, cause?: unknown, confirmedRead = false) =>
    setFailure((previous) => {
      const code = message ? errorCodeOf(cause) : "";
      if (
        previous.identity === connectionKey &&
        ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(previous.code) &&
        !confirmedRead &&
        !["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(code)
      )
        return previous;
      return { message, code, identity: connectionKey };
    });
  const generation = useRef(0),
    active = useRef<AbortController | null>(null);
  const projectId = q.repo ?? "",
    connection = personal.connection;
  const connectionKey = `${personal.session?.deviceSessionId ?? ""}:${connection?.id ?? ""}:${connection?.revision ?? ""}:${personal.epoch}`;
  const cache = useMemo(() => new ReadingCache(), [connectionKey]);
  const reading = ["specs", "changes", "prototypes"].includes(q.m);
  const visibleFailure =
    failure.identity === connectionKey ? failure : { message: "", code: "" };
  const integrationBranch =
    q.integrationBranch ??
    personal.items.find((r) => r.key === projectId)?.integrationBranch ??
    SUGGESTED_INTEGRATION_BRANCH;
  const scope = `${connectionKey}:${projectId}:${integrationBranch}`;
  const data =
    loaded?.key === scope
      ? loaded.value
      : (cache.get<Workbench & { repository?: RepositoryIdentity }>(scope) ??
        null);
  const repository =
    data?.repository ??
    personal.items.find((r) => r.key === projectId)?.repository;
  const nav = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      const params = new URLSearchParams(window.location.search);
      if (Object.hasOwn(patch, "c") && patch.c !== params.get("c")) {
        params.delete("cf");
        params.delete("cv");
        params.delete("documentRevision");
      }
      for (const [key, value] of Object.entries(patch))
        value ? params.set(key, value) : params.delete(key);
      window.history[replace ? "replaceState" : "pushState"](
        {},
        "",
        `?${params}`,
      );
      setQ(Object.fromEntries(params));
      if (Object.hasOwn(patch, "s")) setRevealVersion((v) => v + 1);
    },
    [],
  );
  const repairLocation = useCallback(
    (next: Workbench, previous: Workbench | null) => {
      const location = Object.fromEntries(
        new URLSearchParams(window.location.search),
      );
      if (
        location.repo !== projectId ||
        (location.integrationBranch ?? integrationBranch) !== integrationBranch
      )
        return;
      if (
        linkedDocumentRevision(location) &&
        linkedChangeRefresh(location, next)
      )
        return;
      const patch = repairReadingLocation(location, next, previous);
      if (patch) nav(patch, true);
    },
    [integrationBranch, nav, projectId],
  );
  const applyWorkbench = useCallback(
    (next: Workbench) => {
      cache.set(scope, next);
      setLoaded({ key: scope, value: next });
    },
    [cache, scope],
  );
  const restoreLocation = useEffectEvent(() => {
    setQ(Object.fromEntries(new URLSearchParams(window.location.search)));
    if (loaded?.key === scope && !loaded.value.historyPending)
      repairLocation(loaded.value, null);
  });
  useEffect(() => {
    const read = () => restoreLocation();
    read();
    setReady(true);
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const restored = useRef("");
  useEffect(() => {
    const workspace = personal.session?.workspace;
    if (!ready || !workspace || restored.current === workspace.id) return;
    restored.current = workspace.id;
    const before = window.location.search,
      preferences = workspace.preferences;
    if (before || !preferences.repository) return;
    let stopped = false;
    const r = preferences.repository;
    void crypto.subtle
      .digest(
        "SHA-256",
        new TextEncoder().encode(
          JSON.stringify([r.providerId, r.instanceId, r.repositoryId]),
        ),
      )
      .then((bytes) => {
        if (stopped || window.location.search !== before) return;
        const key = Array.from(new Uint8Array(bytes), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        if (preferences.untrackedRepositories?.[key]) return;
        nav(
          {
            repo: key,
            provider: r.providerId,
            instance: r.instanceId,
            repositoryId: r.repositoryId,
            fullName: r.fullName,
            integrationBranch:
              r.integrationBranch ?? SUGGESTED_INTEGRATION_BRANCH,
            m: preferences.module ?? "specs",
          },
          true,
        );
      });
    return () => {
      stopped = true;
    };
  }, [ready, personal.session?.workspace?.id, nav]);
  const savedPosition = useRef("");
  useEffect(() => {
    const r = data?.repository;
    if (
      personal.session?.workspace?.preferences.untrackedRepositories?.[
        projectId
      ] ||
      r?.archived
    )
      return;
    if (!r || !["specs", "changes", "prototypes"].includes(q.m)) return;
    const signature = JSON.stringify([
      connection?.id,
      r.repositoryId,
      integrationBranch,
      q.m,
    ]);
    if (savedPosition.current === signature) return;
    savedPosition.current = signature;
    void personal
      .updatePreferences({
        repository: {
          providerId: r.providerId,
          instanceId: r.instanceId,
          repositoryId: r.repositoryId,
          fullName: r.fullName,
          integrationBranch,
        },
        module: q.m as "specs" | "changes" | "prototypes",
      })
      .catch((e) => {
        savedPosition.current = "";
        setMessage(e.message);
      });
  }, [
    data?.repository,
    q.m,
    connection?.id,
    integrationBranch,
    personal.updatePreferences,
  ]);
  const readUrl = useCallback(
    (path: string) => {
      const [name, query] = path.split("?");
      const params = new URLSearchParams(query);
      params.set("connectionId", connection?.id ?? "");
      params.set("integrationBranch", integrationBranch);
      if (q.repositoryId && q.fullName) {
        params.set("repositoryId", q.repositoryId);
        params.set("fullName", q.fullName);
      }
      return `/api/repositories/${encodeURIComponent(projectId)}/${name}?${params}`;
    },
    [connection?.id, projectId, integrationBranch, q.repositoryId, q.fullName],
  );
  const selectRepository = useCallback(
    (
      key: string,
      checkedRepository?: RepositoryIdentity,
      selectedBranch?: string,
    ) => {
      const item = checkedRepository
        ? {
            repository: checkedRepository,
            integrationBranch: selectedBranch ?? SUGGESTED_INTEGRATION_BRANCH,
          }
        : personal.items.find((r) => r.key === key);
      if (!item) return;
      const params: Record<string, string | null> = Object.fromEntries(
        Object.keys(q).map((k) => [k, null]),
      );
      nav({
        ...params,
        repo: key,
        provider: item.repository.providerId,
        instance: item.repository.instanceId,
        repositoryId: item.repository.repositoryId,
        fullName: item.repository.fullName,
        integrationBranch: item.integrationBranch,
        m: ["specs", "changes", "prototypes"].includes(q.m) ? q.m : "specs",
      });
    },
    [personal.items, q, nav],
  );
  useEffect(() => {
    const clear = (event: Event) => {
      const detail = (
        event as CustomEvent<{ path?: string; code?: string; message?: string }>
      ).detail;
      if (detail?.path) {
        const url = new URL(detail.path, window.location.origin);
        if (
          url.searchParams.get("connectionId") !== connection?.id ||
          (![
            "TOKEN_INVALID",
            "IDENTITY_CHANGED",
            "SESSION_REQUIRED",
            "CONNECTION_CHANGED",
            "CONNECTION_NOT_FOUND",
          ].includes(detail.code ?? "") &&
            !url.pathname.startsWith(
              `/api/repositories/${encodeURIComponent(projectId)}/`,
            ))
        )
          return;
      }
      active.current?.abort();
      generation.current++;
      cache.clear();
      setLoaded(null);
      setLoading(false);
      setRefreshing(false);
      setError(
        detail?.message || "读取权限暂时无法确认，请重试或切换凭据。",
        new ApiError(detail?.code ?? "READ_DENIED", detail?.message ?? ""),
      );
    };
    window.addEventListener("openfolio-read-denied", clear);
    return () => window.removeEventListener("openfolio-read-denied", clear);
  }, [connectionKey, connection?.id, projectId, cache]);
  useEffect(() => {
    setLoaded((previous) =>
      previous?.key === scope
        ? previous
        : cache.get<Workbench>(scope)
          ? { key: scope, value: cache.get<Workbench>(scope)! }
          : null,
    );
    setFailure((previous) =>
      previous.identity === connectionKey &&
      ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(previous.code)
        ? previous
        : { message: "", code: "", identity: connectionKey },
    );
    setRefreshing(false);
    if (!ready || !connection || !projectId || !reading) {
      setLoading(false);
      return;
    }
    const c = new AbortController(),
      version = ++generation.current;
    active.current = c;
    setLoading(true);
    const read = async () => {
      const link = window.location.search;
      const target = Object.fromEntries(new URLSearchParams(link));
      let refreshed = false;
      let revisionAvailable = false;
      const getWorkbench = (snapshot?: string) =>
        api<Workbench>(
          readUrl(
            snapshot
              ? "workbench?" + new URLSearchParams({ snapshot })
              : "workbench",
          ),
          { signal: c.signal },
        );
      const refresh = async (expected: string | null) => {
        setRefreshing(true);
        const endpoint = expected
          ? "refresh?" + new URLSearchParams({ documentRevision: expected })
          : "refresh";
        const result = await api<{
          snapshotId: string;
          revisionAvailable: boolean;
        }>(readUrl(endpoint), { method: "POST", signal: c.signal });
        refreshed = true;
        revisionAvailable = !expected || result.revisionAvailable;
        return getWorkbench(
          expected && revisionAvailable ? result.snapshotId : undefined,
        );
      };
      try {
        let next: Workbench;
        try {
          next = await getWorkbench();
        } catch (e) {
          if (
            !(e instanceof ApiError) ||
            !["NO_SNAPSHOT", "CACHE_INVALID"].includes(e.code)
          )
            throw e;
          next = await refresh(linkedDocumentRevision(target));
        }
        const linked =
          !refreshed && window.location.search === link
            ? linkedChangeRefresh(target, next)
            : null;
        if (linked) {
          if (
            !linked.missing &&
            !c.signal.aborted &&
            version === generation.current
          )
            applyWorkbench(next);
          next = await refresh(linked.expected);
        }
        await cache.prepare(next, readUrl, c.signal);
        if (!c.signal.aborted && version === generation.current) {
          if (
            refreshed &&
            revisionAvailable &&
            target.m === "changes" &&
            next.documentStorage?.commit &&
            !next.documentStorage.message &&
            window.location.search === link
          ) {
            if (target.documentRevision) nav({ documentRevision: null }, true);
            repairLocation(next, null);
          }
          applyWorkbench(next);
          setError("", undefined, true);
        }
      } catch (e) {
        if (!c.signal.aborted && version === generation.current) {
          setError((e as Error).message, e);
        }
      } finally {
        if (!c.signal.aborted && version === generation.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void read();
    return () => {
      c.abort();
      generation.current++;
    };
  }, [
    scope,
    ready,
    readUrl,
    reading,
    cache,
    applyWorkbench,
    repairLocation,
    nav,
  ]);
  const hasData = !!data;
  useEffect(() => {
    if (!reading || !data || loading || refreshing) return;
    const c = new AbortController(),
      version = generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false,
      previous = data;
    const check = async () => {
      if (running || c.signal.aborted || document.visibilityState !== "visible")
        return;
      running = true;
      clearTimeout(timer);
      try {
        const result = await api<{ snapshotId: string }>(
          readUrl("refresh?automatic=1"),
          {
            method: "POST",
            signal: c.signal,
          },
        );
        if (result.snapshotId !== previous.id) {
          const next = await api<Workbench>(readUrl("workbench"), {
            signal: c.signal,
          });
          await cache.prepare(next, readUrl, c.signal);
          if (!c.signal.aborted && version === generation.current) {
            repairLocation(next, previous);
            applyWorkbench(next);
            previous = next;
          }
        } else if (!c.signal.aborted && version === generation.current)
          repairLocation(previous, null);
        if (!c.signal.aborted && version === generation.current)
          setError("", undefined, true);
      } catch (e) {
        if (!c.signal.aborted && version === generation.current)
          setError(`自动更新失败：${(e as Error).message}`, e);
      } finally {
        running = false;
        if (!c.signal.aborted)
          timer = setTimeout(() => void check(), AUTO_REFRESH_MS);
      }
    };
    void check();
    const resume = () => void check();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      c.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [
    hasData,
    scope,
    loading,
    refreshing,
    readUrl,
    reading,
    cache,
    applyWorkbench,
    repairLocation,
  ]);
  const refresh = useCallback(async () => {
    if (!projectId || !connection || refreshing) return;
    const version = ++generation.current;
    active.current?.abort();
    const c = new AbortController();
    active.current = c;
    setRefreshing(true);
    setError("");
    try {
      await api(readUrl("refresh"), { method: "POST", signal: c.signal });
      const next = await api<Workbench>(readUrl("workbench"), {
        signal: c.signal,
      });
      await cache.prepare(next, readUrl, c.signal);
      if (!c.signal.aborted && version === generation.current) {
        repairLocation(next, data);
        applyWorkbench(next);
        setError("", undefined, true);
      }
    } catch (e) {
      if (!c.signal.aborted && version === generation.current) {
        setError((e as Error).message, e);
      }
    } finally {
      if (version === generation.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [
    projectId,
    connection,
    refreshing,
    readUrl,
    cache,
    data,
    applyWorkbench,
    repairLocation,
  ]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  const openDocument = useCallback(
    (id: string, anchor = "", raw = false) => {
      const target = data && documentReadingTarget(data, id);
      if (target)
        nav({
          ...target,
          doc: null,
          da: null,
          anchor: anchor || null,
          raw: raw ? "1" : null,
        });
      else nav({ doc: id, da: anchor || null, raw: raw ? "1" : null });
    },
    [nav, data],
  );
  return (
    <Context.Provider
      value={{
        cache,
        q,
        readScope: connection?.id,
        revealVersion,
        nav,
        projects: personal.items.map((r) => ({
          id: r.key,
          name: r.repository.fullName,
        })),
        projectId,
        data,
        repository,
        loading,
        refreshing,
        error: visibleFailure.message,
        errorCode: visibleFailure.code || undefined,
        refresh,
        locked: !connection,
        openDocument,
        notice: setMessage,
        message,
        readUrl,
        selectRepository,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useDocument(id: string | undefined) {
  const { data, readUrl, cache } = useWorkspace();
  const document = data?.documents.find((d) => d.id === id);
  const snapshot = data?.id;
  const key = document
    ? JSON.stringify([readUrl("workbench"), document.id, document.blob])
    : "";
  const [result, setResult] = useState<{
    key: string;
    cache: ReadingCache;
    value?: DocumentValue;
    error?: string;
  }>();
  const cached = document && cache.document(document, readUrl);
  useEffect(() => {
    if (!id || !document || !snapshot) return;
    const unwatch = cache.watch(id, readUrl);
    const c = new AbortController();
    void cache
      .readDocument(document, snapshot, readUrl, c.signal)
      .then((value) => {
        if (!c.signal.aborted) setResult({ key, cache, value });
      })
      .catch((error) => {
        if (!c.signal.aborted) setResult({ key, cache, error: error.message });
      });
    return () => {
      c.abort();
      unwatch();
    };
  }, [key, snapshot, cache, readUrl]);
  const current =
    result?.key === key && result.cache === cache ? result : undefined;
  const value =
    cached ??
    (current?.value && document
      ? { document, body: current.value.body }
      : null);
  return {
    value,
    error: current?.error ?? "",
    loading: !!document && !value && !current?.error,
  };
}
export function useSavedScroll(pageKey: string, anchor?: string) {
  const { readScope, sharing } = useWorkspace();
  const key = `${readScope ?? ""}.${pageKey}`;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (anchor) {
      requestAnimationFrame(() =>
        element
          .querySelector(`#${CSS.escape(anchor)}`)
          ?.scrollIntoView({ block: "start" }),
      );
    } else if (sharing) {
      element.scrollTop = 0;
    } else {
      try {
        element.scrollTop = Number(
          sessionStorage.getItem(`openfolio.scroll.${key}`) ?? 0,
        );
      } catch {}
    }
    const save = () => {
      // A detached scroll container reports zero during passive cleanup.
      // Keep the position already captured by its last scroll event.
      if (!element.isConnected || sharing) return;
      try {
        sessionStorage.setItem(
          `openfolio.scroll.${key}`,
          String(element.scrollTop),
        );
      } catch {}
    };
    element.addEventListener("scroll", save, { passive: true });
    return () => {
      save();
      element.removeEventListener("scroll", save);
    };
  }, [key, anchor, sharing]);
  return ref;
}
