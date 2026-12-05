import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { ErrorView } from "./error-view";

// Fehleransicht jeder Route unterhalb der Wurzel: Sie ersetzt nur den Inhalt, das Grundgerüst bleibt stehen.
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const { reset: resetQueries } = useQueryErrorResetBoundary();
  const retry = () => {
    resetQueries();
    reset();
    void router.invalidate();
  };
  return <ErrorView error={error} onRetry={retry} />;
}
