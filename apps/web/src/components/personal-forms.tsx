"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@open-folio/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@open-folio/ui/components/ui/field";
import { Input } from "@open-folio/ui/components/ui/input";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { SUGGESTED_INTEGRATION_BRANCH } from "@/lib/collaboration";
import type { ConnectionSummary } from "@/server/personal-sessions";
import type { DiscoveredRepository } from "@/server/discovery";
import { api, ApiError } from "./api";
import { usePersonal } from "./personal-context";
import { useWorkspace } from "./context";

export function PersonalDialog({
  title,
  description,
  children,
  onClose,
  focusTarget,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  onClose: () => void;
  focusTarget?: HTMLElement | null;
}) {
  const trigger = useRef<HTMLElement | null>(
    focusTarget ??
      (typeof document !== "undefined"
        ? (document.activeElement as HTMLElement)
        : null),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        finalFocus={trigger}
        aria-describedby={description ? undefined : undefined}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const p = usePersonal();
  const [token, setToken] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setError("");
    const value = token;
    setToken("");
    try {
      const result = await api<{ connection: ConnectionSummary }>(
        "/api/connections",
        {
          method: "POST",
          signal: c.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            providerId: "github",
            ...(label.trim() ? { label: label.trim() } : {}),
            token: value,
          }),
        },
      );
      if (c.signal.aborted) return;
      await p.reloadSession(result.connection.id);
      onClose();
    } catch (e) {
      if (!c.signal.aborted) {
        setError((e as Error).message);
        if (
          e instanceof ApiError &&
          ["SESSION_CHANGED", "SESSION_REQUIRED"].includes(e.code)
        ) {
          await p.reloadSession(undefined, true);
        }
      }
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
  };

  const provider = p.session?.providers.find((v) => v.id === "github");
  return (
    <PersonalDialog
      title="添加 Token"
      description="Token 随账号保存；此浏览器将使用新绑定。"
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FieldGroup>
          <Field data-disabled={busy || undefined}>
            <FieldLabel htmlFor="binding-name">名称（可选）</FieldLabel>
            <Input
              id="binding-name"
              autoFocus
              autoComplete="off"
              value={label}
              maxLength={100}
              disabled={busy}
              placeholder="例如：工作项目"
              aria-describedby="username-help"
              onChange={(e) => setLabel(e.target.value)}
            />
            <FieldDescription id="username-help">
              留空时使用平台账号名。
            </FieldDescription>
          </Field>
          <Field
            data-invalid={!!error || undefined}
            data-disabled={busy || undefined}
          >
            <FieldLabel htmlFor="github-token">GitHub Token</FieldLabel>
            <Input
              id="github-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              disabled={busy}
              value={token}
              required
              aria-invalid={!!error}
              aria-describedby="token-help"
              onChange={(e) => setToken(e.target.value)}
            />
            <FieldDescription id="token-help">
              只在提交时发送，浏览器不保存 token。
            </FieldDescription>
          </Field>
        </FieldGroup>
        <div className="flex flex-col gap-1 rounded-[10px] bg-surface-subtle p-3 text-[12.5px] leading-[1.7] text-foreground-secondary">
          <strong className="font-semibold text-foreground">
            建议使用 Fine-grained token
          </strong>
          <p className="m-0">
            选择需要读取的代码仓与文档仓，授予 Contents 与 Pull requests:
            Read-only；Metadata 保持 Read-only。组织仓库可能需要管理员批准。
          </p>
          <a
            href={
              provider?.tokenUrl ??
              "https://github.com/settings/personal-access-tokens/new"
            }
            target="_blank"
            rel="noreferrer"
            className="text-primary-text underline underline-offset-3 hover:text-primary"
          >
            去 GitHub 生成 token ↗
          </a>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy || !token.trim()}>
            {busy && <Spinner data-icon="inline-start" />}
            验证并添加
          </Button>
        </DialogFooter>
      </form>
    </PersonalDialog>
  );
}

export function RepositoryCheck({
  onClose,
  item,
}: {
  onClose: () => void;
  item?: DiscoveredRepository;
}) {
  const p = usePersonal();
  const { selectRepository } = useWorkspace();
  const [url, setUrl] = useState(item?.repository.webUrl ?? "");
  const [integrationBranch, setIntegrationBranch] = useState(
    item?.integrationBranch ?? SUGGESTED_INTEGRATION_BRANCH,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscoveredRepository | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  return (
    <PersonalDialog
      title="添加仓库"
      description="使用当前连接检查仓库权限、SpecTrail v2 配置（.spectrail/workflow.json）及阅读来源。"
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!p.connection || busy) return;
          const c = new AbortController();
          controller.current = c;
          setBusy(true);
          setError("");
          setResult(null);
          try {
            const value = await api<{ repository: DiscoveredRepository }>(
              `/api/connections/${p.connection.id}/repository-checks`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url, integrationBranch }),
                signal: c.signal,
              },
            );
            if (c.signal.aborted) return;
            setResult(value.repository);
            p.reloadDirectory();
          } catch (e) {
            if (!c.signal.aborted) setError((e as Error).message);
          } finally {
            if (!c.signal.aborted) setBusy(false);
          }
        }}
      >
        <FieldGroup>
          <Field
            data-invalid={!!error || undefined}
            data-disabled={busy || undefined}
          >
            <FieldLabel htmlFor="repository-url">
              GitHub HTTPS 仓库地址
            </FieldLabel>
            <Input
              id="repository-url"
              autoFocus
              disabled={busy}
              type="url"
              required
              aria-invalid={!!error}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setResult(null);
              }}
              placeholder="https://github.com/owner/repository"
            />
          </Field>
          <Field
            data-invalid={!!error || undefined}
            data-disabled={busy || undefined}
          >
            <FieldLabel htmlFor="integration-branch">集成分支</FieldLabel>
            <Input
              id="integration-branch"
              disabled={busy}
              required
              aria-invalid={!!error}
              value={integrationBranch}
              onChange={(e) => {
                setIntegrationBranch(e.target.value);
                setResult(null);
              }}
            />
            <FieldDescription>
              填写项目实际使用的集成分支，推荐名称为 develop。
            </FieldDescription>
          </Field>
        </FieldGroup>
        {result && (
          <div
            role="status"
            className="flex flex-col items-start gap-2 rounded-[10px] bg-surface-subtle p-3 break-words"
          >
            <strong className="font-semibold text-foreground">
              {
                {
                  ready: "已接入 SpecTrail v2，可以阅读",
                  attention: "已发现配置，需要关注",
                  "not-integrated": "尚未接入 SpecTrail v2",
                  unavailable: "检查未完成",
                }[result.state]
              }
            </strong>
            <p className="m-0 text-foreground-secondary">
              {result.message ?? result.repository.fullName}
            </p>
            {["ready", "attention"].includes(result.state) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  selectRepository(
                    result.key,
                    result.repository,
                    result.integrationBranch,
                  );
                  onClose();
                }}
              >
                打开仓库
                <ArrowRight data-icon="inline-end" aria-hidden="true" />
              </Button>
            )}
          </div>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            关闭
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner data-icon="inline-start" />}
            检查仓库
          </Button>
        </DialogFooter>
      </form>
    </PersonalDialog>
  );
}
