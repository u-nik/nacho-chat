import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Member, Role, Space } from "@/types";
import { DisplayNameForm } from "./display-name-form";
import { MemberRow } from "./member-row";
import { useMemberActions } from "./use-member-actions";

interface MemberListProps {
  space: Space;
  // Only the members with this role (the guests); otherwise everybody.
  role?: Extract<Role, "guest"> | undefined;
}

// A Space's members across all pages of the API; the button at the end loads the next page.
export function MemberList({ space, role }: MemberListProps) {
  const messages = useMessages();
  const query = useInfiniteQuery(memberQueries.list(space.id, role));
  const handlers = useMemberActions(space);
  const [renaming, setRenaming] = useState<Member | null>(null);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="members-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const members = query.data.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="members-error" />}
      {members.length === 0 ? (
        // Only a filtered list can be empty: everybody else sees at least themselves.
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="members-empty">
          {messages.members.noGuests}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={handlers.busy}
          data-testid="member-list"
          data-filter={role ?? "all"}
          data-complete={!query.hasNextPage}
        >
          {members.map((member) => (
            <MemberRow key={member.id} space={space} member={member} handlers={handlers} onRename={setRenaming} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="members-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      <FormDialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRenaming(null);
          }
        }}
        title={messages.members.displayName.title}
        description={messages.members.displayName.description(space.name)}
        testId="display-name-dialog"
      >
        {renaming !== null && <DisplayNameForm space={space} member={renaming} />}
      </FormDialog>
    </div>
  );
}
