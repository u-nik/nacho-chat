import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface SettingSwitchProps {
  label: string;
  hint: string;
  // Warum sich der Schalter gerade nicht bedienen lässt; null, wenn er es tut.
  lock?: string | null;
  // Der Grund als Kennung, für Tests (`data-lock`).
  lockCode?: string | null;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  testId: string;
}

// Eine Eigenschaft als Schalter in einer Liste: was sie bedeutet, und wenn sie feststeht, warum.
export function SettingSwitch({
  label,
  hint,
  lock = null,
  lockCode = null,
  checked,
  onCheckedChange,
  testId,
}: SettingSwitchProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const lockId = `${id}-lock`;
  return (
    <li className="flex items-center justify-between gap-4 p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id}>{label}</Label>
        <p id={hintId} className="text-caption text-muted">
          {hint}
        </p>
        {lock !== null && (
          <p id={lockId} className="text-caption text-muted" data-testid={`${testId}-lock`} data-lock={lockCode}>
            {lock}
          </p>
        )}
      </div>
      <Switch
        id={id}
        aria-describedby={lock === null ? hintId : `${hintId} ${lockId}`}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={lock !== null}
        data-testid={testId}
      />
    </li>
  );
}
