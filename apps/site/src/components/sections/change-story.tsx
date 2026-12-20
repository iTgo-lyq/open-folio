import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bot,
  CheckCircle2,
  FileText,
  GitPullRequest,
  SearchCheck,
  ShieldCheck,
  Terminal,
  User,
} from "lucide-react";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { cn } from "@open-folio/ui/lib/utils";
import type { Lang } from "../../data/meta";
import { SITE_COPY, type SiteCopy, type StoryStepId } from "../../data/site-copy";

type StoryCopy = SiteCopy["story"];

function ArtifactFrame({
  file,
  icon,
  children,
  footer,
}: {
  file: string;
  icon: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="site-stage-frame overflow-hidden rounded-2xl bg-background">
      <div className="flex items-center gap-2 border-b-[0.5px] border-border bg-surface-subtle/60 px-4 py-2.5">
        <span className="text-muted-foreground">{icon}</span>
        <span className="truncate font-mono text-[11.5px] text-foreground-secondary">
          {file}
        </span>
      </div>
      <div className="p-5">{children}</div>
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t-[0.5px] border-border bg-surface-subtle/40 px-5 py-3">
          {footer}
        </div>
      )}
    </div>
  );
}

function SignOffChip({
  primary,
  children,
}: {
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold",
        primary
          ? "bg-primary text-primary-foreground shadow-xs"
          : "bg-background text-foreground-secondary site-hairline",
      )}
    >
      {primary && <User size={12} aria-hidden="true" />}
      {children}
    </span>
  );
}

