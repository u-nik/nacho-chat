import { Lock } from "lucide-react";
import { Section } from "@/components/layout/section";
import { OWNER_ONLY } from "@/constants/roles";
import { useMessages } from "@/messages";

// What only owners may, whatever a role allows: listed below the permissions, so that nobody looks for it among them.
export function OwnersOnly() {
  const texts = useMessages().roleEditor.ownersOnly;
  return (
    <Section title={texts.title} description={texts.text} testId="owners-only">
      <ul className="flex flex-col divide-y divide-border rounded-surface border border-border text-muted">
        {OWNER_ONLY.map((item) => (
          <li key={item} className="flex items-center gap-3 px-4 py-3" data-testid="owners-only-item" data-item={item}>
            <Lock aria-hidden="true" className="size-4 shrink-0" />
            {texts.items[item]}
          </li>
        ))}
      </ul>
    </Section>
  );
}
