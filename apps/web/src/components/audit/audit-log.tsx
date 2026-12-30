import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { type AuditTexts, auditFilterCount, auditRequest } from "@/lib/audit";
import { formatDate, formatList } from "@/lib/format";
import { auditQueries } from "@/lib/queries/audit";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";
import { AuditEntry } from "./audit-entry";
import { useAuditFilters } from "./use-audit-filters";

// A Space's audit log as the filters in the URL narrow it, newest entry first, across the pages of the API. Nothing
// keeps it current on its own: "Refresh" loads it again. While other filters load, the old entries stay.
export function AuditLog({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.audit;
  const { address } = useAuditFilters();
  const list = useInfiniteQuery({
    ...auditQueries.list(space.id, auditRequest(address)),
    placeholderData: keepPreviousData,
  });
  const words: AuditTexts = {
    system: texts.system,
    operator: texts.operator,
    deletedAccount: messages.members.deletedAccount,
    directConversation: texts.directConversation,
    roles: messages.roles,
    fields: texts.fields,
    permissions: messages.permissions.texts,
    applicationWithHost: texts.applicationWithHost,
    list: (items) => formatList(locale, items),
    date: (iso) => formatDate(locale, iso),
    actions: texts.actions,
    unknown: texts.unknown,
  };
  const pending = (
    <p role="status" className="text-muted" data-testid="audit-pending">
      {texts.pending}
    </p>
  );
  if (list.isPending) {
    return pending;
  }
  if (list.data === undefined) {
    return <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />;
  }
  const events = list.data.pages.flatMap((page) => page.items);
  // The entries still belong to other filters, or the log is loading again right now.
  const stale = list.isPlaceholderData || list.isRefetching;
  const filtered = auditFilterCount(address) > 0;
  const refresh = (
    <Button
      variant="secondary"
      size="sm"
      disabled={stale}
      onClick={() => void list.refetch()}
      data-testid="audit-refresh"
    >
      <RefreshCw aria-hidden="true" className={cn(list.isRefetching && "motion-safe:animate-spin")} />
      {texts.refresh}
    </Button>
  );
  if (events.length === 0) {
    // The previous filters found nothing and the new ones are on their way: nobody knows yet whether there are entries.
    if (list.isPlaceholderData) {
      return pending;
    }
    return (
      <div className="flex flex-col gap-4">
        {list.isError && <ErrorNote error={list.error} testId="audit-error" />}
        <div className="flex flex-col gap-1" data-testid="audit-empty" data-filtered={filtered}>
          <p className="text-heading">{texts.empty.title}</p>
          <p className="text-muted">{filtered ? texts.empty.filtered : texts.empty.text}</p>
        </div>
        <div>{refresh}</div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {list.isError && <ErrorNote error={list.error} testId="audit-error" />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-caption text-muted" data-testid="audit-count">
          {list.hasNextPage ? texts.countMore({ count: events.length }) : texts.count({ count: events.length })}
        </p>
        {refresh}
      </div>
      <ul
        aria-label={texts.entries}
        aria-busy={stale}
        className={cn(
          "flex flex-col divide-y divide-border rounded-surface border border-border transition-opacity",
          stale && "opacity-50",
        )}
        data-testid="audit-entries"
        data-stale={stale}
        data-complete={!list.hasNextPage}
      >
        {events.map((event) => (
          <AuditEntry key={event.id} space={space} event={event} words={words} />
        ))}
      </ul>
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="audit-more"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
