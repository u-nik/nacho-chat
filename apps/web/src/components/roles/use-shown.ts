import { type RefObject, useEffect, useRef } from "react";

// Whether the component is still in the page, for what goes on after an answer or a dialog.
export function useShown(): RefObject<boolean> {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
}
