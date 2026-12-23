import { useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/form/form-field";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import { ConnectedApplicationRow } from "./connected-application-row";
import { useDisconnectApplication } from "./use-disconnect-application";

// The applications that act in Nacho as the person (docs/specification.md 3.30): the address to enter in one, and those
// connected, each with what it reaches and what ends it.
export function ConnectedApplications() {
  const texts = useMessages().profile.applications;
  const query = useQuery(accountQueries.connectedApplications());
  const { disconnect, busy } = useDisconnectApplication();
  return (
    <FocusKeeper className="gap-4">
      {query.data !== undefined ? (
        <>
          <EndpointField endpoint={query.data.endpoint} />
          {query.data.items.length === 0 ? (
            <p
              className="rounded-surface border border-border p-6 text-center text-muted"
              data-testid="connected-applications-empty"
            >
              {texts.empty}
            </p>
          ) : (
            <ul
              aria-label={texts.title}
              className="flex flex-col divide-y divide-border rounded-surface border border-border"
              data-testid="connected-application-list"
            >
              {query.data.items.map((application) => (
                <ConnectedApplicationRow
                  key={application.id}
                  application={application}
                  busy={busy}
                  onDisconnect={() => void disconnect(application)}
                />
              ))}
            </ul>
          )}
        </>
      ) : query.isError ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <p role="status" className="text-muted" data-testid="connected-applications-pending">
          {texts.loading}
        </p>
      )}
    </FocusKeeper>
  );
}

// The address of the installation for applications: the same for everybody, and no secret.
function EndpointField({ endpoint }: { endpoint: string }) {
  const texts = useMessages().profile.applications;
  const input = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(endpoint);
      toast.success(texts.copied, { testId: "toast-endpoint-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the address is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-endpoint-copy-failed" });
    }
  };
  return (
    <FormField label={texts.endpoint} hint={texts.endpointHint}>
      {(control) => (
        <div className="flex flex-wrap gap-2">
          <Input
            {...control}
            ref={input}
            readOnly
            value={endpoint}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 font-mono text-code"
            data-testid="applications-endpoint"
          />
          <Button variant="secondary" onClick={() => void copy()} data-testid="applications-endpoint-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
      )}
    </FormField>
  );
}
