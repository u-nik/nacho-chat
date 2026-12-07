import { formatDateTime, formatTime } from "@/lib/format";
import { useLocale } from "@/messages";

// Die Uhrzeit einer Nachricht; Datum und Sekunden stehen im Tooltip und maschinenlesbar am Element.
export function MessageTime({ at, className }: { at: string; className?: string }) {
  const locale = useLocale();
  return (
    <time dateTime={at} title={formatDateTime(locale, at)} className={className}>
      {formatTime(locale, at)}
    </time>
  );
}
