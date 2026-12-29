import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { channelNameProblem } from "@/lib/channels";
import { formatList } from "@/lib/format";
import { toggleSelected } from "@/lib/participants";
import { sharedChannelKeys } from "@/lib/queries/shared-channels";
import { spaceQueries } from "@/lib/queries/spaces";
import { adoptConversation } from "@/lib/queries/sync";
import { sharedChannelCreate, skippedNames } from "@/lib/shared-channels";
import { trimSpace } from "@/lib/text";
import { useLocale, useMessages } from "@/messages";
import type { Member, Space } from "@/types";

const FIELDS = ["name", "memberIds"];

export interface AcceptChannelInvitationForm {
  space: Space | null;
  chooseSpace: (spaceId: string) => void;
  name: string;
  setName: (name: string) => void;
  selected: Member[];
  toggle: (member: Member) => void;
  // As many people as one acceptance takes are chosen.
  full: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  spaceError: FieldErrorCode | null;
  // `taken`: the Space has a channel of this name already (`channel_name_taken`).
  nameError: FieldErrorCode | "taken" | null;
  // An error that belongs to no field; null otherwise. `invitation_gone` is the page's, not the form's.
  error: unknown;
  // The invitation is not open any more (`invitation_gone`): the page says so instead of the form.
  gone: boolean;
}

// Accepting an invitation of another Space into a channel (3.27): in which of the person's Spaces, under which name and
// with whom. Afterwards the new channel opens; whoever takes part through the other Space is named.
export function useAcceptChannelInvitationForm(
  token: string,
  channelName: string,
  spaces: readonly Space[],
): AcceptChannelInvitationForm {
  const messages = useMessages();
  const texts = messages.channelInvitation;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // With one Space to choose from, it is chosen; with several, the person picks one.
  const [spaceId, setSpaceId] = useState<string>(spaces.length === 1 ? (spaces[0]?.id ?? "") : "");
  const [name, setName] = useState(channelName);
  const [selected, setSelected] = useState<Member[]>([]);
  // Errors at the fields appear only after the first attempt to accept.
  const [checked, setChecked] = useState(false);
  const space = spaces.find((entry) => entry.id === spaceId) ?? null;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/shared-channels", {
    onSuccess: async (created, variables) => {
      const target = spaces.find((entry) => entry.id === variables.params.path.spaceId);
      if (target === undefined) {
        return;
      }
      const { conversation, skippedMemberIds } = created;
      void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.listOf(target.id) });
      const self = skippedMemberIds.includes(target.membership.memberId);
      const others = skippedNames(skippedMemberIds, selected);
      const notes = [
        ...(self ? [texts.skippedSelf] : []),
        ...(others.length > 0 ? [texts.skipped({ count: others.length, names: formatList(locale, others) })] : []),
      ];
      // Whoever takes part through the inviting Space does not belong to the new private channel and cannot see it: they
      // land in the Space, and the note says why.
      if (conversation.membership === null) {
        await navigate({ to: "/s/$slug", params: { slug: target.slug }, replace: true });
      } else {
        // The channel's view looks for it in the person's list: the response carries it.
        adoptConversation(queryClient, target.id, conversation);
        await navigate({
          to: "/s/$slug/c/$conversationId",
          params: { slug: target.slug, conversationId: conversation.id },
          replace: true,
        });
      }
      toast.success(texts.accepted({ name: conversation.name }), {
        ...(notes.length === 0 ? {} : { description: notes.join("\n") }),
        testId: "toast-shared-channel-accepted",
      });
    },
    onError: (error) => {
      // A lost role or a Space that is gone: the list of Spaces shows the server's state.
      if (hasErrorCode(error, "forbidden") || hasErrorCode(error, "not_found")) {
        void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      }
    },
  });

  // Disabled even after success, until the channel's view appears.
  const busy = mutation.isPending || mutation.isSuccess;
  const local = {
    space: space === null ? ("required" as const) : null,
    name: channelNameProblem(trimSpace(name)),
  };
  const server = {
    name: hasErrorCode(mutation.error, "channel_name_taken")
      ? ("taken" as const)
      : fieldErrorCode(mutation.error, "name"),
  };
  const fieldOnly = server.name !== null && !hasOtherFieldErrors(mutation.error, FIELDS);
  const gone = hasErrorCode(mutation.error, "invitation_gone") || fieldErrorCode(mutation.error, "token") !== null;

  // Whoever keeps working has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    space,
    chooseSpace: (next) => {
      clearError();
      setSpaceId(next);
      // The people belong to a Space: another one starts without them.
      if (next !== spaceId) {
        setSelected([]);
      }
    },
    name,
    setName: (next) => {
      clearError();
      setName(next);
    },
    selected,
    toggle: (member) => {
      clearError();
      setSelected(toggleSelected(selected, member, LIMITS.sharedChannelPeoplePerRequest));
    },
    full: selected.length >= LIMITS.sharedChannelPeoplePerRequest,
    submit: (event) => {
      event.preventDefault();
      if (busy) {
        return;
      }
      setChecked(true);
      if (space === null || local.name !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id } },
        body: sharedChannelCreate(
          token,
          name,
          selected.map((member) => member.id),
          space.membership.memberId,
        ),
      });
    },
    busy,
    spaceError: checked ? local.space : null,
    nameError: checked ? (local.name ?? server.name) : null,
    error: mutation.isError && !fieldOnly && !gone ? mutation.error : null,
    gone,
  };
}
