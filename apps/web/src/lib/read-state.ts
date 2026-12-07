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
