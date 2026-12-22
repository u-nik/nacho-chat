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
  const settings = useMessages().settings;
  const texts = settings.switches;
  return (
    <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
      {keys.map((key) => {
        // The switch for guests widens the one for members and does nothing without it; it keeps its value.
        const waits = key === "guestsMayMentionChannel" && !values.membersMayMentionChannel;
        const locked = waits ? { text: settings.guestsMentionLock, code: "membersMayMentionChannel" } : lock;
        return (
          <SettingSwitch
            key={key}
            label={texts[key].label}
            hint={texts[key].hint}
            lock={locked?.text ?? null}
            lockCode={locked?.code ?? null}
            checked={values[key]}
            onCheckedChange={(checked) => onChange(key, checked)}
            testId={`setting-${key}`}
          />
        );
      })}
    </ul>
  );
}
