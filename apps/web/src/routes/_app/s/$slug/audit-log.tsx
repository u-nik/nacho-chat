import { createFileRoute } from "@tanstack/react-router";
import { AuditFilters } from "@/components/audit/audit-filters";
import { AuditLog } from "@/components/audit/audit-log";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { auditRequest } from "@/lib/audit";
import { canReadAuditLog } from "@/lib/permissions";
import { auditQueries } from "@/lib/queries/audit";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// A URL value as a list of texts: one action alone may arrive as plain text.
const texts = z
  .union([z.array(z.string()), z.string().transform((value) => [value])])
  .optional()
  .catch(undefined);

// The filters are in the URL: they survive a reload and can be shared. Whatever does not fit there counts as not given.
const searchSchema = z.object({
  action: texts,
  actor: z.uuid().optional().catch(undefined),
  since: z.iso.date().optional().catch(undefined),
  until: z.iso.date().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/audit-log")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => auditRequest(search),
  loader: async ({ context, params, deps, preload }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    // The log loads when it opens, not when the pointer passes its link: it would load twice then.
    if (!preload && space !== null && space.deletion == null && canReadAuditLog(space.membership.role)) {
      // Not awaited: on another filter the old entries stay in view until the new ones are there.
      void context.queryClient.prefetchInfiniteQuery(auditQueries.list(space.id, deps));
    }
  },
  component: AuditLogRoute,
});

function AuditLogRoute() {
  const messages = useMessages();
  const texts = messages.audit;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="audit-log" context={space.name}>
      {canReadAuditLog(space.membership.role) ? (
        <div className="flex flex-col gap-6">
          <AuditFilters space={space} />
          <FocusKeeper testId="audit-region">
            <AuditLog space={space} />
          </FocusKeeper>
        </div>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.auditLog}
        </Notice>
      )}
    </ContentPage>
  );
}
