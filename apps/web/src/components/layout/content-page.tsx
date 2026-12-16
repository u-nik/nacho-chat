import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DrawerButton } from "./drawer-button";
import { usePageTitle } from "./use-page-title";

interface ContentPageProps {
  title: string;
  description: string;
  testId: string;
  // What the view belongs to, such as the Space's name; appears in the window title after the view's own.
  context?: string;
  // Controls at the end of the header, such as a state and the action that changes it. In a narrow window they move
  // below the title instead of squeezing it.
  actions?: ReactNode;
  children: ReactNode;
}

// Frame of a view in the content area: header with title, below it a column of limited width.
export function ContentPage({ title, description, testId, context, actions, children }: ContentPageProps) {
  usePageTitle(title, context);
  return (
    // `relative`: whatever is positioned absolutely in the content (such as text only for screen readers) refers to the
    // view and scrolls with it. Without it, it would enlarge the document beyond the window.
    <main className="panel relative flex min-w-0 flex-1 flex-col overflow-y-auto" data-testid={testId}>
      <header
        className={cn(
          "flex min-h-16 shrink-0 items-center gap-3 border-b border-border px-4 py-3 md:px-6",
          actions !== undefined && "flex-wrap",
        )}
      >
        <DrawerButton />
        <div className={cn("flex min-w-0 flex-col justify-center", actions !== undefined && "flex-1 basis-48")}>
          <h1 className="text-title">{title}</h1>
          <p className="text-caption text-muted">{description}</p>
        </div>
        {actions !== undefined && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-12 p-4 md:p-6">{children}</div>
    </main>
  );
}
