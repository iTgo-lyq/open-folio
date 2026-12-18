"use client";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronsUpDown,
  GitPullRequest,
  House,
  KeyRound,
  Layers,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  TriangleAlert,
} from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@open-folio/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import { isTrailInProgress } from "@/lib/model";
import { syncStatus } from "@/lib/sync-status";
import { useWorkspace } from "./context";
import { NamedAvatar } from "./named-avatar";
import { usePersonal } from "./personal-context";
import { useAccountActions } from "./account-actions";
import { useTheme } from "./theme";
import { useMediaQuery, useOnline } from "./use-media";
import { ToolbarSlotContext, type ToolbarSlots } from "./toolbar-slot";

export type Module = "home" | "specs" | "trails" | "prototypes" | "connections";

const BASE_NAV = [
  { id: "home", title: "我的仓库", short: "仓库", icon: House },
  { id: "specs", title: "Specs", short: "Specs", icon: BookOpen },
  { id: "trails", title: "Trails", short: "Trails", icon: GitPullRequest },
] as const;

const PROTOTYPES_NAV = {
  id: "prototypes",
  title: "原型",
  short: "原型",
  icon: Layers,
} as const;

type NavItem = (typeof BASE_NAV)[number] | typeof PROTOTYPES_NAV;

export function Shell({
  module,
  children,
}: {
  module: Module;
  children: ReactNode;
}) {
  const { nav, q, projectId, data, notice } = useWorkspace();
  const personal = usePersonal();
  const mobile = useMediaQuery("(max-width: 760px)");
  const tablet = useMediaQuery("(min-width: 761px) and (max-width: 1023px)");
  const preference =
    personal.session?.workspace?.preferences.railCollapsed ?? true;
  const [collapsedPref, setCollapsedPref] = useState(preference);
  const [tabletExpanded, setTabletExpanded] = useState(false);
  useEffect(() => setCollapsedPref(preference), [preference]);
  const collapsed = tablet ? !tabletExpanded : collapsedPref;

  const [slots, setSlots] = useState<ToolbarSlots>({ left: null, right: null });
  const leftSlot = useCallback(
    (left: HTMLDivElement | null) =>
      setSlots((s) => (s.left === left ? s : { ...s, left })),
    [],
  );
  const rightSlot = useCallback(
    (right: HTMLDivElement | null) =>
      setSlots((s) => (s.right === right ? s : { ...s, right })),
    [],
  );

  const reading =
    module === "specs" || module === "trails" || module === "prototypes";
  const trailReading = module === "trails" && !!q.trail;
  const hideMobileAccount =
    trailReading || (module === "prototypes" && !!q.p);
  const hasPrototypes = Boolean(data?.prototypes);
  const navItems: readonly NavItem[] = hasPrototypes
    ? [...BASE_NAV, PROTOTYPES_NAV]
    : BASE_NAV;

  const toggle = useCallback(() => {
    if (mobile) return;
    if (tablet) {
      setTabletExpanded((v) => !v);
      return;
    }
    const next = !collapsedPref;
    setCollapsedPref(next);
    void personal
      .updatePreferences({ railCollapsed: next })
      .catch((e) => notice(e.message));
  }, [mobile, tablet, collapsedPref, personal, notice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const go = (m: string) =>
    nav({
      m,
      doc: null,
      da: null,
      anchor: null,
      raw: null,
      ...(m !== "prototypes" ? { p: null, vp: null } : {}),
    });

  const signedIn = !!personal.session?.authenticated;
  const activeTrailsDescriptionId = useId();
  const activeTrailsCount = data
    ? data.changes.filter(isTrailInProgress).length +
      data.spikes.filter(isTrailInProgress).length
    : 0;

  const usable = (id: string) =>
    id === "home" || (!!projectId && !!personal.connection);

  const count = (id: string) => {
    if (!data || id !== "trails") return undefined;
    return activeTrailsCount || undefined;
  };

  const navLink = (
    item: NavItem,
    variant: "full" | "rail" | "mobile",
  ) => {
    const current = module === item.id;
    const disabled = !usable(item.id);
    const showBadge =
      variant === "rail" &&
      item.id === "trails" &&
      !disabled &&
      activeTrailsCount > 0;

    const itemClass =
      variant === "full"
        ? cn(
            "flex h-8 items-center gap-2.5 rounded-lg px-2.5 font-medium text-foreground-secondary no-underline transition-colors duration-120 hover:bg-accent hover:text-foreground",
            "[&>svg]:text-muted-foreground",
            current && "bg-fill-selected text-foreground [&>svg]:text-primary",
            disabled && "cursor-not-allowed opacity-38 hover:bg-transparent",
          )
        : variant === "rail"
          ? cn(
              "relative grid size-[42px] place-items-center rounded-[21px] text-foreground-secondary no-underline transition-[background,color,box-shadow] duration-140 hover:bg-accent hover:text-foreground",
              current &&
                "bg-surface-raised text-primary shadow-[0_0_0_0.5px_var(--glass-line),0_1px_3px_rgba(0,0,0,0.1)]",
              disabled && "cursor-not-allowed opacity-38 hover:bg-transparent",
            )
          : cn(
              "flex h-12 flex-col items-center justify-center gap-0.5 rounded-[24px] text-[11px] font-medium text-foreground-secondary no-underline",
              hasPrototypes
                ? "w-[64px] max-[360px]:w-[56px]"
                : "w-[70px] max-[360px]:w-[62px]",
              current &&
                "bg-surface-raised text-primary shadow-[0_0_0_0.5px_var(--glass-line),0_1px_3px_rgba(0,0,0,0.1)]",
              disabled && "cursor-not-allowed opacity-38",
            );

    const link = (
      <a
        key={item.id}
        href={`?${new URLSearchParams({ ...q, m: item.id })}`}
        className={itemClass}
        aria-label={variant === "rail" ? item.title : undefined}
        aria-describedby={showBadge ? activeTrailsDescriptionId : undefined}
        aria-current={current ? "page" : undefined}
        aria-disabled={disabled || undefined}
        onClick={(e) => {
          e.preventDefault();
          if (!disabled) go(item.id);
        }}
      >
        <item.icon size={variant === "full" ? 16 : 18} aria-hidden="true" />
        {showBadge && (
          <>
            <span
              className="pointer-events-none absolute top-0 right-0 grid h-[18px] min-w-[18px] place-items-center rounded-[9px] border-[1.5px] border-surface-raised bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums"
              aria-hidden="true"
            >
              {activeTrailsCount > 99 ? "99+" : activeTrailsCount}
            </span>
            <span className="sr-only" id={activeTrailsDescriptionId}>
              {activeTrailsCount} 个进行中的工作项
            </span>
          </>
        )}
        {variant === "full" && (
          <>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            {count(item.id) && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {count(item.id)}
              </span>
            )}
          </>
        )}
        {variant === "mobile" && <span>{item.short}</span>}
      </a>
    );

    if (variant === "rail") {
      return (
        <Tooltip key={item.id}>
          <TooltipTrigger render={link} />
          <TooltipContent side="right">
            {disabled ? `${item.title}：先选择仓库并绑定 Token` : item.title}
          </TooltipContent>
        </Tooltip>
      );
    }
    return link;
  };

  return (
    <ToolbarSlotContext.Provider value={slots}>
      <div
        data-collapsed={collapsed || undefined}
        className={cn(
          "group/app grid h-dvh bg-window text-[13.5px] leading-normal text-foreground antialiased transition-[grid-template-columns] duration-260 ease-[var(--ease-of)]",
          "[--side-w:244px] [--rail-w:72px] max-[1023px]:[--side-w:232px]",
          collapsed
            ? "grid-cols-[var(--rail-w)_minmax(0,1fr)]"
            : "grid-cols-[var(--side-w)_minmax(0,1fr)]",
          "max-[760px]:grid-cols-[minmax(0,1fr)]",
        )}
      >
        <aside
          aria-label="工作台导航"
          className="relative min-w-0 overflow-hidden max-[760px]:hidden"
        >
          <div className="flex h-14 items-center pr-3.5 pl-4">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={toggle}
                    aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
                    aria-expanded={!collapsed}
                    aria-keyshortcuts="Meta+Backslash Control+Backslash"
                    className={cn(
                      "flex h-9.5 items-center rounded-[10px] whitespace-nowrap text-foreground transition-colors duration-150 hover:bg-accent",
                      collapsed ? "w-10 justify-center p-0" : "gap-2.5 px-2",
                    )}
                  />
                }
              >
                <BrandMark size={24} label="OpenFolio" />
                {!collapsed && (
                  <span
                    className="text-[15px] font-semibold tracking-[-0.01em]"
                    aria-hidden="true"
                  >
                    OpenFolio
                  </span>
                )}
              </TooltipTrigger>
              <TooltipContent side="right">
                {`${collapsed ? "展开侧栏" : "收起侧栏"}  ⌘\\`}
              </TooltipContent>
            </Tooltip>
          </div>

          <div
            inert={collapsed}
            className={cn(
              "absolute inset-y-0 top-14 left-0 flex w-[var(--side-w)] flex-col pt-1.5 pr-2.5 pb-2.5 pl-3 transition-[opacity,visibility] duration-160",
              collapsed ? "invisible opacity-0" : "visible opacity-100",
            )}
          >
            <nav className="flex flex-col gap-0.5" aria-label="模块导航">
              {navLink(navItems[0], "full")}
              {signedIn && personal.connection && (
                <div className="mt-3.5 flex flex-col gap-0.5">
                  <RepoMenu variant="side" />
                  {navItems.slice(1).map((n) => navLink(n, "full"))}
                </div>
              )}
            </nav>
            {signedIn && (
              <div className="mt-auto">
                <AccountMenu active={module === "connections"} />
              </div>
            )}
          </div>

          <div
            inert={!collapsed}
            className={cn(
              "absolute inset-0 top-14 w-[var(--rail-w)] transition-[opacity,visibility] duration-180 delay-60",
              collapsed ? "visible opacity-100" : "invisible opacity-0",
            )}
          >
            <nav
              aria-label="模块导航"
              className="of-glass-capsule absolute top-1/2 left-1/2 flex -translate-x-1/2 translate-y-[calc(-50%-28px)] flex-col gap-1 rounded-[26px] p-[5px]"
            >
              {navItems.map((n) => navLink(n, "rail"))}
            </nav>
            {signedIn && (
              <div className="absolute inset-x-0 bottom-3 flex justify-center">
                <AccountMenu compact active={module === "connections"} />
              </div>
            )}
          </div>
        </aside>

        <main
          id="main"
          tabIndex={-1}
          className="relative my-2 mr-2 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-background shadow-surface outline-none max-[760px]:m-0 max-[760px]:rounded-none max-[760px]:shadow-none"
        >
          <header className="of-glass-bar absolute inset-x-0 top-0 z-10 flex h-[var(--bar-h)] items-center gap-2 border-b-[0.5px] border-border pr-3 pl-3.5 max-[760px]:pr-2 max-[760px]:pl-2.5">
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1 overflow-hidden has-[[data-crumb]]:gap-0 [&_[data-crumb]]:pl-2 max-[360px]:[&_[data-crumb]]:pl-1",
                "min-[761px]:group-[:not([data-collapsed])]/app:[&_[data-crumb]:first-child]:pl-0",
                "min-[761px]:group-[:not([data-collapsed])]/app:[&_[data-crumb]:first-child>[data-crumb-separator]]:hidden",
                "max-[760px]:has-[[data-crumb]]:[&_[data-repo-name]]:hidden",
                "max-[360px]:has-[[data-crumb]]:[&_[data-repo-btn]]:px-1 max-[360px]:has-[[data-crumb]]:[&_[data-repo-btn]>svg]:hidden",
              )}
            >
              {trailReading ? null : reading && personal.connection ? (
                <RepoMenu variant="toolbar" collapsed={collapsed} />
              ) : (
                <span className="hidden px-[3px] text-foreground max-[760px]:inline-flex">
                  <BrandMark size={22} />
                </span>
              )}
              <div className="contents" ref={leftSlot} />
            </div>
            <div className="flex min-w-0 items-center gap-1">
              <div className="contents" ref={rightSlot} />
              {reading && personal.connection && <SyncStatus module={module} />}
              {signedIn && !hideMobileAccount && (
                <span className="hidden max-[760px]:inline-flex">
                  <AccountMenu compact active={module === "connections"} />
                </span>
              )}
            </div>
          </header>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>

        <nav
          aria-label="模块导航"
          className="of-glass-capsule fixed bottom-[calc(12px+env(safe-area-inset-bottom))] left-1/2 z-30 hidden -translate-x-1/2 gap-0.5 rounded-full p-[5px] max-[760px]:flex"
        >
          {navItems.map((n) => navLink(n, "mobile"))}
        </nav>
      </div>
    </ToolbarSlotContext.Provider>
  );
}

