import { FormField } from "@/components/form/form-field";
import { Input } from "@/components/ui/input";
import { LIMITS, ROLE_DESCRIPTION_INPUT_MAX_LENGTH, ROLE_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { RoleDraft } from "@/types";

export interface RoleFieldErrors {
  // `taken`: the server reports the name as taken (`role_name_taken`).
  name: FieldErrorCode | "taken" | null;
  description: FieldErrorCode | null;
}

interface RoleFieldsProps {
  draft: Pick<RoleDraft, "name" | "description">;
  setField: (field: "name" | "description", value: string) => void;
  errors: RoleFieldErrors;
}

// Name and description of a role of the Space, of a new one as well.
export function RoleFields({ draft, setField, errors }: RoleFieldsProps) {
  const messages = useMessages();
  const texts = messages.roleEditor.page;
  return (
    <>
      <FormField
        label={texts.name}
        hint={texts.nameHint}
        error={errors.name === null ? null : textWith(texts.nameErrors[errors.name], { max: LIMITS.roleNameLength })}
        errorCode={errors.name}
        testId="role-name-input"
      >
        {(control) => (
          <Input
            {...control}
            value={draft.name}
            onChange={(event) => setField("name", event.target.value)}
            maxLength={ROLE_NAME_INPUT_MAX_LENGTH}
            autoComplete="off"
            className="max-w-sm"
            data-testid="role-name-input"
          />
        )}
      </FormField>
      <FormField
        label={texts.descriptionLabel}
        note={messages.common.optional}
        error={
          errors.description === null
            ? null
            : errors.description === "too_long"
              ? texts.tooLong({ max: LIMITS.roleDescriptionLength })
              : messages.fieldErrors[errors.description]
        }
        errorCode={errors.description}
        testId="role-description-input"
      >
        {(control) => (
          <Input
            {...control}
            value={draft.description}
            onChange={(event) => setField("description", event.target.value)}
            maxLength={ROLE_DESCRIPTION_INPUT_MAX_LENGTH}
            autoComplete="off"
            data-testid="role-description-input"
          />
        )}
      </FormField>
    </>
  );
}
