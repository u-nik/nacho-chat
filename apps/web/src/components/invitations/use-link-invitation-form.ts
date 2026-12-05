import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { INVITATION_LINK_DAYS, INVITATION_LINK_USES } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { parseIntegerInRange } from "@/lib/numbers";
import { invitationQueries } from "@/lib/queries/invitations";
import type { Invitation, Space } from "@/types";

interface LinkInvitationForm {
  days: string;
  uses: string;
  setDays: (days: string) => void;
  setUses: (uses: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  daysInvalid: boolean;
  usesInvalid: boolean;
  error: unknown;
  // Der eben erzeugte Link; seine Adresse steht nur in dieser einen Antwort.
  created: Invitation | null;
  dismiss: () => void;
}

// Einladungslink erzeugen: Gültigkeit in Tagen und eine optionale Obergrenze; leer heißt unbegrenzt, Unlesbares ist ein Fehler.
export function useLinkInvitationForm(space: Space): LinkInvitationForm {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(String(INVITATION_LINK_DAYS.default));
  const [uses, setUses] = useState("");
  const [checked, setChecked] = useState(false);
  const [created, setCreated] = useState<Invitation | null>(null);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: async (invitation) => {
      setCreated(invitation);
      setChecked(false);
      await queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
    },
  });

  const expiresInDays = parseIntegerInRange(days, INVITATION_LINK_DAYS.min, INVITATION_LINK_DAYS.max);
  const unlimited = uses.trim() === "";
  const maxUses = unlimited ? null : parseIntegerInRange(uses, INVITATION_LINK_USES.min, INVITATION_LINK_USES.max);
  const local = { days: expiresInDays === null, uses: !unlimited && maxUses === null };
  const server = {
    days: fieldErrorCode(mutation.error, "expiresInDays") !== null,
    uses: fieldErrorCode(mutation.error, "maxUses") !== null,
  };
  const fieldOnly = (server.days || server.uses) && !hasOtherFieldErrors(mutation.error, ["expiresInDays", "maxUses"]);

  const edit = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    days,
    uses,
    setDays: (next) => {
      edit();
      setDays(next);
    },
    setUses: (next) => {
      edit();
      setUses(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (mutation.isPending || expiresInDays === null || local.uses) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id } },
        body: { kind: "link", expiresInDays, ...(maxUses === null ? {} : { maxUses }) },
      });
    },
    busy: mutation.isPending,
    daysInvalid: checked && (local.days || server.days),
    usesInvalid: checked && (local.uses || server.uses),
    error: mutation.isError && !fieldOnly ? mutation.error : null,
    created,
    dismiss: () => setCreated(null),
  };
}
