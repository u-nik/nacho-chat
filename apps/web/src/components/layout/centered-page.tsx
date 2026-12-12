import type { ReactNode } from "react";
import { NavigationBar } from "./navigation-bar";
import { usePageTitle } from "./use-page-title";

interface CenteredPageProps {
  title: string;
  // Window title, where the heading is not suitable for it, such as a greeting.
  windowTitle?: string;
  testId: string;
  // Appears above the title, such as a Space's icon.
  media?: ReactNode;
  children: ReactNode;
}

// Frame of the pages outside a Space: a card in the middle of a panel.
export function CenteredPage({ title, windowTitle, testId, media, children }: CenteredPageProps) {
  usePageTitle(windowTitle ?? title);
  return (
    <main className="panel flex min-w-0 flex-1 flex-col overflow-y-auto" data-testid={testId}>
      <NavigationBar />
      <div className="flex flex-1 p-4 sm:p-6">
        {/* m-auto instead of items-center: if the card is taller than the window, its start stays reachable. */}
        <div className="m-auto flex w-full max-w-md flex-col gap-4 rounded-surface border border-border bg-surface p-6 shadow-raised sm:p-8">
          {media}
          <h1 className="text-display">{title}</h1>
          {children}
        </div>
      </div>
    </main>
  );
}
