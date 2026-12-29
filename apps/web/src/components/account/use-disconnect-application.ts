import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { removeConnection } from "@/lib/connect-application";
import { accountQueries } from "@/lib/queries/account";
import { reportMutationError } from "@/lib/queries/client";
import { useMessages } from "@/messages";
import type { Schema } from "@/types";

interface DisconnectApplication {
  disconnect: (application: Schema<"ConnectedApplication">) => Promise<void>;
  busy: boolean;
}

// Whether the connection is gone: also when it had ended without this page, which is what the person wanted.
function ended(error: unknown): boolean {
  return error === null || hasErrorCode(error, "not_found");
}

// Ends a connected application's access. It stops working there and then, so it asks first.
export function useDisconnectApplication(): DisconnectApplication {
  const queryClient = useQueryClient();
  const texts = useMessages().profile.applications.disconnect;
  const key = accountQueries.connectedApplications().queryKey;
  const mutation = $api.useMutation("delete", "/api/v1/account/connected-applications/{connectionId}", {
    onSettled: (_nothing, error, variables) => {
      if (ended(error)) {
        queryClient.setQueryData(key, (list) => removeConnection(list, variables.params.path.connectionId));
      } else {
        reportMutationError(texts.failed, error);
      }
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  return {
    disconnect: async (application) => {
      const confirmed = await alert({
        title: texts.title({ name: application.name }),
        description: texts.text,
        confirm: texts.button,
        tone: "danger",
      });
      if (confirmed) {
        mutation.mutate(
          { params: { path: { connectionId: application.id } } },
          {
            onSettled: (_nothing, error) => {
              if (ended(error)) {
                toast.success(texts.done({ name: application.name }), { testId: "toast-application-disconnected" });
              }
            },
          },
        );
      }
    },
    busy: mutation.isPending,
  };
}
