import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Section } from "@/components/layout/section";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { BUILT_IN_ROLES } from "@/constants/roles";
import { useMessages } from "@/messages";
import type { Space, SpaceRole, SpaceRoleList } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { RoleFields } from "./role-fields";
import { useCreateRoleForm } from "./use-create-role-form";

interface CreateRoleFormProps {
  space: Space;
  roles: SpaceRoleList;
  // The role to begin with, as the address names it.
  from: string | undefined;
}

// "New role": name and description, the role whose permissions it begins with, and those permissions to change.
export function CreateRoleForm({ space, roles, from }: CreateRoleFormProps) {
  const messages = useMessages();
  const texts = messages.roleEditor;
  const form = useCreateRoleForm(space, roles, from);
  const { key, name } = form.source;
  // The chosen one stays to be seen when somebody deletes it meanwhile.
  const sources: readonly Pick<SpaceRole, "id" | "name">[] =
    name === null || roles.items.some((role) => role.id === key) ? roles.items : [...roles.items, { id: key, name }];
  return (
    <form
      onSubmit={form.submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="create-role-form"
      data-unsaved={form.dirty ? "" : undefined}
    >
      <fieldset disabled={form.busy} className="flex flex-col gap-12">
        <Section title={texts.page.about}>
          <RoleFields draft={form.draft} setField={form.setField} errors={form.errors} />
        </Section>
        <Section title={texts.page.permissions} description={texts.page.permissionsText}>
          <FormField label={texts.page.from} hint={texts.page.fromHint}>
            {(control) => (
              <div className="max-w-sm">
                <NativeSelect
                  {...control}
                  value={form.source.key}
                  onChange={(event) => form.setSource(event.target.value)}
                  data-testid="role-from"
                >
                  <optgroup label={texts.builtIn.title}>
                    {/* A guest is never given a role of the Space. */}
                    {BUILT_IN_ROLES.filter((role) => role !== "guest").map((role) => (
                      <option key={role} value={role}>
                        {messages.roles[role]}
                      </option>
                    ))}
                  </optgroup>
                  {sources.length > 0 && (
                    <optgroup label={texts.own.title}>
                      {sources.map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </NativeSelect>
              </div>
            )}
          </FormField>
          <PermissionSwitches values={form.draft} onChange={form.setField} />
        </Section>
      </fieldset>
      <div className="flex flex-col gap-4">
        {form.error !== null && (
          <ErrorNote
            error={form.error}
            testId="create-role-error"
            overrides={{ limit_reached: texts.new.limitReached({ max: LIMITS.rolesPerSpace }) }}
          />
        )}
        <div>
          <SubmitButton
            busy={form.busy}
            label={texts.new.submit}
            busyLabel={texts.new.submitting}
            data-testid="create-role-submit"
          />
        </div>
      </div>
    </form>
  );
}