function RepoMenu({
  variant,
  collapsed,
}: {
  variant: "side" | "toolbar";
  collapsed?: boolean;
}) {
  const { projects, projectId, q, selectRepository, nav } = useWorkspace();
  const current =
    projects.find((p) => p.id === projectId)?.name ??
    (projectId ? (q.fullName ?? "当前仓库") : "");
  const [owner, name] = current.includes("/")
    ? [
        current.slice(0, current.indexOf("/")),
        current.slice(current.indexOf("/") + 1),
      ]
    : ["", current];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            data-repo-btn={variant === "toolbar" ? "" : undefined}
            aria-label={current ? `当前仓库：${current}，切换仓库` : "选择仓库"}
            className={
              variant === "side"
                ? "mb-1 flex items-center gap-2.5 rounded-[10px] px-2 py-[7px] text-foreground transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent"
                : cn(
                    "h-7 max-w-[260px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-foreground transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent",
                    collapsed ? "flex" : "hidden max-[760px]:flex",
                  )
            }
          />
        }
      >
        <NamedAvatar
          name={name || "?"}
          shape="square"
          size={variant === "side" ? "default" : "sm"}
        />
        {variant === "side" ? (
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <strong className="truncate text-[13.5px] font-semibold">
              {name || "选择仓库"}
            </strong>
            {owner && (
              <small className="truncate text-xs text-muted-foreground">
                {owner}
              </small>
            )}
          </span>
        ) : (
          <span data-repo-name="" className="min-w-0 truncate">
            {name || "选择仓库"}
          </span>
        )}
        {variant === "side" ? (
          <ChevronsUpDown
            size={14}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        ) : (
          <ChevronDown
            size={14}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="切换仓库" className="min-w-[260px]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>切换仓库</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={projectId}
            onValueChange={(key) => selectRepository(key)}
          >
            {projects.map((p) => (
              <DropdownMenuRadioItem key={p.id} value={p.id}>
                <NamedAvatar
                  name={p.name.split("/").pop() ?? p.name}
                  shape="square"
                  size="sm"
                />
                <span className="min-w-0 truncate">{p.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => nav({ m: "home", doc: null, trail: null })}
          >
            <House aria-hidden="true" />
            所有仓库
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountMenu({
  compact,
  active,
}: {
  compact?: boolean;
  active: boolean;
}) {
  const personal = usePersonal();
  const { nav, notice } = useWorkspace();
  const [theme, setTheme] = useTheme();
  const { busy, switchTo, logout } = useAccountActions();
  const username = personal.session?.account?.username ?? "";
  const connection = personal.connection;

  const triggerButton = (
    <button
      type="button"
      data-active={active || undefined}
      aria-label={`账号：${username}`}
      className={
        compact
          ? cn(
              "grid size-10 place-items-center rounded-full p-0 transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent",
              active && "bg-fill-selected",
            )
          : cn(
              "flex w-full items-center gap-2.5 rounded-[10px] px-2 py-[7px] text-foreground transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent",
              active && "bg-fill-selected",
            )
      }
    >
      <NamedAvatar name={username || "?"} size="default" />
      {!compact && (
        <>
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <strong className="truncate text-[13.5px] font-semibold">
              {username}
            </strong>
            <small className="truncate text-xs text-muted-foreground">
              {connection?.label ?? "尚未选择 Token"}
            </small>
          </span>
          <ChevronsUpDown
            size={14}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </>
      )}
    </button>
  );

  return (
    <DropdownMenu>
      {compact ? (
        <Tooltip>
          <TooltipTrigger
            render={<DropdownMenuTrigger render={triggerButton} />}
          />
          <TooltipContent side="right">账号</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger render={triggerButton} />
      )}
      <DropdownMenuContent
        aria-label="账号"
        side={compact ? "right" : "top"}
        align={compact ? "end" : "start"}
        className="min-w-[260px]"
      >
        <div className="flex items-center gap-2.5 px-[9px] pt-2 pb-1.5">
          <NamedAvatar name={username || "?"} size="lg" />
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <strong className="truncate text-[13.5px] font-semibold">
              {username}
            </strong>
            <small className="truncate text-xs text-muted-foreground">
              OpenFolio 账号
            </small>
          </span>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>使用的 Token</DropdownMenuLabel>
          {personal.session?.connections.length ? (
            <DropdownMenuRadioGroup
              value={connection?.id ?? ""}
              onValueChange={(id) =>
                void switchTo(id).then(
                  (error) => error && notice(`切换失败：${error}`),
                )
              }
            >
              {personal.session.connections.map((c) => (
                <DropdownMenuRadioItem key={c.id} value={c.id} disabled={!!busy}>
                  <KeyRound aria-hidden="true" />
                  <span className="flex min-w-0 flex-1 flex-col text-left">
                    <span className="truncate">{c.label}</span>
                    <small className="truncate text-xs text-muted-foreground">
                      @{c.identity.login}
                    </small>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          ) : (
            <p className="m-0 px-[9px] pt-1 pb-1.5 text-xs text-muted-foreground">
              尚未绑定 Token。
            </p>
          )}
          <DropdownMenuItem onClick={() => nav({ m: "connections", doc: null })}>
            <Settings aria-hidden="true" />
            账号与 Token
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>外观</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(v) => setTheme(v as "light" | "dark")}
          >
            <DropdownMenuRadioItem value="light">
              <Sun aria-hidden="true" />
              浅色
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">
              <Moon aria-hidden="true" />
              深色
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            disabled={!!busy}
            onClick={() =>
              void logout().then((error) => error && notice(`退出失败：${error}`))
            }
          >
            <LogOut aria-hidden="true" />
            退出登录
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SyncStatus({ module }: { module: Module }) {
  const { data, loading, refreshing, error, errorCode, refresh, q, nav } =
    useWorkspace();
  const personal = usePersonal();
  const online = useOnline();
  const status = syncStatus({ online, loading, refreshing, error, errorCode });
  const docSourceModule = module === "trails" || module === "prototypes";
  const branch = docSourceModule
    ? data?.documentStorage.branch
    : data?.integrationBranch;
  const commit = docSourceModule
    ? data?.documentStorage.commit
    : data?.codeCommit;
  const capturedAt = data ? new Date(data.capturedAt) : null;
  const time = data
    ? new Date(data.capturedAt).toLocaleString("zh-CN", { hour12: false })
    : "尚未读取";
  const label = status.tone === "ok" ? "上次更新" : status.label;
  const busy = loading || refreshing;

  const dotClass =
    status.tone === "busy"
      ? "animate-pulse bg-muted-foreground shadow-[0_0_0_3px_var(--fill-selected)]"
      : status.tone === "offline"
        ? "bg-muted-foreground shadow-[0_0_0_3px_var(--accent)]"
        : status.tone === "error"
          ? "bg-destructive shadow-[0_0_0_3px_var(--destructive-soft)]"
          : "bg-success shadow-[0_0_0_3px_var(--success-soft)]";

  return (
    <div className="flex flex-none items-center gap-0.5">
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-tone={status.tone}
              aria-label={`同步状态：${label}，${time}`}
              className="inline-flex min-h-9 items-center gap-[7px] rounded-lg px-2 py-0.5 text-[12.5px] whitespace-nowrap text-foreground-secondary transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent max-[760px]:gap-[5px] max-[760px]:px-[5px]"
            />
          }
        >
          <span
            className={cn("size-[7px] rounded-full", dotClass)}
            aria-hidden="true"
          />
          <span className="flex flex-col items-start leading-[15px] tabular-nums">
            <span className="text-[10px] text-muted-foreground">{label}</span>
            {data && capturedAt ? (
              <time dateTime={data.capturedAt} title={`上次更新：${time}`}>
                <span className="max-[760px]:hidden">
                  {capturedAt.toLocaleDateString("zh-CN", {
                    month: "2-digit",
                    day: "2-digit",
                  })}{" "}
                </span>
                {capturedAt.toLocaleTimeString("zh-CN", {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                  hour12: false,
                })}
              </time>
            ) : (
              <span>尚未读取</span>
            )}
          </span>
        </PopoverTrigger>
        <PopoverContent
          aria-label="读取来源"
          align="end"
          className="w-[300px] gap-3"
        >
          <PopoverTitle>读取来源</PopoverTitle>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-1.5 text-[13px]">
            <dt className="text-muted-foreground">代码仓库</dt>
            <dd className="m-0 min-w-0 break-words">
              {data?.projectName ?? q.fullName ?? "—"}
            </dd>
            <dt className="text-muted-foreground">集成分支</dt>
            <dd className="m-0 min-w-0 break-words">
              <code className="text-xs">
                {data?.integrationBranch ?? q.integrationBranch ?? "—"}
              </code>
              {data?.codeCommit && (
                <>
                  {" "}
                  <code className="text-xs">{data.codeCommit.slice(0, 7)}</code>
                </>
              )}
            </dd>
            {data?.documentStorage && (
              <>
                <dt className="text-muted-foreground">文档仓库</dt>
                <dd className="m-0 min-w-0 break-words">
                  <code className="text-xs">{data.documentStorage.branch}</code>
                  {data.documentStorage.commit && (
                    <>
                      {" "}
                      <code className="text-xs">
                        {data.documentStorage.commit.slice(0, 7)}
                      </code>
                    </>
                  )}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">当前来源</dt>
            <dd className="m-0 min-w-0 break-words">
              <code className="text-xs">{branch ?? "待读取"}</code>{" "}
              {commit && <code className="text-xs">{commit.slice(0, 7)}</code>}{" "}
              {time}
            </dd>
            <dt className="text-muted-foreground">Token</dt>
            <dd className="m-0 min-w-0 break-words">
              {personal.connection?.label ?? "未选择"}
            </dd>
          </dl>
          {status.detail && (
            <p className="m-0 flex items-start gap-1.5 text-[12.5px] text-foreground-secondary">
              <TriangleAlert
                size={15}
                className={cn(
                  "mt-0.5 shrink-0",
                  status.tone === "offline"
                    ? "text-warning"
                    : "text-destructive",
                )}
                aria-hidden="true"
              />
              <span>{status.detail}</span>
            </p>
          )}
          {data?.documentStorage.message && (
            <p className="m-0 flex items-start gap-1.5 text-[12.5px] text-foreground-secondary">
              <TriangleAlert
                size={15}
                className="mt-0.5 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <span>{data.documentStorage.message}</span>
            </p>
          )}
          {status.tone === "error" && (
            <div className="flex gap-2 pt-0.5">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => nav({ m: "connections" })}
              >
                当前凭据
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={busy ? "正在读取中心仓库" : "刷新中心仓库"}
              disabled={!personal.connection || busy}
              onClick={() => void refresh()}
            />
          }
        >
          <RefreshCw
            className={cn(busy && "animate-spin")}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent>
          {busy ? "正在读取中心仓库" : "刷新中心仓库"}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
