import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { conversationQueries } from "@/lib/queries/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { ConversationList } from "@/types";
import { type MentionScope, useMentionScope } from "./use-mention-scope";

const MARK = "rounded-control border px-1 font-medium";
const PLAIN = "border-border bg-surface-raised";
// Gilt die Mention einem selbst, fällt sie auf.
const OWN = "border-warning bg-warning/10";

interface ChannelReferenceProps {
  scope: MentionScope;
  conversationId: string;
}

// Der Verweis auf einen Channel. Den Namen kennt die eigene Liste; einen Channel, dem die Person nicht angehört, fragt sie einzeln ab, und ein privater bleibt ihr unbekannt.
function ChannelReference({ scope, conversationId }: ChannelReferenceProps) {
  const texts = useMessages().message;
  const { data: listed, isSuccess: listLoaded } = useQuery({
    ...conversationQueries.list(scope.spaceId),
    select: (list: ConversationList) => list.items.find((entry) => entry.id === conversationId)?.name ?? null,
  });
  const { data: fetched } = useQuery({
    ...conversationQueries.detail(scope.spaceId, conversationId),
    enabled: listLoaded && listed === null,
    retry: false,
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

type MentionProps = ComponentProps<"span"> & { "data-mention"?: string; "data-id"?: string };

// Ein `span` im Text einer Nachricht: Das Markdown-Plugin `markMentions` macht aus jeder Kennung eines, mit der Kennung selbst als Inhalt. Hier wird daraus der Name; wo keiner bekannt ist, bleibt stehen, was im Text steht.
export function Mention({ children, "data-mention": kind, "data-id": id }: MentionProps) {
  const messages = useMessages();
  const scope = useMentionScope();
  if (scope === null || kind === undefined) {
    return <span>{children}</span>;
  }
  if (kind === "channel" || kind === "here") {
    if (!scope.mentionsAll) {
      // Der Server hat die Mention nicht gelten lassen (wer sie schrieb, durfte es nicht): Sie ist nur Text.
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
    return <span>{children}</span>;
  }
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
