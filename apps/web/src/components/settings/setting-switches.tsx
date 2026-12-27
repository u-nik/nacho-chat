import { SettingSwitch } from "@/components/form/setting-switch";
import type { SettingSwitch as SettingKey } from "@/constants/space";
import { useMessages } from "@/messages";

interface SettingSwitchesProps {
  keys: readonly SettingKey[];
  values: Record<SettingKey, boolean>;
  onChange: (key: SettingKey, checked: boolean) => void;
  // Why the person cannot operate the whole group, with a code for tests; null if they can.
  lock?: { text: string; code: string } | null;
}

// A group of a Space's switches, each with its label and what it means.
export function SettingSwitches({ keys, values, onChange, lock = null }: SettingSwitchesProps) {
  const texts = useMessages().settings.switches;
  return (
    <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
      {keys.map((key) => (
        <SettingSwitch
          key={key}
          label={texts[key].label}
          hint={texts[key].hint}
          lock={lock?.text ?? null}
          lockCode={lock?.code ?? null}
          checked={values[key]}
          onCheckedChange={(checked) => onChange(key, checked)}
          testId={`setting-${key}`}
        />
      ))}
    </ul>
  );
}
