import { Link } from "@tanstack/react-router";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

// For Owners: the way to importing a Slack workspace (3.34).
export function SpaceImport({ slug }: { slug: string }) {
  const texts = useMessages().settings.import;
  return (
    <Section title={texts.title} description={texts.text} testId="space-import">
      <div>
        <Link
          to="/s/$slug/imports"
          params={{ slug }}
          className={buttonVariants({ variant: "secondary" })}
          data-testid="space-import-link"
        >
          {texts.open}
        </Link>
      </div>
    </Section>
  );
}
