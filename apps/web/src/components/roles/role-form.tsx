import { SaveBar } from "@/components/form/save-bar";
import { Section } from "@/components/layout/section";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { RoleFields } from "./role-fields";
import { useRoleForm } from "./use-role-form";

// A role of the Space: its name, its description and what it allows, saved as one form. For owners; whoever else looks
// after the Space sees the role (RoleView).
export function RoleForm({ space, role }: { space: Space; role: SpaceRole }) {
  const texts = useMessages().roleEditor.page;
  const { form, submit, busy, errors, error } = useRoleForm(space, role);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="role-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy} className="flex flex-col gap-12">
        <Section title={texts.about}>
          <RoleFields draft={form.draft} setField={form.setField} errors={errors} />
        </Section>
        <Section title={texts.permissions} description={texts.permissionsText}>
          <PermissionSwitches values={form.draft} onChange={form.setField} />
        </Section>
      </fieldset>
      <SaveBar form={form} busy={busy} error={error} testId="role" />
    </form>
  );
}
