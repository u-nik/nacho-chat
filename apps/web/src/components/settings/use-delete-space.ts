import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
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
    onSuccess: async () => {
      // Mit der neuen Liste trägt der Space seine Löschung, und die Route zeigt statt der Einstellungen die Frist.
      await queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      toast.success(messages.settings.danger.deleted(space.name), { testId: "toast-space-deleted" });
    },
  });

  const confirmed = confirmation.trim() === space.slug;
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
