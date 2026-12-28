import { useId } from "react";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { BUILT_IN_ROLES } from "@/constants/roles";
import { useMessages } from "@/messages";
import type { SpaceRole } from "@/types";

interface RoleFilterProps {
  // The role whose members the list shows (lib/roles.ts, roleKey); undefined: everybody.
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  // The roles of the Space, as far as they are loaded.
  roles: readonly SpaceRole[] | undefined;
}

// Whom the member list shows: everybody, or only those with one role.
export function RoleFilter({ value, onChange, roles = [] }: RoleFilterProps) {
  const messages = useMessages();
  const texts = messages.members.filter;
  const id = useId();
  return (
    <div className="flex w-full max-w-sm flex-col gap-2">
      <Label htmlFor={id}>{texts.label}</Label>
      <NativeSelect
        id={id}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        data-testid="member-filter"
      >
        <option value="">{texts.all}</option>
        <optgroup label={texts.builtIn}>
          {BUILT_IN_ROLES.map((role) => (
            <option key={role} value={role}>
              {messages.roles[role]}
            </option>
          ))}
        </optgroup>
        {roles.length > 0 && (
          <optgroup label={texts.own}>
            {roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </optgroup>
        )}
      </NativeSelect>
    </div>
  );
}
