import { useSuspenseQuery } from "@tanstack/react-query";
import { Section } from "@/components/layout/section";
import { spaceQueries } from "@/lib/queries/spaces";
import { useLocale, useMessages } from "@/messages";

// How many active members and guests the Space has. Only `getSpace` says so, and only to whoever manages the Space;
// without the numbers (a server of the previous release) the section stays away.
export function SpaceUsage({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data: space } = useSuspenseQuery(spaceQueries.detail(spaceId));
  if (space.usage === undefined) {
    return null;
  }
  const texts = messages.settings.usage;
  const format = new Intl.NumberFormat(locale);
  const entries = [
    { key: "members", label: texts.members, count: space.usage.members },
    { key: "guests", label: texts.guests, count: space.usage.guests },
  ];
  return (
    <Section title={texts.title} testId="space-usage">
      <dl className="flex flex-wrap gap-4">
        {entries.map((entry) => (
          <div
            key={entry.key}
            className="flex min-w-40 flex-col gap-1 rounded-surface border border-border p-4"
            data-testid={`space-usage-${entry.key}`}
            data-count={entry.count}
          >
            <dt className="text-caption text-muted">{entry.label}</dt>
            <dd className="text-heading">{format.format(entry.count)}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
