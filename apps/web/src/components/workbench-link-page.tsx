"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import { Skeleton } from "@open-folio/ui/components/ui/skeleton";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import type { EntityKind } from "@/lib/model";
import { AccountLogin } from "./account-login";
import { ApiError, api } from "./api";
import { PersonalProvider, usePersonal } from "./personal-context";

export type WorkbenchLinkSource =
  | { kind: "short"; shortId: string }
  | {
      kind: "query";
      target: {
        repository: string;
        kind: EntityKind;
        trail: string;
        integrationBranch: string;
        tdoc?: string;
      };
    };

export type WorkbenchLinkInitialState =
  | { status: "unauthenticated" }
  | { status: "invalid"; message: string }
  | {
      status: "switch_connection";
      sessionEpoch?: string;
      connection: {
        id: string;
        label: string;
        login: string;
        providerId: string;
      };
      repositoryFullName: string;
    }
  | {
      status: "unavailable";
      sessionEpoch?: string;
      repositoryFullName?: string;
    };

type ResolveApiResponse =
  | { status: "resolved"; url: string }
  | WorkbenchLinkInitialState;

function CenteredCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <main
      id="main"
      className="grid min-h-dvh place-items-center bg-window px-4 py-8 text-[13.5px] leading-normal text-foreground [background-image:radial-gradient(1200px_600px_at_50%_-10%,var(--surface-subtle),transparent_70%)]"
    >
      <section className="w-[min(440px,100%)] rounded-3xl bg-background px-7.5 pt-7.5 pb-6 shadow-surface max-[360px]:p-6">
        <BrandMark size={34} label="OpenFolio" />
        <h1 className="mt-4.5 mb-1.5 text-[20px] leading-[1.4] font-semibold tracking-[-0.015em] text-foreground">
          {title}
        </h1>
        <p className="mb-5 leading-[1.6] text-foreground-secondary">
          {description}
        </p>
        {children}
      </section>
    </main>
  );
}

