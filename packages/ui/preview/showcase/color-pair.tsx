import * as React from "react";
import { cn } from "@open-folio/ui/lib/utils";

function toRgb(color: string, backdrop = "#ffffff") {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = backdrop;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function toHex(rgb: number[]) {
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function luminance([r, g, b]: number[]) {
  const [R, G, B] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function contrast(a: number[], b: number[]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export function ColorPair({
  name,
  background,
  foreground,
  className,
}: {
  name: string;
  background: string;
  foreground: string;
  className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [info, setInfo] = React.useState<{ ratio: number; bg: string } | null>(
    null,
  );

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const page = getComputedStyle(document.body).backgroundColor;
      const bg = toRgb(style.backgroundColor, page);
      if (!bg) return;
      const fg = toRgb(style.color, toHex(bg));
      if (fg) setInfo({ ratio: contrast(bg, fg), bg: toHex(bg) });
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  const level = !info
    ? ""
    : info.ratio >= 7
      ? "AAA"
      : info.ratio >= 4.5
        ? "AA"
        : info.ratio >= 3
          ? "AA Large"
          : "Fail";

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-xl bg-card shadow-xs",
        className,
      )}
    >
      <div
        ref={ref}
        style={{
          backgroundColor: `var(--${background})`,
          color: `var(--${foreground})`,
        }}
        className="flex h-20 items-end justify-between p-3.5"
      >
        <span className="text-xl font-semibold">Aa</span>
        {info && (
          <span className="rounded-sm border border-current/25 px-1.5 py-0.5 font-mono text-[11px]">
            {info.ratio.toFixed(2)} {level}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-0.5 bg-card p-3">
        <span className="text-[13px] font-medium text-foreground">{name}</span>
        <span className="font-mono text-[11px] text-muted-foreground">
          --{background} / --{foreground}
        </span>
        {info && (
          <span className="font-mono text-[11px] text-muted-foreground">
            {info.bg}
          </span>
        )}
      </div>
    </div>
  );
}
