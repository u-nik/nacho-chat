import { Switch as SwitchPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "group touch-target inline-flex h-6 w-10 shrink-0 items-center rounded-full border-2 border-transparent bg-muted transition-colors disabled:opacity-50 aria-disabled:opacity-50 data-[state=checked]:bg-accent",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-5 rounded-full bg-surface transition-colors data-[state=checked]:translate-x-4 data-[state=checked]:bg-accent-foreground"
      />
    </SwitchPrimitive.Root>
  );
}
