import { useEffect } from "react";
import { pageTitle } from "@/lib/title";

// Sets the window title for the view currently shown: first the view, then its frame, such as the Space.
export function usePageTitle(...parts: (string | null | undefined)[]): void {
  const title = pageTitle(parts);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
