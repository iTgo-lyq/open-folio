"use client";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronsUpDown,
  GitPullRequest,
  House,
  KeyRound,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  Avatar,
  BrandMark,
  Button,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
} from "@open-folio/ui";
import { isTrailInProgress } from "@/lib/model";
import { syncStatus } from "@/lib/sync-status";
import { useWorkspace } from "./context";
import { usePersonal } from "./personal-context";
import { useAccountActions } from "./account-actions";
import { useTheme } from "./theme";
import { useMediaQuery, useOnline } from "./use-media";
import { ToolbarSlotContext, type ToolbarSlots } from "./toolbar-slot";
import styles from "./shell.module.css";

export type Module = "home" | "specs" | "trails" | "connections";

const NAV = [
  { id: "home", title: "我的仓库", short: "仓库", icon: House },
  { id: "specs", title: "Specs", short: "Specs", icon: BookOpen },
  { id: "trails", title: "Trails", short: "Trails", icon: GitPullRequest },
] as const;

export function Shell({
  module,
  children,
  banners,
}: {
  module: Module;
  children: ReactNode;
  banners?: ReactNode;
}) {
  const { nav, q, projectId, data, message, notice } = useWorkspace();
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

  const reading = module === "specs" || module === "trails";
  const trailReading = module === "trails" && !!q.trail;

  const toggle = () => {
    if (mobile) return;
    if (tablet) return setTabletExpanded((v) => !v);
    const next = !collapsedPref;
    setCollapsedPref(next);
    void personal
      .updatePreferences({ railCollapsed: next })
      .catch((e) => notice(e.message));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const go = (m: string) =>
    nav({
      m,
      doc: null,
      da: null,
      anchor: null,
      raw: null,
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
    item: (typeof NAV)[number],
    variant: "full" | "rail" | "mobile",
  ) => {
    const current = module === item.id;
    const disabled = !usable(item.id);
    const showBadge =
      variant === "rail" &&
      item.id === "trails" &&
      !disabled &&
      activeTrailsCount > 0;
    const link = (
      <a
        key={item.id}
        href={`?${new URLSearchParams({ ...q, m: item.id })}`}
        className={styles[`${variant}Item`]}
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
            <span className={styles.railBadge} aria-hidden="true">
              {activeTrailsCount > 99 ? "99+" : activeTrailsCount}
            </span>
            <span className={styles.srOnly} id={activeTrailsDescriptionId}>
              {activeTrailsCount} 个进行中的工作项
            </span>
          </>
        )}
        {variant === "full" && (
          <>
            <span className={styles.grow}>{item.title}</span>
            {count(item.id) && (
              <span className={styles.count}>{count(item.id)}</span>
            )}
          </>
        )}
        {variant === "mobile" && <span>{item.short}</span>}
      </a>
    );
    return variant === "rail" ? (
      <Tooltip
        key={item.id}
        side="right"
        content={
          disabled ? `${item.title}：先选择仓库并绑定 Token` : item.title
        }
      >
        {link}
      </Tooltip>
    ) : (
      link
    );
  };

  return (
    <ToolbarSlotContext.Provider value={slots}>
      <div
        className={styles.app}
        data-collapsed={collapsed || undefined}
        data-change-reading={trailReading || undefined}
        style={{ colorScheme: "var(--of-color-scheme)" }}
      >
        <aside className={styles.side} aria-label="工作台导航">
          <div className={styles.sideHead}>
            <Tooltip
              side="right"
              content={`${collapsed ? "展开侧栏" : "收起侧栏"}  ⌘\\`}
            >
              <button
                type="button"
                className={styles.logo}
                onClick={toggle}
                aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
                aria-expanded={!collapsed}
                aria-keyshortcuts="Meta+Backslash Control+Backslash"
              >
                <BrandMark size={24} label="OpenFolio" />
                <span className={styles.wordmark} aria-hidden="true">
                  OpenFolio
                </span>
              </button>
            </Tooltip>
          </div>
          <div className={styles.full} inert={collapsed}>
            <nav className={styles.sideNav} aria-label="模块导航">
              {navLink(NAV[0], "full")}
              {signedIn && personal.connection && (
                <div className={styles.group}>
                  <RepoMenu variant="side" />
                  {NAV.slice(1).map((n) => navLink(n, "full"))}
                </div>
              )}
            </nav>
            {signedIn && (
              <div className={styles.foot}>
                <AccountMenu active={module === "connections"} />
              </div>
            )}
          </div>
          <div className={styles.rail} inert={!collapsed}>
            <nav className={styles.capsule} aria-label="模块导航">
              {NAV.map((n) => navLink(n, "rail"))}
            </nav>
            {signedIn && (
              <div className={styles.railFoot}>
                <AccountMenu compact active={module === "connections"} />
              </div>
            )}
          </div>
        </aside>
        <main className={styles.surface} id="main" tabIndex={-1}>
          <header className={styles.toolbar}>
            <div className={styles.tbLeft}>
              {trailReading ? null : reading && personal.connection ? (
                <RepoMenu variant="toolbar" />
              ) : (
                <span className={styles.tbBrand}>
                  <BrandMark size={22} />
                </span>
              )}
              <div className={styles.slot} ref={leftSlot} />
            </div>
            <div className={styles.tbRight}>
              <div className={styles.slot} ref={rightSlot} />
              {reading && personal.connection && <SyncStatus module={module} />}
              {signedIn && !trailReading && (
                <span className={styles.tbAccount}>
                  <AccountMenu compact active={module === "connections"} />
                </span>
              )}
            </div>
          </header>
          <div className={styles.body}>
            {banners}
            {children}
          </div>
        </main>
        <nav className={styles.mobileNav} aria-label="模块导航">
          {NAV.map((n) => navLink(n, "mobile"))}
        </nav>
        {message && (
          <div className={styles.toast} role="status">
            <span>{message}</span>
            <IconButton
              aria-label="关闭提示"
              size="sm"
              onClick={() => notice("")}
            >
              <X />
            </IconButton>
          </div>
        )}
      </div>
    </ToolbarSlotContext.Provider>
  );
}

