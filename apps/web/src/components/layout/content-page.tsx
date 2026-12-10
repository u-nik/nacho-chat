import type { ReactNode } from "react";
import { DrawerButton } from "./drawer-button";
import { usePageTitle } from "./use-page-title";

interface ContentPageProps {
  title: string;
  description: string;
  testId: string;
  // What the view belongs to, such as the Space's name; appears in the window title after the view's own.
  context?: string;
  children: ReactNode;
}

// Frame of a view in the content area: header with title, below it a column of limited width.
export function ContentPage({ title, description, testId, context, children }: ContentPageProps) {
  usePageTitle(title, context);
  return (
    // `relative`: whatever is positioned absolutely in the content (such as text only for screen readers) refers to the
    // view and scrolls with it. Without it, it would enlarge the document beyond the window.
    <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto bg-surface" data-testid={testId}>
      <header className="flex min-h-16 shrink-0 items-center gap-3 border-b border-border px-4 py-3 md:px-6">
        <DrawerButton />
        <div className="flex min-w-0 flex-col justify-center">
          <h1 className="text-title">{title}</h1>
          <p className="text-caption text-muted">{description}</p>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-12 p-4 md:p-6">{children}</div>
    </main>
  );
}
