import { useInfiniteQuery } from "@tanstack/react-query";
import { Ban, UserRoundMinus } from "lucide-react";
import { useId, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicker } from "@/components/members/member-picker";
import { MemberPicture } from "@/components/members/member-picture";
import { RoleBadge } from "@/components/members/role-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { toggleSelected } from "@/lib/participants";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Group, Member, Space } from "@/types";
import { useGroupMemberActions } from "./use-group-member-actions";

interface GroupMembersProps {
  space: Space;
  group: Group;
  // Whether the person may add and remove members.
  manages: boolean;
}

// The content of a group's "Members" dialog: the list across all pages of the API, plus adding and removing for whoever
// manages the group.
export function GroupMembers({ space, group, manages }: GroupMembersProps) {
  const messages = useMessages();
  const texts = messages.groups.members;
  const query = useInfiniteQuery(groupQueries.members(space.id, group.id));
  const actions = useGroupMemberActions(space, group);
  // null: the list. Otherwise the selection of those who are to be added.
  const [selected, setSelected] = useState<Member[] | null>(null);
  const id = useId();
  useFormDialogGuard({ dirty: selected !== null && selected.length > 0, busy: actions.busy });
  const ownId = space.membership.memberId;
  const members = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (selected !== null) {
    return (
      <form
        className="flex flex-col gap-6"
        onSubmit={async (event) => {
          event.preventDefault();
          if (actions.busy || selected.length === 0) {
            return;
          }
          const left = await actions.add(selected.map((member) => member.id));
          const rest = selected.filter((member) => left.includes(member.id));
          setSelected(rest.length === 0 ? null : rest);
        }}
        data-testid="add-group-members"
      >
        <div className="flex flex-col gap-3">
          <h3 className="text-heading">{texts.adding.title}</h3>
          <MemberPicker
            space={space}
            withSelf
            excluded={members.map((entry) => entry.member.id)}
            selected={selected}
            onToggle={(member) => setSelected(toggleSelected(selected, member, Number.POSITIVE_INFINITY))}
            disabled={actions.busy}
            // A guest belongs to no group: for the groups of the Space, a guest is not there (3.3).
            lockOf={(member) => (member.role === "guest" ? texts.adding.guestLocked : null)}
            none={texts.adding.none}
            noneTestId="add-group-members-none"
          />
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={actions.busy}
            onClick={() => setSelected(null)}
            data-testid="add-group-members-back"
          >
            {messages.common.back}
          </Button>
          <SubmitButton
            busy={actions.busy}
            disabled={selected.length === 0}
            label={texts.adding.submit({ count: selected.length })}
            busyLabel={texts.adding.submitting}
            data-testid="add-group-members-submit"
          />
        </DialogFooter>
      </form>
    );
  }
  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="group-members-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  return (
    <div className="flex flex-col gap-4" data-testid="group-members">
      {query.isError && <ErrorNote error={query.error} testId="group-members-error" />}
      <p
        id={`${id}-count`}
        className="text-caption text-muted"
        data-testid="group-members-count"
        data-count={group.memberCount}
      >
        {messages.groups.count({ count: group.memberCount })}
      </p>
      {members.length === 0 ? (
        <p
          className="rounded-surface border border-border p-4 text-center text-muted"
          data-testid="group-members-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-labelledby={`${id}-count`}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="group-member-list"
          data-complete={!query.hasNextPage}
        >
          {members.map(({ member, role, customRole }) => {
            const name = memberLabel(member, messages.members.deletedAccount);
            const self = member.id === ownId;
            return (
              <li
                key={member.id}
                className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                data-testid="group-member-row"
                data-member-id={member.id}
                data-name={name}
                data-self={self}
                data-status={member.status}
              >
                <MemberPicture member={member} size="sm" />
                <p className="flex min-w-32 flex-1 items-center gap-2 text-label">
                  <MemberName member={member} testId="group-member-name" />
                  {self && <Badge variant="accent">{messages.members.you}</Badge>}
                  <BotBadge kind={member.kind} />
                  <ExternalMark space={externalSpaceOf(member)} />
                </p>
                {member.status !== "active" && (
                  <Badge variant="warning" data-testid="group-member-status">
                    <Ban aria-hidden="true" />
                    {messages.members.status[member.status]}
                  </Badge>
                )}
                <RoleBadge role={role} customRole={customRole} />
                {manages && (
                  <Button
                    variant="dangerGhost"
                    size="icon"
                    aria-label={texts.remove({ name })}
                    title={texts.remove({ name })}
                    disabled={actions.busy}
                    onClick={() => actions.remove(member)}
                    data-testid="group-member-remove"
                  >
                    <UserRoundMinus aria-hidden="true" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="group-members-more"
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
        {manages && (
          <Button disabled={actions.busy} onClick={() => setSelected([])} data-testid="group-members-add">
            {texts.add}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
