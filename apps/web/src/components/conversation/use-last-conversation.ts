import { useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { writeAccountValue } from "@/lib/storage";

// Merkt die Konversation als die zuletzt geöffnete des Space, sobald die Person ihr angehört: Dort öffnet der Space das nächste Mal.
export function useLastConversation(spaceId: string, conversationId: string, member: boolean): void {
  const account = useSignedInAccount();
  useEffect(() => {
    if (member) {
      writeAccountValue(account.id, `last-conversation:${spaceId}`, conversationId);
    }
  }, [member, account.id, spaceId, conversationId]);
}
