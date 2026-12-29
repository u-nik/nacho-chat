import { useSuspenseQuery } from "@tanstack/react-query";
import { Section } from "@/components/layout/section";
import { LIMITS } from "@/constants/limits";
import { formatFileSize } from "@/lib/files";
import { formatDate } from "@/lib/format";
import { spaceQueries } from "@/lib/queries/spaces";
import { useLocale, useMessages } from "@/messages";

// What the files of the Space take up: those in use against the quota, the deleted ones that stay in the object storage
// until they are removed for good, with when that is, and all of them against what the Space may occupy. Like the
// counts of `SpaceUsage`, only whoever manages the Space gets it; without it (a server of the previous release) the
// section stays away.
export function SpaceStorage({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const locale = useLocale();
  const { data: space } = useSuspenseQuery(spaceQueries.detail(spaceId));
  const storage = space.usage?.storage;
  if (storage === undefined) {
    return null;
  }
  const texts = messages.settings.storage;
  const size = (bytes: number) => formatFileSize(locale, bytes);
  let removal: string | null = null;
  if (storage.firstRemovalAt !== undefined && storage.lastRemovalAt !== undefined) {
    const first = formatDate(locale, storage.firstRemovalAt);
    const last = formatDate(locale, storage.lastRemovalAt);
    removal = first === last ? texts.removedOn({ date: first }) : texts.removedBetween({ first, last });
  }
  const tile = "flex min-w-40 flex-col gap-1 rounded-surface border border-border p-4";
  return (
    <Section
      title={texts.title}
      description={texts.description({ days: LIMITS.deletedFileDays })}
      testId="space-storage"
    >
      <dl className="flex flex-wrap gap-4">
        <div className={tile} data-testid="space-storage-used" data-bytes={storage.used}>
          <dt className="text-caption text-muted">{texts.used}</dt>
          <dd className="text-heading">{texts.of({ size: size(storage.used), limit: size(storage.quota) })}</dd>
        </div>
        <div className={tile} data-testid="space-storage-kept" data-bytes={storage.kept}>
          <dt className="text-caption text-muted">{texts.kept}</dt>
          <dd className="text-heading">{size(storage.kept)}</dd>
          {removal !== null && (
            <dd className="text-caption text-muted" data-testid="space-storage-removal">
              {removal}
            </dd>
          )}
        </div>
        <div className={tile} data-testid="space-storage-occupied" data-bytes={storage.occupied}>
          <dt className="text-caption text-muted">{texts.occupied}</dt>
          <dd className="text-heading">{texts.of({ size: size(storage.occupied), limit: size(storage.limit) })}</dd>
        </div>
      </dl>
    </Section>
  );
}
