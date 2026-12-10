import { Link } from "@tanstack/react-router";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

// For Owners: the way to the audit log, who changed what in the Space and when.
export function SpaceAuditLog({ slug }: { slug: string }) {
  const texts = useMessages().settings.auditLog;
  return (
    <Section title={texts.title} description={texts.text} testId="space-audit-log">
      <div>
        <Link
          to="/s/$slug/audit-log"
          params={{ slug }}
          className={buttonVariants({ variant: "secondary" })}
          data-testid="space-audit-log-link"
        >
          {texts.open}
        </Link>
      </div>
    </Section>
  );
}
