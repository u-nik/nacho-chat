import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { emailInvitation, type GuestChannel, guestUntilProblem, storedAsAsked } from "@/lib/invitations";
import { prependListItem } from "@/lib/lists";
import { toggleSelected } from "@/lib/participants";
import { can } from "@/lib/permissions";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import type { InvitedRole, Space } from "@/types";

const INVITED_ROLES = ["member", "guest"] as const satisfies readonly InvitedRole[];

interface EmailInvitationForm {
  email: string;
  setEmail: (email: string) => void;
  // What the person may invite somebody as: a member, a guest or, with both permissions, whichever they choose.
  roles: readonly InvitedRole[];
  role: InvitedRole;
  setRole: (role: InvitedRole) => void;
  // With `role: guest`: the channels the guest joins, and the last day as a guest (YYYY-MM-DD, empty for none).
  channels: readonly GuestChannel[];
  toggleChannel: (channel: GuestChannel) => void;
  until: string;
  setUntil: (until: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  roleError: FieldErrorCode | null;
  channelsError: FieldErrorCode | null;
  untilError: FieldErrorCode | null;
  // The form was filled in for a guest, whom the person may no longer invite: nothing goes out until they send again.
  guestsLost: boolean;
  error: unknown;
}

// Invitation by email, as a member or as a guest: checks the input before sending and empties the form after success.
export function useEmailInvitationForm(space: Space): EmailInvitationForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const guestsAllowed = can(space, "guests.manage");
  const membersAllowed = can(space, "members.invite");
  const [email, setEmail] = useState("");
  // What the form is filled in for, whether the person chose it or may invite nobody else.
  const [filledFor, setRole] = useState<InvitedRole>("member");
  const [channels, setChannels] = useState<GuestChannel[]>([]);
  const [until, setUntil] = useState("");
  const [checked, setChecked] = useState(false);
  // Set when a guest draft was refused because the person may no longer invite guests: it stays until they act again.
  const [lostNotice, setLostNotice] = useState(false);
  const roles = INVITED_ROLES.filter((invited) => (invited === "guest" ? guestsAllowed : membersAllowed));
  // The permissions can change while the form is open. An invitation for a member becomes one for a guest by itself: it
  // does not go out without channels. The other way round it stays one for a guest, also once the person may invite
  // members as well. Whoever may invite only members by then does so, but not without being told (submit).
  if (filledFor === "member" && !membersAllowed && guestsAllowed) {
    setRole("guest");
  }
  const guestsLost = filledFor === "guest" && !guestsAllowed;
  const role = guestsLost ? "member" : filledFor;
  const guest = role === "guest";

  const listed = () => void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
  // An invitation a pod of the previous release stored as one for a member, although a guest was asked for, is taken
  // back at once. The form keeps what was entered: the next attempt reaches a pod that knows guests.
  const takeBack = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/invitations/{invitationId}", {
    onSuccess: () => {
      listed();
      toast.error(messages.invitations.email.guestNotInvited, { testId: "toast-guest-not-invited" });
    },
    onError: () => {
      listed();
      toast.error(messages.invitations.email.guestNotTakenBack, { testId: "toast-guest-not-taken-back" });
    },
  });

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: (invitation, variables) => {
      if (!storedAsAsked(variables.body, invitation)) {
        takeBack.mutate({ params: { path: { spaceId: space.id, invitationId: invitation.id } } });
        return;
      }
      const listKey = invitationQueries.list(space.id).queryKey;
      // The response is the new row of the list; the list reloads in the background.
      queryClient.setQueryData(listKey, (list) => prependListItem(list, invitation));
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.invitations.email.sent({ email: variables.body.email ?? "" }), {
        testId: "toast-invitation-sent",
      });
      setEmail("");
      setRole("member");
      setChannels([]);
      setUntil("");
      setChecked(false);
    },
    // After an error the server's state applies: who may invite and what has already been sent.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
    },
  });

  const trimmed = trimSpace(email);
  const local = {
    email: emailProblem(trimmed),
    channelIds: guest && channels.length === 0 ? ("required" as const) : null,
    guestUntil: guest ? guestUntilProblem(until, new Date()) : null,
  };
  const server = {
    email: fieldErrorCode(mutation.error, "email"),
    role: fieldErrorCode(mutation.error, "role"),
    channelIds: fieldErrorCode(mutation.error, "channelIds"),
    guestUntil: fieldErrorCode(mutation.error, "guestUntil"),
  };
  // The fields the form shows right now; an error the server names for any other field belongs above the whole form.
  const shown = ["email", ...(roles.length > 1 ? ["role"] : []), ...(guest ? ["channelIds", "guestUntil"] : [])];
  const atField = shown.some((field) => fieldErrorCode(mutation.error, field) !== null);
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, shown);

  // Whoever keeps working has seen the message about the last attempt.
  const edit =
    <T>(set: (value: T) => void) =>
    (value: T) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setLostNotice(false);
      set(value);
    };

  return {
    email,
    setEmail: edit(setEmail),
    roles,
    role,
    setRole: edit(setRole),
    channels,
    toggleChannel: edit((channel: GuestChannel) =>
      setChannels((current) => toggleSelected(current, channel, LIMITS.guestChannelsPerInvitation)),
    ),
    until,
    setUntil: edit(setUntil),
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (guestsLost) {
        // Nothing goes out: the person is told, and the next attempt invites a member, as the form now shows.
        setLostNotice(true);
        setRole("member");
        setChannels([]);
        setUntil("");
        return;
      }
      setLostNotice(false);
      if (mutation.isPending || takeBack.isPending || Object.values(local).some((problem) => problem !== null)) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id } },
        body: emailInvitation({ email: trimmed, role, channelIds: channels.map((channel) => channel.id), until }),
      });
    },
    busy: mutation.isPending || takeBack.isPending,
    fieldError: checked ? (local.email ?? server.email) : null,
    roleError: checked && roles.length > 1 ? server.role : null,
    channelsError: checked && guest ? (local.channelIds ?? server.channelIds) : null,
    untilError: checked && guest ? (local.guestUntil ?? server.guestUntil) : null,
    guestsLost: lostNotice,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
