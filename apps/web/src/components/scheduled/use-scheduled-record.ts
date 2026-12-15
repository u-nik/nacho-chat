import { useState } from "react";
import type { ScheduledMessage } from "@/types";

interface ScheduledRecord {
  // The newest state the list has had of the message, also after it has left the list.
  record: ScheduledMessage;
  // The message went out or was deleted while the form was open.
  gone: boolean;
}

// What a form about one scheduled message works on: its current state from the list, and the last one it knew once the
// message has left the list.
export function useScheduledRecord(current: ScheduledMessage | null, opened: ScheduledMessage): ScheduledRecord {
  const [known, setKnown] = useState(opened);
  if (current !== null && current !== known) {
    setKnown(current);
  }
  return { record: current ?? known, gone: current === null };
}
