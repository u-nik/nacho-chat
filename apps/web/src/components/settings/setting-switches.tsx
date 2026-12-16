import { SettingSwitch } from "@/components/form/setting-switch";
import type { SettingSwitch as SettingKey } from "@/constants/space";
import { useMessages } from "@/messages";

interface SettingSwitchesProps {
  keys: readonly SettingKey[];
  values: Record<SettingKey, boolean>;
  onChange: (key: SettingKey, checked: boolean) => void;
}

// A group of a Space's switches, each with its label and what it means.
export function SettingSwitches({ keys, values, onChange }: SettingSwitchesProps) {
  const settings = useMessages().settings;
  const texts = settings.switches;
  return (
    <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
      {keys.map((key) => {
        // The switch for guests widens the one for members and does nothing without it; it keeps its value.
        const locked = key === "guestsMayMentionChannel" && !values.membersMayMentionChannel;
        return (
          <SettingSwitch
            key={key}
            label={texts[key].label}
            hint={texts[key].hint}
            lock={locked ? settings.guestsMentionLock : null}
            lockCode={locked ? "membersMayMentionChannel" : null}
            checked={values[key]}
            onCheckedChange={(checked) => onChange(key, checked)}
            testId={`setting-${key}`}
          />
        );
      })}
    </ul>
  );
}
