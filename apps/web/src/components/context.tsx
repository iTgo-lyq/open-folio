"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "@open-folio/ui/components/ui/toast";
import {
  encodeTrailScope,
  splitRelativeTarget,
  type Snapshot,
  type Workbench,
} from "@/lib/model";
import type { SharedTrailRelations } from "@/lib/shared-trail";
import {
  applySnapshotDelta,
  type RefreshApiResponse,
} from "@/lib/snapshot-delta";
import { NETWORK_ERROR } from "@/lib/sync-status";
import type { RepositoryIdentity } from "@/server/providers/types";
import { api, ApiError } from "./api";
import { usePersonal } from "./personal-context";
import { ReadingCache, type DocumentValue } from "./reading-cache";
import { useRefreshCycle, type LoadOutcome } from "./use-refresh-cycle";

export type Query = Record<string, string>;
export type ProjectOption = {
  id: string;
  name: string;
  integrationBranch: string;
  repository: RepositoryIdentity;
};

export type WorkspaceValue = {
  q: Query;
  nav: (patch: Record<string, string | null | undefined>, replace?: boolean) => void;
  projects: ProjectOption[];
  projectId: string;
  repositoryWebUrl?: string;
  sharing?: boolean;
  spacePath?: string;
  sharedRelations?: SharedTrailRelations;
  data: Snapshot | null;
  loading: boolean;
  refreshing: boolean;
  error: string;
  errorCode: string;
  notice: (text: string) => void;
  refresh: (automatic?: boolean) => Promise<void>;
  selectRepository: (
    key: string,
    repository?: RepositoryIdentity,
    integrationBranch?: string,
  ) => void;
  readUrl: (path: string) => string;
  trailFileUrl: (trailRelDir: string, relFilePath: string) => string;
  openDocument: (docId: string, anchor?: string) => void;
  openTrail: (trailKey: string, docRelPath?: string) => void;
  openPrototype: (prototypeId: string) => void;
  revealVersion: number;
  refreshVersion: number;
  cache: ReadingCache;
};

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

export const WorkspaceContext = createContext<WorkspaceValue | null>(null);
export const useWorkspace = () => useContext(WorkspaceContext)!;

