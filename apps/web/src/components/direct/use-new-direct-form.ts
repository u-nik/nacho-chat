import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useDirectsView } from "@/components/directs/use-directs-view";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { DIRECT_OTHERS_MAX } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode } from "@/lib/api/errors";
import { isDirectSelection, toggleSelected } from "@/lib/participants";
import { memberKeys, memberQueries } from "@/lib/queries/members";
import { adoptConversation } from "@/lib/queries/sync";
import type { Member, Space } from "@/types";

interface NewDirectForm {
  // Who is selected.
  selected: Member[];
  toggle: (member: Member) => void;
  // The maximum is reached.
  full: boolean;
  // The selection makes up a direct message.
  ready: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
  // The server no longer knows someone from the selection as an active member.
  unavailable: boolean;
}

// State and flow of "New direct message". Whether the conversation existed already or not: afterwards it opens.
export function useNewDirectForm(space: Space): NewDirectForm {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { view } = useDirectsView();
  const closeDialog = useCloseFormDialog();
  const [selected, setSelected] = useState<Member[]>([]);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    onSuccess: async (conversation) => {
      // The conversation's view looks for it in the person's list: the response carries it.
      adoptConversation(queryClient, space.id, conversation);
      const params = { slug: space.slug, conversationId: conversation.id };
      // Started from the list of all direct messages, it opens beside it.
      await navigate({ to: "/s/$slug/c/$conversationId", params, search: view === null ? {} : { directs: view } });
      closeDialog();
    },
    // Usually someone from the selection is no longer active by now: they drop out of the selection, and the list shows
    // the server's state.
    onError: async (error, variables) => {
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      if (fieldErrorCode(error, "memberIds") === "invalid") {
        const gone = await inactive(variables.body.memberIds);
        setSelected((current) => current.filter((member) => !gone.has(member.id)));
      }
    },
  });

  // Whom from the selection the server no longer knows as an active member. Whoever the check does not reach stays.
  const inactive = async (memberIds: readonly string[]): Promise<Set<string>> => {
    const answers = await Promise.allSettled(
      memberIds.map((memberId) => queryClient.fetchQuery({ ...memberQueries.one(space.id, memberId), staleTime: 0 })),
    );
    return new Set(
      memberIds.filter((_memberId, index) => {
        const answer = answers[index];
        return answer?.status === "fulfilled"
          ? answer.value.status !== "active"
          : hasErrorCode(answer?.reason, "not_found");
      }),
    );
  };

  // Disabled even after success, until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: selected.length > 0, busy });
  const ready = isDirectSelection(selected, DIRECT_OTHERS_MAX);

  return {
    selected,
    toggle: (member) => {
      // Whoever changes the selection has seen the message about the last attempt.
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