function StageArtifact({ id, copy }: { id: StoryStepId; copy: StoryCopy }) {
  if (id === "discuss") {
    const s = copy.summary;
    return (
      <ArtifactFrame
        file={s.file}
        icon={<FileText size={13} aria-hidden="true" />}
        footer={
          <>
            <SignOffChip>{s.revise}</SignOffChip>
            <SignOffChip primary>{s.confirm}</SignOffChip>
          </>
        }
      >
        <div className="mb-3 text-[15px] font-semibold text-foreground">
          {s.title}
        </div>
        <dl className="m-0 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {s.rows.map((row, idx) => (
            <div
              key={row.label}
              className={cn(
                "rounded-lg p-3",
                idx === s.rows.length - 1
                  ? "bg-primary-soft/60 ring-1 ring-primary/25"
                  : "bg-surface-subtle site-hairline",
              )}
            >
              <dt className="text-[11.5px] font-semibold text-foreground-secondary">
                {row.label}
              </dt>
              <dd className="m-0 mt-1 text-[13px] leading-snug text-foreground">
                {row.text}
              </dd>
            </div>
          ))}
        </dl>
      </ArtifactFrame>
    );
  }

  if (id === "execute") {
    const e = copy.execute;
    return (
      <div className="flex flex-col gap-3">
        <div className="site-theater site-stage-frame overflow-hidden rounded-2xl">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span className="size-2.5 rounded-full bg-control-bg" />
              <span className="size-2.5 rounded-full bg-control-bg" />
              <span className="size-2.5 rounded-full bg-control-bg" />
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-primary-text">
              <Bot size={12} className="agent-dot-pulse" aria-hidden="true" />
              {e.agent}
            </span>
          </div>
          <div className="flex flex-col gap-2 overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed">
            {e.terminal.map((line) => (
              <div
                key={line}
                className={cn(
                  "whitespace-pre",
                  line.startsWith("$") ? "text-primary-text" : "text-success",
                )}
              >
                {line}
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background px-4 py-3 shadow-xs site-hairline">
          <div className="flex min-w-0 items-center gap-2">
            <GitPullRequest
              size={14}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Badge variant="secondary" className="font-mono">
              #148 {e.prState}
            </Badge>
            <span className="truncate font-mono text-xs text-foreground">
              {e.prTitle}
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-foreground-secondary">
            {e.prFilesLabel}
            <span className="text-success">+412</span>
            <span className="text-destructive">-86</span>
          </span>
        </div>
      </div>
    );
  }

  if (id === "accept") {
    const a = copy.accept;
    return (
      <ArtifactFrame
        file={a.file}
        icon={<SearchCheck size={13} aria-hidden="true" />}
        footer={
          <>
            <SignOffChip>{a.reject}</SignOffChip>
            <SignOffChip primary>{a.pass}</SignOffChip>
          </>
        }
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[15px] font-semibold text-foreground">
            {a.title}
          </span>
          <Badge variant="success">4/4 PASS</Badge>
        </div>
        <div className="flex flex-col gap-1.5">
          {a.checks.map((row) => (
            <div
              key={row.label}
              className="flex items-center justify-between gap-3 rounded-lg bg-surface-subtle px-3 py-2 text-[13px] site-hairline"
            >
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <CheckCircle2
                  size={14}
                  className="shrink-0 text-success"
                  aria-hidden="true"
                />
                <span className="truncate">{row.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] text-foreground-secondary">
                {row.note}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-1.5 text-xs text-foreground-secondary">
          <ShieldCheck size={13} className="text-success" aria-hidden="true" />
          {a.review}
        </div>
      </ArtifactFrame>
    );
  }

  const r = copy.archive;
  return (
    <ArtifactFrame
      file={r.file}
      icon={<FileText size={13} aria-hidden="true" />}
      footer={
        <>
          <span className="mr-auto text-xs text-foreground-secondary">
            {r.status}
          </span>
          <SignOffChip primary>{r.confirm}</SignOffChip>
        </>
      }
    >
      <div className="overflow-hidden rounded-lg font-mono text-[12.5px] leading-[1.9] site-hairline">
        {r.diff.map((line) => (
          <div
            key={line.text}
            className={cn(
              "flex gap-3 px-3",
              line.kind === "add" && "bg-success-soft text-foreground",
              line.kind === "del" &&
                "bg-destructive-soft text-foreground-secondary line-through decoration-destructive/40",
              line.kind === "ctx" && "font-semibold text-foreground-secondary",
            )}
          >
            <span
              className={cn(
                "w-3 shrink-0 select-none",
                line.kind === "add" && "text-success",
                line.kind === "del" && "text-destructive",
              )}
            >
              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
            </span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </ArtifactFrame>
  );
}

export function ChangeStorySection({ lang }: { lang: Lang }) {
  const copy = SITE_COPY[lang].story;
  const [active, setActive] = useState(0);
  const stepRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idx = Number((entry.target as HTMLElement).dataset.idx);
            if (!Number.isNaN(idx)) setActive(idx);
          }
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );

    for (const el of stepRefs.current) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const focusStep = (idx: number) => {
    setActive(idx);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stepRefs.current[idx]?.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "center",
    });
  };

  const activeStep = copy.steps[active] ?? copy.steps[0];

  return (
    <section id="loop" className="flex flex-col gap-10">
      <div className="max-w-3xl">
        <h2 className="site-h2 text-foreground">{copy.heading}</h2>
        <p className="mt-3 text-[15px] leading-relaxed text-foreground-secondary">
          {copy.subheading}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        <div className="relative lg:col-span-5">
          <div
            className="absolute top-3 bottom-3 left-[13px] w-px bg-border"
            aria-hidden="true"
          />
          <div
            className="absolute top-3 left-[13px] w-px bg-primary transition-[height] duration-500 ease-[var(--ease-of)] max-lg:hidden"
            style={{
              height: `calc(${((active + 0.5) / copy.steps.length) * 100}% - 12px)`,
            }}
            aria-hidden="true"
          />

          {copy.steps.map((step, idx) => {
            const isActive = idx === active;
            return (
              <div
                key={step.id}
                ref={(el) => {
                  stepRefs.current[idx] = el;
                }}
                data-idx={idx}
                className="relative flex flex-col justify-center py-8 pl-12 lg:min-h-[50vh]"
              >
                <div
                  className={cn(
                    "relative flex flex-col gap-4 transition-opacity duration-300",
                    !isActive && "lg:opacity-45 lg:hover:opacity-80",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => focusStep(idx)}
                    aria-label={`${step.code} ${step.name}`}
                    aria-current={isActive ? "step" : undefined}
                    className={cn(
                      "absolute top-[3px] -left-12 flex size-[27px] cursor-pointer items-center justify-center rounded-full font-mono text-[11px] font-semibold transition-colors",
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-muted-foreground site-hairline hover:text-foreground",
                    )}
                  >
                    {step.code}
                  </button>

                  <h3 className="text-[24px] font-bold tracking-tight text-foreground">
                    {step.name}
                  </h3>

                  <div
                    className={cn(
                      "flex items-start gap-3 rounded-xl px-4 py-3",
                      step.checkpoint
                        ? "bg-primary-soft/60 ring-1 ring-primary/25"
                        : "bg-surface-subtle site-hairline",
                    )}
                  >
                    <User
                      size={15}
                      className={cn(
                        "mt-0.5 shrink-0",
                        step.checkpoint
                          ? "text-primary-text"
                          : "text-foreground-secondary",
                      )}
                      aria-hidden="true"
                    />
                    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                      <span
                        className={cn(
                          "text-[14px]",
                          step.checkpoint
                            ? "font-semibold text-foreground"
                            : "text-foreground-secondary",
                        )}
                      >
                        <span className="mr-1.5 text-xs font-medium text-foreground-secondary">
                          {copy.humanLabel}
                        </span>
                        {step.human}
                      </span>
                      {step.checkpoint && (
                        <Badge variant="default" className="font-mono">
                          {copy.checkpointLabel(step.checkpoint)}
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 pl-1">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground-secondary">
                      <Terminal size={12} aria-hidden="true" />
                      {copy.machineLabel}
                    </span>
                    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                      {step.machine.map((line) => (
                        <li
                          key={line}
                          className="flex items-start gap-2 text-[14px] leading-relaxed text-foreground-secondary"
                        >
                          <span className="mt-[9px] size-1 shrink-0 rounded-full bg-foreground-subtle" />
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                    <span className="mt-1 inline-flex items-center gap-1.5 text-xs text-foreground-secondary">
                      <ShieldCheck
                        size={12}
                        className="text-primary-text"
                        aria-hidden="true"
                      />
                      {step.guardrail}
                    </span>
                  </div>

                  <div className="lg:hidden">
                    <StageArtifact id={step.id} copy={copy} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden lg:col-span-7 lg:block">
          <div className="sticky top-[max(76px,calc(50vh-200px))]">
            <div
              key={activeStep.id}
              className="animate-in fade-in slide-in-from-bottom-2 duration-300"
            >
              <StageArtifact id={activeStep.id} copy={copy} />
            </div>
          </div>
        </div>
      </div>

      <p className="max-w-3xl border-l-2 border-border pl-4 text-[13.5px] leading-relaxed text-foreground-secondary">
        {copy.footnote}
      </p>
    </section>
  );
}
