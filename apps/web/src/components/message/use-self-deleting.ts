import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { noteOpened, type OpenedText, openingQueries, openMessage } from "@/lib/queries/openings";
import { type ReaderStanding, standingTo } from "@/lib/self-deleting";
import type { Conversation, Message, OpenedMessage, Space } from "@/types";
import { useTimeLeft } from "./use-time-left";

// The messages whose text shows in the history on screen: it takes a row out of the page once it is far enough from what
// is in view, and the row that comes back opens its message again. Only their IDs, with that of the conversation; the
// text goes with the row.
const openHere = new Map<string, string>();

// Whoever leaves a conversation and comes back finds its messages covered again.
export function useCoverOnLeaving(conversationId: string): void {
  useEffect(
    () => () => {
      for (const [messageId, shownIn] of openHere) {
        if (shownIn === conversationId) {
          openHere.delete(messageId);
        }
      }
    },
    [conversationId],
  );
}

export interface SelfDeletingControls {
  standing: ReaderStanding;
  // What the message says, as long as the person can read it and has it open here.
  text: OpenedMessage | null;
  // How many milliseconds they can still read it; null if they have not opened it, as far as this page knows.
  left: number | null;
  // The person's time is over: "here" if it ended while they had the message open.
  over: "here" | "before" | null;
  open: () => void;
  opening: boolean;
  error: unknown;
}

// A self-deleting message as the person sees it (specification 3.7). What it says is in the state of this hook and
// nowhere else: neither query cache nor browser storage holds it, and it goes when the time ends, by itself.
export function useSelfDeleting(space: Space, conversation: Conversation, message: Message): SelfDeletingControls {
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const messageId = message.id;
  const standing = standingTo(message, conversation, space.membership.memberId);
  const { data: own } = useQuery({ ...openingQueries.own(spaceId), enabled: standing === "reader" });
  const [opened, setOpened] = useState<OpenedText | null>(null);
  const [ended, setEnded] = useState<SelfDeletingControls["over"]>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const left = useTimeLeft(opened?.until ?? own?.get(messageId) ?? null);

  const open = async () => {
    if (opening) {
      return;
    }
    setOpening(true);
    setError(null);
    try {
      const next = await openMessage(spaceId, conversation.id, messageId);
      openHere.set(messageId, conversation.id);
      setOpened(next);
      if (standing === "reader") {
        noteOpened(queryClient, spaceId, messageId, next.until);
      }
    } catch (reason) {
      openHere.delete(messageId);
      if (hasErrorCode(reason, "opening_ended")) {
        setEnded("before");
      } else {
        setError(reason);
      }
    } finally {
      setOpening(false);
    }
  };

  const reopen = useEffectEvent(() => {
    if (openHere.has(messageId)) {
      void open();
    }
  });
  useEffect(() => reopen(), []);

  // The time is over while the text shows: it leaves the page without anybody doing anything.
  const passed = opened !== null && left === 0;
  useEffect(() => {
    if (passed) {
      openHere.delete(messageId);
      setOpened(null);
      setEnded("here");
    }
  }, [passed, messageId]);

  return {
    standing,
    text: passed ? null : (opened?.text ?? null),
    left,
    over: passed ? "here" : (ended ?? (left === 0 ? "before" : null)),
    open: () => void open(),
    opening,
    error,
  };
}
