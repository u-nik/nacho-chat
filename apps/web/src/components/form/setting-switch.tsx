import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface SettingSwitchProps {
  label: string;
  hint: string;
  // Why the switch cannot be operated right now; null if it can.
  lock?: string | null;
  // The reason as an identifier, for tests (`data-lock`).
  lockCode?: string | null;
  // It cannot be operated for a moment: its value is on its way. It keeps the focus, and its caller ignores a click.
  waiting?: boolean;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  testId: string;
}

// A property as a switch in a list: what it means and, if it is fixed, why.
export function SettingSwitch({
  label,
  hint,
  lock = null,
  lockCode = null,
  waiting = false,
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
        aria-disabled={waiting || undefined}
        data-testid={testId}
      />
    </li>
  );
}
