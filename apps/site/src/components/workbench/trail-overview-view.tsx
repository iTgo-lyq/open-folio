import { useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  FileCode2,
  FileText,
  GitBranch,
  GitPullRequest,
  Globe,
  Link2,
  Sparkles,
} from "lucide-react";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang, ShowcaseTab } from "../../data/meta";
import { WORKBENCH_DEMO } from "../../data/workbench-demo";
import { CompactPrStats, TintedAvatars } from "./trails-board-view";
import { WorkbenchShell } from "./workbench-shell";

export function TrailOverviewView({
  lang,
  onSelectTab,
  captureMode = false,
}: {
  lang: Lang;
  onSelectTab?: (tab: ShowcaseTab) => void;
  captureMode?: boolean;
}) {
  const demo = WORKBENCH_DEMO[lang];
  const { overview } = demo;
  const prLabels = demo.board.prStateLabels;
  const [selectedFile, setSelectedFile] = useState(overview.docs[0].file);
  const activeDoc =
    overview.docs.find((d) => d.file === selectedFile) ?? overview.docs[0];
  const change = overview.activeChange;

  return (
    <WorkbenchShell
      lang={lang}
      activeTab="overview"
      onSelectTab={onSelectTab}
      captureMode={captureMode}
      toolbarRight={
        <>
          <div className="flex items-center gap-2 text-xs text-foreground-secondary">
            <Globe size={13} className="text-primary-text" aria-hidden="true" />
            <span>{overview.shareBanner}</span>
          </div>
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-control-bg px-2 text-xs font-medium text-foreground-secondary shadow-xs">
              <FileCode2 size={12} />
              {overview.agentLinkBtn}
            </span>
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-secondary px-2 text-xs font-medium text-secondary-foreground">
              <Link2 size={12} />
              {overview.copyLinkBtn}
            </span>
          </div>
        </>
      }
    >
      <div className="grid min-h-[480px] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_236px]">
        <div className="flex min-w-0 flex-col gap-4 p-5 sm:p-6">
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="accent">{change.statusLabel}</Badge>
              <Badge variant="warning">{change.urgencyLabel}</Badge>
              <Badge variant="secondary" className="font-mono">
                {change.topic}
              </Badge>
              <Badge variant="outline">
                <GitBranch aria-hidden="true" />
                {change.submodulesBadge}
              </Badge>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[20px] font-bold tracking-tight text-foreground">
                {change.title}
              </h3>
              <TintedAvatars names={change.collaborators} />
            </div>

            <div className="grid grid-cols-4 gap-1.5 pt-1">
              {overview.stageLabels.map((label, idx) => {
                const done = idx < 2;
                const current = idx === 2;
                return (
                  <div
                    key={label}
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs site-hairline",
                      done && "bg-success-soft/50 text-success",
                      current &&
                        "bg-primary-soft font-semibold text-primary-text",
                      !done &&
                        !current &&
                        "bg-surface-subtle text-muted-foreground",
                    )}
                  >
                    <CheckCircle2
                      size={12}
                      className={cn(!done && !current && "opacity-35")}
                      aria-hidden="true"
                    />
                    <span className="truncate">{label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            {change.prs.map((pr) => (
              <div
                key={`${pr.repoLabel}-${pr.number}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-subtle px-3.5 py-2.5 site-hairline sm:flex-nowrap"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <GitPullRequest
                    size={14}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  {pr.repoLabel && (
                    <Badge variant="secondary">{pr.repoLabel}</Badge>
                  )}
                  <Badge
                    variant={pr.state === "merged" ? "success" : "accent"}
                    className="font-mono"
                  >
                    #{pr.number} {prLabels[pr.state]}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {pr.title}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <CompactPrStats pr={pr} />
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary-text">
                    Diff
                    <ArrowUpRight size={11} aria-hidden="true" />
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl bg-surface-subtle/50 p-4 site-hairline">
            <div className="mb-3 flex items-center justify-between gap-2 border-b-[0.5px] border-border pb-2.5">
              <div className="flex items-center gap-2">
                <FileText
                  size={14}
                  className="text-primary-text"
                  aria-hidden="true"
                />
                <span className="text-[13.5px] font-semibold text-foreground">
                  {activeDoc.kind === "summary"
                    ? overview.summaryHeading
                    : activeDoc.bodyTitle}
                </span>
              </div>
              <span className="font-mono text-[11px] text-muted-foreground">
                {activeDoc.file}
              </span>
            </div>

            {activeDoc.kind === "summary" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {overview.summarySections.map((sec) => (
                  <div
                    key={sec.label}
                    className="rounded-lg bg-background p-3 shadow-xs"
                  >
                    <div className="mb-1.5 text-xs font-semibold text-foreground">
                      {sec.label}
                    </div>
                    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs leading-relaxed text-foreground-secondary">
                      {sec.points.map((pt) => (
                        <li key={pt} className="flex gap-1.5">
                          <span className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0 text-xs leading-relaxed text-foreground-secondary">
                {activeDoc.bullets.map((line) => (
                  <li
                    key={line}
                    className="flex items-start gap-2 rounded-lg bg-background px-3 py-2 shadow-xs"
                  >
                    {activeDoc.kind === "acceptance" ? (
                      <CheckCircle2
                        size={13}
                        className="mt-0.5 shrink-0 text-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <Sparkles
                        size={12}
                        className="mt-0.5 shrink-0 text-primary-text"
                        aria-hidden="true"
                      />
                    )}
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <aside className="border-t-[0.5px] border-border bg-surface-subtle/50 p-3.5 lg:border-t-0 lg:border-l-[0.5px]">
          <div className="mb-2.5 px-1.5 text-[11.5px] font-semibold text-muted-foreground">
            {overview.docsHeading}
          </div>
          <div className="flex flex-col gap-1">
            {overview.docs.map((doc) => {
              const active = doc.file === activeDoc.file;
              return (
                <button
                  key={doc.file}
                  type="button"
                  onClick={() => setSelectedFile(doc.file)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                    active ? "bg-background shadow-xs" : "hover:bg-accent",
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={cn(
                        "text-xs font-medium",
                        active ? "text-foreground" : "text-foreground-secondary",
                      )}
                    >
                      {doc.label}
                    </span>
                    {doc.badge && (
                      <Badge
                        variant={
                          doc.kind === "acceptance" ? "success" : "secondary"
                        }
                      >
                        {doc.badge}
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-[10.5px] text-muted-foreground">
                    {doc.file}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>
      </div>
    </WorkbenchShell>
  );
}
