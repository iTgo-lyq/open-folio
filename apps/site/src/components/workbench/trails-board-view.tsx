import {
  ArrowUpRight,
  Bot,
  Files,
  GitBranch,
  GitPullRequest,
  Kanban,
  LayoutList,
} from "lucide-react";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { avatarHueStyle, initialOf } from "@open-folio/ui/lib/avatar-hue";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang, ShowcaseTab } from "../../data/meta";
import {
  WORKBENCH_DEMO,
  type DemoChangeCard,
  type DemoPr,
} from "../../data/workbench-demo";
import { WorkbenchShell } from "./workbench-shell";

export function CompactPrStats({ pr }: { pr: DemoPr }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
      <span className="inline-flex items-center gap-0.5">
        <Files size={11} aria-hidden="true" />
        {pr.changedFiles}
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="text-success">+{pr.additions}</span>
        <span className="text-destructive">-{pr.deletions}</span>
      </span>
    </span>
  );
}

export function TintedAvatars({ names }: { names: string[] }) {
  return (
    <span className="inline-flex items-center -space-x-1">
      {names.map((name) => (
        <span
          key={name}
          style={avatarHueStyle(name)}
          className="of-avatar-tint inline-flex size-5 items-center justify-center rounded-full text-[10px] font-semibold ring-1 ring-background"
          title={name}
        >
          {initialOf(name)}
        </span>
      ))}
    </span>
  );
}

const STAGE_INDEX: Record<DemoChangeCard["stage"], number> = {
  discuss: 0,
  execute: 1,
  accept: 2,
  "pending-merge": 3,
};

function StageDots({ stage }: { stage: DemoChangeCard["stage"] }) {
  const activeIdx = STAGE_INDEX[stage];
  return (
    <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
      {[0, 1, 2, 3].map((idx) => (
        <i
          key={idx}
          className={cn(
            "block size-1.5 rounded-full",
            idx < activeIdx && "bg-success",
            idx === activeIdx &&
              (stage === "pending-merge" ? "bg-warning" : "bg-primary"),
            idx > activeIdx && "bg-border",
          )}
        />
      ))}
    </span>
  );
}

export function TrailsBoardView({
  lang,
  onSelectTab,
  onInspectTrail,
  captureMode = false,
}: {
  lang: Lang;
  onSelectTab?: (tab: ShowcaseTab) => void;
  onInspectTrail?: () => void;
  captureMode?: boolean;
}) {
  const { board } = WORKBENCH_DEMO[lang];

  return (
    <WorkbenchShell
      lang={lang}
      activeTab="trails"
      onSelectTab={onSelectTab}
      captureMode={captureMode}
      toolbarRight={
        <>
          <div className="flex items-center gap-3">
            <span className="text-[15px] font-semibold tracking-tight text-foreground">
              {board.heading}
            </span>
            <div className="inline-flex rounded-md bg-muted p-0.5 text-xs">
              <span className="rounded-sm bg-background px-2 py-0.5 font-medium text-foreground shadow-xs">
                {board.activeTab} (5)
              </span>
              <span className="px-2 py-0.5 text-muted-foreground">
                {board.archivedTab}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-md bg-muted p-0.5 text-xs">
              <span className="inline-flex items-center gap-1 rounded-sm bg-background px-2 py-0.5 font-medium text-foreground shadow-xs">
                <Kanban size={12} aria-hidden="true" />
                {board.viewBoard}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-muted-foreground">
                <LayoutList size={12} aria-hidden="true" />
                {board.viewList}
              </span>
            </div>
          </div>
        </>
      }
    >
      <div className="grid min-w-[780px] grid-cols-4 gap-3 p-4">
        {board.columns.map((col) => {
          const cards = board.cards.filter((c) => c.stage === col.id);
          return (
            <div
              key={col.id}
              className="flex flex-col gap-2.5 rounded-xl bg-surface-subtle p-2.5 site-hairline"
            >
              <div className="flex items-center justify-between px-1 py-0.5">
                <span className="text-xs font-semibold text-foreground-secondary">
                  {col.label}
                </span>
                <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                  {cards.length}
                </span>
              </div>

              <div className="flex flex-col gap-2">
                {cards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onInspectTrail?.()}
                    className="group flex w-full cursor-pointer flex-col gap-2 rounded-lg bg-background p-3 text-left shadow-xs transition-colors hover:bg-control-hover"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StageDots stage={card.stage} />
                      {card.urgency && (
                        <Badge
                          variant={
                            card.urgency === "urgent"
                              ? "destructive"
                              : "warning"
                          }
                          className="h-4 px-1.5 text-[10.5px]"
                        >
                          {board.urgencyLabels[card.urgency]}
                        </Badge>
                      )}
                      {card.agentWorking && (
                        <Badge
                          variant="accent"
                          className="h-4 gap-1 px-1.5 text-[10.5px]"
                        >
                          <Bot
                            size={10}
                            className="agent-dot-pulse"
                            aria-hidden="true"
                          />
                          {board.agentWorkingLabel}
                        </Badge>
                      )}
                    </div>

                    <div className="text-[13px] font-semibold leading-snug text-foreground group-hover:text-primary-text">
                      {card.title}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {card.id}
                      </span>
                      {card.submodules && (
                        <Badge
                          variant="outline"
                          className="h-4 gap-0.5 px-1 text-[10px] font-normal"
                        >
                          <GitBranch size={9} aria-hidden="true" />
                          {board.submoduleLabel(card.submodules)}
                        </Badge>
                      )}
                    </div>

                    {card.pr && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <Badge
                          variant={
                            card.pr.state === "open"
                              ? "accent"
                              : card.pr.state === "merged"
                                ? "success"
                                : "secondary"
                          }
                          className="h-4.5 gap-1 px-1.5 font-mono text-[10.5px]"
                        >
                          <GitPullRequest size={10} aria-hidden="true" />
                          #{card.pr.number} {board.prStateLabels[card.pr.state]}
                          <ArrowUpRight size={10} aria-hidden="true" />
                        </Badge>
                        <CompactPrStats pr={card.pr} />
                      </div>
                    )}

                    <div className="mt-0.5 flex items-center justify-between border-t-[0.5px] border-border pt-2">
                      <TintedAvatars names={card.collaborators} />
                      <span className="text-[11px] text-muted-foreground">
                        {card.updatedAt}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </WorkbenchShell>
  );
}
