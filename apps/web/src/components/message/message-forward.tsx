import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { isChannel, isOwnChat } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { useMessages } from "@/messages";
import type { ForwardedMessage, Message, Space } from "@/types";
import { ForwardedBlock } from "./forwarded-block";
import { useForwardOrigin } from "./use-forward-origin";

interface PlaceProps {
  space: Space;
  message: Message;
  forwarded: ForwardedMessage;
}

// Where the original stands: for whoever can read it there, the way to it; everybody else learns only what kind of
// place it is.
function ForwardPlace({ space, message, forwarded }: PlaceProps) {
  const texts = useMessages().forward;
  const nameOf = useConversationName(space);
  const { place } = forwarded;
  const origin = useForwardOrigin(space, message);
  // Read only: the sidebar holds the person's conversations.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  if (place === null) {
    return null;
  }
  if (origin === undefined) {
    // Its line is there from the start: the history would jump otherwise.
    return <p className="text-caption">&nbsp;</p>;
  }
  if (origin === null) {
    return (
      <p className="text-caption text-muted" data-testid="forwarded-place" data-place={place}>
        {texts.place[place]}
      </p>
    );
  }
  const conversation = conversations?.items.find((entry) => entry.id === origin.conversationId);
  const label =
    conversation === undefined
      ? texts.origin.unnamed
      : isChannel(conversation)
        ? texts.origin.channel({ name: conversation.name })
        : isOwnChat(conversation)
          ? texts.origin.own
          : texts.origin.direct({ name: nameOf(conversation) });
  return (
    <p className="flex text-caption text-muted">
      <Link
        to="/s/$slug/c/$conversationId/m/$messageId"
        params={{ slug: space.slug, conversationId: origin.conversationId, messageId: origin.messageId }}
        className="flex min-w-0 items-center wrap-anywhere underline underline-offset-2 hover:text-foreground pointer-coarse:min-h-touch"
        data-testid="forwarded-origin"
        data-conversation-id={origin.conversationId}
      >
        {label}
      </Link>
    </p>
  );
}

// What a message forwards, below its text; nothing for any other message.
export function MessageForward({ space, message }: { space: Space; message: Message }) {
  const { forwarded } = message;
  if (forwarded == null) {
    return null;
  }
  return (
    <ForwardedBlock
      forwarded={forwarded}
      space={space}
      place={<ForwardPlace space={space} message={message} forwarded={forwarded} />}
    />
  );
}
