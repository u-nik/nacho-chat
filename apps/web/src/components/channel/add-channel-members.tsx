import { useInfiniteQuery } from "@tanstack/react-query";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorPanel } from "@/components/layout/error-panel";
import { MemberPicker } from "@/components/members/member-picker";
import { useAllPages } from "@/components/members/use-all-pages";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { selectableMembers, validSelection } from "@/lib/participants";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface AddChannelMembersProps {
  space: Space;
  conversation: Conversation;
  selected: readonly string[];
  onToggle: (memberId: string) => void;
  onAdd: (memberIds: string[]) => void;
  onBack: () => void;
  busy: boolean;
}

// „Hinzufügen“ im Dialog „Mitglieder“: die aktiven Mitglieder des Space, die dem Channel noch nicht angehören. Dafür werden beide Listen bis zum Ende gelesen.
export function AddChannelMembers({
  space,
  conversation,
  selected,
  onToggle,
  onAdd,
  onBack,
  busy,
}: AddChannelMembersProps) {
  const messages = useMessages();
  const texts = messages.channel.members.adding;
  const present = useInfiniteQuery(conversationQueries.members(space.id, conversation.id));
  const everyone = useInfiniteQuery(memberQueries.list(space.id));
  const presentComplete = useAllPages(present);
  const everyoneComplete = useAllPages(everyone);
  const failed = present.isError ? present : everyone.isError ? everyone : null;

  const presentIds = new Set(present.data?.pages.flatMap((page) => page.items).map((entry) => entry.member.id));
  const candidates = selectableMembers(
    everyone.data?.pages.flatMap((page) => page.items) ?? [],
    space.membership.memberId,
    presentIds,
  );
  // Wer inzwischen dabei ist oder den Space verlassen hat, zählt nicht mehr zur Auswahl.
  const chosen = validSelection(selected, candidates);

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && chosen.length > 0) {
          onAdd(chosen);
        }
      }}
      data-testid="add-channel-members"
    >
      <div className="flex flex-col gap-3">
        <h3 className="text-heading">{texts.title}</h3>
        {failed !== null ? (
          <ErrorPanel
            error={failed.error}
            onRetry={() => void (failed.isFetchNextPageError ? failed.fetchNextPage() : failed.refetch())}
          />
        ) : !presentComplete ? (
          // Erst mit der ganzen Liste des Channels steht fest, wer noch fehlt.
          <p role="status" className="text-muted" data-testid="add-channel-members-pending">
            {messages.loading}
          </p>
        ) : candidates.length === 0 && everyoneComplete ? (
          <p
            className="rounded-surface border border-border p-4 text-center text-muted"
            data-testid="add-channel-members-none"
          >
            {texts.none}
          </p>
        ) : (
          <MemberPicker
            members={candidates}
            selected={chosen}
            onToggle={onToggle}
            loading={!everyoneComplete}
            disabled={busy}
          />
        )}
      </div>
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onBack} data-testid="add-channel-members-back">
          {messages.common.back}
        </Button>
        <SubmitButton
          busy={busy}
          disabled={chosen.length === 0}
          label={texts.submit(chosen.length)}
          busyLabel={texts.submitting}
          data-testid="add-channel-members-submit"
        />
      </DialogFooter>
    </form>
  );
}
