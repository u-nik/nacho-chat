import { Link } from "@tanstack/react-router";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

// The way to the page that says who may what in the Space.
export function SpaceRoles({ slug }: { slug: string }) {
  const texts = useMessages().settings.roles;
  return (
    <Section title={texts.title} description={texts.text} testId="space-roles">
      <div>
        <Link
          to="/s/$slug/roles"
          params={{ slug }}
          className={buttonVariants({ variant: "secondary" })}
          data-testid="space-roles-link"
        >
          {texts.open}
        </Link>
      </div>
    </Section>
  );
}
