"use client";
import { ExternalLink } from "lucide-react";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { cn } from "@open-folio/ui/lib/utils";

export function FloatingOpenLink({
  href,
  label = "在新标签页打开",
  avoidMobileNav = true,
}: {
  href: string;
  label?: string;
  avoidMobileNav?: boolean;
}) {
  return (
    <div
      className={cn(
        "of-glass-capsule absolute right-4 bottom-4 z-10 rounded-full p-1",
        avoidMobileNav &&
          "max-[760px]:bottom-[calc(76px+env(safe-area-inset-bottom))]",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={label}
              className="rounded-full px-3 max-[480px]:size-7 max-[480px]:px-0"
              nativeButton={false}
              render={
                <a href={href} target="_blank" rel="noopener noreferrer" />
              }
            />
          }
        >
          <ExternalLink aria-hidden="true" />
          <span className="max-[480px]:sr-only">{label}</span>
        </TooltipTrigger>
        <TooltipContent side="left">{label}</TooltipContent>
      </Tooltip>
    </div>
  );
}
