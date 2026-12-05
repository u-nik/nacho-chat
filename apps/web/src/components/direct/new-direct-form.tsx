import { useInfiniteQuery } from "@tanstack/react-query";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { MemberPicker } from "@/components/members/member-picker";
import { useAllPages } from "@/components/members/use-all-pages";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { DIRECT_OTHERS_MAX } from "@/constants/limits";
import { selectableMembers } from "@/lib/participants";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useNewDirectForm } from "./use-new-direct-form";

// Der Inhalt des Dialogs „Neue Direktnachricht“: eine bis sieben andere aktive Personen des Space. Gesucht wird in der Liste, die dafür bis zum Ende gelesen wird.
export function NewDirectForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.direct;
  const query = useInfiniteQuery(memberQueries.list(space.id));
  const complete = useAllPages(query);
  const candidates = selectableMembers(
    query.data?.pages.flatMap((page) => page.items) ?? [],
    space.membership.memberId,
  );
  const form = useNewDirectForm(space, candidates);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="new-direct-form">
      <div className="flex flex-col gap-3">
        {query.isError ? (
          <ErrorPanel
            error={query.error}
            onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
          />
        ) : query.data === undefined ? (
          <p role="status" className="text-muted" data-testid="new-direct-pending">
            {messages.loading}
          </p>
        ) : candidates.length === 0 && complete ? (
          <p className="rounded-surface border border-border p-4 text-center text-muted" data-testid="new-direct-none">
            {texts.none}
          </p>
        ) : (
          <>
            <MemberPicker
              members={candidates}
              selected={form.selected}
              onToggle={form.toggle}
              full={form.full}
              loading={!complete}
              disabled={form.busy}
            />
            <p
              role="status"
              className="text-caption text-muted"
              data-testid="new-direct-count"
              data-count={form.selected.length}
              data-full={form.full}
            >
              {form.full ? texts.full(DIRECT_OTHERS_MAX) : texts.selected(form.selected.length, DIRECT_OTHERS_MAX)}
            </p>
          </>
        )}
      </div>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="new-direct-error"
          {...(form.unavailable ? { overrides: { invalid_request: texts.unavailable } } : {})}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          disabled={!form.ready}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="new-direct-submit"
        />
      </DialogFooter>
    </form>
  );
}
