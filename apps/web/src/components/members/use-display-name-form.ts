import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { replaceListItem } from "@/lib/lists";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { trimSpace } from "@/lib/text";
import { displayNameProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";

export interface DisplayNameForm {
  displayName: string;
  setDisplayName: (displayName: string) => void;
  submit: (event: FormEvent) => void;
  // Input that is not saved yet.
  dirty: boolean;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  error: unknown;
}

// The person's own display name in a Space; when empty, the name from the profile applies again. Saving closes the
// dialog; while the picture next to it is saving (`waiting`), it does not start, so that the picture's outcome still has
// a place to show.
export function useDisplayNameForm(space: Space, member: Member, waiting: boolean): DisplayNameForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [displayName, setDisplayName] = useState(member.displayName);
  // The error at the field appears only after the first attempt to save.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    onSuccess: (saved) => {
      const listKey = memberQueries.list(space.id).queryKey;
      // The response is the new state of the row; the list sorts by name and rearranges itself in the background.
      queryClient.setQueryData(listKey, (list) => replaceListItem(list, saved));
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.members.renamed, { testId: "toast-display-name-saved" });
      closeDialog();
    },
    // After an error the server's state applies: usually the member has been deactivated or removed in the meantime.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: memberQueries.list(space.id).queryKey });
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });

  const trimmed = trimSpace(displayName);
  const busy = mutation.isPending || mutation.isSuccess;

  const localError = displayNameProblem(trimmed);
  const serverError = fieldErrorCode(mutation.error, "displayName");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["displayName"]);

  return {
    displayName,
    setDisplayName: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setDisplayName(next);
    },
    submit: (event) => {
      event.preventDefault();
      if (waiting) {
        return;
      }
      setChecked(true);
      if (busy || localError !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, memberId: member.id } },
        body: { displayName: trimmed },
      });
    },
    dirty: trimmed !== member.displayName,
    busy,
    fieldError: checked ? (localError ?? serverError) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
