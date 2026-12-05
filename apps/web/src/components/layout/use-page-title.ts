import { useEffect } from "react";
import { pageTitle } from "@/lib/title";

// Setzt den Titel des Fensters für die Ansicht, die gerade steht: erst die Ansicht, dann ihr Rahmen, etwa der Space.
export function usePageTitle(...parts: (string | null | undefined)[]): void {
  const title = pageTitle(parts);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
