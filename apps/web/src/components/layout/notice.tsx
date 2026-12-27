import { Info, type LucideIcon, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const ICONS = {
  info: Info,
  warning: TriangleAlert,
};

const TONES = {
  info: "border-border bg-surface-raised [&>span>svg]:text-muted",
  warning: "border-warning bg-warning/10 [&>span>svg]:text-warning",
};

interface NoticeProps {
  tone?: keyof typeof TONES;
  // Instead of the tone's icon.
  icon?: LucideIcon;
  title?: string;
  children: ReactNode;
  // Buttons below the text.
  actions?: ReactNode;
  // `alert` interrupts screen readers; `status` announces the message as soon as things are quiet.
  role?: "alert" | "status";
  testId?: string;
}

// A notice in the flow of the page: a state that needs attention but is not an action's error.
export function Notice({ tone = "info", icon, title, children, actions, role, testId }: NoticeProps) {
  const Icon = icon ?? ICONS[tone];
  return (
    <div
      role={role}
      className={cn("flex items-start gap-3 rounded-control border p-4", TONES[tone])}
      data-testid={testId}
    >
      <span className="flex h-5 items-center">
        <Icon aria-hidden="true" className="size-4 shrink-0" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          {title !== undefined && <p className="text-label">{title}</p>}
          <div className="text-caption text-muted">{children}</div>
        </div>
        {actions !== undefined && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}
