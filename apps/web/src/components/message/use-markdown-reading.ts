import { useEffect, useSyncExternalStore } from "react";
import { markdownNow, requestReading, subscribeReadings } from "@/lib/markdown-reader";

// Ob die Darstellung einen Text als Markdown zeigen darf (src/lib/markdown-reader.ts). undefined, solange ein langer Text auf den Worker wartet.
export function useMarkdownReading(text: string): boolean | undefined {
  const markdown = useSyncExternalStore(subscribeReadings, () => markdownNow(text));
  useEffect(() => {
    if (markdown === undefined) {
      requestReading(text);
    }
  }, [markdown, text]);
  return markdown;
}