function RepoMenu({ variant }: { variant: "side" | "toolbar" }) {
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
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className={variant === "side" ? styles.repoSwitch : styles.tbRepo}
          aria-label={current ? `当前仓库：${current}，切换仓库` : "选择仓库"}
        >
          <Avatar
            name={name || "?"}
            shape="square"
            size={variant === "side" ? undefined : "sm"}
          />
          {variant === "side" ? (
            <span className={styles.stack}>
              <strong>{name || "选择仓库"}</strong>
              {owner && <small>{owner}</small>}
            </span>
          ) : (
            <span className={styles.clamp}>{name || "选择仓库"}</span>
          )}
          {variant === "side" ? (
            <ChevronsUpDown
              size={14}
              className={styles.faint}
              aria-hidden="true"
            />
          ) : (
            <ChevronDown
              size={14}
              className={styles.faint}
              aria-hidden="true"
            />
          )}
        </button>
      </MenuTrigger>
      <MenuContent aria-label="切换仓库" className={styles.wideMenu}>
        <MenuLabel>切换仓库</MenuLabel>
        <MenuRadioGroup
          value={projectId}
          onValueChange={(key) => selectRepository(key)}
        >
          {projects.map((p) => (
            <MenuRadioItem key={p.id} value={p.id}>
              <Avatar
                name={p.name.split("/").pop() ?? p.name}
                shape="square"
                size="sm"
              />
              <span className={styles.clamp}>{p.name}</span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onSelect={() => nav({ m: "home", doc: null, trail: null })}>
          <House aria-hidden="true" />
          所有仓库
        </MenuItem>
      </MenuContent>
    </Menu>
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

  const trigger = (
    <button
      type="button"
      className={compact ? styles.accountCompact : styles.accountButton}
      data-active={active || undefined}
      aria-label={`账号：${username}`}
    >
      <Avatar name={username || "?"} size="md" />
      {!compact && (
        <>
          <span className={styles.stack}>
            <strong>{username}</strong>
            <small>{connection?.label ?? "尚未选择 Token"}</small>
          </span>
          <ChevronsUpDown
            size={14}
            className={styles.faint}
            aria-hidden="true"
          />
        </>
      )}
    </button>
  );

  return (
    <Menu>
      {compact ? (
        <Tooltip side="right" content="账号">
          <MenuTrigger asChild>{trigger}</MenuTrigger>
        </Tooltip>
      ) : (
        <MenuTrigger asChild>{trigger}</MenuTrigger>
      )}
      <MenuContent
        aria-label="账号"
        side={compact ? "right" : "top"}
        align={compact ? "end" : "start"}
        className={styles.wideMenu}
      >
        <div className={styles.menuHead}>
          <Avatar name={username || "?"} size="lg" />
          <span className={styles.stack}>
            <strong>{username}</strong>
            <small>OpenFolio 账号</small>
          </span>
        </div>
        <MenuSeparator />
        <MenuLabel>使用的 Token</MenuLabel>
        {personal.session?.connections.length ? (
          <MenuRadioGroup
            value={connection?.id ?? ""}
            onValueChange={(id) =>
              void switchTo(id).then(
                (error) => error && notice(`切换失败：${error}`),
              )
            }
          >
            {personal.session.connections.map((c) => (
              <MenuRadioItem key={c.id} value={c.id} disabled={!!busy}>
                <KeyRound aria-hidden="true" />
                <span className={styles.stack}>
                  <span>{c.label}</span>
                  <small>@{c.identity.login}</small>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        ) : (
          <p className={styles.menuNote}>尚未绑定 Token。</p>
        )}
        <MenuItem onSelect={() => nav({ m: "connections", doc: null })}>
          <Settings aria-hidden="true" />
          账号与 Token
        </MenuItem>
        <MenuSeparator />
        <MenuLabel>外观</MenuLabel>
        <MenuRadioGroup
          value={theme}
          onValueChange={(v) => setTheme(v as "light" | "dark")}
        >
          <MenuRadioItem value="light">
            <Sun aria-hidden="true" />
            浅色
          </MenuRadioItem>
          <MenuRadioItem value="dark">
            <Moon aria-hidden="true" />
            深色
          </MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem
          disabled={!!busy}
          onSelect={() =>
            void logout().then((error) => error && notice(`退出失败：${error}`))
          }
        >
          <LogOut aria-hidden="true" />
          退出登录
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function SyncStatus({ module }: { module: Module }) {
  const { data, loading, refreshing, error, errorCode, refresh, q, nav } =
    useWorkspace();
  const personal = usePersonal();
  const online = useOnline();
  const status = syncStatus({ online, loading, refreshing, error, errorCode });
  const branch =
    module === "trails"
      ? data?.documentStorage.branch
      : data?.integrationBranch;
  const commit =
    module === "trails" ? data?.documentStorage.commit : data?.codeCommit;
  const capturedAt = data ? new Date(data.capturedAt) : null;
  const time = data
    ? new Date(data.capturedAt).toLocaleString("zh-CN", { hour12: false })
    : "尚未读取";
  const label = status.tone === "ok" ? "上次更新" : status.label;
  const busy = loading || refreshing;

  return (
    <div className={styles.syncControls}>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={styles.sync}
            data-tone={status.tone}
            aria-label={`同步状态：${label}，${time}`}
          >
            <span className={styles.syncDot} aria-hidden="true" />
            <span className={styles.syncInfo}>
              <span className={styles.syncLabel}>{label}</span>
              {data && capturedAt ? (
                <time dateTime={data.capturedAt} title={`上次更新：${time}`}>
                  <span className={styles.syncDate}>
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
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="读取来源"
          align="end"
          className={styles.syncPop}
        >
          <strong className={styles.popTitle}>读取来源</strong>
          <dl className={styles.kv}>
            <dt>代码仓库</dt>
            <dd>{data?.projectName ?? q.fullName ?? "—"}</dd>
            <dt>集成分支</dt>
            <dd>
              <code>{data?.integrationBranch ?? q.integrationBranch ?? "—"}</code>
              {data?.codeCommit && (
                <>
                  {" "}
                  <code>{data.codeCommit.slice(0, 7)}</code>
                </>
              )}
            </dd>
            {data?.documentStorage && (
              <>
                <dt>文档仓库</dt>
                <dd>
                  <code>{data.documentStorage.branch}</code>
                  {data.documentStorage.commit && (
                    <>
                      {" "}
                      <code>{data.documentStorage.commit.slice(0, 7)}</code>
                    </>
                  )}
                </dd>
              </>
            )}
            <dt>当前来源</dt>
            <dd>
              <code>{branch ?? "待读取"}</code>{" "}
              {commit && <code>{commit.slice(0, 7)}</code>} {time}
            </dd>
            <dt>Token</dt>
            <dd>{personal.connection?.label ?? "未选择"}</dd>
          </dl>
          {status.detail && (
            <p className={styles.popNote} data-tone={status.tone}>
              <TriangleAlert size={15} aria-hidden="true" />
              <span>{status.detail}</span>
            </p>
          )}
          {data?.documentStorage.message && (
            <p className={styles.popNote} data-tone="error">
              <TriangleAlert size={15} aria-hidden="true" />
              <span>{data.documentStorage.message}</span>
            </p>
          )}
          {status.tone === "error" && (
            <div className={styles.popActions}>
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
      <IconButton
        size="sm"
        tooltip
        aria-label={busy ? "正在读取中心仓库" : "刷新中心仓库"}
        disabled={!personal.connection || busy}
        onClick={() => void refresh()}
      >
        <RefreshCw
          className={busy ? styles.spin : undefined}
          aria-hidden="true"
        />
      </IconButton>
    </div>
  );
}
