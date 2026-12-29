import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Ban, Plus, UserRoundMinus } from "lucide-react";
import { useId } from "react";
import { useFormDialogUnsaved } from "@/components/form/form-dialog-context";
import { ErrorPanel } from "@/components/layout/error-panel";
import { BotBadge } from "@/components/members/bot-badge";
import { CustomStatusMark } from "@/components/members/custom-status-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicker } from "@/components/members/member-picker";
import { MemberPicture } from "@/components/members/member-picture";
import { RoleBadge } from "@/components/members/role-badge";
import { ProfileTriggersContext } from "@/components/members/use-profile-triggers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { memberLabel } from "@/lib/members";
import { toggleSelected } from "@/lib/participants";
import { conversationQueries } from "@/lib/queries/conversations";
import { roleQueries } from "@/lib/queries/roles";
import { permissionsOf } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Conversation, Member, Space } from "@/types";
import type { ChannelPosters as Posters } from "./use-channel-posters";

interface ChannelPostersProps {
  space: Space;
  conversation: Conversation;
  // Whether the person names them; otherwise they only see who it is.
  editable: boolean;
  posters: Posters;
}

// "Who may post" in a channel's settings (3.5): who of it may manage channels, who always may, and whom the channel names.
// Whoever may restrict the channel adds and removes names; both hold at once.
export function ChannelPosters({ space, conversation, editable, posters }: ChannelPostersProps) {
  const messages = useMessages();
  const texts = messages.channel.posters;
  const headingId = useId();
  // A profile card would lead away from what is not saved yet, here or on another tab: then the names open none.
  const unsaved = useFormDialogUnsaved();
  const query = useInfiniteQuery(conversationQueries.posters(space.id, conversation.id));
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];
  const { chosen } = posters;
  const known = new Set(entries.map((entry) => entry.member.id));
  // What a role of the Space allows, its list says. Without it, and for whoever is on a page that is not loaded, naming
  // them again changes nothing.
  const { data: roles } = useQuery({ ...roleQueries.list(space.id), enabled: editable && chosen !== null });
  const managesChannels = (member: Member) =>
    permissionsOf(member, space.settings, roles?.items)?.includes("channels.manage") === true;
  const lockOf = (member: Member) => (managesChannels(member) || known.has(member.id) ? texts.adding.already : null);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3"
      data-testid="channel-posters"
      data-editable={editable}
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-label">
          {texts.title}
        </h3>
        <p className="text-caption text-muted">{editable ? texts.text : texts.textReadOnly}</p>
      </div>
      {query.isError && query.data === undefined ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <p role="status" className="text-caption text-muted" data-testid="channel-posters-pending">
          {messages.loading}
        </p>
      ) : (
        entries.length > 0 && (
          <ul
            aria-labelledby={headingId}
            aria-busy={posters.busy}
            className="flex flex-col divide-y divide-border rounded-surface border border-border"
            data-testid="channel-poster-list"
            data-complete={!query.hasNextPage}
          >
            {entries.map(({ member, role, customRole, namedPoster }) => {
              const name = memberLabel(member, messages.members.deletedAccount);
              return (
                <li
                  key={member.id}
                  className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                  data-testid="channel-poster-row"
                  data-member-id={member.id}
                  data-name={name}
                  data-named={namedPoster === true}
                >
                  <ProfileTriggersContext value={!unsaved}>
                    <MemberPicture member={member} size="sm" />
                    <p className="flex min-w-32 flex-1 items-center gap-2 text-label">
                      <MemberName member={member} testId="channel-poster-name" />
                      {member.id === space.membership.memberId && (
                        <Badge variant="accent">{messages.members.you}</Badge>
                      )}
                      <BotBadge kind={member.kind} />
                      <CustomStatusMark status={member.customStatus} />
                    </p>
                  </ProfileTriggersContext>
                  {member.status !== "active" && (
                    <Badge variant="warning">
                      <Ban aria-hidden="true" />
                      {messages.members.status[member.status]}
                    </Badge>
                  )}
                  <RoleBadge role={role} customRole={customRole} />
                  {editable && namedPoster === true && (
                    <Button
                      variant="dangerGhost"
                      size="icon"
                      aria-label={texts.remove({ name })}
                      title={texts.remove({ name })}
                      disabled={posters.busy}
                      onClick={() => posters.remove(member.id)}
                      data-testid="channel-poster-remove"
                    >
                      <UserRoundMinus aria-hidden="true" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="channel-posters-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      {editable && chosen === null && (
        <div>
          <Button
            variant="secondary"
            disabled={posters.busy}
            onClick={() => posters.choose([])}
            data-testid="channel-posters-add"
          >
            <Plus aria-hidden="true" />
            {texts.add}
          </Button>
        </div>
      )}
      {editable && chosen !== null && (
        <div
          className="flex flex-col gap-3 rounded-surface border border-border p-3"
          data-testid="channel-posters-choosing"
        >
          <h4 className="text-label">{texts.adding.title}</h4>
          <MemberPicker
            space={space}
            inside={conversation.id}
            withSelf
            selected={chosen}
            onToggle={(member) => posters.choose(toggleSelected(chosen, member, Number.POSITIVE_INFINITY))}
            disabled={posters.busy}
            none={texts.adding.none}
            noneTestId="channel-posters-none"
            lockOf={lockOf}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              disabled={posters.busy}
              onClick={() => posters.choose(null)}
              data-testid="channel-posters-back"
            >
              {messages.common.cancel}
            </Button>
            <Button
              disabled={posters.busy || chosen.length === 0}
              aria-busy={posters.adding}
              onClick={() => void posters.add()}
              data-testid="channel-posters-submit"
            >
              {posters.adding ? texts.adding.submitting : texts.adding.submit({ count: chosen.length })}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
