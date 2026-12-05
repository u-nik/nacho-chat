import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { INVITATION_LINK_DAYS, INVITATION_LINK_USES } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { prependListItem } from "@/lib/lists";
import { parseIntegerInRange } from "@/lib/numbers";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Invitation, Space } from "@/types";
import { useRevokedInvitationIds } from "./use-invitation-actions";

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
  // Der Link ist noch nicht kopiert und nicht bestätigt: Er darf nicht ersetzt werden und nicht unbemerkt verschwinden.
  unconfirmed: boolean;
  confirmCopied: () => void;
  dismiss: () => void;
}

// Einladungslink erzeugen: Gültigkeit in Tagen und eine optionale Obergrenze; leer heißt unbegrenzt, Unlesbares ist ein Fehler.
export function useLinkInvitationForm(space: Space): LinkInvitationForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [days, setDays] = useState(String(INVITATION_LINK_DAYS.default));
  const [uses, setUses] = useState("");
  const [checked, setChecked] = useState(false);
  const [created, setCreated] = useState<Invitation | null>(null);
  const [copied, setCopied] = useState(false);
  // Zieht jemand den eben erzeugten Link in der Liste darunter zurück, gibt es nichts mehr zu sichern.
  const revoked = useRevokedInvitationIds();
  if (created !== null && revoked.includes(created.id)) {
    setCreated(null);
  }
  const unconfirmed = created !== null && created.url != null && !copied;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: (invitation) => {
      setCreated(invitation);
      setCopied(false);
      setChecked(false);
      const listKey = invitationQueries.list(space.id).queryKey;
      // Die Liste zeigt die Einladung sofort; die Adresse des Links steht dort nie.
      const listed: Invitation = { ...invitation, url: null };
      queryClient.setQueryData(listKey, (list) => prependListItem(list, listed));
      void queryClient.invalidateQueries({ queryKey: listKey });
    },
    // Nach einem Fehler gilt der Stand des Servers: ob Links erlaubt sind und was schon verschickt ist.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
    },
  });
  // Wer die Ansicht verlässt oder den Tab schließt, verliert den Link, auch den, dessen Antwort noch aussteht; davor steht eine Rückfrage.
  useUnsavedGuard(unconfirmed || mutation.isPending, messages.invitations.link.created.leave);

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
      // Ein zweiter Link würde den ersten überschreiben, bevor er gesichert ist.
      if (mutation.isPending || unconfirmed) {
        return;
      }
      setChecked(true);
      if (expiresInDays === null || local.uses) {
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
    unconfirmed,
    confirmCopied: () => setCopied(true),
    dismiss: () => setCreated(null),
  };
}
