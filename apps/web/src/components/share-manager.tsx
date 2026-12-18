"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Share2 } from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@open-folio/ui/components/ui/field";
import { Input } from "@open-folio/ui/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import {
  KIND_LABELS,
  type PrototypeViewportKey,
  type TrailRecord,
} from "@/lib/model";
import { shareLocation } from "@/lib/share-link";
import { api } from "./api";
import { useWorkspace } from "./context";
import { usePersonal } from "./personal-context";
import { useMediaQuery } from "./use-media";

function ShareLinkField({
  label,
  description,
  copyLabel,
  url,
  loading,
}: {
  label: string;
  description: string;
  copyLabel: string;
  url: string;
  loading: boolean;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <FieldDescription>{description}</FieldDescription>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          ref={inputRef}
          readOnly
          value={url}
          placeholder={loading ? "正在生成短链接…" : ""}
          onFocus={(event) => event.target.select()}
          className="font-mono text-xs"
        />
        <Button
          size="default"
          variant="outline"
          disabled={!url}
          aria-label={copyLabel}
          className="shrink-0"
          onClick={async () => {
            setMessage("");
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
              setMessage(`${label}已复制。`);
            } catch {
              inputRef.current?.focus();
              inputRef.current?.select();
              setMessage(`已选中${label}，请手动复制。`);
            }
          }}
        >
          {copied ? (
            <Check data-icon="inline-start" aria-hidden="true" />
          ) : (
            <Copy data-icon="inline-start" aria-hidden="true" />
          )}
          <span>{copied ? "已复制" : "复制"}</span>
        </Button>
      </div>
      {message && (
        <p role="status" aria-atomic="true" className="m-0 text-xs text-muted-foreground">
          {message}
        </p>
      )}
    </Field>
  );
}

type SharePopoverConfig = {
  triggerAriaLabel: string;
  popoverAriaLabel: string;
  title: string;
  description: string;
  webDescription: string;
  includeAgent: boolean;
  compact: boolean;
  payload: Record<string, unknown>;
  reqKey: string;
  disabled: boolean;
};

