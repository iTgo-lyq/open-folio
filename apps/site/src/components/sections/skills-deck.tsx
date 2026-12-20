import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { cn } from "@open-folio/ui/lib/utils";
import {
  SKILL_ENTRY_TOKENS,
  formatCompactTokens,
  skillInstallCommand,
  type AgentTarget,
  type Lang,
} from "../../data/meta";
import { SITE_COPY } from "../../data/site-copy";
import { useCopyFeedback } from "../../hooks/use-copy-feedback";

export function SkillsDeckSection({ lang }: { lang: Lang }) {
  const copy = SITE_COPY[lang].skills;
  const heroCopy = SITE_COPY[lang].hero;
  const [selectedId, setSelectedId] = useState(copy.items[0].id);
  const [agentTarget, setAgentTarget] = useState<AgentTarget>("universal");
  const { copiedKey, copy: copyCommand } = useCopyFeedback(
    `${selectedId}:${agentTarget}`,
  );

  const selected =
    copy.items.find((item) => item.id === selectedId) ?? copy.items[0];
  const selectedTokens = SKILL_ENTRY_TOKENS[selected.id];

  const installAllCmd = skillInstallCommand("*", agentTarget);
  const installOneCmd = skillInstallCommand(selected.id, agentTarget);

  return (
    <section id="skills" className="site-theater py-16 sm:py-24">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-12 px-4 sm:px-6">
        <blockquote className="m-0 border-l-2 border-primary pl-5 sm:pl-7">
          <p className="max-w-4xl text-[22px] font-semibold leading-snug tracking-tight text-foreground sm:text-[28px]">
            {copy.manifesto}
          </p>
        </blockquote>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="site-h2 text-foreground">{copy.heading}</h2>
            <p className="mt-2.5 text-[15px] leading-relaxed text-foreground-secondary">
              {copy.subheading}
            </p>
            <p className="mt-2 font-mono text-xs text-primary-text">
              {copy.tokensSummary}
            </p>
          </div>

          <div className="inline-flex rounded-lg bg-muted p-1 text-xs ring-1 ring-border">
            <button
              type="button"
              onClick={() => setAgentTarget("universal")}
              className={cn(
                "cursor-pointer rounded-md px-3 py-1.5 font-medium transition-colors",
                agentTarget === "universal"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground-secondary hover:text-foreground",
              )}
            >
              {copy.agentUniversal}
            </button>
            <button
              type="button"
              onClick={() => setAgentTarget("codex")}
              className={cn(
                "cursor-pointer rounded-md px-3 py-1.5 font-medium transition-colors",
                agentTarget === "codex"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground-secondary hover:text-foreground",
              )}
            >
              {copy.agentCodex}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:col-span-5 lg:grid-cols-1">
            {copy.items.map((item) => {
              const active = item.id === selected.id;
              const entryTokens = SKILL_ENTRY_TOKENS[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-left transition-all",
                    active
                      ? "bg-surface-raised ring-1 ring-primary-line"
                      : "bg-card/50 ring-1 ring-border hover:bg-card",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          active ? "bg-primary" : "bg-foreground-subtle",
                        )}
                      />
                      <span
                        className={cn(
                          "font-mono text-[13.5px] font-semibold",
                          active ? "text-primary-text" : "text-foreground",
                        )}
                      >
                        {item.id}
                      </span>
                    </div>
                    <div className="mt-0.5 pl-3.5 text-xs text-muted-foreground">
                      {item.stage}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {entryTokens !== undefined && (
                      <span
                        className="font-mono text-[11px] tabular-nums text-muted-foreground"
                        title={`${copy.entryTokenHint}: ${entryTokens.toLocaleString()} tokens`}
                      >
                        {formatCompactTokens(entryTokens)}
                      </span>
                    )}
                    <Badge variant={item.standalone ? "secondary" : "accent"}>
                      {item.standalone ? copy.standaloneBadge : copy.coreBadge}
                    </Badge>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="site-theater-panel flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-8 lg:col-span-7">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-2xl font-bold tracking-tight text-foreground">
                  {selected.id}
                </span>
                <Badge variant={selected.standalone ? "success" : "accent"}>
                  {selected.standalone ? copy.standaloneBadge : copy.coreBadge}
                </Badge>
                {selectedTokens !== undefined && (
                  <Badge variant="outline" className="font-mono tabular-nums">
                    SKILL.md · {formatCompactTokens(selectedTokens)} tokens
                  </Badge>
                )}
              </div>

              <h3 className="mt-4 text-[20px] font-semibold leading-snug text-foreground">
                {selected.headline}
              </h3>

              <p className="mt-2.5 text-[14.5px] leading-relaxed text-foreground-secondary">
                {selected.summary}
              </p>

              <div className="site-theater-well mt-5 flex items-center gap-2 rounded-xl px-4 py-3 font-mono text-xs text-primary-text">
                <Terminal
                  size={13}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="overflow-x-auto">{selected.sampleLine}</span>
              </div>

              <div className="mt-4 flex flex-wrap gap-1.5">
                {selected.outputs.map((out) => (
                  <Badge key={out} variant="secondary" className="font-mono">
                    {out}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3 border-t border-border pt-5">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">
                  {copy.installSelectedLabel}
                </span>
                <div className="site-theater-well flex items-center justify-between gap-2 rounded-xl px-3.5 py-2">
                  <code className="overflow-x-auto font-mono text-xs text-foreground">
                    {installOneCmd}
                  </code>
                  <Button
                    size="xs"
                    variant="secondary"
                    className="shrink-0"
                    onClick={() => void copyCommand("one", installOneCmd)}
                  >
                    {copiedKey === "one" ? (
                      <Check
                        data-icon="inline-start"
                        className="text-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy data-icon="inline-start" aria-hidden="true" />
                    )}
                    {copiedKey === "one" ? heroCopy.copied : heroCopy.copy}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">
                  {copy.installAllLabel}
                </span>
                <div className="site-theater-well flex items-center justify-between gap-2 rounded-xl px-3.5 py-2">
                  <code className="overflow-x-auto font-mono text-xs text-foreground">
                    {installAllCmd}
                  </code>
                  <Button
                    size="xs"
                    className="shrink-0"
                    onClick={() => void copyCommand("all", installAllCmd)}
                  >
                    {copiedKey === "all" ? (
                      <Check data-icon="inline-start" aria-hidden="true" />
                    ) : (
                      <Copy data-icon="inline-start" aria-hidden="true" />
                    )}
                    {copiedKey === "all" ? heroCopy.copied : heroCopy.copy}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
