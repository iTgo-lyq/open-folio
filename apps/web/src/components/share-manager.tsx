"use client";
import { useEffect, useId, useRef, useState } from "react";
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
import { KIND_LABELS, type TrailRecord } from "@/lib/model";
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

export function ShareManager({ trail }: { trail: TrailRecord }) {
  const { projectId, repositoryWebUrl, data, q } = useWorkspace();
  const personal = usePersonal();
  const compact = useMediaQuery("(max-width: 760px)");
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

  const connectionId = personal.connection?.id ?? "";
  const trailRef = trail.archived ? trail.dirName : trail.id;
  const location = shareLocation(q);
  const locationJson = JSON.stringify(location);
  const reqKey = JSON.stringify([
    connectionId,
    projectId,
    repositoryWebUrl ?? "",
    data?.integrationBranch ?? "",
    trail.kind,
    trailRef,
    locationJson,
  ]);
  const isReadyForKey =
    requestState?.key === reqKey && requestState.status === "ready";

  useEffect(() => {
    if (!open || !connectionId || !projectId || !repositoryWebUrl) return;
    if (isReadyForKey) return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let cancelled = false;
    setRequestState({ key: reqKey, status: "loading" });

    const selector =
      q.repositoryId && q.fullName
        ? { repositoryId: q.repositoryId, fullName: q.fullName }
        : undefined;

    void api<{ web: string; agent: string }>("/api/share-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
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
      }),
      signal: controller.signal,
    })
      .then((value) => {
        if (!cancelled) {
          setRequestState({
            key: reqKey,
            status: "ready",
            web: value.web,
            agent: value.agent,
          });
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setRequestState({
            key: reqKey,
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
        prev?.key === reqKey && prev.status === "loading" ? null : prev,
      );
    };
  }, [
    open,
    reqKey,
    attempt,
    connectionId,
    projectId,
    repositoryWebUrl,
    data?.integrationBranch,
    trail.kind,
    trailRef,
    q.repositoryId,
    q.fullName,
    isReadyForKey,
  ]);

  const activeState = requestState?.key === reqKey ? requestState : null;
  const loading = activeState?.status === "loading";
  const error = activeState?.status === "error" ? (activeState.error ?? "") : "";
  const webPath = activeState?.status === "ready" ? (activeState.web ?? "") : "";
  const agentPath =
    activeState?.status === "ready" ? (activeState.agent ?? "") : "";
  const kindLabel = KIND_LABELS[trail.kind];

  const triggerButton = (
    <PopoverTrigger
      render={
        <Button
          variant="ghost"
          size={compact ? "icon-sm" : "sm"}
          aria-label={`分享此 ${kindLabel}`}
          disabled={!repositoryWebUrl || !connectionId}
        />
      }
    >
      <Share2
        data-icon={compact ? undefined : "inline-start"}
        aria-hidden="true"
      />
      {!compact && <span>分享</span>}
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
      {compact ? (
        <Tooltip>
          <TooltipTrigger render={triggerButton} />
          <TooltipContent>分享</TooltipContent>
        </Tooltip>
      ) : (
        triggerButton
      )}
      <PopoverContent
        aria-label={`分享这个 ${kindLabel}`}
        align="end"
        className="w-[min(400px,calc(100vw-24px))] max-w-[min(400px,calc(100vw-24px))] gap-3.5"
      >
        <PopoverHeader>
          <PopoverTitle>分享这个 {kindLabel}</PopoverTitle>
          <PopoverDescription>
            链接保留当前阅读位置，访客免登录只读访问，内容随已推送版本自动更新。
          </PopoverDescription>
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
            description={`适合在浏览器中阅读这个 ${kindLabel}。`}
            copyLabel="复制网页链接"
            url={webPath ? `${origin}${webPath}` : ""}
            loading={loading}
          />
          <ShareLinkField
            key={`agent:${agentPath}`}
            label="Agent 文本链接"
            description="发给 Agent 直接读取 Markdown 原文与状态上下文。"
            copyLabel="复制 Agent 链接"
            url={agentPath ? `${origin}${agentPath}` : ""}
            loading={loading}
          />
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
