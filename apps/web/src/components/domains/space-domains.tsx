import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { domainQueries } from "@/lib/queries/domains";
import { useMessages } from "@/messages";
import { AddDomainForm } from "./add-domain-form";
import { DomainRow } from "./domain-row";
import { useDomainActions } from "./use-domain-actions";

// For Owners: the domains whose addresses may join the Space without an invitation (3.36), each with the record that
// proves it.
export function SpaceDomains({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const texts = messages.settings.domains;
  const query = useQuery(domainQueries.list(spaceId));
  const actions = useDomainActions(spaceId);
  const [adding, setAdding] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const domains = query.data?.items ?? [];

  return (
    <Section title={texts.title} description={texts.text} testId="space-domains">
      <div ref={area} tabIndex={-1}>
        <FocusKeeper className="gap-4">
          {query.isPending ? (
            <p role="status" className="text-muted">
              {messages.loading}
            </p>
          ) : query.data === undefined ? (
            <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
          ) : (
            <>
              {query.isError && <ErrorNote error={query.error} testId="space-domains-error" />}
              {domains.length > 0 && (
                <ul
                  aria-label={texts.list}
                  className="flex flex-col divide-y divide-border rounded-surface border border-border"
                  data-testid="domain-list"
                >
                  {domains.map((domain) => (
                    <DomainRow key={domain.id} domain={domain} actions={actions} />
                  ))}
                </ul>
              )}
              <div>
                <Button variant="secondary" onClick={() => setAdding(true)} data-testid="domain-add">
                  <Plus aria-hidden="true" />
                  {texts.add.open}
                </Button>
              </div>
            </>
          )}
        </FocusKeeper>
        <FormDialog
          open={adding}
          onOpenChange={setAdding}
          title={texts.add.title}
          description={texts.add.description({ max: LIMITS.domainsPerSpace })}
          size="md"
          testId="add-domain-dialog"
          fallbackFocus={() => area.current}
        >
          <AddDomainForm spaceId={spaceId} />
        </FormDialog>
      </div>
    </Section>
  );
}
