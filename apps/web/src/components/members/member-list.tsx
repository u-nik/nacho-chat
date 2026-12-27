import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Member, Role, Space } from "@/types";
import { MemberProfile } from "./member-profile";
import { MemberRow } from "./member-row";
import { useMemberActions } from "./use-member-actions";

const route = getRouteApi("/_app/s/$slug/members");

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
  // From the Space's header in the sidebar the own profile at its colors, from one's own profile card at its fields. The
  // own row may not be loaded yet.
  const asked = route.useSearch({ select: (search) => search.profile ?? null });
  const navigate = route.useNavigate();
  const own = useQuery({ ...memberQueries.one(space.id, space.membership.memberId), enabled: asked !== null });
  const [atColors, setAtColors] = useState(false);
  const ownMember = own.data;
  const arrived = useRouterState({ select: (state) => state.resolvedLocation?.href === state.location.href });
  // The address does not keep the dialog: closing it, and going back after that, lead where the person came from.
  useEffect(() => {
    if (asked === null || ownMember === undefined || !arrived) {
      return;
    }
    // The member is here at once when the sidebar has loaded it. The menu with the link, and in a narrow window its
    // drawer, first hand on the focus: the dialog opens in the task after that and returns focus to where it went.
    const timer = window.setTimeout(() => {
      void navigate({ search: {}, replace: true }).then(() => {
        setAtColors(asked === "colors");
        setRenaming(ownMember);
      });
    });
    return () => window.clearTimeout(timer);
  }, [asked, ownMember, arrived, navigate]);

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="members-pending" avatar="md" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const members = query.data.pages.flatMap((page) => page.items);
  // The dialog shows the person's row as the list has it now: a new picture appears in it at once.
  const profile = renaming === null ? null : (members.find((member) => member.id === renaming.id) ?? renaming);
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="members-error" />}
      {asked !== null && own.isError && <ErrorNote error={own.error} testId="own-member-error" />}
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
            setAtColors(false);
          }
        }}
        title={messages.members.profile.title}
        description={messages.members.profile.description(space.name)}
        testId="display-name-dialog"
      >
        {profile !== null && <MemberProfile space={space} member={profile} atColors={atColors} />}
      </FormDialog>
    </div>
  );
}
