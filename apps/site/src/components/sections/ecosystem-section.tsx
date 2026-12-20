import { useState } from "react";
import {
  AtSign,
  Bot,
  ExternalLink,
  Laptop,
  RefreshCw,
  Smartphone,
  Tablet,
} from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang } from "../../data/meta";
import { SITE_COPY } from "../../data/site-copy";

export function EcosystemSection({ lang }: { lang: Lang }) {
  const copy = SITE_COPY[lang].ecosystem;
  const [attachedId, setAttachedId] = useState<string>(copy.pluginItems[0].id);
  const [viewport, setViewport] = useState<"pc" | "ipad" | "mobile">("pc");

  return (
    <section id="ecosystem" className="flex flex-col gap-6">
      <div className="max-w-3xl">
        <h2 className="site-h2 text-foreground">{copy.heading}</h2>
        <p className="mt-2.5 text-[14.5px] leading-relaxed text-foreground-secondary">
          {copy.subheading}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* IDE Native Task Plugin */}
        <div className="site-surface flex flex-col gap-5 rounded-2xl p-5 sm:p-6 lg:col-span-7">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[17px] font-semibold tracking-tight text-foreground">
                {copy.pluginTitle}
              </h3>
              <div className="flex items-center gap-1.5">
                <Badge variant="secondary">Antigravity</Badge>
                <Badge variant="secondary">Codex</Badge>
              </div>
            </div>
            <p className="mt-2 text-[13.5px] leading-relaxed text-foreground-secondary">
              {copy.pluginDesc}
            </p>
          </div>

          <div className="flex flex-1 flex-col justify-between gap-3 rounded-xl bg-window p-3.5 site-hairline">
            <div className="flex justify-end">
              <div className="inline-flex items-center gap-1.5 rounded-xl bg-background px-3 py-1.5 text-xs shadow-xs">
                <span className="rounded-sm bg-primary-soft px-1.5 py-0.5 font-mono text-[11px] font-medium text-primary-text">
                  @SpecTrail
                </span>
                <span className="text-foreground-secondary">
                  {copy.pluginTrigger}
                </span>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg bg-background shadow-xs">
              <div className="flex items-center justify-between border-b-[0.5px] border-border px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                  <BrandMark size={15} />
                  <span className="text-xs font-semibold text-foreground">
                    SpecTrail
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    acme/ledger-cloud · develop
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] text-success">
                  <RefreshCw size={10} aria-hidden="true" />
                  {copy.pluginSynced}
                </span>
              </div>

              <div className="divide-y divide-border/70">
                {copy.pluginItems.map((item) => {
                  const isAttached = attachedId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 transition-colors",
                        isAttached && "bg-primary-soft/35",
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-foreground">
                            {item.title}
                          </span>
                          <ExternalLink
                            size={11}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10.5px] text-muted-foreground">
                            {item.id}
                          </span>
                          <Badge
                            variant={item.stageTone}
                            className="h-4 px-1.5 text-[10px]"
                          >
                            {item.stage}
                          </Badge>
                          {item.agentWorking && (
                            <Badge
                              variant="accent"
                              className="h-4 gap-1 px-1.5 text-[10px]"
                            >
                              <Bot
                                size={9}
                                className="agent-dot-pulse"
                                aria-hidden="true"
                              />
                              Agent Working
                            </Badge>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          className="h-6 px-2 text-[11px]"
                        >
                          {item.action}
                        </Button>
                        <Button
                          size="xs"
                          variant={isAttached ? "default" : "secondary"}
                          className="h-6 gap-1 px-2 text-[11px]"
                          onClick={() => setAttachedId(item.id)}
                        >
                          <AtSign size={10} aria-hidden="true" />
                          {isAttached ? copy.pluginAttached : copy.pluginAttach}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between border-t-[0.5px] border-border bg-surface-subtle px-3.5 py-2 text-[11px] text-muted-foreground">
                <span>{copy.pluginFooterHint}</span>
              </div>
            </div>

            <div className="rounded-lg bg-background p-2.5 shadow-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 font-mono text-[11px] font-medium text-primary-text">
                  <AtSign size={10} aria-hidden="true" />
                  {attachedId}
                </span>
                <span className="text-xs text-muted-foreground">
                  {copy.pluginComposerPrompt}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Prototypes Multi-Viewport Preview */}
        <div className="site-surface flex flex-col gap-4 rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div>
            <h3 className="text-[16px] font-semibold tracking-tight text-foreground">
              {copy.prototypesTitle}
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-foreground-secondary">
              {copy.prototypesDesc}
            </p>
          </div>

          <div className="flex flex-1 flex-col rounded-xl bg-window p-3 site-hairline">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-muted-foreground">
                prototypes.json · invoice-checkout
              </span>
              <div className="inline-flex rounded-md bg-muted p-0.5 text-[11px]">
                {(
                  [
                    { id: "pc", label: "PC", Icon: Laptop },
                    { id: "ipad", label: "iPad", Icon: Tablet },
                    { id: "mobile", label: "Mobile", Icon: Smartphone },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setViewport(id)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 rounded-sm px-2 py-0.5 font-medium transition-colors",
                      viewport === id
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon size={11} aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-1 items-center justify-center py-1">
              <div
                className={cn(
                  "overflow-hidden rounded-lg bg-background p-3 shadow-xs transition-all duration-200",
                  viewport === "pc" && "w-full",
                  viewport === "ipad" && "w-[74%]",
                  viewport === "mobile" && "w-[46%]",
                )}
              >
                <div className="flex items-center justify-between border-b-[0.5px] border-border pb-2">
                  <span className="text-[11.5px] font-semibold text-foreground">
                    {copy.prototypesCardTitle}
                  </span>
                  <Badge variant="accent" className="h-4 px-1.5 text-[10px]">
                    {viewport.toUpperCase()}
                  </Badge>
                </div>
                <div
                  className={cn(
                    "mt-2.5 grid gap-2",
                    viewport === "mobile" ? "grid-cols-1" : "grid-cols-3",
                  )}
                >
                  <div className="rounded-md bg-surface-subtle p-2 site-hairline">
                    <div className="text-[10px] text-muted-foreground">USD</div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-foreground">
                      $12,480.00
                    </div>
                  </div>
                  <div className="rounded-md bg-surface-subtle p-2 site-hairline">
                    <div className="text-[10px] text-muted-foreground">
                      FX Lock
                    </div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-success">
                      1.084200
                    </div>
                  </div>
                  <div className="rounded-md bg-surface-subtle p-2 site-hairline">
                    <div className="text-[10px] text-muted-foreground">
                      Status
                    </div>
                    <div className="text-xs font-semibold text-primary-text">
                      {copy.prototypesStatusValue}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Compact Extensions Ledger */}
      <div className="grid grid-cols-1 divide-y divide-border rounded-2xl bg-surface-subtle/70 site-hairline md:grid-cols-3 md:divide-x md:divide-y-0">
        {copy.extensions.map((ext) => (
          <div key={ext.title} className="flex flex-col gap-1.5 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold text-foreground">
                {ext.title}
              </span>
              <Badge variant="outline" className="text-[10.5px] font-normal">
                {ext.tag}
              </Badge>
            </div>
            <p className="text-[13px] leading-relaxed text-foreground-secondary">
              {ext.body}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
