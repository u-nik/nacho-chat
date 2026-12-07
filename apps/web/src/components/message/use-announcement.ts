import { useEffect, useRef, useState } from "react";
import { ANNOUNCEMENT_LENGTH } from "@/constants/chat";
import { memberLabel } from "@/lib/members";
import { arrivedSince, summarize } from "@/lib/messages";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

export interface Announcement {
  // Trennt gleichlautende Ansagen: Erst ein neues Element wird wieder vorgelesen.
  id: number;
  text: string;
}

// Was Screenreader über neue Nachrichten anderer hören: die jüngste, die am Ende der Konversation dazukam. Was nur geladen wird (beim Öffnen, beim Blättern, nach einem Sprung), wird nicht angesagt.
export function useAnnouncement(
  messages: readonly Message[],
  ownMemberId: string,
  atEnd: boolean,
): Announcement | null {
  const texts = useMessages();
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const lastSeq = messages.at(-1)?.seq ?? 0;
  const seen = useRef({ lastSeq, atEnd });

  useEffect(() => {
    const before = seen.current;
    seen.current = { lastSeq, atEnd };
    if (!before.atEnd || !atEnd || lastSeq <= before.lastSeq) {
      return;
    }
    const arrived = arrivedSince(messages, before.lastSeq, ownMemberId).at(-1);
    if (arrived !== undefined) {
      setAnnouncement({
        id: arrived.seq,
        text: texts.history.announce(
          memberLabel(arrived.author, texts.members.deletedAccount),
          // Eine Nachricht ohne Text trägt Dateien: Dann sagt die Ansage, wie viele.
          arrived.body === ""
            ? texts.files.count(arrived.attachments.length)
            : summarize(arrived.body, ANNOUNCEMENT_LENGTH),
        ),
      });
    }
  }, [messages, lastSeq, atEnd, ownMemberId, texts]);

  return announcement;
}
