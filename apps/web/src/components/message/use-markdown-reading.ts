import { useEffect, useSyncExternalStore } from "react";
import { markdownNow, requestReading, subscribeReadings } from "@/lib/markdown-reader";

// Whether the rendering may show a text as Markdown (src/lib/markdown-reader.ts), in a Space with formulas or without.
// undefined while a long text is waiting for the worker.
export function useMarkdownReading(text: string, formulas: boolean): boolean | undefined {
  const markdown = useSyncExternalStore(subscribeReadings, () => markdownNow(text, formulas));
  useEffect(() => {
    if (markdown === undefined) {
      requestReading(text, formulas);
    }
  }, [markdown, text, formulas]);
  return markdown;
}
