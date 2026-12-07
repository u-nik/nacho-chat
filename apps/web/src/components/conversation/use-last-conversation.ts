import { useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { writeAccountValue } from "@/lib/storage";

// Remembers the conversation as the last one opened in the Space, as soon as the person belongs to it: the Space opens
// there the next time.
export function useLastConversation(spaceId: string, conversationId: string, member: boolean): void {
  const account = useSignedInAccount();
  useEffect(() => {
    if (member) {
      writeAccountValue(account.id, `last-conversation:${spaceId}`, conversationId);
    }
  }, [member, account.id, spaceId, conversationId]);
}
