import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Star,
  XCircle,
} from "lucide-react";
import { Button } from "@open-folio/ui/components/ui/button";
import { REPO_URL, type Lang } from "../../data/meta";
import { SITE_COPY } from "../../data/site-copy";
import { useCopyFeedback } from "../../hooks/use-copy-feedback";

export function QuickStartAndClosingSection({ lang }: { lang: Lang }) {
  const bounds = SITE_COPY[lang].boundaries;
  const qs = SITE_COPY[lang].quickstart;
  const closing = SITE_COPY[lang].closing;
  const heroCopy = SITE_COPY[lang].hero;
  const { copiedKey, copy } = useCopyFeedback(lang);

  return (
    <div className="flex flex-col gap-20">
      <section className="flex flex-col gap-7">
        <h2 className="site-h2 max-w-2xl text-foreground">{bounds.heading}</h2>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="site-surface flex flex-col gap-4 rounded-2xl p-6 sm:p-7">
            <div className="inline-flex w-fit items-center gap-2 rounded-full bg-success-soft px-3 py-1 text-xs font-semibold text-success">
              <CheckCircle2 size={14} aria-hidden="true" />
              {bounds.forTitle}
            </div>
            <ul className="m-0 flex list-none flex-col gap-3 p-0 text-[14.5px] leading-relaxed text-foreground">
              {bounds.forItems.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-success" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-4 rounded-2xl bg-surface-subtle p-6 site-hairline sm:p-7">
            <div className="inline-flex w-fit items-center gap-2 rounded-full bg-destructive-soft px-3 py-1 text-xs font-semibold text-destructive">
              <XCircle size={14} aria-hidden="true" />
              {bounds.notForTitle}
            </div>
            <ul className="m-0 flex list-none flex-col gap-3 p-0 text-[14.5px] leading-relaxed text-foreground-secondary">
              {bounds.notForItems.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-destructive/70" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="quickstart" className="flex flex-col gap-7">
        <div className="max-w-2xl">
          <h2 className="site-h2 text-foreground">{qs.heading}</h2>
          <p className="mt-2.5 text-[15px] leading-relaxed text-foreground-secondary">
            {qs.subheading}
          </p>
        </div>

        <div className="flex flex-col gap-4">
          {qs.steps.map((step) => (
            <div
              key={step.num}
              className="site-surface overflow-hidden rounded-2xl"
            >
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="flex flex-col justify-center gap-2 p-6 lg:col-span-5">
                  <span className="font-mono text-xs font-semibold text-primary-text">
                    STEP {step.num}
                  </span>
                  <h3 className="text-[18px] font-bold tracking-tight text-foreground">
                    {step.title}
                  </h3>
                  <p className="text-[13.5px] leading-relaxed text-foreground-secondary">
                    {step.desc}
                  </p>
                </div>

                <div className="site-theater flex flex-col lg:col-span-7">
                  <div className="flex items-center justify-between border-b border-border px-4 py-2.5 sm:px-5">
                    <span className="font-mono text-[11px] text-muted-foreground">
                      step-{step.num}
                    </span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void copy(step.num, step.code)}
                    >
                      {copiedKey === step.num ? (
                        <Check
                          data-icon="inline-start"
                          className="text-success"
                          aria-hidden="true"
                        />
                      ) : (
                        <Copy data-icon="inline-start" aria-hidden="true" />
                      )}
                      {copiedKey === step.num ? heroCopy.copied : heroCopy.copy}
                    </Button>
                  </div>
                  <pre className="m-0 w-full overflow-x-auto px-4 py-4 font-mono text-xs leading-relaxed text-foreground sm:px-5 sm:py-5">
                    <code>{step.code}</code>
                  </pre>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {qs.docsLinks.map((doc) => (
            <Button
              key={doc.href}
              size="sm"
              variant="outline"
              nativeButton={false}
              render={
                <a href={doc.href} target="_blank" rel="noopener noreferrer" />
              }
            >
              {doc.label}
              <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
            </Button>
          ))}
        </div>
      </section>

      <section className="site-theater overflow-hidden rounded-3xl p-7 sm:p-10">
        <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
          <div className="flex flex-col gap-4 lg:col-span-7">
            <h2 className="text-[26px] font-bold leading-tight tracking-tight text-foreground sm:text-[34px]">
              {closing.title}
            </h2>
            <p className="max-w-xl text-[15px] leading-relaxed text-foreground-secondary">
              {closing.body}
            </p>
            <div className="pt-1">
              <Button
                size="lg"
                nativeButton={false}
                render={
                  <a href={REPO_URL} target="_blank" rel="noopener noreferrer" />
                }
              >
                <Star data-icon="inline-start" aria-hidden="true" />
                {closing.starCta}
                <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="site-theater-panel flex flex-col gap-3 rounded-2xl p-5 lg:col-span-5">
            <div className="flex items-center gap-2 text-xs font-semibold text-primary-text">
              <Bot size={14} aria-hidden="true" />
              {closing.agentNoteTitle}
            </div>
            <p className="text-xs leading-relaxed text-foreground-secondary">
              {closing.agentNoteBody}
            </p>
            <div className="site-theater-well flex items-center justify-between gap-2 rounded-xl px-3 py-2">
              <code className="overflow-x-auto font-mono text-[11.5px] text-success">
                {closing.agentCommand}
              </code>
              <Button
                size="icon-xs"
                variant="secondary"
                aria-label={heroCopy.copy}
                className="shrink-0"
                onClick={() => void copy("agent-star", closing.agentCommand)}
              >
                {copiedKey === "agent-star" ? (
                  <Check className="text-success" aria-hidden="true" />
                ) : (
                  <Copy aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
