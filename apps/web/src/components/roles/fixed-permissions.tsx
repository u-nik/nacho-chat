import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { permissionSwitches } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Permission } from "@/types";
import { PermissionSwitches } from "./permission-switches";

interface FixedPermissionsProps {
  role: "owner" | "admin";
  permissions: readonly Permission[];
}

// What owners and admins may: the same in every Space, to look at.
export function FixedPermissions({ role, permissions }: FixedPermissionsProps) {
  const texts = useMessages().roleEditor.page;
  return (
    <Section title={texts.permissions}>
      <Notice testId="role-fixed">{texts.fixed[role]}</Notice>
      <fieldset disabled>
        <PermissionSwitches values={permissionSwitches(permissions)} onChange={() => undefined} />
      </fieldset>
    </Section>
  );
}
