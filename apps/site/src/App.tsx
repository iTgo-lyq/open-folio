import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  Github,
  Languages,
  Moon,
  Sun,
} from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { Separator } from "@open-folio/ui/components/ui/separator";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import {
  APP_VERSION,
  AUTOPLAY_MS,
  REPO_URL,
  SHOWCASE_ORDER,
  skillInstallCommand,
  type AgentTarget,
  type Lang,
  type ShowcaseTab,
  type Theme,
} from "./data/meta";
import { SITE_COPY } from "./data/site-copy";
import { copyToClipboard } from "./lib/clipboard";
import { TrailsBoardView } from "./components/workbench/trails-board-view";
import { SpecsReaderView } from "./components/workbench/specs-reader-view";
import { TrailOverviewView } from "./components/workbench/trail-overview-view";
import { LightCompareSection } from "./components/sections/light-compare";
import { ChangeStorySection } from "./components/sections/change-story";
import { SkillsDeckSection } from "./components/sections/skills-deck";
import { EcosystemSection } from "./components/sections/ecosystem-section";
import { QuickStartAndClosingSection } from "./components/sections/quickstart-and-closing";

type CaptureTarget = "trails-board" | "specs-reader" | "trail-overview" | null;

function readInitialParams(): {
  lang: Lang;
  theme: Theme;
  capture: CaptureTarget;
} {
  const params = new URLSearchParams(window.location.search);
  const langParam = params.get("lang");
  const themeParam = params.get("theme");
  const captureParam = params.get("capture");

  const lang: Lang =
    langParam === "en" || langParam === "zh"
      ? langParam
      : navigator.language.toLowerCase().startsWith("zh")
        ? "zh"
        : "en";

  const theme: Theme =
    themeParam === "dark" || themeParam === "light" ? themeParam : "light";

  const capture: CaptureTarget =
    captureParam === "trails-board" ||
    captureParam === "specs-reader" ||
    captureParam === "trail-overview"
      ? captureParam
      : null;

  return { lang, theme, capture };
}

