import { useChannelNameInput } from "@/components/channel/use-channel-name-input";
import { FormField } from "@/components/form/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GROUP_HANDLE_INPUT_MAX_LENGTH, LIMITS, NAME_INPUT_MAX_LENGTH, NAME_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { GroupDraft } from "@/types";

export interface GroupFieldErrors {
  // `taken`: the server reports the handle as taken (`group_handle_taken`).
  handle: FieldErrorCode | "taken" | null;
  name: FieldErrorCode | null;
  description: FieldErrorCode | null;
}

interface GroupFieldsProps {
  draft: GroupDraft;
  setField: <K extends keyof GroupDraft>(field: K, value: GroupDraft[K]) => void;
  errors: GroupFieldErrors;
}

// Handle, name and description of a group, in "Create group" and "Edit group". The handle gets the typing aid of a
// channel's name: it follows the same rules.
export function GroupFields({ draft, setField, errors }: GroupFieldsProps) {
  const messages = useMessages();
  const texts = messages.groups;
  const onHandleChange = useChannelNameInput((handle) => setField("handle", handle));
  const lengthError = (code: FieldErrorCode | null, max: number) =>
    code === null ? null : code === "too_long" ? texts.tooLong({ max }) : messages.fieldErrors[code];
  return (
    <>
      <FormField
        label={texts.handle}
        hint={texts.handleHint}
        error={
          errors.handle === null ? null : textWith(texts.handleErrors[errors.handle], { max: LIMITS.groupHandleLength })
        }
        errorCode={errors.handle}
        testId="group-handle-input"
      >
        {(control) => (
          <Input
            {...control}
            value={draft.handle}
            onChange={onHandleChange}
            placeholder={texts.handlePlaceholder}
            maxLength={GROUP_HANDLE_INPUT_MAX_LENGTH}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-testid="group-handle-input"
          />
        )}
      </FormField>
      <FormField
        label={texts.name}
        error={lengthError(errors.name, NAME_MAX_LENGTH)}
        errorCode={errors.name}
        testId="group-name-input"
      >
        {(control) => (
          <Input
            {...control}
            value={draft.name}
            onChange={(event) => setField("name", event.target.value)}
            placeholder={texts.namePlaceholder}
            maxLength={NAME_INPUT_MAX_LENGTH}
            autoComplete="off"
            data-testid="group-name-input"
          />
        )}
      </FormField>
      <FormField
        label={texts.descriptionLabel}
        note={messages.common.optional}
        hint={texts.descriptionHint}
        error={lengthError(errors.description, LIMITS.groupDescriptionLength)}
        errorCode={errors.description}
        testId="group-description-input"
      >
        {(control) => (
          // No length limit on the field: the server counts the text without the whitespace it removes.
          <Textarea
            {...control}
            value={draft.description}
            onChange={(event) => setField("description", event.target.value)}
            rows={3}
            data-testid="group-description-input"
          />
        )}
      </FormField>
    </>
  );
}
