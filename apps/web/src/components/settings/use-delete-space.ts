import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { reportMutationError } from "@/lib/queries/client";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpaceChange } from "@/lib/spaces";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface DeleteSpace {
  confirmation: string;
  setConfirmation: (confirmation: string) => void;
  // Erst die eingetippte Adresse des Space gibt das Löschen frei.
  confirmed: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
}

export function useDeleteSpace(space: Space): DeleteSpace {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState("");

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/deletion", {
    // 201: Dieser Aufruf hat gelöscht. 200: Der Space war schon gelöscht. Beides ist der gewünschte Zustand.
    onSuccess: (deletion) => {
      const listKey = spaceQueries.list().queryKey;
      // Die Antwort trägt die Frist: Mit ihr in der Liste zeigt die Route statt der Einstellungen den gelöschten Space.
      queryClient.setQueryData(listKey, (list) => withSpaceChange(list, space.id, (entry) => ({ ...entry, deletion })));
      void queryClient.invalidateQueries({ queryKey: listKey });
      // Löschen ändert den Stand des Space und beendet seine Einladungen; nachgeladen wird nicht, einen gelöschten Space liefert der Server nicht aus.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.detail(space.id).queryKey, refetchType: "none" });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey, refetchType: "none" });
      toast.success(messages.settings.danger.deleted(space.name), { testId: "toast-space-deleted" });
    },
    onError: (error) => {
      // Meist hat jemand anderes inzwischen die eigene Rolle geändert: Die Liste zeigt, was die Oberfläche noch anbieten darf.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // Ohne das Recht verschwindet die Gefahrenzone kommentarlos, ohne die Mitgliedschaft sähe „Space nicht gefunden“ nach Erfolg aus: Der Toast sagt, was war.
      if (hasErrorCode(error, "forbidden") || hasErrorCode(error, "not_found")) {
        reportMutationError(messages.settings.danger.deleteFailed, error);
      }
    },
  });

  const confirmed = trimSpace(confirmation) === space.slug;
  const busy = mutation.isPending || mutation.isSuccess;
  // Die Bestätigung ist keine Eingabe, die verloren gehen könnte: Schließen fragt nicht nach.
  useFormDialogGuard({ dirty: false, busy });

  return {
    confirmation,
    setConfirmation,
    confirmed,
    submit: (event) => {
      event.preventDefault();
      if (busy || !confirmed) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: { slug: space.slug } });
    },
    busy,
    error: mutation.isError ? mutation.error : null,
  };
}
