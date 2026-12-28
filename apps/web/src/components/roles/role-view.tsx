import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { roleDraft } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { SpaceRole } from "@/types";
import { PermissionSwitches } from "./permission-switches";
import { RoleFields } from "./role-fields";

const NO_ERRORS = { name: null, description: null };

// A role of the Space for whoever looks after the Space without being its owner: the role as it is saved, to look at.
// Whoever is no owner any more while they change it gets this instead of the form, and their input goes with it.
export function RoleView({ role }: { role: SpaceRole }) {
  const texts = useMessages().roleEditor.page;
  const saved = roleDraft(role);
  const ignore = () => undefined;
  return (
    <div className="flex flex-col gap-12" data-testid="role-view">
      <Notice testId="role-read-only">{texts.readOnly}</Notice>
      <fieldset disabled className="flex flex-col gap-12">
        <Section title={texts.about}>
          <RoleFields draft={saved} setField={ignore} errors={NO_ERRORS} />
        </Section>
        <Section title={texts.permissions} description={texts.permissionsText}>
          <PermissionSwitches values={saved} onChange={ignore} />
        </Section>
      </fieldset>
    </div>
  );
}
