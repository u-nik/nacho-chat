import { useEffect, useSyncExternalStore } from "react";
import { markdownNow, requestReading, subscribeReadings } from "@/lib/markdown-reader";

// Whether the rendering may show a text as Markdown (src/lib/markdown-reader.ts). undefined while a long text is
// waiting for the worker.
export function useMarkdownReading(text: string): boolean | undefined {
  const markdown = useSyncExternalStore(subscribeReadings, () => markdownNow(text));
  useEffect(() => {
    if (markdown === undefined) {
      requestReading(text);
    }
  }, [markdown, text]);
  return markdown;
}
