import { useEffect, useRef, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import { cn } from "@open-folio/ui/lib/utils";
import {
  skillInstallCommand,
  type AgentTarget,
  type Lang,
} from "../../data/meta";
import { SITE_COPY } from "../../data/site-copy";
import { copyToClipboard } from "../../lib/clipboard";

export function SkillsDeckSection({ lang }: { lang: Lang }) {
  const copy = SITE_COPY[lang].skills;
  const heroCopy = SITE_COPY[lang].hero;
  const [selectedId, setSelectedId] = useState(copy.items[0].id);
  const [agentTarget, setAgentTarget] = useState<AgentTarget>("universal");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const selected =
    copy.items.find((item) => item.id === selectedId) ?? copy.items[0];

  const installAllCmd = skillInstallCommand("*", agentTarget);
  const installOneCmd = skillInstallCommand(selected.id, agentTarget);

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    setCopiedKey(key);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <section id="skills" className="site-theater py-16 sm:py-24">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-12 px-4 sm:px-6">
        <blockquote className="m-0 border-l-2 border-[#e8926b] pl-5 sm:pl-7">
          <p className="max-w-4xl text-[22px] font-semibold leading-snug tracking-tight text-[#ececea] sm:text-[28px]">
            {copy.manifesto}
          </p>
        </blockquote>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="site-h2 text-[#ececea]">{copy.heading}</h2>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[#ababa5]">
              {copy.subheading}
            </p>
          </div>

          <div className="inline-flex rounded-lg bg-white/[0.06] p-1 text-xs ring-1 ring-white/10">
            <button
              type="button"
              onClick={() => setAgentTarget("universal")}
              className={cn(
                "cursor-pointer rounded-md px-3 py-1.5 font-medium transition-colors",
                agentTarget === "universal"
                  ? "bg-[#e8926b] text-[#23130b]"
                  : "text-[#ababa5] hover:text-white",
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
                  ? "bg-[#e8926b] text-[#23130b]"
                  : "text-[#ababa5] hover:text-white",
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
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-left transition-all",
                    active
                      ? "bg-[#232320] ring-1 ring-[#e8926b]/70"
                      : "bg-white/[0.03] ring-1 ring-white/[0.07] hover:bg-white/[0.06]",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          active ? "bg-[#e8926b]" : "bg-white/25",
                        )}
                      />
                      <span
                        className={cn(
                          "font-mono text-[13.5px] font-semibold",
                          active ? "text-[#f1a886]" : "text-[#ececea]",
                        )}
                      >
                        {item.id}
                      </span>
                    </div>
                    <div className="mt-0.5 pl-3.5 text-xs text-[#8a8a84]">
                      {item.stage}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium",
                      item.standalone
                        ? "bg-white/[0.07] text-[#ababa5]"
                        : "bg-[#e8926b]/18 text-[#f1a886]",
                    )}
                  >
                    {item.standalone ? copy.standaloneBadge : copy.coreBadge}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="site-theater-panel flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-8 lg:col-span-7">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-2xl font-bold tracking-tight text-white">
                  {selected.id}
                </span>
                <span
                  className={cn(
                    "rounded-md px-2 py-0.5 text-xs font-medium",
                    selected.standalone
                      ? "bg-[#5ccb94]/15 text-[#5ccb94]"
                      : "bg-[#e8926b]/18 text-[#f1a886]",
                  )}
                >
                  {selected.standalone ? copy.standaloneBadge : copy.coreBadge}
                </span>
              </div>

              <h3 className="mt-4 text-[20px] font-semibold leading-snug text-[#ececea]">
                {selected.headline}
              </h3>

              <p className="mt-2.5 text-[14.5px] leading-relaxed text-[#ababa5]">
                {selected.summary}
              </p>

              <div className="site-theater-well mt-5 flex items-center gap-2 rounded-xl px-4 py-3 font-mono text-xs text-[#f1a886]">
                <Terminal
                  size={13}
                  className="shrink-0 text-white/40"
                  aria-hidden="true"
                />
                <span className="overflow-x-auto">{selected.sampleLine}</span>
              </div>

              <div className="mt-4 flex flex-wrap gap-1.5">
                {selected.outputs.map((out) => (
                  <span
                    key={out}
                    className="rounded-md bg-white/[0.06] px-2.5 py-1 font-mono text-[11.5px] text-[#ababa5]"
                  >
                    {out}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3 border-t border-white/10 pt-5">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[#8a8a84]">
                  {copy.installSelectedLabel}
                </span>
                <div className="site-theater-well flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5">
                  <code className="overflow-x-auto font-mono text-xs text-[#ececea]">
                    {installOneCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("one", installOneCmd)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-white/15"
                  >
                    {copiedKey === "one" ? (
                      <Check
                        size={12}
                        className="text-[#5ccb94]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                    {copiedKey === "one" ? heroCopy.copied : heroCopy.copy}
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[#8a8a84]">
                  {copy.installAllLabel}
                </span>
                <div className="site-theater-well flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5">
                  <code className="overflow-x-auto font-mono text-xs text-[#ececea]">
                    {installAllCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("all", installAllCmd)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[#e8926b] px-2.5 py-1 text-xs font-semibold text-[#23130b] transition-colors hover:bg-[#f1a886]"
                  >
                    {copiedKey === "all" ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                    {copiedKey === "all" ? heroCopy.copied : heroCopy.copy}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
