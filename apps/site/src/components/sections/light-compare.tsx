import { ArrowRight, Check, X } from "lucide-react";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang } from "../../data/meta";
import { SITE_COPY, type TreePanel } from "../../data/site-copy";

function TreeCard({
  panel,
  tone,
}: {
  panel: TreePanel;
  tone: "muted" | "accent";
}) {
  const muted = tone === "muted";
  return (
    <div
      className={cn(
        "flex h-full flex-col rounded-xl",
        muted ? "bg-surface-subtle/70 site-hairline" : "bg-background shadow-xs",
      )}
    >
      <div className="flex items-baseline justify-between gap-2 border-b-[0.5px] border-border px-4 py-3">
        <span
          className={cn(
            "text-[13px] font-semibold",
            muted ? "text-foreground-secondary" : "text-foreground",
          )}
        >
          {panel.title}
        </span>
        <span className="text-[11px] text-muted-foreground">{panel.caption}</span>
      </div>
      <pre
        className={cn(
          "m-0 flex-1 overflow-x-auto px-4 py-3 font-mono text-[11.5px] leading-[1.75]",
          muted ? "text-foreground-secondary" : "text-foreground",
        )}
      >
        {panel.lines.join("\n")}
      </pre>
      <div
        className={cn(
          "flex items-start gap-1.5 border-t-[0.5px] border-border px-4 py-2.5 text-[11.5px] leading-snug",
          muted ? "text-destructive/85" : "text-success",
        )}
      >
        {muted ? (
          <X size={13} className="mt-px shrink-0" aria-hidden="true" />
        ) : (
          <Check size={13} className="mt-px shrink-0" aria-hidden="true" />
        )}
        <span>{panel.footer}</span>
      </div>
    </div>
  );
}

export function LightCompareSection({ lang }: { lang: Lang }) {
  const copy = SITE_COPY[lang].light;

  return (
    <section
      id="light"
      className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12"
    >
      <div className="flex flex-col gap-5 lg:col-span-4 lg:pt-2">
        <h2 className="text-[28px] leading-[1.18] font-bold tracking-[-0.025em] text-foreground sm:text-[32px]">
          {copy.heading}
        </h2>
        <p className="text-[15px] leading-relaxed text-foreground-secondary">
          {copy.body}
        </p>
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {copy.points.map((point) => (
            <li
              key={point}
              className="flex items-start gap-2.5 text-[14px] font-medium text-foreground"
            >
              <span className="mt-[3px] flex size-4 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-text">
                <Check size={10} strokeWidth={3} aria-hidden="true" />
              </span>
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,2fr)] lg:col-span-8">
        <div className="md:opacity-90">
          <TreeCard panel={copy.mixed} tone="muted" />
        </div>

        <div
          className="hidden flex-col items-center justify-center gap-1 text-muted-foreground md:flex"
          aria-hidden="true"
        >
          <ArrowRight size={16} />
        </div>

        <div className="flex flex-col gap-2 rounded-2xl bg-primary-soft/40 p-2 ring-1 ring-primary/25">
          <span className="px-2 pt-1 text-[11.5px] font-semibold text-primary-text">
            {copy.arrowLabel}
          </span>
          <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
            <TreeCard panel={copy.code} tone="accent" />
            <TreeCard panel={copy.doc} tone="accent" />
          </div>
        </div>
      </div>
    </section>
  );
}
