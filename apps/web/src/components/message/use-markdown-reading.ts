import { useEffect, useSyncExternalStore } from "react";
import { readingNow, requestReading, subscribeReadings } from "@/lib/markdown-reader";
import type { Reading } from "@/lib/markdown-syntax";

// Was die Darstellung über einen Text wissen muss, bevor sie ihn als Markdown zeigt (src/lib/markdown-reader.ts). undefined, solange ein langer Text auf den Worker wartet.
export function useMarkdownReading(text: string): Reading | undefined {
  const reading = useSyncExternalStore(subscribeReadings, () => readingNow(text));
  useEffect(() => {
    if (reading === undefined) {
      requestReading(text);
    }
  }, [reading, text]);
  return reading;
}
