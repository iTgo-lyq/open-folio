import type { ReactNode } from "react";
import {
  BookOpen,
  ChevronsUpDown,
  GitPullRequest,
  House,
  Layers,
} from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang, ShowcaseTab } from "../../data/meta";
import { WORKBENCH_DEMO } from "../../data/workbench-demo";

export function WorkbenchShell({
  lang,
  activeTab,
  onSelectTab,
  toolbarRight,
  children,
  captureMode = false,
}: {
  lang: Lang;
  activeTab: ShowcaseTab;
  onSelectTab?: (tab: ShowcaseTab) => void;
  toolbarRight?: ReactNode;
  children: ReactNode;
  captureMode?: boolean;
}) {
  const data = WORKBENCH_DEMO[lang];
  const activeNav = activeTab === "specs" ? "specs" : "trails";

  return (
    <div
      className={cn(
        "overflow-hidden rounded-2xl bg-window text-foreground",
        captureMode ? "rounded-xl site-hairline" : "site-stage-frame",
      )}
    >
      <div className="flex min-h-[540px] flex-col md:flex-row">
        <aside className="flex shrink-0 items-center justify-between border-b-[0.5px] border-border bg-sidebar px-3 py-2.5 md:w-[196px] md:flex-col md:items-stretch md:justify-start md:border-r-[0.5px] md:border-b-0 md:px-2.5 md:py-3">
          <div className="flex items-center gap-2 px-1.5">
            <BrandMark size={19} />
            <span className="text-[14px] font-semibold tracking-tight text-foreground">
              OpenFolio
            </span>
          </div>

          <div className="hidden md:mt-3.5 md:block">
            <div className="flex items-center justify-between rounded-lg bg-control-bg px-2.5 py-1.5 text-xs font-medium text-foreground shadow-xs">
              <span className="truncate font-mono text-[11.5px]">
                {data.repoName}
              </span>
              <ChevronsUpDown
                size={12}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </div>
          </div>

          <nav
            aria-label="Workbench navigation"
            className="flex items-center gap-1 md:mt-3 md:flex-col md:items-stretch"
          >
            <div className="hidden items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-muted-foreground md:flex">
              <House size={14} aria-hidden="true" />
              <span>{data.navLabels.repos}</span>
            </div>
            <button
              type="button"
              onClick={() => onSelectTab?.("specs")}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                activeNav === "specs"
                  ? "bg-fill-selected text-foreground"
                  : "text-foreground-secondary hover:bg-accent hover:text-foreground",
              )}
            >
              <BookOpen size={14} aria-hidden="true" />
              <span>{data.navLabels.specs}</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectTab?.("trails")}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                activeNav === "trails"
                  ? "bg-fill-selected text-foreground"
                  : "text-foreground-secondary hover:bg-accent hover:text-foreground",
              )}
            >
              <GitPullRequest size={14} aria-hidden="true" />
              <span>{data.navLabels.trails}</span>
              <span className="ml-auto hidden rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-semibold text-primary-text md:inline">
                5
              </span>
            </button>
            <div className="hidden items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-muted-foreground md:flex">
              <Layers size={14} aria-hidden="true" />
              <span>{data.navLabels.prototypes}</span>
            </div>
          </nav>

          <div className="mt-auto hidden pt-4 md:block">
            <div className="flex items-center justify-between rounded-lg px-2.5 py-2 text-[11.5px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 text-foreground-secondary">
                <span className="size-1.5 rounded-full bg-success" />
                {data.syncLabel}
              </span>
              <span className="font-mono text-[10.5px] text-muted-foreground">
                {data.branch}
              </span>
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col p-2 sm:p-2.5">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background shadow-surface">
            {toolbarRight && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b-[0.5px] border-border px-4 py-2.5">
                {toolbarRight}
              </div>
            )}
            <div className="flex-1 overflow-x-auto">{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
