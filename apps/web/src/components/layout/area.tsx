import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { type ReactNode, Suspense } from "react";
import { ErrorBoundary } from "./error-boundary";
import { ErrorPanel } from "./error-panel";

interface AreaProps {
  children: ReactNode;
  // Shown while the area is waiting for data.
  pending?: ReactNode;
  // Replaces the error view where the area is too narrow for it.
  fallback?: (error: unknown, retry: () => void) => ReactNode;
}

// An area of the interface with its own error boundary: if it fails, the others stay.
export function Area({ children, pending = null, fallback }: AreaProps) {
  const { reset } = useQueryErrorResetBoundary();
  return (
    <ErrorBoundary
      fallback={(error, resetBoundary) => {
        // Without the reset, React Query returns the same error from the cache on the next attempt.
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
