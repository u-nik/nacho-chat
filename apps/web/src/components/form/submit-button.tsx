import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

interface SubmitButtonProps extends Omit<ComponentProps<typeof Button>, "type" | "children"> {
  busy: boolean;
  label: string;
  busyLabel: string;
}

// Absenden eines Formulars; solange gespeichert und neu geladen wird, ist es gesperrt und sagt, was geschieht.
export function SubmitButton({ busy, label, busyLabel, disabled, ...props }: SubmitButtonProps) {
  return (
    <Button type="submit" disabled={busy || disabled} aria-busy={busy} {...props}>
      {busy ? busyLabel : label}
    </Button>
  );
}
