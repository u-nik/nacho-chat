import { NavigationBar } from "@/components/layout/navigation-bar";
import { usePageTitle } from "@/components/layout/use-page-title";
import { HistoryPending } from "@/components/message/history-pending";
import type { Space } from "@/types";

// Shown while the conversation for the URL is not yet settled. Until then the window carries the Space's name, no
// longer the title of the previous view.
export function ConversationPending({ space }: { space: Space }) {
  usePageTitle(space.name);
  return (
    <>
      <NavigationBar />
      <HistoryPending />
    </>
  );
}
