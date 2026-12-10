import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { SettingSwitch } from "@/constants/space";
import { useMessages } from "@/messages";

interface SettingSwitchesProps {
  keys: readonly SettingSwitch[];
  values: Record<SettingSwitch, boolean>;
  onChange: (key: SettingSwitch, checked: boolean) => void;
}

// A group of a Space's switches, each with its label and what it means.
export function SettingSwitches({ keys, values, onChange }: SettingSwitchesProps) {
  const texts = useMessages().settings.switches;
  return (
    <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
      {keys.map((key) => (
        <li key={key} className="flex items-center justify-between gap-4 p-4">
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`setting-${key}`}>{texts[key].label}</Label>
            <p id={`setting-${key}-hint`} className="text-caption text-muted">
              {texts[key].hint}
            </p>
          </div>
          <Switch
            id={`setting-${key}`}
            aria-describedby={`setting-${key}-hint`}
            checked={values[key]}
            onCheckedChange={(checked) => onChange(key, checked)}
            data-testid={`setting-${key}`}
          />
        </li>
      ))}
    </ul>
  );
}
