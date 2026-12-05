import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { ErrorPanel } from "./error-panel";

// Fehleransicht jeder Route unterhalb der Wurzel: Sie ersetzt nur den Inhalt, das Grundgerüst bleibt stehen.
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const { reset: resetQueries } = useQueryErrorResetBoundary();
  const retry = () => {
    resetQueries();
    reset();
    void router.invalidate();
  };
  return (
    <main className="flex min-w-0 flex-1 bg-surface">
      <ErrorPanel error={error} onRetry={retry} />
    </main>
  );
}
