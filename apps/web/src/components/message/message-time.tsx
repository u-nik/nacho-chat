import { formatDateTime, formatTime } from "@/lib/format";
import { useLocale } from "@/messages";

// A message's time of day; date and seconds are in the tooltip and machine-readable on the element.
export function MessageTime({ at, className }: { at: string; className?: string }) {
  const locale = useLocale();
  return (
    <time dateTime={at} title={formatDateTime(locale, at)} className={className}>
      {formatTime(locale, at)}
    </time>
  );
}
