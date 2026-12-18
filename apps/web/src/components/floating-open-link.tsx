"use client";
import { ExternalLink } from "lucide-react";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";
import { useMediaQuery } from "./use-media";

export function FloatingOpenLink({
  href,
  label = "在新标签页打开",
  avoidMobileNav = true,
}: {
  href: string;
  label?: string;
  avoidMobileNav?: boolean;
}) {
  const compact = useMediaQuery("(max-width: 480px)");
  const button = (
    <Button
      variant="ghost"
      size={compact ? "icon-sm" : "sm"}
      aria-label={label}
      className="rounded-full"
      nativeButton={false}
      render={<a href={href} target="_blank" rel="noopener noreferrer" />}
    >
      <ExternalLink
        data-icon={compact ? undefined : "inline-start"}
        aria-hidden="true"
      />
      {!compact && <span>{label}</span>}
    </Button>
  );

  return (
    <div
      className={cn(
        "of-glass-capsule absolute right-4 bottom-4 z-10 rounded-full p-1",
        avoidMobileNav &&
          "max-[760px]:bottom-[calc(76px+env(safe-area-inset-bottom))]",
      )}
    >
      {compact ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent side="left">{label}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </div>
  );
}
