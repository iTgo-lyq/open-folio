import * as React from "react";
import { cn } from "@open-folio/ui/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full min-w-0 resize-y rounded-lg border-0 bg-field-bg px-2.5 py-2 text-[13.5px] text-foreground shadow-[inset_0_0_0_0.5px_var(--input),0_1px_1px_rgba(0,0,0,0.02)] transition-shadow duration-120 outline-none placeholder:text-muted-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--ring),0_0_0_3px_var(--primary-soft)] disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-foreground-secondary disabled:opacity-60 aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive),0_0_0_3px_var(--destructive-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
