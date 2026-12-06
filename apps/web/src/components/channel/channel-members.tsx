import { useInfiniteQuery } from "@tanstack/react-query";
import { Ban, UserRoundMinus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Notice } from "@/components/layout/notice";
import { useFocusFallback } from "@/components/layout/use-focus-fallback";
import { RoleBadge } from "@/components/members/role-badge";
import { useAllPages } from "@/components/members/use-all-pages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { describeError } from "@/lib/api/errors";
import { channelRights } from "@/lib/channels";
import { memberLabel } from "@/lib/members";
import { toggleSelected } from "@/lib/participants";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { AddChannelMembers } from "./add-channel-members";
import { useChannelMemberActions } from "./use-channel-member-actions";

interface ChannelMembersProps {
  space: Space;
  conversation: Conversation;
}

// Der Inhalt des Dialogs „Mitglieder“ eines Channels: die Liste über alle Seiten der API, dazu Hinzufügen und Herausnehmen, soweit die Person es darf.
export function ChannelMembers({ space, conversation }: ChannelMembersProps) {
  const messages = useMessages();
  const texts = messages.channel.members;
  const query = useInfiniteQuery(conversationQueries.members(space.id, conversation.id));
  // Die Rolle steht nur in der Mitgliederliste des Space. Sie wird dafür bis zum Ende gelesen, sonst trüge nur ein Teil der Zeilen eine Rolle; bis dahin erscheint sie Zeile für Zeile.
  const spaceMembers = useInfiniteQuery(memberQueries.list(space.id));
  useAllPages(spaceMembers);
  const actions = useChannelMemberActions(space, conversation);
  // null: die Liste. Sonst die Auswahl derer, die hinzukommen sollen.
  const [selected, setSelected] = useState<string[] | null>(null);
  const id = useId();
  const listRef = useRef<HTMLUListElement>(null);
  // Mit der Meldung zu den Rollen geht ihre Schaltfläche: Der Fokus geht dann an die Liste, der sie fehlten.
  const keepFocus = useFocusFallback(spaceMembers.isError, spaceMembers.isFetching, listRef);
  useFormDialogGuard({ dirty: selected !== null && selected.length > 0, busy: actions.busy });

  const rights = channelRights(space.membership, conversation);
  const ownId = space.membership.memberId;
  // Dem Haupt-Channel gehören alle an: Dort kommt niemand dazu und niemand heraus.
  const mayAdd = rights.add && conversation.archivedAt === null && !conversation.isMain;
  const mayRemove = rights.manage && !conversation.isMain;

  if (selected !== null) {
    return (
      <AddChannelMembers
        space={space}
        conversation={conversation}
        selected={selected}
        onToggle={(memberId) => setSelected(toggleSelected(selected, memberId, Number.POSITIVE_INFINITY))}
        onAdd={async (memberIds) => {
          if (await actions.add(memberIds)) {
            setSelected(null);
          }
        }}
        onBack={() => setSelected(null)}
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
  const roles = new Map(
    spaceMembers.data?.pages.flatMap((page) => page.items).map((member) => [member.id, member.role]),
  );
  const members = query.data.pages.flatMap((page) => page.items);
  // Ohne die Liste des Space fehlen den Zeilen die Rollen: Das sagt der Dialog, statt sie still wegzulassen.
  const rolesError = spaceMembers.isError ? describeError(spaceMembers.error, messages.errors) : null;
  return (
    <div className="flex flex-col gap-4" data-testid="channel-members">
      {query.isError && <ErrorNote error={query.error} testId="channel-members-error" />}
      {rolesError !== null && (
        <Notice
          tone="warning"
          role="alert"
          title={texts.rolesFailed}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                keepFocus();
                void (spaceMembers.isFetchNextPageError ? spaceMembers.fetchNextPage() : spaceMembers.refetch());
              }}
              data-testid="channel-member-roles-retry"
            >
              {messages.errorView.retry}
            </Button>
          }
          testId="channel-member-roles-error"
        >
          <p>{rolesError.title}</p>
          {rolesError.requestId !== "" && <p>{messages.errorView.reference(rolesError.requestId)}</p>}
        </Notice>
      )}
      <p
        id={`${id}-count`}
        className="text-caption text-muted"
        data-testid="channel-members-count"
        data-count={conversation.memberCount}
      >
        {conversation.isMain ? texts.main : texts.count(conversation.memberCount)}
      </p>
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-labelledby={`${id}-count`}
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        aria-busy={actions.busy}
        data-testid="channel-member-list"
        data-complete={!query.hasNextPage}
      >
        {members.map(({ member }) => {
          const name = memberLabel(member, messages.members.deletedAccount);
          const self = member.id === ownId;
          const role = roles.get(member.id);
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
              <Avatar name={member.name} src={member.avatarUrl} size="sm" />
              <p className="flex min-w-32 flex-1 items-center gap-2 text-label">
                <span className="truncate">{name}</span>
                {self && <Badge variant="accent">{messages.members.you}</Badge>}
              </p>
              {member.status !== "active" && (
                <Badge variant="warning" data-testid="channel-member-status">
                  <Ban aria-hidden="true" />
                  {messages.members.status[member.status]}
                </Badge>
              )}
              {role !== undefined && <RoleBadge role={role} />}
              {mayRemove && !self && (
                <Button
                  variant="dangerGhost"
                  size="icon"
                  aria-label={texts.remove(name)}
                  title={texts.remove(name)}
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
        {mayAdd && (
          <Button disabled={actions.busy} onClick={() => setSelected([])} data-testid="channel-members-add">
            {texts.add}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
