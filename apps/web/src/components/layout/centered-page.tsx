import type { ReactNode } from "react";

interface CenteredPageProps {
  title: string;
  testId: string;
  children: ReactNode;
}

// Rahmen der Seiten außerhalb eines Space: eine Karte in der Mitte.
export function CenteredPage({ title, testId, children }: CenteredPageProps) {
  return (
    <main className="flex flex-1 items-center justify-center p-6" data-testid={testId}>
      <div className="flex w-full max-w-md flex-col gap-4 rounded-surface border border-border bg-surface p-8 shadow-raised">
        <h1 className="text-display">{title}</h1>
        {children}
      </div>
    </main>
  );
}
