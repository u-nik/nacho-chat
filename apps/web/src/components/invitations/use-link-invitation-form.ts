import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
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
  // The link just created; its address is only in this one response.
  created: Invitation | null;
  // The link is not copied and not confirmed yet: it must not be replaced and must not disappear unnoticed.
  unconfirmed: boolean;
  confirmCopied: () => void;
  dismiss: () => void;
}

// Create an invitation link: validity in days and an optional upper limit; empty means unlimited, anything unreadable
// is an error.
export function useLinkInvitationForm(space: Space): LinkInvitationForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [days, setDays] = useState(String(INVITATION_LINK_DAYS.default));
  const [uses, setUses] = useState("");
  const [checked, setChecked] = useState(false);
  const [created, setCreated] = useState<Invitation | null>(null);
  const [copied, setCopied] = useState(false);
  // Whether the server's list has shown the link just created since then: only after that does its absence count.
  const [listed, setListed] = useState(false);
  const list = useInfiniteQuery(invitationQueries.list(space.id));
  // Undefined as long as there is no list to look in.
  const inList =
    created === null ? undefined : list.data?.pages.some((page) => page.items.some((item) => item.id === created.id));
  if (inList === true && !listed) {
    setListed(true);
  }
  // If someone withdraws the link just created, in the list below or anywhere else, or it is used up, there is nothing
  // left to secure.
  const revoked = useRevokedInvitationIds();
  if (created !== null && (revoked.includes(created.id) || (listed && inList === false))) {
    setCreated(null);
    setListed(false);
  }
  const unconfirmed = created !== null && created.url != null && !copied;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: (invitation) => {
      setCreated(invitation);
      setListed(false);
      setCopied(false);
      setChecked(false);
      const listKey = invitationQueries.list(space.id).queryKey;
      // The list shows the invitation at once; the link's address never appears there.
      const listed: Invitation = { ...invitation, url: null };
      queryClient.setQueryData(listKey, (list) => prependListItem(list, listed));
      void queryClient.invalidateQueries({ queryKey: listKey });
    },
    // After an error the server's state applies: whether links are allowed and what has already been sent.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
    },
  });
  // Whoever leaves the view or closes the tab loses the link, including one whose response is still pending; a
  // confirmation prompt comes first.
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
      // A second link would overwrite the first before it is secured.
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
    dismiss: () => {
      setCreated(null);
      setListed(false);
    },
  };
}
