"use client";
import { useState, type ReactElement, type RefObject } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";

export function OverflowTooltip({
  label,
  textRef,
  side = "right",
  render,
}: {
  label: string;
  textRef: RefObject<HTMLElement | null>;
  side?: "top" | "right" | "bottom" | "left";
  render: ReactElement;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setOpen(false);
          return;
        }
        const el = textRef.current;
        if (el && el.scrollWidth > el.clientWidth + 1) {
          setOpen(true);
        }
      }}
    >
      <TooltipTrigger render={render} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}