function WorkbenchLinkBody({
  source,
  initialState,
}: {
  source?: WorkbenchLinkSource;
  initialState: WorkbenchLinkInitialState;
}) {
  const personal = usePersonal();
  const [state, setState] = useState<WorkbenchLinkInitialState>(initialState);
  const [resolving, setResolving] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [waitingDiscovery, setWaitingDiscovery] = useState(false);
  const [error, setError] = useState("");

  // Baseline epoch from SSR (null when unauthenticated) prevents redundant POST on unchanged SSR state
  // while still auto-resolving when single-connection auto-restore or cross-tab switches change workspace/revision.
  const initialEpoch =
    initialState.status === "switch_connection" ||
    initialState.status === "unavailable"
      ? (initialState.sessionEpoch ?? null)
      : null;
  const lastResolvedEpoch = useRef<string | null>(initialEpoch);
  const resolveSeq = useRef(0);
  const resolveAbort = useRef<AbortController | null>(null);
  const discoveryStarted = useRef(false);
  const discoveryBaselineUpdatedAt = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      resolveAbort.current?.abort();
    };
  }, []);

  const resolveNow = useCallback(async () => {
    if (!source) return;
    resolveAbort.current?.abort();
    const controller = new AbortController();
    resolveAbort.current = controller;
    const seq = ++resolveSeq.current;
    setResolving(true);
    setError("");
    let navigated = false;
    try {
      const payload =
        source.kind === "short"
          ? { shortId: source.shortId }
          : source.target;
      const result = await api<ResolveApiResponse>(
        "/api/workbench-links/resolve",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
      );
      if (seq !== resolveSeq.current || controller.signal.aborted) return;
      if (result.status === "resolved") {
        navigated = true;
        setRedirecting(true);
        window.location.replace(result.url);
        return;
      }
      setState(result);
    } catch (err) {
      if (seq !== resolveSeq.current || controller.signal.aborted) return;
      if (err instanceof ApiError && err.code === "SHARE_LINK_NOT_FOUND") {
        setState({
          status: "invalid",
          message: "工作台短链不存在或已失效，请向分享者确认链接。",
        });
        return;
      }
      setError(
        err instanceof Error ? err.message : "解析工作台链接失败，请重试。",
      );
    } finally {
      if (seq === resolveSeq.current && !navigated) {
        setResolving(false);
      }
    }
  }, [source]);

  // Automatically resolve once authenticated and any single-connection auto-restore finishes.
  useEffect(() => {
    if (!source || state.status === "invalid") return;
    if (!personal.session?.authenticated) return;

    const pendingAutoRestore =
      personal.restoringConnection ||
      (!personal.session.connected &&
        personal.session.connections.length === 1 &&
        !personal.connectionError);
    if (pendingAutoRestore) return;

    const resolveKey = `${personal.session.deviceSessionId ?? ""}:${personal.session.workspace?.id ?? ""}:${personal.session.browserRevision ?? ""}`;
    if (lastResolvedEpoch.current === resolveKey) return;
    lastResolvedEpoch.current = resolveKey;
    void resolveNow();
  }, [
    source,
    state.status,
    personal.session,
    personal.restoringConnection,
    personal.connectionError,
    resolveNow,
  ]);

  // After triggering background repository rediscovery, wait until it settles and re-resolve once.
  useEffect(() => {
    if (!waitingDiscovery) return;
    if (personal.directoryError) {
      discoveryStarted.current = false;
      setWaitingDiscovery(false);
      setError(personal.directoryError);
      return;
    }
    const disc = personal.discovery;
    if (!disc) return;
    if (disc.state === "running") {
      discoveryStarted.current = true;
      return;
    }
    const updatedChanged =
      disc.updatedAt !== undefined &&
      disc.updatedAt !== discoveryBaselineUpdatedAt.current;
    if (discoveryStarted.current || updatedChanged) {
      discoveryStarted.current = false;
      setWaitingDiscovery(false);
      void resolveNow();
    }
  }, [
    waitingDiscovery,
    personal.discovery,
    personal.directoryError,
    resolveNow,
  ]);

  if (state.status === "invalid") {
    return (
      <CenteredCard title="工作台链接无效" description={state.message}>
        <div className="flex flex-wrap gap-2">
          <Button render={<a href="/" />} nativeButton={false}>
            前往工作台首页
          </Button>
        </div>
      </CenteredCard>
    );
  }

  if (!personal.session) {
    if (personal.sessionError) {
      return (
        <CenteredCard
          title="暂时无法连接 OpenFolio 服务"
          description={personal.sessionError}
        >
          <Button onClick={() => void personal.reloadSession()}>重试</Button>
        </CenteredCard>
      );
    }
    return (
      <main
        aria-label="正在加载工作台链接"
        className="grid min-h-dvh place-items-center bg-window px-4 py-8 text-foreground [background-image:radial-gradient(1200px_600px_at_50%_-10%,var(--surface-subtle),transparent_70%)]"
      >
        <Skeleton className="h-[180px] w-[320px] rounded-2xl" />
      </main>
    );
  }

  if (!personal.session.authenticated) {
    return <AccountLogin />;
  }

  const pendingAutoRestore =
    personal.restoringConnection ||
    (!personal.session.connected &&
      personal.session.connections.length === 1 &&
      !personal.connectionError);

  if (redirecting || pendingAutoRestore || resolving) {
    return (
      <CenteredCard
        title="正在打开工作台…"
        description="正在匹配你的工作台仓库并恢复目标 Trail 视图。"
      >
        <div className="flex items-center gap-2 text-foreground-secondary">
          <Spinner />
          <span>请稍候</span>
        </div>
      </CenteredCard>
    );
  }

  if (state.status === "unauthenticated") {
    if (!error) {
      return (
        <CenteredCard
          title="正在打开工作台…"
          description="正在匹配你的工作台仓库并恢复目标 Trail 视图。"
        >
          <div className="flex items-center gap-2 text-foreground-secondary">
            <Spinner />
            <span>请稍候</span>
          </div>
        </CenteredCard>
      );
    }
    return (
      <CenteredCard
        title="无法打开工作台链接"
        description="已登录工作台，但解析目标链接时发生错误。"
      >
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void resolveNow()}>重试</Button>
          <Button variant="outline" render={<a href="/" />} nativeButton={false}>
            前往工作台首页
          </Button>
        </div>
      </CenteredCard>
    );
  }

  if (state.status === "switch_connection") {
    const handleSwitch = async () => {
      setSwitching(true);
      setError("");
      try {
        const switched = await api<{
          session?: {
            deviceSessionId?: string;
            workspace?: { id?: string };
            browserRevision?: number;
          };
        }>("/api/session/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId: state.connection.id }),
        });
        if (switched?.session) {
          lastResolvedEpoch.current = `${switched.session.deviceSessionId ?? ""}:${switched.session.workspace?.id ?? ""}:${switched.session.browserRevision ?? ""}`;
        }
        await personal.reloadSession(undefined, true);
        await resolveNow();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "切换连接失败，请稍后重试。",
        );
      } finally {
        setSwitching(false);
      }
    };

    return (
      <CenteredCard
        title="需要切换工作台连接"
        description={`目标仓库「${state.repositoryFullName}」位于你的另一个连接「${state.connection.label}」下。切换连接后即可直接打开目标 Trail。`}
      >
        {(error || personal.sessionError) && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{error || personal.sessionError}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={switching} onClick={() => void handleSwitch()}>
            {switching && <Spinner data-icon="inline-start" />}
            {switching ? "正在切换…" : "切换连接并打开"}
          </Button>
          <Button
            variant="outline"
            render={<a href="/" />}
            nativeButton={false}
          >
            前往工作台首页
          </Button>
        </div>
      </CenteredCard>
    );
  }

  // state.status === "unavailable"
  const hasConnection = Boolean(personal.connection);
  const discoveryRunning =
    waitingDiscovery || personal.discovery?.state === "running";

  const handleRediscover = async () => {
    setError("");
    discoveryStarted.current = false;
    discoveryBaselineUpdatedAt.current = personal.discovery?.updatedAt ?? null;
    setWaitingDiscovery(true);
    try {
      await personal.rediscover(personal.discovery?.state !== "complete");
    } catch (err) {
      setWaitingDiscovery(false);
      setError(
        err instanceof Error ? err.message : "刷新仓库目录失败，请稍后重试。",
      );
    }
  };

  return (
    <CenteredCard
      title="当前工作台未找到该仓库"
      description={
        state.repositoryFullName
          ? `未在当前登录账号已发现的仓库中找到「${state.repositoryFullName}」，可能是仓库尚未同步、已取消跟踪或当前连接无访问权限。`
          : "未在当前登录账号已发现的仓库中找到目标项目，请检查连接或权限设置。"
      }
    >
      {(error || personal.sessionError) && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error || personal.sessionError}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {hasConnection ? (
          <Button
            disabled={discoveryRunning}
            onClick={() => void handleRediscover()}
          >
            {discoveryRunning && <Spinner data-icon="inline-start" />}
            {discoveryRunning ? "正在同步仓库目录…" : "刷新仓库目录并重试"}
          </Button>
        ) : (
          <Button render={<a href="/?m=connections" />} nativeButton={false}>
            前往管理连接
          </Button>
        )}
        {hasConnection && (
          <Button
            variant="outline"
            render={<a href="/?m=connections" />}
            nativeButton={false}
          >
            管理连接
          </Button>
        )}
        <Button variant="outline" render={<a href="/" />} nativeButton={false}>
          工作台首页
        </Button>
      </div>
    </CenteredCard>
  );
}

export default function WorkbenchLinkPage({
  source,
  initialState,
}: {
  source?: WorkbenchLinkSource;
  initialState: WorkbenchLinkInitialState;
}) {
  // Short-circuit invalid links without mounting PersonalProvider (avoids unnecessary /api/session, BroadcastChannel, and auto-switch).
  if (initialState.status === "invalid") {
    return (
      <CenteredCard title="工作台链接无效" description={initialState.message}>
        <div className="flex flex-wrap gap-2">
          <Button render={<a href="/" />} nativeButton={false}>
            前往工作台首页
          </Button>
        </div>
      </CenteredCard>
    );
  }

  return (
    <TooltipProvider>
      <Toaster>
        <PersonalProvider>
          <WorkbenchLinkBody source={source} initialState={initialState} />
        </PersonalProvider>
      </Toaster>
    </TooltipProvider>
  );
}
