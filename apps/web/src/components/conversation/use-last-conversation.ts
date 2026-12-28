import { useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { writeAccountValue } from "@/lib/storage";

// Remembers the conversation as the last one opened in the Space, as soon as the person belongs to it: the Space opens
// there the next time, and with a direct message (`direct`) the list of all of them.
export function useLastConversation(spaceId: string, conversationId: string, member: boolean, direct: boolean): void {
  const account = useSignedInAccount();
  useEffect(() => {
    if (member) {
      writeAccountValue(account.id, `last-conversation:${spaceId}`, conversationId);
    }
    if (member && direct) {
      writeAccountValue(account.id, `last-direct:${spaceId}`, conversationId);
    }
  }, [member, direct, account.id, spaceId, conversationId]);
}
