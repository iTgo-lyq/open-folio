"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
} from "react";
import type {
  SessionSummary,
  ConnectionSummary,
  WorkspacePreferences,
  WorkspacePreferencesPatch,
} from "@/server/personal-sessions";
import type { ConnectionDescriptor } from "@/server/providers/types";
import type { DiscoveredRepository } from "@/server/discovery";
import type { DiscoverySummary } from "@/lib/personal";
import { api, ApiError, setPersonalRevision } from "./api";

export type PersonalSession = SessionSummary & {
  providers: ConnectionDescriptor[];
};

type PersonalValue = {
  session: PersonalSession | null;
  sessionError: string;
  restoringConnection: boolean;
  connectionError: string;
  connection: ConnectionSummary | undefined;
  updatePreferences: (
    patch: WorkspacePreferencesPatch,
  ) => Promise<WorkspacePreferences | undefined>;
  reloadSession: (select?: string, listOnly?: boolean) => Promise<void>;
  items: DiscoveredRepository[];
  discovery: DiscoverySummary | null;
  directoryError: string;
  listing: boolean;
  unavailable: number;
  more: boolean;
  loadMore: () => void;
  rediscover: (retry?: boolean) => Promise<void>;
  reloadDirectory: () => void;
  epoch: number;
};

const Personal = createContext<PersonalValue | null>(null);
export const usePersonal = () => useContext(Personal)!;
export const useOptionalPersonal = () => useContext(Personal);

