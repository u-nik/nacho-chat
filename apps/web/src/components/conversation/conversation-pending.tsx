import { usePageTitle } from "@/components/layout/use-page-title";
import { HistoryPending } from "@/components/message/history-pending";
import type { Space } from "@/types";

// Steht, solange die Konversation zur Adresse noch nicht feststeht. Das Fenster trägt bis dahin den Namen des Space, nicht mehr den Titel der Ansicht davor.
export function ConversationPending({ space }: { space: Space }) {
  usePageTitle(space.name);
  return <HistoryPending />;
}
