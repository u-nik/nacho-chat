import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { type ReactNode, Suspense } from "react";
import { ErrorBoundary } from "./error-boundary";
import { ErrorPanel } from "./error-panel";

interface AreaProps {
  children: ReactNode;
  // Steht, solange der Bereich auf Daten wartet.
  pending?: ReactNode;
  // Ersetzt die Fehleransicht, wo der Bereich für sie zu schmal ist.
  fallback?: (error: unknown, retry: () => void) => ReactNode;
}

// Ein Bereich der Oberfläche mit eigener Fehlergrenze: Scheitert er, bleiben die anderen stehen.
export function Area({ children, pending = null, fallback }: AreaProps) {
  const { reset } = useQueryErrorResetBoundary();
  return (
    <ErrorBoundary
      fallback={(error, resetBoundary) => {
        // Ohne das Zurücksetzen liefert React Query beim nächsten Versuch denselben Fehler aus dem Cache.
        const retry = () => {
          reset();
          resetBoundary();
        };
        return fallback ? fallback(error, retry) : <ErrorPanel error={error} onRetry={retry} />;
      }}
    >
      <Suspense fallback={pending}>{children}</Suspense>
    </ErrorBoundary>
  );
}
