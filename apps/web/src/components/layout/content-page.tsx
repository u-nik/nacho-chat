import type { ReactNode } from "react";
import { usePageTitle } from "./use-page-title";

interface ContentPageProps {
  title: string;
  description: string;
  testId: string;
  // Wozu die Ansicht gehört, etwa der Name des Space; steht im Titel des Fensters hinter dem der Ansicht.
  context?: string;
  children: ReactNode;
}

// Rahmen einer Ansicht im Inhaltsbereich: Kopfzeile mit Titel, darunter eine Spalte mit begrenzter Breite.
export function ContentPage({ title, description, testId, context, children }: ContentPageProps) {
  usePageTitle(title, context);
  return (
    // `relative`: Was im Inhalt absolut gesetzt ist (etwa Text nur für Screenreader), bezieht sich auf die Ansicht und rollt mit ihr. Ohne das vergrößerte es das Dokument über das Fenster hinaus.
    <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto bg-surface" data-testid={testId}>
      <header className="flex min-h-16 shrink-0 flex-col justify-center border-b border-border px-6 py-3">
        <h1 className="text-title">{title}</h1>
        <p className="text-caption text-muted">{description}</p>
      </header>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-12 p-6">{children}</div>
    </main>
  );
}
