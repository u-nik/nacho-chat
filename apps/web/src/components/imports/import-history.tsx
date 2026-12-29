import { Section } from "@/components/layout/section";
import { Dotted } from "@/components/ui/dotted";
import { formatDate } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { SpaceImport } from "@/types";

// The imports before the latest one: who started them, and what became of them.
export function ImportHistory({ entries }: { entries: readonly SpaceImport[] }) {
  const messages = useMessages();
  const texts = messages.imports.history;
  const locale = useLocale();
  return (
    <Section title={texts.title} testId="import-history">
      <ul
        aria-label={texts.title}
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="import-history-list"
      >
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-col px-4 py-3"
            data-testid="import-history-entry"
            data-import-id={entry.id}
            data-status={entry.status}
          >
            <span className="text-label wrap-anywhere">{entry.fileName}</span>
            <span className="text-caption text-muted">
              {texts.startedBy({
                name: memberLabel(entry.startedBy, messages.members.deletedAccount),
                date: formatDate(locale, entry.createdAt),
              })}
            </span>
            <span className="text-caption text-muted">
              <Dotted
                parts={
                  entry.status === "done"
                    ? [
                        texts.status.done,
                        texts.summary({ channelCount: entry.contents.channels, messageCount: entry.contents.messages }),
                      ]
                    : [texts.status[entry.status]]
                }
              />
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
