"use client";

import * as React from "react";
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { cn } from "@open-folio/ui/lib/utils";
import { XIcon } from "lucide-react";

import { Button } from "@open-folio/ui/components/ui/button";

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "of-scrim fixed inset-0 z-50 transition-opacity duration-160 data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "of-glass-sheet fixed z-50 flex flex-col text-[13.5px] leading-relaxed text-foreground transition duration-240 ease-of outline-none data-ending-style:opacity-0 data-starting-style:opacity-0",
          "data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:w-[min(420px,100vw)] data-[side=right]:rounded-l-3xl data-[side=right]:data-ending-style:translate-x-6 data-[side=right]:data-starting-style:translate-x-6",
          "data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:w-[min(320px,88vw)] data-[side=left]:rounded-r-3xl data-[side=left]:data-ending-style:-translate-x-6 data-[side=left]:data-starting-style:-translate-x-6",
          "data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:max-h-[86dvh] data-[side=bottom]:rounded-t-[18px] data-[side=bottom]:pb-[env(safe-area-inset-bottom)] data-[side=bottom]:data-ending-style:translate-y-6 data-[side=bottom]:data-starting-style:translate-y-6",
          "data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:rounded-b-[18px] data-[side=top]:data-ending-style:-translate-y-6 data-[side=top]:data-starting-style:-translate-y-6",
          "max-md:data-[side=left]:inset-x-0 max-md:data-[side=left]:top-auto max-md:data-[side=left]:bottom-0 max-md:data-[side=left]:max-h-[86dvh] max-md:data-[side=left]:w-full max-md:data-[side=left]:rounded-t-[18px] max-md:data-[side=left]:rounded-br-none max-md:data-[side=left]:pb-[env(safe-area-inset-bottom)]",
          "max-md:data-[side=right]:inset-x-0 max-md:data-[side=right]:top-auto max-md:data-[side=right]:bottom-0 max-md:data-[side=right]:max-h-[86dvh] max-md:data-[side=right]:w-full max-md:data-[side=right]:rounded-t-[18px] max-md:data-[side=right]:rounded-bl-none max-md:data-[side=right]:pb-[env(safe-area-inset-bottom)]",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-3 right-3"
                size="icon-sm"
              />
            }
          >
            <XIcon />
            <span className="sr-only">关闭</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 pt-3.5 pr-12 pb-3 pl-5", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("type-card-title text-foreground", className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-[12.5px] text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
