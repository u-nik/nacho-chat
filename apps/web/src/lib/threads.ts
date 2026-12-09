import type { components } from "./api/schema";
import type { HistoryParam } from "./messages.ts";

type Thread = components["schemas"]["Thread"];

interface ThreadPage {
  items: Thread[];
}

// Where a page of a thread's replies comes from: like a page of the history, or the page around a sequence number, at
// which a reply's permalink opens the thread.
export interface RepliesParam extends HistoryParam {
  around?: number;
}

// The thread opens at the linked reply, otherwise at its end.
export function repliesStart(anchorSeq: number | null): RepliesParam {
  return anchorSeq === null ? {} : { around: anchorSeq };
}

// The followed threads of a conversation that have something unread, by root message: how many replies came after the
// person's read state. A page from a server that does not know the filter yet also carries threads of other
// conversations; they are left out.
export function unreadReplies(pages: readonly ThreadPage[], conversationId: string): Map<string, number> {
  const unread = new Map<string, number>();
  for (const page of pages) {
    for (const thread of page.items) {
      if (thread.root.conversationId === conversationId && thread.following && thread.unreadCount > 0) {
        unread.set(thread.root.id, thread.unreadCount);
      }
    }
  }
  return unread;
}
