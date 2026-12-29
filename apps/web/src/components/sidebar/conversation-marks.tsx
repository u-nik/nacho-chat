import { Archive, Ban, BellOff, Bot, Link2, Pencil } from "lucide-react";
import { PausedMark } from "@/components/members/paused-mark";
import { directPeer, inactiveParticipants, isMuted, withBot } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface ConversationMarksProps {
  space: Space;
  conversation: Conversation;
  // Something the person began to write waits there.
  draft: boolean;
}

// What an entry of a list of conversations says about its conversation with icons, in the sidebar and among the direct
// messages: a draft, a bot, paused notifications, shared, muted, archived, somebody no longer active.
export function ConversationMarks({ space, conversation, draft }: ConversationMarksProps) {
  const messages = useMessages();
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
  const peer = directPeer(conversation, space.membership.memberId);
  const shared = conversation.shared ?? null;
  return (
    <>
      {draft && (
        <>
          <Pencil aria-hidden="true" data-testid="conversation-link-draft" />
          <span className="sr-only">{messages.drafts.waiting}</span>
        </>
      )}
      {withBot(conversation, space.membership.memberId) && (
        <>
          <Bot aria-hidden="true" data-testid="conversation-link-bot" />
          <span className="sr-only">{messages.members.bot}</span>
        </>
      )}
      {peer !== undefined && <PausedMark spaceId={space.id} memberId={peer.id} />}
      {/* Shared with another Space (3.27): what is said here is copied there. */}
      {shared !== null && (
        <>
          <Link2 aria-hidden="true" data-testid="conversation-link-shared" data-space={shared.spaceName} />
          <span className="sr-only">{messages.conversation.sharedWith({ space: shared.spaceName })}</span>
        </>
      )}
      {isMuted(conversation) && (
        <>
          <BellOff aria-hidden="true" />
          <span className="sr-only">{messages.notify.level.muted}</span>
        </>
      )}
      {conversation.archivedAt !== null && (
        <>
          <Archive aria-hidden="true" />
          <span className="sr-only">{messages.conversation.archived}</span>
        </>
      )}
      {inactive.length > 0 && (
        <>
          <Ban aria-hidden="true" />
          <span className="sr-only">
            {lone === undefined ? messages.conversation.inactive : messages.members.status[lone.status]}
          </span>
        </>
      )}
    </>
  );
}
