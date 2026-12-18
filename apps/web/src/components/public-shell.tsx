"use client";
import { useCallback, useState, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { useTheme } from "./theme";
import { ToolbarSlotContext, type ToolbarSlots } from "./toolbar-slot";

export function PublicShell({
  title,
  titleHref,
  label,
  actions,
  children,
}: {
  title: string;
  titleHref?: string;
  label?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [theme, setTheme] = useTheme();
  const [slots, setSlots] = useState<ToolbarSlots>({ left: null, right: null });
  const left = useCallback(
    (node: HTMLDivElement | null) =>
      setSlots((prev) => (prev.left === node ? prev : { ...prev, left: node })),
    [],
  );
  const right = useCallback(
    (node: HTMLDivElement | null) =>
      setSlots((prev) =>
        prev.right === node ? prev : { ...prev, right: node },
      ),
    [],
  );

  return (
    <ToolbarSlotContext.Provider value={slots}>
      <div className="flex h-dvh flex-col bg-window p-2 text-[13.5px] leading-normal text-foreground antialiased max-[760px]:p-0">
        <main
          id="main"
          tabIndex={-1}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-background shadow-surface outline-none max-[760px]:rounded-none max-[760px]:shadow-none"
        >
          <header
            aria-label="公开阅读工具栏"
            className="of-glass-bar absolute inset-x-0 top-0 z-10 flex h-[var(--bar-h)] items-center gap-2 border-b-[0.5px] border-border pr-3 pl-3.5 max-[760px]:pr-2 max-[760px]:pl-2.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
              {titleHref ? (
                <a
                  href={titleHref}
                  aria-label={`在工作台打开 ${title}`}
                  title={`在工作台打开 ${title}`}
                  className="inline-flex min-w-0 shrink-0 items-center gap-2 text-foreground no-underline hover:text-primary-text"
                >
                  <span className="inline-flex shrink-0 items-center text-foreground">
                    <BrandMark size={22} />
                  </span>
                  <span className="max-w-[220px] truncate text-[13.5px] font-semibold max-[760px]:hidden">
                    {title}
                  </span>
                </a>
              ) : (
                <span
                  title={title}
                  className="inline-flex min-w-0 shrink-0 items-center gap-2 text-foreground"
                >
                  <span className="inline-flex shrink-0 items-center text-foreground">
                    <BrandMark size={22} label="OpenFolio" />
                  </span>
                  <span className="max-w-[220px] truncate text-[13.5px] font-semibold max-[760px]:hidden">
                    {title}
                  </span>
                </span>
              )}
              {label && (
                <Badge variant="secondary" className="shrink-0 max-[480px]:hidden">
                  {label}
                </Badge>
              )}
              <div className="contents" ref={left} />
            </div>

            <div className="flex flex-none items-center gap-1">
              <div className="contents" ref={right} />
              {actions}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={theme === "dark" ? "切换浅色外观" : "切换深色外观"}
                      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                    />
                  }
                >
                  {theme === "dark" ? (
                    <Sun aria-hidden="true" />
                  ) : (
                    <Moon aria-hidden="true" />
                  )}
                </TooltipTrigger>
                <TooltipContent>
                  {theme === "dark" ? "切换浅色外观" : "切换深色外观"}
                </TooltipContent>
              </Tooltip>
            </div>
          </header>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>
      </div>
    </ToolbarSlotContext.Provider>
  );
}
