import { useEffect, useRef, useState } from "react";
import { ANNOUNCEMENT_LENGTH } from "@/constants/chat";
import { withEmojiNames } from "@/lib/custom-emoji";
import { said, withoutText } from "@/lib/forwarding";
import { memberLabel } from "@/lib/members";
import { arrivedSince, summarize } from "@/lib/messages";
import { unstructured } from "@/lib/plain-text";
import { shownPriority } from "@/lib/priority";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Message, Space } from "@/types";

export interface Announcement {
  // Separates announcements with the same wording: only a new element is read out again.
  id: number;
  text: string;
}

// What screen readers hear about other people's new messages: the latest one added at the end of the conversation.
// Whatever is only loaded (on opening, while paging, after a jump) is not announced.
export function useAnnouncement(messages: readonly Message[], space: Space, atEnd: boolean): Announcement | null {
  const texts = useMessages();
  const ownMemberId = space.membership.memberId;
  const formulas = hasFormulas(space);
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
      const shown = said(arrived);
      const { body, customEmoji } = shown;
      const priority = shownPriority(arrived.priority);
      const heard = {
        author: memberLabel(arrived.author, texts.members.deletedAccount),
        // A message without text carries files, or deletes itself: the announcement then says so.
        text:
          body === ""
            ? withoutText(shown, texts)
            : summarize(withEmojiNames(unstructured(body, formulas), customEmoji ?? []), ANNOUNCEMENT_LENGTH),
      };
      setAnnouncement({
        id: arrived.seq,
        text:
          priority === null
            ? texts.history.announce(heard)
            : texts.history.announceMarked({ ...heard, priority: texts.priority.levels[priority] }),
      });
    }
  }, [messages, lastSeq, atEnd, ownMemberId, formulas, texts]);

  return announcement;
}