export function App() {
  const initial = readInitialParams();
  const [lang, setLang] = useState<Lang>(initial.lang);
  const [theme, setTheme] = useState<Theme>(initial.theme);
  const [activeTab, setActiveTab] = useState<ShowcaseTab>("trails");
  const [autoplay, setAutoplay] = useState(
    () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [stagePaused, setStagePaused] = useState(false);
  const [heroAgent, setHeroAgent] = useState<AgentTarget>("universal");
  const [copiedHero, setCopiedHero] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const copy = SITE_COPY[lang];
  const heroInstallCmd = skillInstallCommand("*", heroAgent);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.title = copy.pageTitle;
  }, [theme, lang, copy.pageTitle]);

  useEffect(() => {
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (event.matches) setAutoplay(false);
    };
    mql.addEventListener("change", onMotionChange);
    return () => mql.removeEventListener("change", onMotionChange);
  }, []);

  useEffect(() => {
    if (initial.capture || !autoplay || stagePaused) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setAutoplay(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setActiveTab(
        (cur) =>
          SHOWCASE_ORDER[
            (SHOWCASE_ORDER.indexOf(cur) + 1) % SHOWCASE_ORDER.length
          ],
      );
    }, AUTOPLAY_MS);

    return () => window.clearTimeout(timer);
  }, [initial.capture, autoplay, stagePaused, activeTab]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const pickTab = (tab: ShowcaseTab) => {
    setAutoplay(false);
    setActiveTab(tab);
  };

  const handleCopyHero = async () => {
    const ok = await copyToClipboard(heroInstallCmd);
    if (!ok) return;
    setCopiedHero(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedHero(false), 1600);
  };

  if (initial.capture) {
    return (
      <TooltipProvider>
        <div className="min-h-dvh bg-window p-6 text-foreground">
          <div
            className="mx-auto max-w-[1200px]"
            data-capture-root={initial.capture}
          >
            {initial.capture === "trails-board" && (
              <TrailsBoardView lang={lang} captureMode />
            )}
            {initial.capture === "specs-reader" && (
              <SpecsReaderView lang={lang} captureMode />
            )}
            {initial.capture === "trail-overview" && (
              <TrailOverviewView lang={lang} captureMode />
            )}
          </div>
        </div>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <div className="min-h-dvh bg-window text-foreground">
        <header className="of-glass-bar sticky top-0 z-40 border-b-[0.5px] border-border">
          <div className="mx-auto flex h-14 max-w-[1240px] items-center justify-between gap-3 px-4 sm:px-6">
            <a
              href="#top"
              className="flex shrink-0 items-center gap-2.5 text-foreground no-underline"
            >
              <BrandMark size={22} label="OpenFolio" />
              <span className="text-[15px] font-semibold tracking-tight">
                OpenFolio &amp; SpecTrail
              </span>
            </a>

            <nav
              aria-label="Primary sections"
              className="hidden items-center gap-1 lg:flex"
            >
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="#light" />}
              >
                {copy.nav.light}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="#loop" />}
              >
                {copy.nav.loop}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="#skills" />}
              >
                {copy.nav.skills}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="#ecosystem" />}
              >
                {copy.nav.ecosystem}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="#quickstart" />}
              >
                {copy.nav.quickstart}
              </Button>
            </nav>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 px-2.5"
                onClick={() => setLang(lang === "zh" ? "en" : "zh")}
                aria-label="Switch language"
              >
                <Languages size={14} aria-hidden="true" />
                <span className="text-xs font-medium">
                  {lang === "zh" ? "EN" : "中文"}
                </span>
              </Button>

              <ToggleGroup
                size="sm"
                aria-label="Color theme"
                value={[theme]}
                onValueChange={(next) => {
                  const chosen = next[0];
                  if (chosen === "light" || chosen === "dark") setTheme(chosen);
                }}
              >
                <ToggleGroupItem value="light" aria-label="Light mode">
                  <Sun size={13} />
                </ToggleGroupItem>
                <ToggleGroupItem value="dark" aria-label="Dark mode">
                  <Moon size={13} />
                </ToggleGroupItem>
              </ToggleGroup>

              <Button
                size="sm"
                variant="outline"
                className="hidden sm:inline-flex"
                nativeButton={false}
                render={
                  <a href={REPO_URL} target="_blank" rel="noopener noreferrer" />
                }
              >
                <Github size={14} aria-hidden="true" />
                GitHub
              </Button>
            </div>
          </div>
        </header>

        <main>
          {/* ACT 1: Drafting-Table Hero + Auto-Cycling Workbench Stage */}
          <section id="top" className="relative overflow-x-clip">
            <div
              className="site-draft-grid pointer-events-none absolute inset-x-0 top-0 h-[560px] [mask-image:linear-gradient(to_bottom,black_50%,transparent_100%)]"
              aria-hidden="true"
            />

            <div className="relative mx-auto flex max-w-[1240px] flex-col items-center px-4 pt-12 pb-16 sm:px-6 sm:pt-16 sm:pb-20">
              <Badge variant="accent" className="mb-5 font-mono">
                {APP_VERSION}
              </Badge>

              <h1 className="site-hero-title max-w-4xl text-center text-foreground">
                <span className="block">{copy.hero.titleLine1}</span>
                <span className="block">{copy.hero.titleLine2}</span>
              </h1>

              <p className="site-lead mt-5 max-w-2xl text-center text-foreground-secondary">
                {copy.hero.subtitle}
              </p>

              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <Button
                  size="lg"
                  nativeButton={false}
                  render={<a href="#quickstart" />}
                >
                  {copy.hero.primaryCta}
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  nativeButton={false}
                  render={
                    <a
                      href={REPO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <Github size={15} aria-hidden="true" />
                  {copy.hero.secondaryCta}
                  <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>

              <div className="site-theater mt-6 flex w-full max-w-[920px] flex-col gap-2 rounded-2xl p-2 shadow-pop sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-1 self-start rounded-xl bg-white/[0.06] p-1 text-[11px] sm:self-auto">
                  <button
                    type="button"
                    onClick={() => setHeroAgent("universal")}
                    className={cn(
                      "cursor-pointer rounded-lg px-2 py-1 font-medium transition-colors",
                      heroAgent === "universal"
                        ? "bg-[#e8926b] text-[#23130b]"
                        : "text-white/60 hover:text-white",
                    )}
                  >
                    Claude / AGY
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroAgent("codex")}
                    className={cn(
                      "cursor-pointer rounded-lg px-2 py-1 font-medium transition-colors",
                      heroAgent === "codex"
                        ? "bg-[#e8926b] text-[#23130b]"
                        : "text-white/60 hover:text-white",
                    )}
                  >
                    Codex
                  </button>
                </div>

                <code className="flex-1 overflow-x-auto px-2 font-mono text-xs whitespace-nowrap text-[#ececea]">
                  <span className="mr-2 select-none text-[#e8926b]">$</span>
                  {heroInstallCmd}
                </code>

                <button
                  type="button"
                  onClick={() => void handleCopyHero()}
                  className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/15"
                >
                  {copiedHero ? (
                    <Check
                      size={13}
                      className="text-[#5ccb94]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  {copiedHero ? copy.hero.copied : copy.hero.copy}
                </button>
              </div>

              <div
                id="workbench"
                className="site-stage mt-11 flex w-full flex-col items-center gap-4"
                onMouseEnter={() => setStagePaused(true)}
                onMouseLeave={() => setStagePaused(false)}
                onFocus={() => setStagePaused(true)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setStagePaused(false);
                  }
                }}
              >
                <div className="of-glass-capsule inline-flex flex-wrap items-center justify-center gap-1 rounded-full p-1">
                  {SHOWCASE_ORDER.map((tab) => {
                    const active = activeTab === tab;
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => pickTab(tab)}
                        aria-pressed={active}
                        className={cn(
                          "relative cursor-pointer overflow-hidden rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all",
                          active
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "text-foreground-secondary hover:text-foreground",
                        )}
                      >
                        {copy.hero.stageTabs[tab]}
                        {active && autoplay && (
                          <span
                            key={tab}
                            className="site-cycle-bar"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="w-full">
                  {activeTab === "trails" && (
                    <TrailsBoardView
                      lang={lang}
                      onSelectTab={pickTab}
                      onInspectTrail={() => pickTab("overview")}
                    />
                  )}
                  {activeTab === "specs" && (
                    <SpecsReaderView
                      lang={lang}
                      onSelectTab={pickTab}
                      onInspectTrail={() => pickTab("overview")}
                    />
                  )}
                  {activeTab === "overview" && (
                    <TrailOverviewView lang={lang} onSelectTab={pickTab} />
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* ACT 2: Why it is lighter */}
          <div className="mx-auto max-w-[1240px] px-4 py-16 sm:px-6 sm:py-24">
            <LightCompareSection lang={lang} />
          </div>

          {/* ACT 3: Why it is closed-loop (3 human sign-offs) */}
          <div className="mx-auto max-w-[1240px] px-4 pb-16 sm:px-6 sm:pb-24">
            <ChangeStorySection lang={lang} />
          </div>

          {/* ACT 4: Full-Bleed Dark Studio Theater — 6 Skills */}
          <SkillsDeckSection lang={lang} />

          {/* ACT 5: Ecosystem, Boundaries, QuickStart & Closing */}
          <div className="mx-auto flex max-w-[1240px] flex-col gap-20 px-4 pt-16 pb-20 sm:gap-24 sm:px-6 sm:pt-24">
            <EcosystemSection lang={lang} />
            <QuickStartAndClosingSection lang={lang} />

            <footer className="flex flex-col gap-4">
              <Separator />
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
                <div className="flex items-center gap-2 font-medium text-foreground-secondary">
                  <BrandMark size={16} />
                  <span>{copy.footer.tagline}</span>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <span>{copy.footer.licenseNote}</span>
                  <a
                    href={REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-foreground-secondary underline-offset-4 hover:text-foreground hover:underline"
                  >
                    {copy.footer.repoLink}
                  </a>
                  <a
                    href={`${REPO_URL}/blob/master/skills-src/spec-trail/references/${lang === "zh" ? "setup.zh.md" : "setup.md"}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-foreground-secondary underline-offset-4 hover:text-foreground hover:underline"
                  >
                    {copy.footer.setupLink}
                  </a>
                </div>
              </div>
            </footer>
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}
