import { type ReactNode, useEffect, useRef } from "react";
import { keepFocusIn } from "@/lib/focus";
import { cn } from "@/lib/utils";

interface FocusKeeperProps {
  children: ReactNode;
  className?: string;
  testId?: string;
}

// Ein Bereich, der den Fokus nicht an den Anfang des Dokuments fallen lässt, wenn das Element mit ihm verschwindet: die Zeile nach dem Zurückziehen oder Entfernen, die Fehleransicht beim neuen Versuch. Er geht an dieselbe Stelle der nächsten Zeile oder an das, was nach dem Laden dasteht (keepFocusIn).
export function FocusKeeper({ children, className, testId }: FocusKeeperProps) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = region.current;
    return container === null ? undefined : keepFocusIn(container);
  }, []);
  return (
    <div ref={region} tabIndex={-1} className={cn("flex min-w-0 flex-col", className)} data-testid={testId}>
      {children}
    </div>
  );
}
