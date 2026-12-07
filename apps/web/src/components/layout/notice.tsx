import { Info, TriangleAlert } from "lucide-react";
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
  title?: string;
  children: ReactNode;
  // Schaltflächen unter dem Text.
  actions?: ReactNode;
  // `alert` unterbricht Screenreader; `status` sagt die Meldung an, sobald Ruhe ist.
  role?: "alert" | "status";
  testId?: string;
}

// Ein Hinweis im Fluss der Seite: Zustand, der Aufmerksamkeit braucht, aber kein Fehler einer Aktion ist.
export function Notice({ tone = "info", title, children, actions, role, testId }: NoticeProps) {
  const Icon = ICONS[tone];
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
