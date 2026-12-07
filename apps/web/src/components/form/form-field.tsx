import { type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";

interface ControlProps {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
}

interface FormFieldProps {
  label: string;
  // Zusatz hinter der Beschriftung, etwa „optional“.
  note?: string | undefined;
  hint?: string | undefined;
  error?: string | null;
  // Code des Fehlers für Tests (`data-code`), wo der Text allein von der Sprache abhinge.
  errorCode?: string | null;
  // Unter dieser Kennung mit dem Zusatz `-error` findet der Browser-Test die Fehlermeldung.
  testId?: string;
  children: (control: ControlProps) => ReactNode;
}

// Beschriftung, Hinweis und Fehlermeldung eines Feldes, mit dem Eingabeelement verbunden.
export function FormField({ label, note, hint, error, errorCode, testId, children }: FormFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const hasError = error != null && error !== "";
  const describedBy = [hasError ? errorId : null, hint !== undefined ? hintId : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>
        {label}
        {note !== undefined && <span className="text-caption text-muted">({note})</span>}
      </Label>
      {children({
        id,
        "aria-describedby": describedBy === "" ? undefined : describedBy,
        "aria-invalid": hasError ? true : undefined,
      })}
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
