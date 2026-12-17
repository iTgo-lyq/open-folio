import * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "@open-folio/ui/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border-0 bg-field-bg px-2.5 py-1 text-[13.5px] text-foreground shadow-[inset_0_0_0_0.5px_var(--input),0_1px_1px_rgba(0,0,0,0.02)] transition-shadow duration-120 outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:shadow-[inset_0_0_0_1px_var(--ring),0_0_0_3px_var(--primary-soft)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-foreground-secondary disabled:opacity-60 read-only:bg-surface-subtle read-only:text-foreground-secondary aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive),0_0_0_3px_var(--destructive-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
