import { useState } from "react";
import { useWideLayout } from "./use-wide-layout";

// How the column to the right of the history comes in (DESIGN.md, Focus and motion): next to the conversation from the
// right, over it, as a layer, rising. Decided once when it opens: crossing the width for columns moves it without a
// second entrance.
export function useColumnEntrance(): string {
  const wide = useWideLayout();
  const [entrance] = useState(() => (wide ? "animate-column" : "animate-layer"));
  return entrance;
}
