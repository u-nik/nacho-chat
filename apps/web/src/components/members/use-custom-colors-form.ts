import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { isHexColor } from "@/lib/color";
import { spaceQueries } from "@/lib/queries/spaces";
import { formatShareCode, parseShareCode, sameColors, THEME_COLOR_KEYS } from "@/lib/theme";
import type { Space, ThemeColors } from "@/types";
import { keepOwnColors } from "./use-space-colors";

export type ColorKey = (typeof THEME_COLOR_KEYS)[number];

export interface CustomColorsForm {
  // What stands in each hex field, also while it is not a color yet.
  drafts: ThemeColors;
  setColor: (key: ColorKey, value: string) => void;
  // The colors the preview and the pickers show: each field's last color.
  colors: ThemeColors;
  code: string;
  setCode: (code: string) => void;
  leaveCode: () => void;
  codeInvalid: boolean;
  invalid: (key: ColorKey) => boolean;
  submit: (event: FormEvent) => void;
  dirty: boolean;
  busy: boolean;
  error: unknown;
}

const FIELDS = THEME_COLOR_KEYS.map((key) => `colors.${key}`);

// The four colors of the dialog behind "Custom colors …". The share code follows the fields; whoever types or pastes a
// code into it sets all four at once.
export function useCustomColorsForm(space: Space, initial: ThemeColors): CustomColorsForm {
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [drafts, setDrafts] = useState<ThemeColors>(initial);
  const [shown, setShown] = useState<ThemeColors>(initial);
  // What stands in the code field while somebody writes there; null: the code of the fields.
  const [codeDraft, setCodeDraft] = useState<string | null>(null);
  const [codeLeft, setCodeLeft] = useState(false);
  // The errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    onSuccess: (_member, variables) => {
      keepOwnColors(queryClient, variables.params.path.spaceId, variables.body.colors ?? null);
      closeDialog();
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true }),
  });
  const busy = mutation.isPending || mutation.isSuccess;
  // An answer that only refuses colors says so at their fields; anything else below the form.
  const fieldOnly =
    FIELDS.some((field) => fieldErrorCode(mutation.error, field) !== null) &&
    !hasOtherFieldErrors(mutation.error, FIELDS);
  const allValid = THEME_COLOR_KEYS.every((key) => isHexColor(drafts[key]));
  const resetError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    drafts,
    setColor: (key, value) => {
      resetError();
      setCodeDraft(null);
      setDrafts((before) => ({ ...before, [key]: value }));
      if (isHexColor(value)) {
        setShown((before) => ({ ...before, [key]: value.toLowerCase() }));
      }
    },
    colors: shown,
    code: codeDraft ?? formatShareCode(shown),
    setCode: (code) => {
      resetError();
      setCodeDraft(code);
      setCodeLeft(false);
      const parsed = parseShareCode(code);
      if (parsed !== null) {
        setDrafts(parsed);
        setShown(parsed);
      }
    },
    // Leaving the field: a code that reads becomes the fields' code again; one that does not stays and says so.
    leaveCode: () => {
      if (codeDraft !== null && parseShareCode(codeDraft) !== null) {
        setCodeDraft(null);
      }
      setCodeLeft(true);
    },
    codeInvalid: codeLeft && codeDraft !== null && parseShareCode(codeDraft) === null,
    invalid: (key) => (checked && !isHexColor(drafts[key])) || fieldErrorCode(mutation.error, `colors.${key}`) !== null,
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      // A code that does not read saves nothing: the fields would still hold the colors from before it.
      const unreadCode = codeDraft !== null && parseShareCode(codeDraft) === null;
      if (unreadCode) {
        setCodeLeft(true);
      }
      if (busy || !allValid || unreadCode) {
        return;
      }
      const colors: ThemeColors = {
        navigation: drafts.navigation.toLowerCase(),
        selected: drafts.selected.toLowerCase(),
        accent: drafts.accent.toLowerCase(),
        background: drafts.background.toLowerCase(),
      };
      mutation.mutate({
        params: { path: { spaceId: space.id, memberId: space.membership.memberId } },
        body: { colors },
      });
    },
    dirty: !allValid || !sameColors(drafts, initial) || (codeDraft !== null && parseShareCode(codeDraft) === null),
    busy,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
