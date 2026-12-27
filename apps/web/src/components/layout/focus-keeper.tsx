import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { keepFocusIn } from "@/lib/focus";
import { cn } from "@/lib/utils";

interface FocusKeeperProps {
  children: ReactNode;
  className?: string;
  testId?: string;
  // For a dialog that names the area as its `fallbackFocus`.
  ref?: RefObject<HTMLDivElement | null>;
}

// An area that does not let focus fall to the start of the document when the element that has it disappears: the row
// after withdrawing or removing, the error view on retry. Focus goes to the same spot in the next row or to whatever is
// there after loading (keepFocusIn).
export function FocusKeeper({ children, className, testId, ref }: FocusKeeperProps) {
  const own = useRef<HTMLDivElement>(null);
  const region = ref ?? own;
  useEffect(() => {
    const container = region.current;
    return container === null ? undefined : keepFocusIn(container);
  }, [region]);
  return (
    <div ref={region} tabIndex={-1} className={cn("flex min-w-0 flex-col", className)} data-testid={testId}>
      {children}
    </div>
  );
}
