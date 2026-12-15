import { use, useEffect } from "react";
import { publicConfig } from "@/lib/public-config";
import { pageTitle } from "@/lib/title";
import { CoveredContext } from "./covered";

// Sets the window title for the view currently shown: first the view, then its frame, such as the Space. A view that
// a layer covers (the conversation under its thread in a narrow window) leaves the title to the layer, and sets its own
// again once it is uncovered.
export function usePageTitle(...parts: (string | null | undefined)[]): void {
  const title = pageTitle(parts, publicConfig.appName);
  const covered = use(CoveredContext);
  useEffect(() => {
    if (!covered) {
      document.title = title;
    }
  }, [title, covered]);
}
