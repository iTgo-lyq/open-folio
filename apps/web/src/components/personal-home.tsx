"use client";
import { useState } from "react";
import {
  ChevronRight,
  GitBranch,
  KeyRound,
  MoreHorizontal,
  Plus,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@open-folio/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@open-folio/ui/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import type { DiscoveredRepository } from "@/server/discovery";
import { usePersonal } from "./personal-context";
import { useWorkspace } from "./context";
import { NamedAvatar } from "./named-avatar";
import { ConnectDialog, RepositoryCheck } from "./personal-forms";

export function PersonalHome() {
  const p = usePersonal();
  const { selectRepository, nav, q } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState<DiscoveredRepository | true | null>(
    null,
  );
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [trackingBusy, setTrackingBusy] = useState(false);

  const untracked =
    p.session?.workspace?.preferences.untrackedRepositories ?? {};
  const visible = p.items;

  const track = async (
    key: string,
    repository: (typeof untracked)[string],
    enabled: boolean,
  ) => {
    setFailure("");
    setTrackingBusy(true);
    try {
      const next = { ...untracked };
      if (enabled) delete next[key];
      else {
        next[key] = {
          providerId: repository.providerId,
          instanceId: repository.instanceId,
          repositoryId: repository.repositoryId,
          fullName: repository.fullName,
        };
      }
      const recent = p.session?.workspace?.preferences.repository;
      await p.updatePreferences({
        untrackedRepositories: next,
        ...(!enabled && recent?.repositoryId === repository.repositoryId
          ? { repository: null }
          : {}),
      });
      if (enabled) await p.rediscover();
      p.reloadDirectory();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setTrackingBusy(false);
    }
  };

  const trackingMenu = (item: DiscoveredRepository) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${item.repository.fullName} 的更多操作`}
            disabled={trackingBusy}
          />
        }
      >
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="仓库操作">
        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => void track(item.key, item.repository, false)}
          >
            不再追踪
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const discover = async () => {
    setFailure("");
    setBusy(true);
    try {
      await p.rediscover(p.discovery?.state !== "complete");
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const hasBindings = !!p.session?.connections.length;
  const ready = visible.filter((i) => i.state === "ready");
  const issues = visible.filter(
    (i) => i.state === "attention" || i.state === "unavailable",
  );
  const name = (item: DiscoveredRepository) => item.repository.displayName;

  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain pt-[var(--bar-h)] text-foreground">
      <div className="mx-auto max-w-[960px] px-10 pt-4.5 pb-24 min-[1600px]:max-w-[1080px] max-[760px]:px-5 max-[760px]:pt-4 max-[760px]:pb-[calc(96px+env(safe-area-inset-bottom))] max-[360px]:px-4">
        <header className="mt-2.5 mb-5.5 flex items-end gap-4 max-[760px]:flex-wrap max-[760px]:items-start max-[760px]:gap-3">
          <div>
            <h1 className="type-page-title m-0 text-foreground">我的仓库</h1>
            {!p.connection && (
              <p className="mt-1.5 mb-0 text-[13px] text-muted-foreground max-[760px]:max-w-[220px]">
                当前账号：{p.session?.account?.username}
              </p>
            )}
            {p.connection && (
              <p className="mt-1.5 mb-0 text-[13px] text-muted-foreground max-[760px]:max-w-[220px]">
                {ready.length} 个可阅读 · 由 Token「{p.connection.label}」发现
              </p>
            )}
          </div>
          {p.connection && (
            <Button
              variant="outline"
              className="ml-auto shrink-0"
              onClick={() => setChecking(true)}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              添加仓库
            </Button>
          )}
        </header>

        {!p.connection ? (
          <section
            aria-labelledby="first-token-title"
            className="mx-auto my-10 flex max-w-[460px] flex-col items-center rounded-3xl bg-surface-subtle p-8 text-center shadow-[inset_0_0_0_0.5px_var(--border)] max-[760px]:px-4 max-[760px]:py-6"
          >
            <KeyRound
              className="size-7.5 stroke-[1.4] text-primary"
              aria-hidden="true"
            />
            <h2
              id="first-token-title"
              className="mt-3 mb-2 text-[17px] font-semibold text-foreground"
            >
              {p.restoringConnection
                ? "正在恢复已有 Token…"
                : hasBindings
                  ? "选择已保存的 Token"
                  : "绑定一个 GitHub Token"}
            </h2>
            <p className="m-0 mb-4 leading-[1.7] text-foreground-secondary">
              {hasBindings
                ? "Token 已随当前账号保存，无需重新填写。选择已有 Token 即可恢复对应工作台。"
                : "OpenFolio 用你的 Token 读取有权限的仓库，并列出已接入 SpecTrail v2 的项目。Token 随账号保存，换浏览器登录后也能直接使用。"}
            </p>
            {p.connectionError && (
              <Alert variant="destructive" className="mb-4 text-left">
                <AlertDescription>{p.connectionError}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap justify-center gap-2">
              {hasBindings && (
                <Button
                  disabled={p.restoringConnection}
                  onClick={() => nav({ m: "connections" })}
                >
                  {p.restoringConnection && <Spinner data-icon="inline-start" />}
                  选择已有 Token
                </Button>
              )}
              <Button
                variant={hasBindings ? "outline" : "default"}
                onClick={() => setAdding(true)}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                添加 Token
              </Button>
              <Popover>
                <PopoverTrigger render={<Button variant="ghost" />}>
                  所需权限
                </PopoverTrigger>
                <PopoverContent
                  aria-label="Token 所需权限"
                  className="max-w-[300px]"
                >
                  <PopoverHeader>
                    <PopoverTitle>Token 所需权限</PopoverTitle>
                    <PopoverDescription>
                      选择需要阅读的代码仓与文档仓，授予 Contents 与 Pull
                      requests 只读权限；Metadata 保持只读。
                    </PopoverDescription>
                  </PopoverHeader>
                </PopoverContent>
              </Popover>
            </div>
          </section>
        ) : (
          <>
            {(failure || p.directoryError) && (
              <Alert variant="destructive" className="mb-4">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>{failure || p.directoryError}</AlertDescription>
                <AlertAction>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void discover()}
                  >
                    重试
                  </Button>
                </AlertAction>
              </Alert>
            )}

            {p.discovery?.state === "running" ? (
              <Alert role="status" className="mb-4">
                <RefreshCw className="animate-spin" aria-hidden="true" />
                <AlertDescription>
                  正在发现仓库 · 已检查 {p.discovery.checked} 个，发现{" "}
                  {p.discovery.found} 个
                </AlertDescription>
              </Alert>
            ) : p.discovery && p.discovery.state !== "complete" ? (
              <Alert variant="warning" role="status" className="mb-4">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  {p.discovery.message ??
                    `有 ${p.discovery.failed} 个仓库尚未检查完成。`}
                  {p.discovery.retryAfter && " 请等待平台限流解除后重试。"}
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void discover()}
                  >
                    继续发现
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}

            {p.unavailable > 0 && (
              <Alert variant="warning" role="status" className="mb-4">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  有 {p.unavailable} 个仓库的权限暂时无法确认。
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void discover()}
                  >
                    重新检查
                  </Button>
                </AlertAction>
              </Alert>
            )}

            <ul
              className="m-0 flex list-none flex-col gap-0.5 p-0"
              aria-label="可阅读的仓库"
            >
              {ready.map((item) => (
                <li key={item.key} className="flex items-center gap-3">
                  <a
                    className="group -mx-3 flex min-w-0 flex-1 items-center gap-3.5 rounded-xl px-3 py-2.5 text-foreground no-underline transition-colors duration-120 hover:bg-accent max-[760px]:gap-2.5"
                    href={`?${new URLSearchParams({
                      repo: item.key,
                      m: "specs",
                      repositoryId: item.repository.repositoryId,
                      fullName: item.repository.fullName,
                      integrationBranch: item.integrationBranch,
                    })}`}
                    onClick={(e) => {
                      e.preventDefault();
                      selectRepository(
                        item.key,
                        item.repository,
                        item.integrationBranch,
                      );
                    }}
                  >
                    <NamedAvatar name={name(item)} shape="square" size="lg" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 text-[14.5px] font-semibold break-words">
                        {name(item)}
                        {item.key === q.repo && (
                          <Badge variant="secondary">上次阅读</Badge>
                        )}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] break-words text-muted-foreground">
                        <span>{item.repository.fullName}</span>
                        <GitBranch
                          className="ml-1.5 size-[13px] shrink-0"
                          aria-hidden="true"
                        />
                        <span>{item.integrationBranch}</span>
                      </span>
                    </span>
                    <ChevronRight
                      className="size-[15px] shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                      aria-hidden="true"
                    />
                  </a>
                  {trackingMenu(item)}
                </li>
              ))}
            </ul>

            {!ready.length && !issues.length && (
              <Empty className="my-4">
                <EmptyHeader>
                  <EmptyTitle>
                    {p.listing
                      ? "正在读取仓库目录…"
                      : p.discovery?.state === "complete"
                        ? "没有发现接入 SpecTrail v2 的仓库"
                        : "仓库检查尚未完成"}
                  </EmptyTitle>
                  <EmptyDescription>
                    可以输入仓库地址检查接入情况（检查集成分支中的
                    .spectrail/workflow.json），或重新发现当前 Token
                    可读取的仓库。
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" onClick={() => setChecking(true)}>
                    输入仓库地址
                  </Button>
                </EmptyContent>
              </Empty>
            )}

            <div className="mt-3 flex justify-center gap-2">
              {p.more && (
                <Button
                  variant="ghost"
                  disabled={p.listing}
                  onClick={p.loadMore}
                >
                  {p.listing && <Spinner data-icon="inline-start" />}
                  加载更多
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={busy || p.discovery?.state === "running"}
                onClick={() => void discover()}
              >
                {busy ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                )}
                重新发现
              </Button>
            </div>

            {!!Object.keys(untracked).length && (
              <details className="mt-9">
                <summary className="cursor-pointer text-[13px] font-semibold text-foreground">
                  已停止追踪（{Object.keys(untracked).length}）
                </summary>
                <p className="mt-2 mb-3 text-[13px] text-foreground-secondary">
                  此选择仅影响当前 Token
                  工作台。恢复追踪后会重新检查仓库，已归档的仓库仍会隐藏。
                </p>
                <ul
                  className="m-0 flex list-none flex-col gap-0.5 p-0"
                  aria-label="已停止追踪的仓库"
                >
                  {Object.entries(untracked).map(([key, repository]) => (
                    <li
                      key={key}
                      className="-mx-3 flex items-center gap-3.5 rounded-xl px-3 py-2.5 text-foreground"
                    >
                      <span className="min-w-0 flex-1 break-words">
                        {repository.fullName}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={trackingBusy}
                        onClick={() => void track(key, repository, true)}
                      >
                        {trackingBusy && <Spinner data-icon="inline-start" />}
                        恢复追踪
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {!!issues.length && (
              <section className="mt-9" aria-labelledby="repo-issues-title">
                <h2
                  id="repo-issues-title"
                  className="m-0 mb-3 text-[13px] font-semibold text-foreground"
                >
                  需要处理{" "}
                  <span className="ml-1 font-normal text-muted-foreground">
                    {issues.length}
                  </span>
                </h2>
                <ul
                  className="m-0 flex list-none flex-col gap-0.5 p-0"
                  aria-label="需要处理的仓库"
                >
                  {issues.map((item) => (
                    <li
                      key={item.key}
                      className="-mx-3 flex items-center gap-3.5 rounded-xl px-3 py-2.5 text-foreground max-[760px]:gap-2.5"
                    >
                      <NamedAvatar name={name(item)} shape="square" size="lg" />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2 text-[14.5px] font-semibold break-words">
                          {name(item)}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] break-words text-foreground-secondary">
                          <TriangleAlert
                            className="size-[13px] shrink-0 text-warning"
                            aria-hidden="true"
                          />
                          {item.message ?? "请核对仓库的 SpecTrail v2 配置。"}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => setChecking(item)}
                      >
                        重新检查
                      </Button>
                      {trackingMenu(item)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
      {adding && <ConnectDialog onClose={() => setAdding(false)} />}
      {checking && (
        <RepositoryCheck
          item={checking === true ? undefined : checking}
          onClose={() => setChecking(null)}
        />
      )}
    </div>
  );
}
