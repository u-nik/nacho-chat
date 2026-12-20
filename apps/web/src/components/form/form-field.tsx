import { type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";

interface ControlProps {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
}

interface FormFieldProps {
  label: string;
  // Addition after the label, such as "optional".
  note?: string | undefined;
  hint?: string | undefined;
  error?: string | null;
  // Error code for tests (`data-code`), where the text alone would depend on the language.
  errorCode?: string | null;
  // The browser test finds the error message under this ID with the suffix `-error`.
  testId?: string;
  // `labelId`: the label's ID, for a control the label cannot name by `htmlFor` (an editable element).
  children: (control: ControlProps, labelId: string) => ReactNode;
}

// Label, hint and error message of a field, connected to the input element.
export function FormField({ label, note, hint, error, errorCode, testId, children }: FormFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const labelId = `${id}-label`;
  const hasError = error != null && error !== "";
  const describedBy = [hasError ? errorId : null, hint !== undefined ? hintId : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-2">
      <Label id={labelId} htmlFor={id}>
        {label}
        {note !== undefined && <span className="text-caption text-muted">({note})</span>}
      </Label>
      {children(
        {
          id,
          "aria-describedby": describedBy === "" ? undefined : describedBy,
          "aria-invalid": hasError ? true : undefined,
        },
        labelId,
      )}
      {hint !== undefined && (
        <p id={hintId} className="text-caption text-muted">
          {hint}
        </p>
      )}
      {hasError && (
        <p
          id={errorId}
          role="alert"
          className="text-caption text-danger"
          data-testid={testId === undefined ? undefined : `${testId}-error`}
          data-code={errorCode ?? undefined}
        >
          {error}
        </p>
      )}
    </div>
  );
}
