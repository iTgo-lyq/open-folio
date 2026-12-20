import { useState } from "react";
import {
  ChevronDown,
  FileText,
  Folder,
  GitPullRequest,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang, ShowcaseTab } from "../../data/meta";
import { WORKBENCH_DEMO } from "../../data/workbench-demo";
import { WorkbenchShell } from "./workbench-shell";

export function SpecsReaderView({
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
  const { specs } = WORKBENCH_DEMO[lang];
  const [selectedId, setSelectedId] = useState(specs.docs[0].id);
  const current =
    specs.docs.find((d) => d.id === selectedId) ?? specs.docs[0];

  const groups = Array.from(new Set(specs.docs.map((d) => d.group)));

  return (
    <WorkbenchShell
      lang={lang}
      activeTab="specs"
      onSelectTab={onSelectTab}
      captureMode={captureMode}
      toolbarRight={
        <>
          <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
            <span>Specs</span>
            <span>/</span>
            <span className="text-foreground">{current.id}</span>
          </div>
          <Badge variant="secondary" className="font-normal">
            {current.updatedAt}
          </Badge>
        </>
      }
    >
      <div className="grid min-h-[480px] grid-cols-1 lg:grid-cols-[210px_minmax(0,1fr)_200px]">
        <div className="border-b-[0.5px] border-border bg-surface-subtle/60 p-3 lg:border-r-[0.5px] lg:border-b-0">
          <div className="mb-2 px-1.5 text-[11.5px] font-semibold text-muted-foreground">
            {specs.treeHeading}
          </div>
          <div className="flex flex-col gap-1">
            {groups.map((group) => (
              <div key={group} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5 px-1.5 py-1 text-xs font-medium text-foreground-secondary">
                  <ChevronDown size={12} aria-hidden="true" />
                  <Folder
                    size={13}
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[11.5px]">{group}/</span>
                </div>
                <div className="ml-3 flex flex-col gap-0.5 border-l-[0.5px] border-border pl-2">
                  {specs.docs
                    .filter((d) => d.group === group)
                    .map((doc) => {
                      const active = doc.id === current.id;
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => setSelectedId(doc.id)}
                          className={cn(
                            "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                            active
                              ? "bg-fill-selected font-semibold text-foreground"
                              : "text-foreground-secondary hover:bg-accent hover:text-foreground",
                          )}
                        >
                          <FileText
                            size={12}
                            className={cn(
                              "shrink-0",
                              active
                                ? "text-primary-text"
                                : "text-muted-foreground",
                            )}
                            aria-hidden="true"
                          />
                          <span className="truncate">{doc.name}</span>
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
        </div>

        <article className="min-w-0 px-5 py-5 sm:px-7">
          <div className="mb-2 inline-flex items-center rounded-sm bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
            {current.path}
          </div>
          <h3 className="text-[22px] font-bold tracking-tight text-foreground">
            {current.title}
          </h3>
          <p className="mt-2.5 text-[13.5px] leading-relaxed text-foreground-secondary">
            {current.lead}
          </p>

          <div className="mt-5 overflow-hidden rounded-lg site-hairline">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b-[0.5px] border-border bg-surface-subtle text-muted-foreground">
                  {specs.contractCols.map((col) => (
                    <th key={col} className="px-3 py-2 font-semibold">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {current.contracts.map((row) => (
                  <tr key={row.field}>
                    <td className="px-3 py-2.5 align-top font-mono text-[11.5px] font-medium text-foreground">
                      {row.field}
                    </td>
                    <td className="px-3 py-2.5 align-top text-foreground-secondary">
                      {row.rule}
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <Badge variant="secondary" className="font-normal">
                        {row.enforcement}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Alert className="mt-5 border-warning/30 bg-warning-soft/50">
            <TriangleAlert className="text-warning" aria-hidden="true" />
            <AlertTitle className="text-xs font-semibold text-foreground">
              {current.pitfallTitle}
            </AlertTitle>
            <AlertDescription className="text-xs leading-relaxed text-foreground-secondary">
              {current.pitfallBody}
            </AlertDescription>
          </Alert>
        </article>

        <aside className="hidden border-l-[0.5px] border-border bg-surface-subtle/40 p-4 lg:flex lg:flex-col lg:gap-5">
          <div>
            <div className="mb-2 text-[11.5px] font-semibold text-muted-foreground">
              {specs.outlineHeading}
            </div>
            <ul className="flex flex-col gap-1.5 border-l-[0.5px] border-border pl-2.5 text-xs">
              {current.outline.map((item, idx) => (
                <li
                  key={item}
                  className={cn(
                    idx === 0
                      ? "font-medium text-primary-text"
                      : "text-muted-foreground",
                  )}
                >
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <div className="mb-2 text-[11.5px] font-semibold text-muted-foreground">
              {specs.linkedTrailsHeading}
            </div>
            <div className="flex flex-col gap-2">
              {current.linkedTrails.map((trail) => (
                <button
                  key={trail.id}
                  type="button"
                  onClick={() => onInspectTrail?.()}
                  className="flex cursor-pointer flex-col gap-1 rounded-lg bg-background p-2.5 text-left shadow-xs transition-colors hover:bg-control-hover"
                >
                  <div className="flex items-center justify-between gap-1">
                    <GitPullRequest
                      size={11}
                      className="text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Badge
                      variant={trail.status === "merged" ? "success" : "accent"}
                      className="h-4 px-1.5 text-[10px]"
                    >
                      {trail.label}
                    </Badge>
                  </div>
                  <span className="text-[11.5px] font-medium leading-snug text-foreground">
                    {trail.title}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </WorkbenchShell>
  );
}
