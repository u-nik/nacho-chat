import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { withDomain, withoutDomain } from "@/lib/domains";
import { domainQueries } from "@/lib/queries/domains";
import { useMessages } from "@/messages";
import type { SpaceDomain, SpaceDomainCheck } from "@/types";

export interface DomainActions {
  check: (domain: SpaceDomain) => void;
  // The domain that is being checked right now.
  checking: string | null;
  // What the last check came to; undefined before the first one and while one runs.
  lastCheck: SpaceDomainCheck | undefined;
  remove: (domain: SpaceDomain) => void;
  busy: boolean;
}

// Looking for the record of a domain now, and removing a domain after a confirmation.
export function useDomainActions(spaceId: string): DomainActions {
  const texts = useMessages().settings.domains;
  const queryClient = useQueryClient();
  const listKey = domainQueries.list(spaceId).queryKey;
  // Usually another owner has changed the domains in the meantime.
  const reload = () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true });

  const checking = $api.useMutation("post", "/api/v1/spaces/{spaceId}/domains/{domainId}/checks", {
    meta: { errorToast: texts.checkFailed },
    onSuccess: ({ result, domain }) => {
      if (result === "no_answer") {
        // Nothing was noted: the domain is as it was before the question went out. The list may know better by now, or
        // less, because nobody hears of the daily look at the record.
        reload();
      } else {
        queryClient.setQueryData(listKey, (list) => withDomain(list, domain));
      }
      if (result === "found") {
        toast.success(texts.found({ domain: domain.domain }), { testId: "toast-domain-found" });
      }
    },
    onError: reload,
  });
  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/domains/{domainId}", {
    meta: { errorToast: texts.remove.failed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(listKey, (list) => withoutDomain(list, variables.params.path.domainId));
      reload();
    },
    onError: reload,
  });
  const busy = checking.isPending || removal.isPending;

  return {
    check: (domain) => {
      if (!busy) {
        checking.mutate({ params: { path: { spaceId, domainId: domain.id } } });
      }
    },
    checking: checking.isPending ? checking.variables.params.path.domainId : null,
    lastCheck: checking.data,
    remove: async (domain) => {
      if (busy) {
        return;
      }
      const confirmed = await alert({
        title: texts.remove.confirm.title({ domain: domain.domain }),
        description: texts.remove.confirm.text,
        confirm: texts.remove.confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId, domainId: domain.id } } },
          {
            onSuccess: () =>
              toast.success(texts.remove.done({ domain: domain.domain }), { testId: "toast-domain-removed" }),
          },
        );
      }
    },
    busy,
  };
}