function readQuery(): Query {
  if (typeof window === "undefined") return {};
  const result: Query = {};
  for (const [k, v] of new URLSearchParams(window.location.search)) {
    if (v) result[k] = v;
  }
  return result;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const personal = usePersonal();
  const [q, setQ] = useState<Query>(() => readQuery());
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [revealVersion, setRevealVersion] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);

  const cache = useMemo(
    () => new ReadingCache(),
    [personal.connection?.id, personal.epoch],
  );

  const activeToastId = useRef<string | null>(null);
  const notice = useCallback((text: string) => {
    if (activeToastId.current) {
      toast.close(activeToastId.current);
      activeToastId.current = null;
    }
    if (text) {
      activeToastId.current = toast.add({ title: text });
    }
  }, []);

  useEffect(() => {
    const onPop = () => setQ(readQuery());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const nav = useCallback(
    (patch: Record<string, string | null | undefined>, replace = false) => {
      setQ((prev) => {
        const next: Query = { ...prev };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === undefined || v === "") delete next[k];
          else next[k] = v;
        }
        const search = new URLSearchParams(next).toString();
        const url = search ? `?${search}` : window.location.pathname;
        if (replace) window.history.replaceState(null, "", url);
        else window.history.pushState(null, "", url);
        return next;
      });
    },
    [],
  );

  const projects: ProjectOption[] = useMemo(
    () =>
      personal.items
        .filter((i) => i.state === "ready" || i.state === "attention")
        .map((i) => ({
          id: i.key,
          name: i.repository.fullName,
          integrationBranch: i.integrationBranch,
          repository: i.repository,
        })),
    [personal.items],
  );

  const projectId = q.repo ?? "";
  const selectedProject = projects.find((p) => p.id === projectId);
  const integrationBranch =
    q.integrationBranch ?? selectedProject?.integrationBranch;

  const connectionId = personal.connection?.id;
  const readUrl = useCallback(
    (path: string) => {
      if (!projectId || !connectionId) return "";
      const [base, existingQuery] = path.split("?");
      const params = new URLSearchParams(existingQuery ?? "");
      params.set("connectionId", connectionId);
      if (integrationBranch) params.set("integrationBranch", integrationBranch);
      if (q.repositoryId && q.fullName) {
        params.set("repositoryId", q.repositoryId);
        params.set("fullName", q.fullName);
      }
      return `/api/repositories/${encodeURIComponent(projectId)}/${base}?${params}`;
    },
    [projectId, connectionId, integrationBranch, q.repositoryId, q.fullName],
  );

  const trailFileUrl = useCallback(
    (trailRelDir: string, relFilePath: string) => {
      if (!projectId || !connectionId || !data?.id) return "";
      const ctxPayload: Record<string, string> = { c: connectionId };
      if (integrationBranch) ctxPayload.b = integrationBranch;
      if (q.repositoryId && q.fullName) {
        ctxPayload.r = q.repositoryId;
        ctxPayload.f = q.fullName;
      }
      const ctxToken = encodeBase64UrlUtf8(JSON.stringify(ctxPayload));
      const scope = encodeTrailScope(trailRelDir);
      const { filePath, suffix } = splitRelativeTarget(relFilePath);
      const encodedFile = filePath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      return `/api/repositories/${encodeURIComponent(projectId)}/trail-files/${ctxToken}/${encodeURIComponent(data.id)}/${encodeURIComponent(scope)}/${encodedFile}${suffix}`;
    },
    [projectId, connectionId, data?.id, integrationBranch, q.repositoryId, q.fullName],
  );

  const selectRepository = useCallback(
    (
      key: string,
      repository?: RepositoryIdentity,
      branch?: string,
    ) => {
      const target = projects.find((p) => p.id === key);
      const repoInfo = repository ?? target?.repository;
      const targetBranch = branch ?? target?.integrationBranch;
      const preferredModule =
        personal.session?.workspace?.preferences.module ?? "specs";
      nav({
        repo: key,
        m: q.m === "trails" ? "trails" : preferredModule,
        repositoryId: repoInfo?.repositoryId ?? null,
        fullName: repoInfo?.fullName ?? null,
        integrationBranch: targetBranch ?? null,
        s: null,
        trail: null,
        tdoc: null,
        p: null,
        vp: null,
        doc: null,
        da: null,
        anchor: null,
        raw: null,
        tab: null,
        view: null,
        mine: null,
        kind: null,
        topic: null,
        types: null,
        urgency: null,
        status: null,
        sort: null,
      });
      if (repoInfo) {
        void personal
          .updatePreferences({
            repository: {
              providerId: repoInfo.providerId,
              instanceId: repoInfo.instanceId,
              repositoryId: repoInfo.repositoryId,
              fullName: repoInfo.fullName,
              ...(targetBranch ? { integrationBranch: targetBranch } : {}),
            },
          })
          .catch(() => {});
      }
    },
    [projects, personal, nav, q.m],
  );

  // Restore last repository when landing with no explicit repo query
  const restoredRepo = useRef("");
  useEffect(() => {
    if (!personal.connection || !personal.session?.workspace) return;
    if (q.repo || q.m === "home" || q.m === "connections") return;
    const key = `${personal.connection.id}:${personal.epoch}`;
    if (restoredRepo.current === key) return;
    const saved = personal.session.workspace.preferences.repository;
    if (!saved) return;
    const hit = projects.find(
      (p) => p.repository.repositoryId === saved.repositoryId,
    );
    if (!hit) return;
    restoredRepo.current = key;
    const mod = personal.session.workspace.preferences.module ?? "specs";
    nav(
      {
        repo: hit.id,
        m: mod,
        repositoryId: hit.repository.repositoryId,
        fullName: hit.repository.fullName,
        integrationBranch: saved.integrationBranch ?? hit.integrationBranch,
      },
      true,
    );
  }, [personal.connection, personal.session, personal.epoch, projects, q.repo, q.m, nav]);

  // Persist module preference when switching between specs and trails
  useEffect(() => {
    if (!personal.connection || !projectId) return;
    if (q.m !== "specs" && q.m !== "trails") return;
    if (personal.session?.workspace?.preferences.module === q.m) return;
    void personal.updatePreferences({ module: q.m }).catch(() => {});
  }, [q.m, projectId, personal]);

  const seq = useRef(0);
  const activeController = useRef<AbortController | null>(null);
  const dataRef = useRef<Snapshot | null>(null);

  const updateData = useCallback((next: Snapshot | null) => {
    dataRef.current = next;
    setData(next);
  }, []);

  const resetWorkbench = useCallback(() => {
    dataRef.current = null;
    setData(null);
    setError("");
    setErrorCode("");
    setLoading(false);
    setRefreshing(false);
  }, []);

  const cleanupWorkbench = useCallback(() => {
    seq.current += 1;
    activeController.current?.abort();
    activeController.current = null;
  }, []);

  const loadWorkbench = useCallback(
    async (triggerRefresh: boolean, automatic: boolean): Promise<LoadOutcome> => {
      if (!projectId || !connectionId) {
        cleanupWorkbench();
        resetWorkbench();
        return "aborted";
      }
      activeController.current?.abort();
      const controller = new AbortController();
      activeController.current = controller;
      const currentSeq = ++seq.current;
      const url = readUrl("workbench");
      if (!url) return "aborted";

      if (triggerRefresh) setRefreshing(true);
      else setLoading(true);

      try {
        if (triggerRefresh) {
          const prevSnap = dataRef.current;
          const canRequestDelta =
            prevSnap !== null && !prevSnap.documentStorage.message;
          const refreshParams = new URLSearchParams();
          if (automatic) refreshParams.set("automatic", "1");
          if (canRequestDelta) {
            refreshParams.set("sinceSnapshot", prevSnap.id);
            const watched = cache.watchedIds(readUrl).slice(0, 16);
            if (watched.length) {
              refreshParams.set("activeDocIds", watched.join(","));
            }
          }
          const qs = refreshParams.toString();
          const refreshRes = await api<RefreshApiResponse>(
            readUrl(`refresh${qs ? `?${qs}` : ""}`),
            { method: "POST", signal: controller.signal },
          );
          if (currentSeq !== seq.current) return "aborted";

          if (
            canRequestDelta &&
            refreshRes.delta &&
            refreshRes.delta.type !== "full" &&
            dataRef.current?.id === prevSnap.id
          ) {
            if (refreshRes.delta.type === "unchanged") {
              const checked = applySnapshotDelta(prevSnap, refreshRes.delta);
              if (checked) {
                updateData(checked);
                setError("");
                setErrorCode("");
                if (!automatic && currentSeq === seq.current) {
                  setRefreshVersion((v) => v + 1);
                }
                return "refreshed";
              }
            } else if (refreshRes.delta.type === "delta") {
              const merged = applySnapshotDelta(prevSnap, refreshRes.delta);
              if (merged) {
                if (refreshRes.delta.inlineDocuments) {
                  const upMap = new Map(
                    refreshRes.delta.upsertedDocuments.map((d) => [d.id, d]),
                  );
                  for (const [docId, body] of Object.entries(
                    refreshRes.delta.inlineDocuments,
                  )) {
                    const docRef = upMap.get(docId);
                    if (docRef) cache.seedDocument(docRef, readUrl, body);
                  }
                }
                await cache.prepare(merged, readUrl, controller.signal);
                if (currentSeq !== seq.current) return "aborted";
                updateData(merged);
                setError("");
                setErrorCode("");
                if (!automatic && currentSeq === seq.current) {
                  setRefreshVersion((v) => v + 1);
                }
                return "refreshed";
              }
            }
          }
        }
        const wb = await api<Workbench>(url, { signal: controller.signal });
        if (currentSeq !== seq.current) return "aborted";

        let outcome: LoadOutcome = triggerRefresh ? "refreshed" : "cached";
        if (!wb.snapshot && !triggerRefresh) {
          // Cold start: trigger initial fetch automatically
          outcome = "refreshed";
          setRefreshing(true);
          await api(readUrl("refresh"), {
            method: "POST",
            signal: controller.signal,
          });
          if (currentSeq !== seq.current) return "aborted";
          const fresh = await api<Workbench>(url, { signal: controller.signal });
          if (currentSeq !== seq.current) return "aborted";
          if (fresh.snapshot) {
            await cache.prepare(fresh.snapshot, readUrl, controller.signal);
            if (currentSeq !== seq.current) return "aborted";
            updateData(fresh.snapshot);
          }
          setError(fresh.refresh.error ?? "");
          setErrorCode(fresh.refresh.errorCode ?? "");
        } else {
          if (wb.snapshot) {
            await cache.prepare(wb.snapshot, readUrl, controller.signal);
            if (currentSeq !== seq.current) return "aborted";
            updateData(wb.snapshot);
          }
          setError(wb.refresh.error ?? "");
          setErrorCode(wb.refresh.errorCode ?? "");
        }
        if (triggerRefresh && !automatic && currentSeq === seq.current) {
          setRefreshVersion((v) => v + 1);
        }
        return outcome;
      } catch (e) {
        if (currentSeq !== seq.current || (e as Error).name === "AbortError") {
          return "aborted";
        }
        if (e instanceof ApiError) {
          setError(e.message);
          setErrorCode(e.code);
          if (
            [
              "TOKEN_INVALID",
              "SESSION_REQUIRED",
              "READ_DENIED",
              "IDENTITY_CHANGED",
              "REPOSITORY_MISMATCH",
            ].includes(e.code)
          ) {
            cache.clear();
            updateData(null);
          }
        } else {
          setError("网络暂时不可用，请重试。");
          setErrorCode(NETWORK_ERROR);
        }
        return "failed";
      } finally {
        if (currentSeq === seq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      projectId,
      connectionId,
      readUrl,
      cache,
      cleanupWorkbench,
      resetWorkbench,
      updateData,
    ],
  );

  // Load cached snapshot immediately, then trigger silent SWR when visible + poll every 60s
  useRefreshCycle({
    enabled: Boolean(projectId && connectionId),
    cycleKey: JSON.stringify([
      projectId,
      connectionId,
      personal.epoch,
      integrationBranch ?? "",
    ]),
    load: loadWorkbench,
    onReset: resetWorkbench,
    onCleanup: cleanupWorkbench,
  });

  // Clear reading state on explicit auth denial event
  useEffect(() => {
    const onDenied = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        code?: string;
        message?: string;
      };
      cache.clear();
      updateData(null);
      setError(detail?.message ?? "无权读取该仓库。");
      setErrorCode(detail?.code ?? "READ_DENIED");
    };
    window.addEventListener("openfolio-read-denied", onDenied);
    return () => window.removeEventListener("openfolio-read-denied", onDenied);
  }, [cache]);

  const refresh = useCallback(
    async (automatic = false) => {
      await loadWorkbench(true, automatic);
    },
    [loadWorkbench],
  );

  const openDocument = useCallback(
    (docId: string, anchor?: string) => {
      const targetSpec = data?.specs.find((s) => s.documentId === docId);
      if (targetSpec && q.m === "specs" && !q.doc) {
        setRevealVersion((v) => v + 1);
        nav({ s: targetSpec.id, anchor: anchor || null, raw: null });
        return;
      }
      nav({ doc: docId, da: anchor || null, raw: null });
    },
    [data, q.m, q.doc, nav],
  );

  const openTrail = useCallback(
    (trailKey: string, docRelPath?: string) => {
      nav({
        m: "trails",
        trail: trailKey,
        tdoc: docRelPath || null,
        p: null,
        vp: null,
        s: null,
        doc: null,
        da: null,
        anchor: null,
        raw: null,
      });
    },
    [nav],
  );

  const openPrototype = useCallback(
    (prototypeId: string) => {
      nav({
        m: "prototypes",
        p: prototypeId,
        vp: null,
        trail: null,
        tdoc: null,
        s: null,
        doc: null,
        da: null,
        anchor: null,
        raw: null,
      });
    },
    [nav],
  );

  return (
    <WorkspaceContext.Provider
      value={{
        q,
        nav,
        projects,
        projectId,
        repositoryWebUrl: selectedProject?.repository.webUrl ?? data?.repositoryUrl,
        sharing: false,
        data,
        loading,
        refreshing,
        error,
        errorCode,
        notice,
        refresh,
        selectRepository,
        readUrl,
        trailFileUrl,
        openDocument,
        openTrail,
        openPrototype,
        revealVersion,
        refreshVersion,
        cache,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useDocument(docId: string | undefined) {
  const { data, readUrl, cache } = useWorkspace();
  const doc = data?.documents.find((d) => d.id === docId);
  const isTextDocument =
    doc?.kind === "markdown" || doc?.kind === "json";
  const [state, setState] = useState<{
    key: string;
    value: DocumentValue | null;
    error: string;
    loading: boolean;
  }>({ key: "", value: null, error: "", loading: false });

  useEffect(() => {
    if (!docId || !data || !doc || !isTextDocument) return;
    return cache.watch(docId, readUrl);
  }, [docId, data, doc, isTextDocument, cache, readUrl]);

  useEffect(() => {
    if (!docId || !data || !doc || !isTextDocument) {
      setState({ key: "", value: null, error: "", loading: false });
      return;
    }
    const reqKey = `${data.id}:${doc.id}:${doc.blob}`;
    if (!doc.readable) {
      setState({
        key: reqKey,
        value: null,
        error: doc.diagnostics[0]?.message ?? "该文档不可读取。",
        loading: false,
      });
      return;
    }
    const cached = cache.document(doc, readUrl);
    if (cached) {
      setState({ key: reqKey, value: cached, error: "", loading: false });
      return;
    }
    const c = new AbortController();
    setState((prev) => ({
      key: reqKey,
      value: prev.key === reqKey ? prev.value : null,
      error: "",
      loading: true,
    }));
    void cache
      .readDocument(doc, data.id, readUrl, c.signal)
      .then((value) => {
        if (!c.signal.aborted) {
          setState({ key: reqKey, value, error: "", loading: false });
        }
      })
      .catch((e) => {
        if (!c.signal.aborted && (e as Error).name !== "AbortError") {
          setState({
            key: reqKey,
            value: null,
            error: (e as Error).message,
            loading: false,
          });
        }
      });
    return () => c.abort();
  }, [docId, data, doc, isTextDocument, cache, readUrl]);

  return {
    value: state.value,
    error: state.error,
    loading: state.loading,
  };
}

export function useSavedScroll(key: string, anchor?: string) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (anchor) {
      const target = el.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`);
      if (target) {
        target.scrollIntoView({ block: "start" });
        return;
      }
    }
    const storageKey = `openfolio.scroll.${key}`;
    try {
      const saved = Number(sessionStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved > 0) el.scrollTop = saved;
      else el.scrollTop = 0;
    } catch {
      el.scrollTop = 0;
    }
    const onScroll = () => {
      try {
        sessionStorage.setItem(storageKey, String(el.scrollTop));
      } catch {}
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [key, anchor]);
  return ref;
}
