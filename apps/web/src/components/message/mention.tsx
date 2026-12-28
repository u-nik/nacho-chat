import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { ProfileTrigger } from "@/components/members/profile-trigger";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { LIMITS } from "@/constants/limits";
import { memberLabel } from "@/lib/members";
import { channelLookups } from "@/lib/mentions";
import type { ProfileSubject } from "@/lib/profile-card";
import { conversationQueries } from "@/lib/queries/conversations";
import { groupQueries } from "@/lib/queries/groups";
import { memberQueries } from "@/lib/queries/members";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { ConversationList, GroupList } from "@/types";
import { GroupMention } from "./group-mention";
import { type MentionScope, useMentionScope } from "./use-mention-scope";

const MARK = "rounded-control border px-1 font-medium";
const PLAIN = "border-border bg-surface-raised";
// If the mention is for the person themselves, it stands out.
const OWN = "border-warning bg-warning/10";

interface ChannelReferenceProps {
  scope: MentionScope;
  conversationId: string;
}

const NONE: readonly string[] = [];

// The reference to a channel. The person's list knows the name; the other channels the message refers to are looked up
// together, once per message and session (specification 3.9). Whatever the answer leaves out the person cannot see: a
// private channel, or one that no longer exists. Until the answer is there, or if it fails, the channel stays unknown.
function ChannelReference({ scope, conversationId }: ChannelReferenceProps) {
  const texts = useMessages().message;
  // Read only: the sidebar holds the list of the person's conversations. Of it, only the channels of this message
  // count: a change to any other conversation does not render the reference again.
  const { data: listed } = useQuery({
    ...conversationQueries.list(scope.spaceId),
    enabled: false,
    select: (list: ConversationList) =>
      list.items
        .filter((entry) => entry.id === conversationId || scope.channels.includes(entry.id))
        .map((entry) => ({ id: entry.id, name: entry.name })),
  });
  const own = listed?.find((entry) => entry.id === conversationId);
  // Every reference of the message computes the same groups and so shares the same call. One the text holds only
  // after Markdown has decoded it (`&lt;#…&gt;`) is in none of them: it shows from the person's list or stays unknown,
  // without a call of its own, so that a message stays one call however it is written.
  const lookup =
    listed === undefined || own !== undefined
      ? NONE
      : (channelLookups(scope.channels, new Set(listed.map((entry) => entry.id)), LIMITS.pageSizeMax).find((ids) =>
          ids.includes(conversationId),
        ) ?? NONE);
  const { data: found } = useQuery({
    ...conversationQueries.references(scope.spaceId, lookup),
    enabled: lookup.length > 0,
    select: (list: ConversationList) => ({
      name: list.items.find((entry) => entry.id === conversationId)?.name ?? null,
    }),
  });
  const name = own?.name ?? found?.name ?? null;
  if (own === undefined && found !== undefined && found.name === null) {
    return (
      <span
        className={cn(MARK, PLAIN, "inline-flex items-baseline gap-1 text-muted")}
        data-testid="mention"
        data-mention="conversation"
        data-known="false"
        data-hidden="true"
      >
        <ConversationIcon kind="private" className="size-4 shrink-0 self-center" />
        {texts.hiddenChannel}
      </span>
    );
  }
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
  member: ProfileSubject;
}

// The name of a member in a text, as a button that opens their profile card. In a selection with the mouse it goes along
// like the text around it.
function MemberMark({ scope, member }: MemberMarkProps) {
  const messages = useMessages();
  const own = member.id === scope.ownMemberId;
  const shown = `@${memberLabel(member, messages.members.deletedAccount)}`;
  return (
    <ProfileTrigger
      member={member}
      shown={shown}
      // The border lies within the line, whose height stays the same.
      className={cn(MARK, own ? OWN : PLAIN, "-my-px max-w-full pointer-fine:select-text")}
      data-testid="mention"
      data-mention="member"
      data-member-id={member.id}
      data-own={own}
    >
      {shown}
    </ProfileTrigger>
  );
}

interface MemberReferenceProps {
  scope: MentionScope;
  memberId: string;
  // What stands in the text, as long as nobody knows the name.
  children: ReactNode;
}

// A member the message's mentions do not name: an event names only the members of the
// conversation. The reader asks for the member: the server answers a guest for whom they see, in another conversation
// perhaps, and with "not found" for anybody else. Then, as when the question fails, the text stays as it is.
function MemberReference({ scope, memberId, children }: MemberReferenceProps) {
  const { data } = useQuery({
    ...memberQueries.one(scope.spaceId, memberId),
    staleTime: MEMBER_REFERENCE_STALE_MS,
    retry: false,
    // Whatever was asked for once in vain, the next row with the same mention does not ask for again.
    retryOnMount: false,
  });
  return data === undefined ? <span>{children}</span> : <MemberMark scope={scope} member={data} />;
}

interface GroupReferenceProps {
  scope: MentionScope;
  groupId: string;
  // What stands in the text, as long as nobody knows the group.
  children: ReactNode;
}

// A group the message's mentions do not name: an event names no group. Whoever sees the
// whole Space has its groups loaded (the sidebar keeps them) and reads the handle there; a guest has none, and for them,
// as for a group that does not exist (any more), the text stays as it is.
function GroupReference({ scope, groupId, children }: GroupReferenceProps) {
  // Read only: nothing is asked for a mention.
  const { data: handle } = useQuery({
    ...groupQueries.list(scope.spaceId),
    enabled: false,
    select: (list: GroupList) => list.items.find((entry) => entry.id === groupId)?.handle ?? null,
  });
  if (!scope.seesWholeSpace || handle === undefined || handle === null) {
    return <span>{children}</span>;
  }
  return (
    <GroupMention
      spaceId={scope.spaceId}
      ownMemberId={scope.ownMemberId}
      group={{ id: groupId, handle }}
      className={cn(MARK, PLAIN)}
    />
  );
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
  if (kind === "emoji") {
    // A token without an emoji of the Space behind it stays text (3.28).
    const emoji = scope.customEmoji.find((entry) => entry.id === id);
    return emoji === undefined ? (
      <span>{children}</span>
    ) : (
      <CustomEmojiImage emoji={emoji} size={scope.largeEmoji ? "message" : "inline"} />
    );
  }
  if (kind === "group") {
    const group = scope.groupMentions.find((entry) => entry.id === id);
    return group === undefined ? (
      <GroupReference scope={scope} groupId={id}>
        {children}
      </GroupReference>
    ) : (
      <GroupMention spaceId={scope.spaceId} ownMemberId={scope.ownMemberId} group={group} className={cn(MARK, PLAIN)} />
    );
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
