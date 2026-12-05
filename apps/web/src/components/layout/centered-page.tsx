import type { ReactNode } from "react";
import { usePageTitle } from "./use-page-title";

interface CenteredPageProps {
  title: string;
  // Titel des Fensters, wo die Überschrift dafür nicht taugt, etwa eine Begrüßung.
  windowTitle?: string;
  testId: string;
  // Steht über dem Titel, etwa das Icon eines Space.
  media?: ReactNode;
  children: ReactNode;
}

// Rahmen der Seiten außerhalb eines Space: eine Karte in der Mitte.
export function CenteredPage({ title, windowTitle, testId, media, children }: CenteredPageProps) {
  usePageTitle(windowTitle ?? title);
  return (
    <main className="flex min-w-0 flex-1 overflow-y-auto p-6" data-testid={testId}>
      {/* m-auto statt items-center: Ist die Karte höher als das Fenster, bleibt ihr Anfang erreichbar. */}
      <div className="m-auto flex w-full max-w-md flex-col gap-4 rounded-surface border border-border bg-surface p-8 shadow-raised">
        {media}
        <h1 className="text-display">{title}</h1>
        {children}
      </div>
    </main>
  );
}
