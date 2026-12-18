"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ListTree,
  PanelLeftClose,
  PanelLeftOpen,
  Type,
} from "lucide-react";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@open-folio/ui/components/ui/sheet";
import { Switch } from "@open-folio/ui/components/ui/switch";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import type { Heading } from "@/lib/model";
import { useSavedScroll } from "./context";
import { OverflowTooltip } from "./overflow-tooltip";
import { ToolbarSlot } from "./toolbar-slot";
import { useMediaQuery } from "./use-media";

type Preferences = { size: "normal" | "large"; focus: boolean };
const preferenceKey = "openfolio.reading";

function TocLink({
  heading,
  isCurrent,
  onSelect,
}: {
  heading: Heading;
  isCurrent: boolean;
  onSelect: (id: string) => void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  return (
    <OverflowTooltip
      label={heading.text}
      textRef={textRef}
      side="left"
      render={
        <a
          href={`#${encodeURIComponent(heading.id)}`}
          aria-current={isCurrent ? "location" : undefined}
          style={{ paddingLeft: 10 + Math.max(0, heading.depth - 2) * 12 }}
          onClick={(event) => {
            event.preventDefault();
            onSelect(heading.id);
          }}
          className={cn(
            "flex min-w-0 items-center border-l-[1.5px] py-1 pr-2.5 text-[12.5px] leading-normal no-underline transition-colors hover:text-foreground",
            isCurrent
              ? "border-primary text-foreground"
              : "border-border text-foreground-secondary",
          )}
        >
          <span ref={textRef} className="min-w-0 flex-1 truncate">
            {heading.text}
          </span>
        </a>
      }
    />
  );
}

export function Reader({
  pane,
  paneLabel,
  paneTitle,
  current,
  headings = [],
  pageKey,
  anchor,
  onAnchor,
  ready = true,
  layout = "prose",
  readingControls = true,
  children,
}: {
  pane: ReactNode;
  paneLabel: string;
  paneTitle: string;
  current?: { icon: ReactNode; title: string };
  headings?: Heading[];
  pageKey: string;
  anchor?: string;
  onAnchor: (id: string) => void;
  ready?: boolean;
  layout?: "prose" | "wide" | "canvas" | "bleed";
  readingControls?: boolean;
  children: ReactNode;
}) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  const fullToc = useMediaQuery("(min-width: 1280px)");
  const [preferences, setPreferences] = useState<Preferences>({
    size: "normal",
    focus: false,
  });
  const [hidden, setHidden] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [active, setActive] = useState("");
  const paneId = useId();
  const switcher = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const switcherPanel = useRef<HTMLDivElement>(null);
  const tocTrigger = useRef<HTMLButtonElement>(null);
  const article = useRef<HTMLElement>(null);
  const paneNavigated = useRef(false);
  const paneExpanded = useRef(false);
  const paneActionTriggered = useRef(false);
  const tocNavigated = useRef(false);
  const headingFocus = useRef("");

  const scroll = useSavedScroll(
    `${pageKey}.${ready ? "loaded" : "pending"}`,
    anchor,
  );
  const previousPage = useRef(pageKey);
  useEffect(() => {
    if (previousPage.current === pageKey) return;
    previousPage.current = pageKey;
    const frame = requestAnimationFrame(() =>
      article.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [pageKey]);

  useEffect(() => {
    try {
      const value = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      if (value) {
        setPreferences({
          size: value.size === "large" ? "large" : "normal",
          focus: value.focus === true,
        });
      }
    } catch {}
  }, []);

  const update = (patch: Partial<Preferences>) =>
    setPreferences((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(preferenceKey, JSON.stringify(next));
      } catch {}
      return next;
    });

  const signature = headings.map((h) => h.id).join("\n");
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    let frame = 0;
    const updateActive = () => {
      const inset =
        parseFloat(getComputedStyle(element).scrollPaddingTop) || 76;
      const top = element.getBoundingClientRect().top + inset;
      const items = Array.from(
        element.querySelectorAll<HTMLElement>(
          "h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]",
        ),
      );
      let id = items[0]?.id ?? "";
      for (const item of items) {
        if (item.getBoundingClientRect().top <= top + 24) id = item.id;
      }
      if (
        items.length &&
        element.scrollTop > 0 &&
        element.scrollTop + element.clientHeight >= element.scrollHeight - 4
      ) {
        id = items.at(-1)!.id;
      }
      setActive(id);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateActive);
    };
    schedule();
    element.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    if (article.current) observer.observe(article.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [pageKey, ready, signature, preferences.size, scroll]);

  const focusHeading = () => {
    const id = headingFocus.current;
    headingFocus.current = "";
    requestAnimationFrame(() => {
      const target = id
        ? scroll.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
        : article.current;
      if (target) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    });
  };

  const selectHeading = (id: string) => {
    scroll.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
      ?.scrollIntoView({ block: "start" });
    headingFocus.current = id;
    onAnchor(id);
    if (tocOpen) {
      tocNavigated.current = true;
      setTocOpen(false);
    } else {
      focusHeading();
    }
  };

  const toc = (
    <nav aria-label="本页目录" className="flex flex-col">
      {headings.map((h) => (
        <TocLink
          key={h.id}
          heading={h}
          isCurrent={active === h.id}
          onSelect={selectHeading}
        />
      ))}
    </nav>
  );

  const resolvedLayout = layout;
  const hidePane = hidden || (readingControls && preferences.focus);
  const hideToc =
    !headings.length ||
    (readingControls && preferences.focus) ||
    resolvedLayout !== "prose";
  const collapsed = !desktop || hidePane;
  useEffect(() => {
    if (!collapsed) setSwitcherOpen(false);
  }, [collapsed]);

  const collapse = () => {
    setHidden(true);
    requestAnimationFrame(() =>
      switcher.current?.focus({ preventScroll: true }),
    );
  };
  const expand = () => {
    paneExpanded.current = true;
    setSwitcherOpen(false);
    setHidden(false);
    if (readingControls && preferences.focus) update({ focus: false });
  };

  const closePaneForLink = (event: React.MouseEvent) => {
    const target = event.target as Element;
    if (target.closest("button[data-pane-action]")) {
      paneActionTriggered.current = true;
      setSwitcherOpen(false);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (target.closest("a, button[data-nav-item]")) {
      paneNavigated.current = true;
      setSwitcherOpen(false);
    }
  };

  const location = current?.title ?? paneTitle;

  return (
    <>
      {collapsed && (
        <ToolbarSlot side="left">
          <span
            data-crumb=""
            className="flex min-w-0 items-center gap-2 max-[360px]:gap-1"
          >
            <span
              data-crumb-separator=""
              aria-hidden="true"
              className="shrink-0 text-[13px] leading-none text-foreground-subtle"
            >
              /
            </span>
            <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
              <PopoverTrigger
                render={
                  <button
                    ref={switcher}
                    type="button"
                    aria-label={`${paneLabel}：${location}`}
                    className="flex h-7 max-w-[280px] min-w-0 items-center gap-1.5 rounded-lg border-0 bg-transparent px-2.5 text-[13px] leading-normal font-medium text-foreground transition-colors duration-120 hover:bg-accent data-[popup-open]:bg-accent max-[760px]:max-w-[180px] max-[360px]:gap-1 max-[360px]:px-1 [&>svg:first-child]:size-[15px] [&>svg:first-child]:shrink-0 [&>svg:first-child]:text-foreground-secondary max-[360px]:[&>svg:first-child]:hidden"
                  />
                }
              >
                {current?.icon}
                <span className="min-w-0 truncate">{location}</span>
                <ChevronDown
                  size={14}
                  strokeWidth={1.5}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              </PopoverTrigger>
              <PopoverContent
                ref={switcherPanel}
                aria-label={paneLabel}
                align="start"
                className="max-h-[min(560px,var(--available-height,calc(100dvh-24px)))] w-[min(300px,calc(100vw-16px))] gap-0 overflow-auto px-2 pt-1.5 pb-2.5"
                onClick={closePaneForLink}
                initialFocus={() => {
                  const panel = switcherPanel.current;
                  const item =
                    panel?.querySelector<HTMLElement>("[aria-current]") ??
                    panel?.querySelector<HTMLElement>("a[href]");
                  if (!item) return true;
                  requestAnimationFrame(() =>
                    item.scrollIntoView({ block: "nearest" }),
                  );
                  return item;
                }}
                finalFocus={() => {
                  if (paneActionTriggered.current) {
                    paneActionTriggered.current = false;
                    return false;
                  }
                  if (paneExpanded.current) {
                    paneExpanded.current = false;
                    return collapseButton.current ?? true;
                  }
                  if (paneNavigated.current) {
                    paneNavigated.current = false;
                    return article.current ?? true;
                  }
                  return true;
                }}
              >
                <div className="flex h-9 items-center gap-1.5 pr-0.5 pl-2.5 text-[12.5px] text-foreground-secondary">
                  <strong className="flex-1 truncate font-semibold">
                    {paneTitle}
                  </strong>
                  {desktop && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="展开目录"
                            onClick={expand}
                          />
                        }
                      >
                        <PanelLeftOpen strokeWidth={1.5} aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>展开目录</TooltipContent>
                    </Tooltip>
                  )}
                </div>
                {pane}
              </PopoverContent>
            </Popover>
          </span>
        </ToolbarSlot>
      )}

      <ToolbarSlot side="right">
        {headings.length > 0 && (!fullToc || hideToc) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={tocTrigger}
                  variant="ghost"
                  size="icon-sm"
                  aria-label="本页目录"
                  onClick={() => setTocOpen(true)}
                />
              }
            >
              <ListTree aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>本页目录</TooltipContent>
          </Tooltip>
        )}
        {readingControls && (
          <Popover>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="阅读设置"
                      />
                    }
                  />
                }
              >
                <Type aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>阅读设置</TooltipContent>
            </Tooltip>
            <PopoverContent
              aria-label="阅读设置"
              align="end"
              className="w-[300px] gap-2"
            >
              <PopoverTitle>阅读设置</PopoverTitle>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <span>字号</span>
                <ToggleGroup
                  variant="segmented"
                  size="sm"
                  aria-label="字号"
                  value={[preferences.size]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "normal" || value === "large") {
                      update({ size: value });
                    }
                  }}
                >
                  <ToggleGroupItem value="normal">标准</ToggleGroupItem>
                  <ToggleGroupItem value="large">较大</ToggleGroupItem>
                </ToggleGroup>
              </div>
              {desktop && (
                <>
                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <span>专注阅读</span>
                    <Switch
                      aria-label="专注阅读"
                      checked={preferences.focus}
                      onCheckedChange={(focus) => update({ focus })}
                    />
                  </div>
                  <p className="m-0 text-xs text-muted-foreground">
                    专注阅读收起目录，只保留正文。
                  </p>
                </>
              )}
            </PopoverContent>
          </Popover>
        )}
      </ToolbarSlot>

      <div
        data-pane-hidden={hidePane || undefined}
        data-toc-hidden={hideToc || undefined}
        data-size={preferences.size}
        data-wide={resolvedLayout !== "prose" || undefined}
        data-layout={resolvedLayout}
        className={cn(
          "grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] text-foreground",
          "[--pane-width:236px] [--toc-width:208px]",
          hidePane && "[--pane-width:0px]",
          hideToc && "[--toc-width:0px]",
          "max-[1279px]:[--toc-width:0px] max-[1023px]:[--pane-width:0px]",
          "grid-cols-[var(--pane-width)_minmax(0,1fr)_var(--toc-width)]",
        )}
      >
        <aside
          aria-label={paneLabel}
          id={paneId}
          className={cn(
            "col-start-1 row-start-1 min-w-0 overflow-auto max-[1023px]:hidden",
            hidePane
              ? "invisible border-0 p-0"
              : "border-r-[0.5px] border-border pt-[calc(var(--bar-h)+4px)] pr-2.5 pb-6 pl-3",
          )}
        >
          <div className="flex h-9 items-center gap-1.5 pr-0.5 pl-2.5 text-[12.5px] text-foreground-secondary">
            <strong className="flex-1 truncate font-semibold">
              {paneTitle}
            </strong>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    ref={collapseButton}
                    variant="ghost"
                    size="icon-sm"
                    aria-label="收起目录"
                    aria-controls={paneId}
                    onClick={collapse}
                  />
                }
              >
                <PanelLeftClose strokeWidth={1.5} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>收起目录</TooltipContent>
            </Tooltip>
          </div>
          {pane}
        </aside>

        <div
          ref={scroll}
          role="region"
          aria-label="阅读正文"
          className={cn(
            "col-start-2 row-start-1 min-h-0 min-w-0 pt-[var(--bar-h)]",
            resolvedLayout === "bleed"
              ? "relative flex flex-col overflow-hidden"
              : "overflow-auto overscroll-contain [scroll-padding-top:calc(var(--bar-h)+24px)]",
          )}
        >
          <article
            ref={article}
            tabIndex={-1}
            className={cn(
              "outline-none",
              resolvedLayout === "bleed"
                ? "relative flex min-h-0 w-full flex-1 flex-col"
                : resolvedLayout === "canvas"
                  ? "w-full max-w-none px-6 pt-5 pb-12 max-[760px]:px-4 max-[760px]:pb-[calc(100px+env(safe-area-inset-bottom))]"
                  : cn(
                      "mx-auto px-12 pt-6.5 pb-30 max-[1279px]:px-9 max-[760px]:px-5 max-[760px]:pt-5.5 max-[760px]:pb-[calc(110px+env(safe-area-inset-bottom))] max-[360px]:px-4",
                      resolvedLayout === "wide"
                        ? "max-w-[1280px] min-[1720px]:max-w-[1440px]"
                        : "max-w-[820px] min-[1440px]:max-w-[920px] min-[1720px]:max-w-[1080px]",
                    ),
            )}
          >
            {children}
          </article>
        </div>

        {!!headings.length && !hideToc && (
          <aside className="col-start-3 row-start-1 min-w-0 overflow-auto pt-[calc(var(--bar-h)+34px)] pr-4 pb-6 pl-1 max-[1279px]:hidden">
            <div className="px-2.5 pb-1.5 text-xs font-semibold text-muted-foreground">
              本页目录
            </div>
            {toc}
          </aside>
        )}
      </div>

      <Sheet open={tocOpen} onOpenChange={setTocOpen}>
        <SheetContent
          aria-describedby={undefined}
          className="w-[min(380px,calc(100vw-24px))] max-[760px]:max-h-[90dvh] max-[760px]:w-full"
          finalFocus={() => {
            if (tocNavigated.current) {
              tocNavigated.current = false;
              focusHeading();
              return false;
            }
            return tocTrigger.current ?? true;
          }}
        >
          <SheetHeader>
            <SheetTitle>本页目录</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-auto px-5 pb-6">{toc}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
