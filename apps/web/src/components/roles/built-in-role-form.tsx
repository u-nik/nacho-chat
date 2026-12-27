import { SaveBar } from "@/components/form/save-bar";
import { Section } from "@/components/layout/section";
import type { SwitchedRole } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { useBuiltInRoleForm } from "./use-built-in-role-form";

// What the Space leaves to its members or its guests, saved as one form.
export function BuiltInRoleForm({ space, role }: { space: Space; role: SwitchedRole }) {
  const texts = useMessages().roleEditor.page;
  const { form, lockOf, submit, busy, error } = useBuiltInRoleForm(space, role);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="role-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy}>
        <Section
          title={texts.permissions}
          description={role === "guest" ? texts.permissionsGuest : texts.permissionsMember}
        >
          <PermissionSwitches values={form.draft} onChange={form.setField} lockOf={lockOf} />
        </Section>
      </fieldset>
      <SaveBar form={form} busy={busy} error={error} testId="role" />
    </form>
  );
}
