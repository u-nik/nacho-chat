import { FormField } from "@/components/form/form-field";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";

interface CurrentPasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  // `required` before sending, `wrong` when the server did not take it.
  error: "required" | "wrong" | null;
  disabled: boolean;
  testId: string;
}

// The password that confirms a change to the sign-in, as signing in would check it.
export function CurrentPasswordField({ value, onChange, error, disabled, testId }: CurrentPasswordFieldProps) {
  const messages = useMessages();
  const texts = messages.profile.security;
  return (
    <FormField
      label={texts.currentPassword}
      error={error === null ? null : error === "wrong" ? texts.wrongPassword : messages.fieldErrors.required}
      errorCode={error}
      testId={testId}
    >
      {(control) => (
        <Input
          {...control}
          type="password"
          name="current-password"
          autoComplete="current-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          data-testid={testId}
        />
      )}
    </FormField>
  );
}
