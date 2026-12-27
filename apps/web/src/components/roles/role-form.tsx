import { SaveBar } from "@/components/form/save-bar";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { canEditRoles } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { RoleFields } from "./role-fields";
import { useRoleForm } from "./use-role-form";

// A role of the Space: its name, its description and what it allows, saved as one form. Owners change it, whoever else
// looks after the Space sees it.
export function RoleForm({ space, role }: { space: Space; role: SpaceRole }) {
  const texts = useMessages().roleEditor.page;
  const { form, submit, busy, errors, error } = useRoleForm(space, role);
  const editable = canEditRoles(space.membership.role);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="role-form"
      data-editable={editable}
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      {!editable && <Notice testId="role-read-only">{texts.readOnly}</Notice>}
      <fieldset disabled={busy || !editable} className="flex flex-col gap-12">
        <Section title={texts.about}>
          <RoleFields draft={form.draft} setField={form.setField} errors={errors} />
        </Section>
        <Section title={texts.permissions} description={texts.permissionsText}>
          <PermissionSwitches values={form.draft} onChange={form.setField} />
        </Section>
      </fieldset>
      {editable && <SaveBar form={form} busy={busy} error={error} testId="role" />}
    </form>
  );
}