export function PersonalProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<PersonalSession | null>(null);
  const [sessionError, setSessionError] = useState("");
  const [restoringConnection, setRestoringConnection] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [epoch, setEpoch] = useState(0);
  const [items, setItems] = useState<DiscoveredRepository[]>([]);
  const [discovery, setDiscovery] = useState<DiscoverySummary | null>(null);
  const [directoryError, setDirectoryError] = useState("");
  const [listing, setListing] = useState(false);
  const [unavailable, setUnavailable] = useState(0);
  const [more, setMore] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [cursor, setCursor] = useState(0);

  const snapshot = useRef<PersonalSession | null>(null);
  const sequence = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const ws = session?.workspace;
  const connection: ConnectionSummary | undefined = useMemo(
    () =>
      ws
        ? {
            id: ws.id,
            identity: ws.identity,
            label: ws.label,
            revision: 1,
          }
        : undefined,
    [
      ws?.id,
      ws?.label,
      ws?.identity.providerId,
      ws?.identity.instanceId,
      ws?.identity.subjectId,
      ws?.identity.login,
      ws?.identity.displayName,
    ],
  );

  const recover = useCallback(async (explicit = false) => {
    const seq = ++sequence.current;
    if (explicit) {
      snapshot.current = null;
      setPersonalRevision();
      setEpoch((v) => v + 1);
      setItems([]);
      setCursor(0);
      setMore(null);
      setDiscovery(null);
      setDirectoryError("");
      setSession(null);
    }
    try {
      const next = await api<PersonalSession>("/api/session");
      if (seq !== sequence.current) return;
      if (
        snapshot.current?.deviceSessionId !== next.deviceSessionId ||
        snapshot.current?.selectionRevision !== next.selectionRevision ||
        snapshot.current?.workspace?.id !== next.workspace?.id
      ) {
        setEpoch((v) => v + 1);
        setItems([]);
        setCursor(0);
        setMore(null);
        setDiscovery(null);
        setDirectoryError("");
      }
      snapshot.current = next;
      setPersonalRevision(next.browserRevision);
      setSession(next);
      setSessionError("");
      if (next.connected) setConnectionError("");
    } catch (e) {
      if (seq !== sequence.current) return;
      if (e instanceof ApiError && e.code === "SESSION_REQUIRED") {
        snapshot.current = null;
        setPersonalRevision();
        setSession(null);
        setItems([]);
        setEpoch((v) => v + 1);
      }
      setSessionError((e as Error).message);
    }
  }, []);

  const reloadSession = useCallback(
    async (_select?: string, listOnly = false) => {
      channel.current?.postMessage({ type: listOnly ? "list" : "selection" });
      await recover(!listOnly);
    },
    [recover],
  );

  const restoredDevice = useRef("");
  useEffect(() => {
    setRestoringConnection(false);
    setConnectionError("");
    const device = session?.deviceSessionId;
    if (!device || restoredDevice.current === device) return;
    restoredDevice.current = device;
    if (session.connected || session.connections.length !== 1) return;
    const c = new AbortController();
    setRestoringConnection(true);
    void api("/api/session/switch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-OpenFolio-Revision": String(session.browserRevision),
      },
      body: JSON.stringify({ connectionId: session.connections[0].id }),
      signal: c.signal,
    })
      .then(async () => {
        if (!c.signal.aborted) await reloadSession(undefined, true);
      })
      .catch(async (error) => {
        if (c.signal.aborted) return;
        setConnectionError(`已有 Token 未能自动恢复：${error.message}`);
        if (
          error instanceof ApiError &&
          [
            "SESSION_CHANGED",
            "SESSION_REQUIRED",
            "CONNECTION_NOT_FOUND",
            "CONNECTION_CHANGED",
          ].includes(error.code)
        ) {
          await recover();
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setRestoringConnection(false);
      });
    return () => {
      c.abort();
      if (restoredDevice.current === device) restoredDevice.current = "";
    };
  }, [session?.deviceSessionId, recover, reloadSession]);

  useEffect(() => {
    if (typeof BroadcastChannel !== "undefined") {
      const c = new BroadcastChannel("openfolio-v2-account");
      channel.current = c;
      c.onmessage = (event) => {
        if (event.data?.type === "selection") void recover(true);
        else if (event.data?.type === "list") void recover();
      };
    }
    void recover();
    const check = () => {
      if (document.visibilityState === "visible") void recover();
    };
    const timer = setInterval(check, 30_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      sequence.current++;
      channel.current?.close();
      channel.current = null;
      setPersonalRevision();
      clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [recover]);

  const updatePreferences = useCallback(
    async (
      patch: WorkspacePreferencesPatch,
    ): Promise<WorkspacePreferences | undefined> => {
      const currentSession = snapshot.current;
      const current = currentSession?.workspace;
      const seq = sequence.current;
      if (!current || !currentSession) return undefined;
      const prevSelectionRevision = currentSession.selectionRevision;
      const prevDeviceSessionId = currentSession.deviceSessionId;
      let saved: WorkspacePreferences;
      try {
        const res = await api<{ preferences: WorkspacePreferences }>(
          "/api/session/preferences",
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "X-OpenFolio-Workspace": current.id,
            },
            body: JSON.stringify(patch),
          },
        );
        saved = res.preferences;
      } catch (e) {
        if (
          e instanceof ApiError &&
          (e.code === "SESSION_CHANGED" || e.code === "WORKSPACE_CHANGED")
        ) {
          await recover();
          const latest = snapshot.current;
          if (
            latest?.workspace?.id !== current.id ||
            latest?.selectionRevision !== prevSelectionRevision ||
            latest?.deviceSessionId !== prevDeviceSessionId
          ) {
            throw new ApiError("WORKSPACE_CHANGED", e.message, e.retryAfter);
          }
        }
        throw e;
      }
      if (
        sequence.current === seq &&
        snapshot.current?.workspace?.id === current.id
      ) {
        const next = {
          ...snapshot.current,
          workspace: {
            ...snapshot.current.workspace,
            preferences: saved,
          },
        };
        snapshot.current = next;
        setSession(next);
      } else if (snapshot.current?.workspace?.id === current.id) {
        await recover();
      }
      return saved;
    },
    [recover],
  );

  const reloadDirectory = useCallback(() => {
    setCursor(0);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    setItems([]);
    setDiscovery(null);
    setDirectoryError("");
    setMore(null);
    setCursor(0);
  }, [connection?.id, connection?.revision]);

  useEffect(() => {
    if (!connection) {
      setListing(false);
      return;
    }
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let last = "";

    const readPage = async () => {
      const page = await api<{
        items: DiscoveredRepository[];
        nextCursor: string | null;
        discovery: DiscoverySummary;
      }>(`/api/repositories?connectionId=${connection.id}&cursor=${cursor}`, {
        signal: c.signal,
      });
      if (c.signal.aborted) return;
      setItems((old) =>
        cursor
          ? [
              ...old.filter((i) => !page.items.some((n) => n.key === i.key)),
              ...page.items,
            ]
          : page.items,
      );
      setMore(page.nextCursor !== null ? Number(page.nextCursor) : null);
      setUnavailable(page.discovery.failed);
      setDiscovery(page.discovery);
    };

    const load = async () => {
      setListing(true);
      const first = !last;
      const statusRequest = (async () => {
        const status = await api<{ discovery: DiscoverySummary | null }>(
          `/api/connections/${connection.id}/discovery`,
          { signal: c.signal },
        );
        if (c.signal.aborted) return;
        setDiscovery(status.discovery);
        if (!first && last !== status.discovery?.updatedAt) await readPage();
        last = status.discovery?.updatedAt ?? "idle";
        if (status.discovery?.state === "running") {
          timer = setTimeout(() => void load(), 2500);
        }
      })();
      const results = await Promise.allSettled([
        statusRequest,
        ...(first ? [readPage()] : []),
      ]);
      if (c.signal.aborted) return;
      const failed = results.find((r) => r.status === "rejected");
      if (failed?.status === "rejected") {
        last = "";
        const error = failed.reason;
        if (
          error instanceof ApiError &&
          [
            "SESSION_REQUIRED",
            "TOKEN_INVALID",
            "IDENTITY_CHANGED",
            "CONNECTION_NOT_FOUND",
            "CONNECTION_CHANGED",
          ].includes(error.code)
        ) {
          setItems([]);
        }
        setDirectoryError(error.message);
      } else {
        setDirectoryError("");
      }
      setListing(false);
    };
    void load();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [connection?.id, connection?.revision, epoch, version, cursor]);

  const rediscover = useCallback(
    async (retry = false) => {
      if (!connection) return;
      await api(`/api/connections/${connection.id}/discovery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retry }),
      });
      reloadDirectory();
    },
    [connection, reloadDirectory],
  );

  return (
    <Personal.Provider
      value={{
        session,
        sessionError,
        restoringConnection,
        connectionError,
        connection,
        updatePreferences,
        reloadSession,
        items: items.filter(
          (item) =>
            !item.repository.archived &&
            !session?.workspace?.preferences.untrackedRepositories?.[item.key],
        ),
        discovery,
        directoryError,
        listing,
        unavailable,
        more: more !== null,
        loadMore: () => {
          if (more !== null) setCursor(more);
        },
        rediscover,
        reloadDirectory,
        epoch,
      }}
    >
      {children}
    </Personal.Provider>
  );
}
