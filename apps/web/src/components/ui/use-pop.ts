import { useState } from "react";
import { nextPop, type PopState, popKey } from "@/lib/pop";

// The returned number is the counter's key, and above 0 it carries `animate-pop` (src/lib/pop.ts).
export function usePop(shown: string, active = true): number {
  const [seen, setSeen] = useState<PopState>({ shown, active, pops: 0, popping: false });
  const next = nextPop(seen, shown, active);
  if (next !== seen) {
    setSeen(next);
  }
  return popKey(next);
}
