import { useEffect, useEffectEvent } from "react";
import { Area } from "@/components/layout/area";
import { GuestMark } from "@/components/members/guest-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { seenBy } from "@/lib/seen";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

interface SeenDialogProps {
  conversation: Conversation;
  ownMemberId: string;
  // The place in the history of the message the dialog is about; null: closed.
  seq: number | null;
  // Whether the message has been deleted, as in another window: the dialog closes then.
  deleted: boolean;
  onClose: () => void;
  // The history: focus goes there if the button that opened the dialog is gone, as after the message was deleted.
  list: () => HTMLElement | null;
}

// Who in a group has seen one's own message so far (docs/specification.md 3.13); whoever sees it meanwhile joins them.
export function SeenDialog({ conversation, ownMemberId, seq, deleted, onClose, list }: SeenDialogProps) {
  const messages = useMessages();
  const texts = messages.message.seen;
  const seen = conversation.membership?.seen;
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (deleted) {
      leave();
    }
  }, [deleted]);
  return (
    <Dialog
      open={seq !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent
        closeLabel={messages.common.close}
        size="xl"
        fallbackFocus={() => {
          list()?.focus({ preventScroll: true });
          return null;
        }}
        data-testid="seen-dialog"
      >
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{texts.description}</DialogDescription>
          <Area>
            {seq !== null && <SeenMembers conversation={conversation} ownMemberId={ownMemberId} seq={seq} />}
            {seen?.everybodyShares === false && (
              <p className="text-caption text-muted" data-testid="seen-not-everybody">
                {texts.notEverybody}
              </p>
            )}
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function SeenMembers({
  conversation,
  ownMemberId,
  seq,
}: {
  conversation: Conversation;
  ownMemberId: string;
  seq: number;
}) {
  const members = seenBy(conversation, ownMemberId, seq);
  const empty = useMessages().message.seen.empty;
  if (members.length === 0) {
    return (
      <p className="text-muted" data-testid="seen-empty">
        {empty}
      </p>
    );
  }
  return (
    <ul
      className="flex flex-col divide-y divide-border rounded-surface border border-border"
      data-testid="seen-members"
    >
      {members.map((member) => (
        <li
          key={member.id}
          className="flex min-h-12 items-center gap-3 px-3 py-2"
          data-testid="seen-member"
          data-member-id={member.id}
        >
          <MemberPicture member={member} size="sm" />
          <MemberName member={member} className="text-label" testId="seen-member-name" />
          <GuestMark guest={member.guest} />
        </li>
      ))}
    </ul>
  );
}
