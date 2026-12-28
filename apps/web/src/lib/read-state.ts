// What currently holds about reading a conversation.
export interface ReadingFacts {
  // The read state the client knows; null if the person does not belong to the conversation.
  lastReadSeq: number | null;
  // The highest loaded sequence number: whoever sees the end has read up to it.
  lastLoadedSeq: number;
  // The history is in position, its bottom end is visible, and the window is visible and focused.
  watching: boolean;
  // Something is marked as unread: the read state stays put until the person reads on.
  held: boolean;
  // A report is already on its way.
  reporting: boolean;
  // One of the person's own messages is on its way.
  sending: boolean;
  // The read state whose report failed last; it is not retried in a loop.
  failedSeq: number | null;
}

// Whether the read state is due to be reported now: only forwards, and never alongside one's own message. Whoever sends
// has read up to that point; a report with the earlier state that the server processes afterwards would set it back
// behind the person's own message.
export function readReportDue(facts: ReadingFacts): boolean {
  return (
    facts.lastReadSeq !== null &&
    facts.watching &&
    !facts.held &&
    !facts.reporting &&
    !facts.sending &&
    facts.lastLoadedSeq > facts.lastReadSeq &&
    facts.lastLoadedSeq !== facts.failedSeq
  );
}

// What currently holds about reading a thread.
export interface ThreadReadingFacts {
  following: boolean;
  // The read state of whoever follows; 0 for everybody else.
  lastReadSeq: number;
  // For whoever does not follow: the latest reply that notified them through a group or a keyword and that they have not
  // read yet.
  noticeSeq: number | null;
  // The highest loaded sequence number in the thread.
  lastSeq: number;
  // The end of the thread is in view, and the window is visible and focused.
  watching: boolean;
  reporting: boolean;
  sending: boolean;
  failedSeq: number | null;
}

// Whether a thread, as the cache has it, may lack a notice that a mention just brought (specification 3.21): one the
// person does not follow, and one whose first fetch is still running, whose answer may predate the notification.
export function mayHoldNotice(thread: { following: boolean } | undefined): boolean {
  return thread?.following !== true;
}

// Whether the read state in a thread is due to be reported now: for whoever follows it, as soon as something after it
// is in view; for whoever does not follow but was notified there through a group or a keyword (3.14), once that reply is
// in view. The server then marks it read; the person still does not follow.
export function threadReadDue(facts: ThreadReadingFacts): boolean {
  const unread = facts.following
    ? facts.lastSeq > facts.lastReadSeq
    : facts.noticeSeq !== null && facts.lastSeq >= facts.noticeSeq;
  return unread && facts.watching && !facts.reporting && !facts.sending && facts.lastSeq !== facts.failedSeq;
}

// What to send to mark these conversations as read, at most `limit` per call; null: everything in the Space, in one.
export function readAllCalls(
  conversationIds: readonly string[] | null,
  limit: number,
): { conversationIds?: string[] }[] {
  if (conversationIds === null) {
    return [{}];
  }
  const calls: { conversationIds: string[] }[] = [];
  for (let start = 0; start < conversationIds.length; start += limit) {
    calls.push({ conversationIds: conversationIds.slice(start, start + limit) });
  }
  return calls;
}
