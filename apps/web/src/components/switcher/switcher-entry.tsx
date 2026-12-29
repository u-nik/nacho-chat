import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { SpaceIcon } from "@/components/space/space-icon";
import { Badge } from "@/components/ui/badge";
import { unreadBadge } from "@/lib/conversations";
import type { SwitcherItem } from "@/lib/switcher";
import { useMessages } from "@/messages";

// A destination in the quick switcher and in the dialog that forwards a message.
export function SwitcherEntry({ item }: { item: SwitcherItem }) {
  const texts = useMessages().switcher;
  switch (item.kind) {
    case "conversation":
      return (
        <>
          <ConversationIcon kind={item.conversationKind} />
          <span className="truncate">{item.name}</span>
          <BotBadge kind={item.bot ? "bot" : "person"} />
          {/* A muted conversation reports only its mentions; as in the sidebar, those carry their sign. */}
          {item.unread > 0 && item.mentionsOnly && (
            <Badge variant="warning" className="ml-auto" aria-label={texts.mentions({ count: item.unread })}>
              @{unreadBadge(item.unread)}
            </Badge>
          )}
          {item.unread > 0 && !item.mentionsOnly && (
            <Badge variant="accent" className="ml-auto" aria-label={texts.unread({ count: item.unread })}>
              {unreadBadge(item.unread)}
            </Badge>
          )}
        </>
      );
    case "channel":
      return (
        <>
          <ConversationIcon kind="public" />
          <span className="truncate">{item.name}</span>
        </>
      );
    case "member":
      return (
        <>
          <Avatar id={item.id} name={item.name} src={item.avatarUrl} size="sm" />
          <span className="truncate">{item.name}</span>
          <BotBadge kind={item.bot ? "bot" : "person"} />
          <ExternalMark space={item.externalSpace} />
        </>
      );
    case "space":
      return (
        <>
          <SpaceIcon id={item.id} name={item.name} icon={item.icon} src={item.iconUrl} size="sm" />
          <span className="truncate">{item.name}</span>
        </>
      );
  }
}
