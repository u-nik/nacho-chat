// Send and "Send later" read as one split button: on surface-raised in `muted` while a half cannot act, on
// gradient-primary once it can, which gives way to the accent's hover (DESIGN.md, Spacing and sizes).
export function sendLook(ready: boolean): string {
  return ready
    ? "gradient-primary text-accent-foreground hover:bg-none"
    : "bg-surface-raised text-muted hover:bg-surface-raised disabled:opacity-100";
}
