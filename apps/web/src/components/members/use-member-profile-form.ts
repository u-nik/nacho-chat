import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { replaceListItem } from "@/lib/lists";
import { type MemberProfileField, memberProfileDraft, memberProfileProblems, memberProfileUpdate } from "@/lib/profile";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";

export interface MemberProfileFormState {
  draft: Record<MemberProfileField, string>;
  setField: (field: MemberProfileField, value: string) => void;
  submit: (event: FormEvent) => void;
  // Input that is not saved yet.
  dirty: boolean;
  busy: boolean;
  fieldErrors: Record<MemberProfileField, FieldErrorCode | null>;
  error: unknown;
}

const FIELDS = ["displayName", "title", "phone"] as const satisfies readonly MemberProfileField[];

// What a person says about themselves in a Space: the display name, without which the name from the profile applies, and
// title and phone number for their profile card.
export function useMemberProfileForm(space: Space, member: Member, waiting: boolean): MemberProfileFormState {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  // The draft is compared with what it began from: what another tab has changed since is not taken back.
  const [base] = useState(member);
  const [draft, setDraft] = useState(() => memberProfileDraft(base));
  // The error at a field appears only after the first attempt to save.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    onSuccess: (saved) => {
      const listKey = memberQueries.list(space.id).queryKey;
      // The response is the new state of the row; the list sorts by name and rearranges itself in the background.
      queryClient.setQueryData(listKey, (list) => replaceListItem(list, saved));
      queryClient.setQueryData(memberQueries.one(space.id, member.id).queryKey, saved);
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

  const busy = mutation.isPending || mutation.isSuccess;
  const update = memberProfileUpdate(base, draft);
  const problems = memberProfileProblems(draft);
  const fieldErrors = {
    displayName: problems.displayName ?? fieldErrorCode(mutation.error, "displayName"),
    title: problems.title ?? fieldErrorCode(mutation.error, "title"),
    phone: problems.phone ?? fieldErrorCode(mutation.error, "phone"),
  };
  const refused = FIELDS.some((field) => fieldErrorCode(mutation.error, field) !== null);
  const fieldOnly = refused && !hasOtherFieldErrors(mutation.error, [...FIELDS]);

  return {
    draft,
    setField: (field, value) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      // Saving closes the dialog, which would take the picture's outcome with it.
      if (waiting) {
        return;
      }
      setChecked(true);
      if (busy || FIELDS.some((field) => problems[field] !== null)) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id, memberId: member.id } }, body: update });
    },
    dirty: Object.keys(update).length > 0,
    busy,
    fieldErrors: checked ? fieldErrors : { displayName: null, title: null, phone: null },
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
