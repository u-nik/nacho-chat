import { formatDay } from "@/lib/format";
import { useLocale } from "@/messages";

// The day above the first message of a day.
export function DayDivider({ date }: { date: string }) {
  const locale = useLocale();
  return (
    <div className="flex items-center gap-3 px-4 md:px-6 py-2" data-testid="day-divider">
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <time dateTime={date} className="text-caption text-muted">
        {formatDay(locale, date, new Date())}
      </time>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </div>
  );
}
