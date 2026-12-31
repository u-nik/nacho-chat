import { atLineStart, formatDay } from "@/lib/format";
import { useLocale } from "@/messages";

// The day above the first message of a day.
export function DayDivider({ date }: { date: string }) {
  const locale = useLocale();
  return (
    <div className="flex items-center gap-3 px-4 pt-4 pb-2 md:px-6" data-testid="day-divider">
      <span aria-hidden="true" className="h-px flex-1 line-fade-in" />
      <time dateTime={date} className="text-caption font-semibold text-muted">
        {atLineStart(locale, formatDay(locale, date, new Date()))}
      </time>
      <span aria-hidden="true" className="h-px flex-1 line-fade-out" />
    </div>
  );
}
