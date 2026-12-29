import { useInfiniteQuery } from "@tanstack/react-query";
import { Ban, UserRoundMinus } from "lucide-react";
import { useId, useState } from "react";
import { useFormDialogGuard, useFormDialogUnsaved } from "@/components/form/form-dialog-context";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { BotBadge } from "@/components/members/bot-badge";
import { CustomStatusMark } from "@/components/members/custom-status-mark";
import { ExternalMark } from "@/components/members/external-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { RoleBadge } from "@/components/members/role-badge";
import { ProfileTriggersContext } from "@/components/members/use-profile-triggers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { canRemoveFromChannel, channelAdding, channelRights } from "@/lib/channels";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { toggleSelected } from "@/lib/participants";
import { conversationQueries } from "@/lib/queries/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Member, Space } from "@/types";
import { AddChannelMembers } from "./add-channel-members";
import { useChannelMemberActions } from "./use-channel-member-actions";

interface ChannelMembersProps {
  space: Space;
  conversation: Conversation;
}

// The tab "Members" of a channel's dialog: the list across all pages of the API, plus adding and removing, as far
// as the person may.
export function ChannelMembers({ space, conversation }: ChannelMembersProps) {
  const messages = useMessages();
  const texts = messages.channel.members;
  const query = useInfiniteQuery(conversationQueries.members(space.id, conversation.id));
  const actions = useChannelMemberActions(space, conversation);
  // null: the list. Otherwise the selection of those who are to be added.
  const [selected, setSelected] = useState<Member[] | null>(null);
  // The groups whose members are to be added.
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const id = useId();
  // A profile card would lead away from what is not saved yet on another tab: then the names open none.
  const unsaved = useFormDialogUnsaved();
  useFormDialogGuard({
    dirty: selected !== null && (selected.length > 0 || selectedGroups.length > 0),
    busy: actions.busy,
  });

  const rights = channelRights(space, conversation);
  const ownId = space.membership.memberId;
  // Every person belongs to the main channel: none of them is added there or removed. A bot is only where somebody
  // added it (3.22), so the selection of the main channel offers only bots. In the copy of a shared channel only whoever
  // shares channels adds, and only people (3.27).
  const adding = channelAdding(rights, conversation);

  if (selected !== null) {
    return (
      <AddChannelMembers
        space={space}
        conversation={conversation}
        selected={selected}
        onToggle={(member) => setSelected(toggleSelected(selected, member, Number.POSITIVE_INFINITY))}
        groups={adding.groups}
        selectedGroups={selectedGroups}
        onToggleGroup={(group) =>
          setSelectedGroups((current) =>
            current.includes(group.id) ? current.filter((entry) => entry !== group.id) : [...current, group.id],
          )
        }
        onAdd={async (memberIds, groupIds) => {
          const left = await actions.add(memberIds, groupIds);
          const rest = selected.filter((member) => left.memberIds.includes(member.id));
          setSelectedGroups([...left.groupIds]);
          setSelected(rest.length === 0 && left.groupIds.length === 0 ? null : rest);
        }}
        onBack={() => {
          setSelected(null);
          setSelectedGroups([]);
        }}
        busy={actions.busy}
      />
    );
  }
  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="channel-members-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const members = query.data.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-1 flex-col gap-4" data-testid="channel-members">
      {query.isError && <ErrorNote error={query.error} testId="channel-members-error" />}
      <p
        id={`${id}-count`}
        className="text-caption text-muted"
        data-testid="channel-members-count"
        data-count={conversation.memberCount}
      >
        {conversation.isMain ? texts.main : texts.count({ count: conversation.memberCount })}
      </p>
      <ul
        aria-labelledby={`${id}-count`}
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        aria-busy={actions.busy}
        data-testid="channel-member-list"
        data-complete={!query.hasNextPage}
      >
        {members.map(({ member, role, customRole }) => {
          const name = memberLabel(member, messages.members.deletedAccount);
          const self = member.id === ownId;
          return (
            <li
              key={member.id}
              className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              data-testid="channel-member-row"
              data-member-id={member.id}
              data-name={name}
              data-self={self}
              data-status={member.status}
            >
              <ProfileTriggersContext value={!unsaved}>
                <MemberPicture member={member} size="sm" />
              </ProfileTriggersContext>
              <p className="flex min-w-32 flex-1 items-center gap-2 text-label">
                <ProfileTriggersContext value={!unsaved}>
                  <MemberName member={member} testId="channel-member-name" />
                </ProfileTriggersContext>
                {self && <Badge variant="accent">{messages.members.you}</Badge>}
                <BotBadge kind={member.kind} />
                <ExternalMark space={externalSpaceOf(member)} />
                <CustomStatusMark status={member.customStatus} />
              </p>
              {member.status !== "active" && (
                <Badge variant="warning" data-testid="channel-member-status">
                  <Ban aria-hidden="true" />
                  {messages.members.status[member.status]}
                </Badge>
              )}
              {member.kind !== "external" && <RoleBadge role={role} customRole={customRole} />}
              {canRemoveFromChannel(rights, conversation, member) && !self && (
                <Button
                  variant="dangerGhost"
                  size="icon"
                  aria-label={texts.remove({ name })}
                  title={texts.remove({ name })}
                  disabled={actions.busy}
                  onClick={() => actions.remove(member)}
                  data-testid="channel-member-remove"
                >
                  <UserRoundMinus aria-hidden="true" />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="channel-members-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={actions.busy}>
            {messages.common.close}
          </Button>
        </DialogClose>
        {adding.people && (
          <Button disabled={actions.busy} onClick={() => setSelected([])} data-testid="channel-members-add">
            {texts.add}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
