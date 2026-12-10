import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { ConversationList } from "@/types";
import { type MentionScope, useMentionScope } from "./use-mention-scope";

const MARK = "rounded-control border px-1 font-medium";
const PLAIN = "border-border bg-surface-raised";
// If the mention is for the person themselves, it stands out.
const OWN = "border-warning bg-warning/10";

interface ChannelReferenceProps {
  scope: MentionScope;
  conversationId: string;
}

// This long the name of a channel the person does not belong to, or of a member the mentions do not name, stays valid:
// a reference that scrolls back into view does not ask again each time.
const REFERENCE_STALE_MS = 5 * 60 * 1000;

// The reference to a channel. The person's list knows the name; a channel the person does not belong to is fetched on
// its own, and a private one stays unknown to them.
function ChannelReference({ scope, conversationId }: ChannelReferenceProps) {
  const texts = useMessages().message;
  // Read only: the sidebar holds the list of the person's conversations.
  const { data: listed, isSuccess: listLoaded } = useQuery({
    ...conversationQueries.list(scope.spaceId),
    enabled: false,
    select: (list: ConversationList) => list.items.find((entry) => entry.id === conversationId)?.name ?? null,
  });
  const { data: fetched } = useQuery({
    ...conversationQueries.detail(scope.spaceId, conversationId),
    enabled: listLoaded && listed === null,
    staleTime: REFERENCE_STALE_MS,
    retry: false,
    // Whatever was asked for once in vain, the next row with the same reference does not ask for again.
    retryOnMount: false,
  });
  const name = listed ?? fetched?.name ?? null;
  if (name === null || name === "") {
    return (
      <span className="text-muted" data-testid="mention" data-mention="conversation" data-known="false">
        #{texts.unknownChannel}
      </span>
    );
  }
  return (
    <Link
      to="/s/$slug/c/$conversationId"
      params={{ slug: scope.slug, conversationId }}
      className="font-medium underline underline-offset-2 hover:text-muted"
      data-testid="mention"
      data-mention="conversation"
      data-known="true"
      data-conversation-id={conversationId}
    >
      #{name}
    </Link>
  );
}

interface MemberMarkProps {
  scope: MentionScope;
  member: { id: string; name: string };
}

function MemberMark({ scope, member }: MemberMarkProps) {
  const messages = useMessages();
  const own = member.id === scope.ownMemberId;
  return (
    <span
      className={cn(MARK, own ? OWN : PLAIN)}
      data-testid="mention"
      data-mention="member"
      data-member-id={member.id}
      data-own={own}
    >
      @{member.name === "" ? messages.members.deletedAccount : member.name}
    </span>
  );
}

interface MemberReferenceProps {
  scope: MentionScope;
  memberId: string;
  // What stands in the text, as long as nobody knows the name.
  children: ReactNode;
}

// A member the message's mentions do not name: in a channel with guests, an event names only the members of the
// conversation. Whoever sees the whole Space asks for the member; a guest would only get "not found", and for them, as
// when the question fails, the text stays as it is.
function MemberReference({ scope, memberId, children }: MemberReferenceProps) {
  const { data } = useQuery({
    ...memberQueries.one(scope.spaceId, memberId),
    enabled: scope.seesWholeSpace,
    staleTime: REFERENCE_STALE_MS,
    retry: false,
    // Whatever was asked for once in vain, the next row with the same mention does not ask for again.
    retryOnMount: false,
  });
  return data === undefined ? <span>{children}</span> : <MemberMark scope={scope} member={data} />;
}

type MentionProps = ComponentProps<"span"> & { "data-mention"?: string; "data-id"?: string };

// A `span` in a message's text: the Markdown plugin `markMentions` turns every ID into one, with the ID itself as
// content. Here it becomes the name; where none is known, whatever is in the text stays.
export function Mention({ children, "data-mention": kind, "data-id": id }: MentionProps) {
  const scope = useMentionScope();
  if (scope === null || kind === undefined) {
    return <span>{children}</span>;
  }
  if (kind === "channel" || kind === "here") {
    if (!scope.mentionsAll) {
      // The server did not accept the mention (whoever wrote it was not allowed to): it is just text.
      return <span>@{kind}</span>;
    }
    return (
      <span className={cn(MARK, OWN)} data-testid="mention" data-mention={kind} data-own="true">
        @{kind}
      </span>
    );
  }
  if (id === undefined) {
    return <span>{children}</span>;
  }
  if (kind === "conversation") {
    return <ChannelReference scope={scope} conversationId={id} />;
  }
  const member = scope.mentions.find((entry) => entry.id === id);
  if (member === undefined) {
    return (
      <MemberReference scope={scope} memberId={id}>
        {children}
      </MemberReference>
    );
  }
  return <MemberMark scope={scope} member={member} />;
}
