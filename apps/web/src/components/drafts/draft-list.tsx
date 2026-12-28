import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Notice } from "@/components/layout/notice";
import { LIMITS } from "@/constants/limits";
import { conversationQueries } from "@/lib/queries/conversations";
import { draftQueries } from "@/lib/queries/drafts";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { DraftRow } from "./draft-row";
import { useDraftActions } from "./use-draft-actions";
import { useShownDrafts } from "./use-draft-sync";

// What the person has begun to write in the Space and not sent, the one changed last first: the drafts on the server and
// those that are only on this device so far.
export function DraftList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.drafts;
  const query = useQuery(draftQueries.list(space.id));
  const drafts = useShownDrafts(space.id);
  // Read only: the sidebar holds the list of the person's conversations; here it names the places.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const actions = useDraftActions();

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="drafts-pending" />;
  }
  // Without the server's list, those of this device still show.
  if (query.data === undefined && drafts.length === 0) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const now = new Date();
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="drafts-error" />}
      {drafts.some((entry) => entry.onlyHere === "limit") && (
        <Notice tone="warning" testId="drafts-full">
          {texts.full({ max: LIMITS.draftsPerMember })}
        </Notice>
      )}
      {drafts.length === 0 ? (
        <div className="flex flex-col gap-1" data-testid="drafts-empty">
          <p className="text-heading">{texts.empty.title}</p>
          <p className="text-muted">{texts.empty.text}</p>
        </div>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="drafts-list"
          data-count={drafts.length}
        >
          {drafts.map((entry) => (
            <DraftRow
              key={entry.key}
              space={space}
              entry={entry}
              conversation={conversations?.items.find((candidate) => candidate.id === entry.conversationId)}
              now={now}
              onCopy={() => actions.copy(entry)}
              onDelete={() => void actions.remove(entry)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
