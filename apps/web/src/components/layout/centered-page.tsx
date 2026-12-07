import type { ReactNode } from "react";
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

// Frame of the pages outside a Space: a card in the middle.
export function CenteredPage({ title, windowTitle, testId, media, children }: CenteredPageProps) {
  usePageTitle(windowTitle ?? title);
  return (
    <main className="flex min-w-0 flex-1 overflow-y-auto p-6" data-testid={testId}>
      {/* m-auto instead of items-center: if the card is taller than the window, its start stays reachable. */}
      <div className="m-auto flex w-full max-w-md flex-col gap-4 rounded-surface border border-border bg-surface p-8 shadow-raised">
        {media}
        <h1 className="text-display">{title}</h1>
        {children}
      </div>
    </main>
  );
}
