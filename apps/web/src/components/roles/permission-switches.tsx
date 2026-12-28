import { SettingSwitch } from "@/components/form/setting-switch";
import { PERMISSION_GROUPS, type PermissionGroup } from "@/constants/roles";
import { textAt } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Permission } from "@/types";

const GROUPS = Object.keys(PERMISSION_GROUPS) as PermissionGroup[];

interface PermissionSwitchesProps {
  // Only these are shown, each in its group.
  values: Partial<Record<Permission, boolean>>;
  onChange: (permission: Permission, checked: boolean) => void;
  // Why the person cannot operate one of them, with a code for tests; null if they can.
  lockOf?: (permission: Permission) => { text: string; code: string } | null;
}

// Permissions as switches, in groups by what they concern, each with a sentence on what it allows.
export function PermissionSwitches({ values, onChange, lockOf = () => null }: PermissionSwitchesProps) {
  const { groups, texts } = useMessages().permissions;
  return (
    <div className="flex flex-col gap-6" data-testid="permission-switches">
      {GROUPS.map((group) => {
        const shown = PERMISSION_GROUPS[group].filter((permission) => values[permission] !== undefined);
        return (
          shown.length > 0 && (
            <fieldset key={group} className="min-w-0" data-testid={`permission-group-${group}`}>
              <legend className="mb-2 text-label">{groups[group]}</legend>
              <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
                {shown.map((permission) => {
                  const lock = lockOf(permission);
                  const text = textAt(texts, permission);
                  return (
                    <SettingSwitch
                      key={permission}
                      label={text.label}
                      hint={text.hint}
                      note={"note" in text ? text.note : undefined}
                      lock={lock?.text ?? null}
                      lockCode={lock?.code ?? null}
                      checked={values[permission] === true}
                      onCheckedChange={(checked) => onChange(permission, checked)}
                      testId={`permission-${permission}`}
                    />
                  );
                })}
              </ul>
            </fieldset>
          )
        );
      })}
    </div>
  );
}
