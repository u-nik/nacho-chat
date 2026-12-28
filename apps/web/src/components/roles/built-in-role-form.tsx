import { SaveBar } from "@/components/form/save-bar";
import { Section } from "@/components/layout/section";
import type { SwitchedRole } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { useBuiltInRoleForm } from "./use-built-in-role-form";

interface BuiltInRoleFormProps {
  space: Space;
  role: SwitchedRole;
  // Where focus goes from the question before saving if the form is gone by then.
  fallbackFocus: () => HTMLElement | null;
}

// What the Space leaves to its members or its guests, saved as one form.
export function BuiltInRoleForm({ space, role, fallbackFocus }: BuiltInRoleFormProps) {
  const texts = useMessages().roleEditor.page;
  const { form, lockOf, submit, busy, error } = useBuiltInRoleForm(space, role, fallbackFocus);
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
