import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { DIRECT_OTHERS_MAX } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode } from "@/lib/api/errors";
import { isDirectSelection, toggleSelected } from "@/lib/participants";
import { memberKeys } from "@/lib/queries/members";
import { adoptConversation } from "@/lib/queries/sync";
import type { Member, Space } from "@/types";

interface NewDirectForm {
  // Wer gewählt ist.
  selected: Member[];
  toggle: (member: Member) => void;
  // Die Höchstzahl ist erreicht.
  full: boolean;
  // Die Auswahl ergibt eine Direktnachricht.
  ready: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
  // Der Server kennt jemanden aus der Auswahl nicht mehr als aktives Mitglied.
  unavailable: boolean;
}

// Zustand und Ablauf von „Neue Direktnachricht“. Ob es die Unterhaltung schon gab oder nicht: Danach öffnet sie.
export function useNewDirectForm(space: Space): NewDirectForm {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeDialog = useCloseFormDialog();
  const [selected, setSelected] = useState<Member[]>([]);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    onSuccess: async (conversation) => {
      // Die Ansicht der Unterhaltung sucht sie in der eigenen Liste: Die Antwort trägt sie.
      adoptConversation(queryClient, space.id, conversation);
      const params = { slug: space.slug, conversationId: conversation.id };
      await navigate({ to: "/s/$slug/c/$conversationId", params });
      closeDialog();
    },
    // Meist ist jemand aus der Auswahl inzwischen nicht mehr aktiv: Die Auswahl zeigt dann den Stand des Servers.
    onError: () => void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) }),
  });

  // Auch nach dem Erfolg gesperrt, bis der Dialog schließt.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: selected.length > 0, busy });
  const ready = isDirectSelection(selected, DIRECT_OTHERS_MAX);

  return {
    selected,
    toggle: (member) => {
      // Wer die Auswahl ändert, hat die Meldung zum letzten Versuch gesehen.
      if (mutation.isError) {
        mutation.reset();
      }
      setSelected(toggleSelected(selected, member, DIRECT_OTHERS_MAX));
    },
    full: selected.length >= DIRECT_OTHERS_MAX,
    ready,
    submit: (event) => {
      event.preventDefault();
      if (busy || !ready) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id } },
        body: { memberIds: selected.map((member) => member.id) },
      });
    },
    busy,
    error: mutation.isError ? mutation.error : null,
    unavailable: fieldErrorCode(mutation.error, "memberIds") === "invalid",
  };
}
