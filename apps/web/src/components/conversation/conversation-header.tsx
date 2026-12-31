import { Archive, Ban } from "lucide-react";
import { CallButton } from "@/components/call/call-button";
import { CallShareButton } from "@/components/call/call-share-button";
import type { ChannelActions } from "@/components/channel/use-channel-actions";
import { DrawerButton } from "@/components/layout/drawer-button";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { usePageTitle } from "@/components/layout/use-page-title";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { BotBadge } from "@/components/members/bot-badge";
import { CustomStatusMark } from "@/components/members/custom-status-mark";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPresence } from "@/components/members/member-presence";
import { NotificationLevelMenu } from "@/components/notifications/notification-level-menu";
import { Badge } from "@/components/ui/badge";
import { channelMenu } from "@/lib/channels";
import { directPeer, inactiveParticipants, isChannel, otherParticipants, withBot } from "@/lib/conversations";
import { externalSpaceOf } from "@/lib/members";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { ColumnControl } from "./column-control";
import { ConversationIcon } from "./conversation-icon";
import { ConversationMenu } from "./conversation-menu";
import { DirectMenu } from "./direct-menu";
import { FavoriteButton } from "./favorite-button";
import { FilesButton } from "./files-button";
import { PinsButton } from "./pins-button";
import { RestrictedMark } from "./restricted-mark";
import { SharedMark } from "./shared-mark";
import { useConversationName } from "./use-conversation-name";

interface ConversationHeaderProps {
  space: Space;
  conversation: Conversation;
  actions: ChannelActions;
  pins: ColumnControl;
  files: ColumnControl;
}

// A conversation's header: for its members the star of a favorite, name, member count, how many of them are guests, and
// topic, what is special about it, for its members the pinned messages, the files and the notification level, and the
// menu. In a narrow window the menu holds the star and opens the files. A direct message shows the status the
// counterpart gave themselves. It sets the window title.
export function ConversationHeader({ space, conversation, actions, pins, files }: ConversationHeaderProps) {
  const messages = useMessages();
  const texts = messages.conversation;
  const name = useConversationName(space)(conversation);
  const channel = isChannel(conversation);
  const member = conversation.membership !== null;
  const wide = useWideLayout();
  const filesInMenu = wide || !member ? null : files;
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const lone = inactive.length === 1 && conversation.kind === "dm" ? inactive[0] : undefined;
  const peer = directPeer(conversation, space.membership.memberId);
  const menu = channelMenu(space, conversation);
  const counted = conversation.kind !== "dm";
  const topic = conversation.topic !== "";
  const guests = conversation.guestCount ?? 0;
  const counterpart =
    conversation.kind === "dm" ? otherParticipants(conversation, space.membership.memberId)[0] : undefined;
  usePageTitle(channel ? texts.channelTitle({ name }) : name, space.name);
  return (
    <header
      className="@container flex min-h-16 shrink-0 items-center border-b border-border px-4 py-2 md:px-6"
      data-testid="conversation-header"
      data-kind={conversation.kind}
    >
      {/* The star, the files and the start of a call come and go, with the width of the window too: focus stays here.
          Beside an open column everything moves together, so that the name keeps room and the menu stays inside. */}
      <FocusKeeper className="flex-1 flex-row items-center gap-3 md:@max-lg:gap-1">
        <DrawerButton />
        {wide && <FavoriteButton space={space} conversation={conversation} />}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <h1 className="flex min-w-0 items-center gap-2 text-title">
            <span className="flex min-w-4 items-center gap-1">
              <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
              <span className="sr-only">{texts.kinds[conversation.kind]}</span>
              {counterpart === undefined ? (
                <span className="truncate" data-testid="conversation-name">
                  {name}
                </span>
              ) : (
                <MemberName member={counterpart} shown={name} testId="conversation-name" />
              )}
            </span>
            {withBot(conversation, space.membership.memberId) && <BotBadge kind="bot" />}
            {peer !== undefined && <MemberPresence spaceId={space.id} memberId={peer.id} />}
            {counterpart !== undefined && <GuestMark guest={counterpart.guest} />}
            {/* A direct message with somebody of another Space names their Space; while it is shared, the mark of the
                connection names it already (3.27). */}
            {counterpart !== undefined && conversation.shared == null && (
              <ExternalMark space={externalSpaceOf(counterpart)} />
            )}
            <RestrictedMark conversation={conversation} />
            <SharedMark conversation={conversation} />
            {conversation.archivedAt !== null && (
              <Badge variant="warning" data-testid="conversation-archived">
                <Archive aria-hidden="true" />
                {texts.archived}
              </Badge>
            )}
            {inactive.length > 0 && (
              <Badge variant="warning" data-testid="conversation-inactive">
                <Ban aria-hidden="true" />
                {lone === undefined ? texts.inactive : messages.members.status[lone.status]}
              </Badge>
            )}
          </h1>
          {/* Beside an open column the counts alone may be too long: they end here, not under the buttons. The status of a
              direct message fits itself in, and its button keeps the ring of its focus. */}
          <p
            className={cn("flex min-w-0 items-center gap-2 text-caption text-muted", counted && "overflow-hidden")}
            data-testid="conversation-meta"
          >
            {peer !== undefined && <CustomStatusMark status={peer.customStatus} withText />}
            {counted && (
              <span className="shrink-0" data-testid="conversation-members" data-count={conversation.memberCount}>
                {texts.members({ count: conversation.memberCount })}
              </span>
            )}
            {/* "12 members · 2 guests": a server of the previous release does not count guests, there are none. */}
            {counted && guests > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="shrink-0" data-testid="conversation-guests" data-count={guests}>
                  {texts.guests({ count: guests })}
                </span>
              </>
            )}
            {/* "12 members · Topic": the dot only separates, screen readers read the two one after the other. */}
            {counted && topic && (
              <span aria-hidden="true" data-testid="conversation-meta-separator">
                ·
              </span>
            )}
            {topic && (
              <span className="truncate" data-testid="conversation-topic">
                {conversation.topic}
              </span>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1 md:@max-lg:gap-0">
          <CallButton space={space} conversation={conversation} />
          <CallShareButton space={space} conversation={conversation} />
          {member && <PinsButton conversation={conversation} control={pins} />}
          {member && wide && <FilesButton control={files} />}
          <NotificationLevelMenu space={space} conversation={conversation} />
          {menu !== null ? (
            <ConversationMenu
              space={space}
              conversation={conversation}
              menu={menu}
              actions={actions}
              files={filesInMenu}
            />
          ) : (
            member && <DirectMenu space={space} conversation={conversation} name={name} files={filesInMenu} />
          )}
        </div>
      </FocusKeeper>
    </header>
  );
}
