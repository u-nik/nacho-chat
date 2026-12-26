import { useEffect, useState } from "react";

// Whether something has been true for `delayMs` without a break. What is true from the start counts at once, and it
// ends at once: for a control that must not blink with something that passes by itself.
export function useLasting(value: boolean, delayMs: number): boolean {
  const [lasted, setLasted] = useState(value);
  useEffect(() => {
    if (!value) {
      setLasted(false);
      return;
    }
    const timer = setTimeout(() => setLasted(true), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return value && lasted;
}
