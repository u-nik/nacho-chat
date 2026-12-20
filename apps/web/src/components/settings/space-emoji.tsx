import { Link } from "@tanstack/react-router";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";

// The way from the settings to the emoji of the Space (3.28), which have a page of their own: members who may add emoji
// reach it from the Space menu, without the settings.
export function SpaceEmoji({ slug }: { slug: string }) {
  const texts = useMessages().settings.emoji;
  return (
    <Section title={texts.title} description={texts.text} testId="space-emoji">
      <div>
        <Link
          to="/s/$slug/emoji"
          params={{ slug }}
          className={buttonVariants({ variant: "secondary" })}
          data-testid="space-emoji-link"
        >
          {texts.open}
        </Link>
      </div>
    </Section>
  );
}
