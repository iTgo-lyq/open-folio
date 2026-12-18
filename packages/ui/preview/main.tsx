import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Moon, Sun } from "lucide-react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { Separator } from "@open-folio/ui/components/ui/separator";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import { FoundationsSection } from "./showcase/foundations";
import { ComponentsDemoSection } from "./showcase/components-demo";
import { RecipesSection } from "./showcase/recipes";
import "./preview.css";

const NAV_LINKS = [
  { href: "#foundations", label: "Foundations" },
  { href: "#actions", label: "Actions" },
  { href: "#inputs", label: "Inputs" },
  { href: "#layout", label: "Layout" },
  { href: "#feedback", label: "Feedback" },
  { href: "#overlays", label: "Overlays" },
  { href: "#guidelines", label: "Do & Don't" },
  { href: "#recipes", label: "Recipes" },
] as const;

function ShowcaseApp() {
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  return (
    <TooltipProvider>
      <Toaster>
        <div className="min-h-dvh bg-window text-foreground">
          <header className="of-glass-bar sticky top-0 z-40 border-b-[0.5px] border-border">
            <div className="mx-auto flex h-13 max-w-[1200px] items-center justify-between gap-3 px-4 sm:gap-4 sm:px-5">
              <a
                href="#top"
                className="flex shrink-0 items-center gap-2 text-foreground no-underline sm:gap-2.5"
              >
                <BrandMark size={22} label="OpenFolio" />
                <span className="text-[15px] font-semibold tracking-tight">
                  OpenFolio
                </span>
                <Badge variant="accent" className="hidden sm:inline-flex">DESIGN.md</Badge>
              </a>
              <nav
                aria-label="设计系统分区"
                className="hidden items-center gap-1 lg:flex"
              >
                {NAV_LINKS.map((link) => (
                  <Button
                    key={link.href}
                    variant="ghost"
                    size="sm"
                    nativeButton={false}
                    render={<a href={link.href} />}
                  >
                    {link.label}
                  </Button>
                ))}
              </nav>
              <ToggleGroup
                size="sm"
                aria-label="外观模式"
                value={[theme]}
                onValueChange={(next) => {
                  const chosen = next[0];
                  if (chosen === "light" || chosen === "dark") setTheme(chosen);
                }}
              >
                <ToggleGroupItem value="light" aria-label="浅色模式">
                  <Sun />
                  浅色
                </ToggleGroupItem>
                <ToggleGroupItem value="dark" aria-label="深色模式">
                  <Moon />
                  深色
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </header>

          <main id="top" className="mx-auto max-w-[1200px] px-3 py-5 sm:px-6 sm:py-6">
            <div className="flex min-w-0 flex-col gap-12 rounded-2xl bg-background px-4 py-6 shadow-surface sm:px-10 sm:py-10">
              <section className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">base-nova</Badge>
                  <Badge variant="secondary">Tailwind CSS v4</Badge>
                  <Badge variant="secondary">Themed from DESIGN.md</Badge>
                </div>
                <h1 className="type-doc-h1 max-w-2xl text-foreground">
                  OpenFolio 设计系统与组件规范
                </h1>
                <p className="type-prose max-w-2xl text-foreground-secondary">
                  面向 AI 辅助研发工作台的视觉真源：暖石窗底、纯白圆角工作面、陶土主强调、0.5px 发丝线与毛玻璃浮层。本页直接消费{" "}
                  <code className="type-mono rounded-sm bg-muted px-1.5 py-0.5">
                    @open-folio/ui
                  </code>{" "}
                  源码，用于验证 Token 对比度、控件高度对齐与浅/深色状态。
                </p>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button nativeButton={false} render={<a href="#foundations" />}>
                    浏览 Foundations
                  </Button>
                  <Button
                    variant="outline"
                    nativeButton={false}
                    render={<a href="#actions" />}
                  >
                    查看组件状态矩阵
                  </Button>
                </div>
              </section>

              <Separator />
              <FoundationsSection />
              <Separator />
              <ComponentsDemoSection />
              <Separator />
              <RecipesSection />

              <Separator />
              <footer className="flex flex-wrap items-center justify-between gap-2 type-caption text-muted-foreground">
                <span>OpenFolio Design System · Built on shadcn base-nova</span>
                <span>packages/ui · 同步自根 DESIGN.md</span>
              </footer>
            </div>
          </main>
        </div>
      </Toaster>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<ShowcaseApp />);
