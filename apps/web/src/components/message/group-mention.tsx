import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ErrorNote } from "@/components/layout/error-note";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { MemberPresence } from "@/components/members/member-presence";
import { Badge } from "@/components/ui/badge";
import { Dotted } from "@/components/ui/dotted";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { groupQueries } from "@/lib/queries/groups";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

// This long the card stays after the pointer has left the mention: long enough to move onto the card.
const CLOSE_DELAY_MS = 200;

interface GroupMentionProps {
  spaceId: string;
  // The person's own membership: the card marks them among the members.
  ownMemberId: string;
  group: { id: string; handle: string };
  className: string;
}

// A group in a message's text: its handle with `@`. On hover and on focus a card shows its name and its first members,
// each with their presence; it takes no focus, and Escape closes it.
export function GroupMention({ spaceId, ownMemberId, group, className }: GroupMentionProps) {
  const messages = useMessages();
  const texts = messages.message.group;
  const [open, setOpen] = useState(false);
  const closing = useRef<number | undefined>(undefined);
  const members = useQuery({ ...groupQueries.preview(spaceId, group.id), enabled: open });
  // Name and number of members; all groups of a Space are one list (at most a few hundred).
  const groups = useQuery({ ...groupQueries.list(spaceId), enabled: open });
  const known = groups.data?.items.find((entry) => entry.id === group.id);

  useEffect(() => () => window.clearTimeout(closing.current), []);

  const show = () => {
    window.clearTimeout(closing.current);
    setOpen(true);
  };
  const hideSoon = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };

  const loaded = members.data?.items ?? [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(className, "cursor-default")}
          aria-label={texts.label({ handle: group.handle })}
          onPointerEnter={show}
          onPointerLeave={hideSoon}
          onFocus={show}
          onBlur={hideSoon}
          // A click opens the card, it does not close it again: whoever points at the mention already sees it.
          onClick={(event) => {
            event.preventDefault();
            show();
          }}
          data-testid="mention"
          data-mention="group"
          data-group-id={group.id}
        >
          @{group.handle}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        keepsHotkeys={false}
        // The card only accompanies the mention: focus stays where it is, also when the card closes.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={show}
        onPointerLeave={hideSoon}
        className="flex flex-col gap-3"
        data-testid="group-mention-card"
        data-group-id={group.id}
      >
        {/* Until the groups are loaded, the handle stands in for the name. */}
        <div className="flex flex-col">
          <p className="truncate text-heading" data-testid="group-mention-name">
            {known?.name ?? `@${group.handle}`}
          </p>
          {known !== undefined && (
            <p className="truncate text-caption text-muted" data-testid="group-mention-detail">
              <Dotted parts={[`@${group.handle}`, texts.memberCount({ count: known.memberCount })]} />
            </p>
          )}
        </div>
        {members.isPending ? (
          <p role="status" className="text-caption text-muted" data-testid="group-mention-pending">
            {texts.loading}
          </p>
        ) : members.isError ? (
          <ErrorNote error={members.error} testId="group-mention-error" />
        ) : loaded.length === 0 ? (
          <p className="text-caption text-muted" data-testid="group-mention-empty">
            {texts.empty}
          </p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="group-mention-members">
            {loaded.map(({ member }) => {
              const name = memberLabel(member, messages.members.deletedAccount);
              return (
                <li
                  key={member.id}
                  className="flex min-w-0 items-center gap-2 text-label"
                  data-testid="group-mention-member"
                  data-member-id={member.id}
                  data-name={name}
                >
                  <Avatar id={member.id} name={member.name} src={member.avatarUrl} size="xs" />
                  <span className="min-w-0 flex-1 truncate">
                    {member.id === ownMemberId ? texts.own({ name }) : name}
                  </span>
                  <BotBadge kind={member.kind} />
                  <ExternalMark space={externalSpaceOf(member)} />
                  {member.status === "active" ? (
                    <MemberPresence spaceId={spaceId} memberId={member.id} />
                  ) : (
                    <Badge variant="warning">{messages.members.status[member.status]}</Badge>
                  )}
                </li>
              );
            })}
            {members.data?.nextCursor != null && <li className="text-caption text-muted">{texts.more}</li>}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