function SharePopoverShell({ config }: { config: SharePopoverConfig }) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("");
  const [requestState, setRequestState] = useState<{
    key: string;
    status: "loading" | "ready" | "error";
    web?: string;
    agent?: string;
    error?: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const isReadyForKey =
    requestState?.key === config.reqKey && requestState.status === "ready";
  const payloadJson = JSON.stringify(config.payload);

  useEffect(() => {
    if (!open || config.disabled) return;
    if (isReadyForKey) return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let cancelled = false;
    setRequestState({ key: config.reqKey, status: "loading" });

    void api<{ web: string; agent?: string }>("/api/share-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payloadJson,
      signal: controller.signal,
    })
      .then((value) => {
        if (!cancelled) {
          setRequestState({
            key: config.reqKey,
            status: "ready",
            web: value.web,
            agent: value.agent,
          });
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setRequestState({
            key: config.reqKey,
            status: "error",
            error:
              (cause as Error).name === "AbortError"
                ? "短链接生成超时，请重试。"
                : (cause as Error).message || "短链接生成失败，请重试。",
          });
        }
      })
      .finally(() => {
        clearTimeout(timeout);
      });

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
      setRequestState((prev) =>
        prev?.key === config.reqKey && prev.status === "loading" ? null : prev,
      );
    };
  }, [open, config.disabled, config.reqKey, payloadJson, attempt, isReadyForKey]);

  const activeState =
    requestState?.key === config.reqKey ? requestState : null;
  const loading = activeState?.status === "loading";
  const error =
    activeState?.status === "error" ? (activeState.error ?? "") : "";
  const webPath =
    activeState?.status === "ready" ? (activeState.web ?? "") : "";
  const agentPath =
    activeState?.status === "ready" ? (activeState.agent ?? "") : "";

  const triggerButton = (
    <PopoverTrigger
      render={
        <Button
          variant="ghost"
          size={config.compact ? "icon-sm" : "sm"}
          aria-label={config.triggerAriaLabel}
          disabled={config.disabled}
        />
      }
    >
      <Share2
        data-icon={config.compact ? undefined : "inline-start"}
        aria-hidden="true"
      />
      {!config.compact && <span>分享</span>}
    </PopoverTrigger>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && typeof window !== "undefined") {
          setOrigin(window.location.origin);
        }
      }}
    >
      {config.compact ? (
        <Tooltip>
          <TooltipTrigger render={triggerButton} />
          <TooltipContent>分享</TooltipContent>
        </Tooltip>
      ) : (
        triggerButton
      )}
      <PopoverContent
        aria-label={config.popoverAriaLabel}
        align="end"
        className="w-[min(400px,calc(100vw-24px))] max-w-[min(400px,calc(100vw-24px))] gap-3.5"
      >
        <PopoverHeader>
          <PopoverTitle>{config.title}</PopoverTitle>
          <PopoverDescription>{config.description}</PopoverDescription>
        </PopoverHeader>

        {error && (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-2">
              <span>{error}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAttempt((n) => n + 1)}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <FieldGroup>
          <ShareLinkField
            key={`web:${webPath}`}
            label="网页链接"
            description={config.webDescription}
            copyLabel="复制网页链接"
            url={webPath ? `${origin}${webPath}` : ""}
            loading={loading}
          />
          {config.includeAgent && (
            <ShareLinkField
              key={`agent:${agentPath}`}
              label="Agent 文本链接"
              description="发给 Agent 直接读取 Markdown 原文与状态上下文。"
              copyLabel="复制 Agent 链接"
              url={agentPath ? `${origin}${agentPath}` : ""}
              loading={loading}
            />
          )}
        </FieldGroup>

        {(loading || webPath) && (
          <div className="flex items-center justify-between pt-0.5">
            {loading ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Spinner />
                正在生成短链接…
              </span>
            ) : (
              <span />
            )}
            {webPath && (
              <Button
                size="sm"
                variant="outline"
                nativeButton={false}
                render={
                  <a href={webPath} target="_blank" rel="noopener noreferrer" />
                }
              >
                打开分享页
                <ExternalLink data-icon="inline-end" aria-hidden="true" />
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function ShareManager({ trail }: { trail: TrailRecord }) {
  const { projectId, repositoryWebUrl, data, q } = useWorkspace();
  const personal = usePersonal();
  const compact = useMediaQuery("(max-width: 760px)");

  const connectionId = personal.connection?.id ?? "";
  const trailRef = trail.archived ? trail.dirName : trail.id;
  const { tdoc, anchor, raw, repositoryId, fullName } = q;
  const kindLabel = KIND_LABELS[trail.kind];

  const config = useMemo<SharePopoverConfig>(() => {
    const location = shareLocation({ tdoc, anchor, raw });
    const locationJson = JSON.stringify(location);
    const selector =
      repositoryId && fullName ? { repositoryId, fullName } : undefined;
    const reqKey = JSON.stringify([
      "trail",
      connectionId,
      projectId,
      repositoryWebUrl ?? "",
      data?.integrationBranch ?? "",
      trail.kind,
      trailRef,
      locationJson,
    ]);
    return {
      triggerAriaLabel: `分享此 ${kindLabel}`,
      popoverAriaLabel: `分享这个 ${kindLabel}`,
      title: `分享这个 ${kindLabel}`,
      description:
        "链接保留当前阅读位置，访客免登录只读访问，内容随已推送版本自动更新。",
      webDescription: `适合在浏览器中阅读这个 ${kindLabel}。`,
      includeAgent: true,
      compact,
      disabled: !repositoryWebUrl || !connectionId || !projectId,
      reqKey,
      payload: {
        connectionId,
        repositoryKey: projectId,
        repository: repositoryWebUrl,
        kind: trail.kind,
        trail: trailRef,
        ...(data?.integrationBranch
          ? { integrationBranch: data.integrationBranch }
          : {}),
        ...(selector ? { selector } : {}),
        ...(Object.keys(location).length ? { location } : {}),
      },
    };
  }, [
    connectionId,
    projectId,
    repositoryWebUrl,
    data?.integrationBranch,
    trail.kind,
    trailRef,
    tdoc,
    anchor,
    raw,
    repositoryId,
    fullName,
    kindLabel,
    compact,
  ]);

  return <SharePopoverShell config={config} />;
}

export function PrototypeShareManager({
  nodeId,
  viewport,
  compact = false,
}: {
  nodeId: string;
  viewport?: PrototypeViewportKey;
  compact?: boolean;
}) {
  const { projectId, repositoryWebUrl, data, q } = useWorkspace();
  const personal = usePersonal();
  const narrow = useMediaQuery("(max-width: 760px)");

  const connectionId = personal.connection?.id ?? "";
  const isCompact = compact || narrow;

  const config = useMemo<SharePopoverConfig>(() => {
    const selector =
      q.repositoryId && q.fullName
        ? { repositoryId: q.repositoryId, fullName: q.fullName }
        : undefined;
    const location = {
      ...(nodeId ? { p: nodeId } : {}),
      ...(viewport ? { vp: viewport } : {}),
    };
    const reqKey = JSON.stringify([
      "prototypes",
      connectionId,
      projectId,
      repositoryWebUrl ?? "",
      data?.integrationBranch ?? "",
      nodeId,
      viewport ?? "",
    ]);
    return {
      triggerAriaLabel: "分享原型",
      popoverAriaLabel: "分享原型目录",
      title: "分享原型",
      description:
        "链接默认定位到当前原型与视口，访客免登录只读浏览原型目录，不包含 Specs 或 Trail 文档。",
      webDescription: "适合发给评审或外部协作者在浏览器中查看原型。",
      includeAgent: false,
      compact: isCompact,
      disabled: !repositoryWebUrl || !connectionId || !projectId || !nodeId,
      reqKey,
      payload: {
        connectionId,
        repositoryKey: projectId,
        repository: repositoryWebUrl,
        kind: "prototypes",
        ...(data?.integrationBranch
          ? { integrationBranch: data.integrationBranch }
          : {}),
        ...(selector ? { selector } : {}),
        ...(Object.keys(location).length ? { location } : {}),
      },
    };
  }, [
    connectionId,
    projectId,
    repositoryWebUrl,
    data?.integrationBranch,
    nodeId,
    viewport,
    q.repositoryId,
    q.fullName,
    isCompact,
  ]);

  return <SharePopoverShell config={config} />;
}
