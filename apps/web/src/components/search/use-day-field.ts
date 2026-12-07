import { type ChangeEvent, useState } from "react";
import { isEnteredDay } from "@/lib/search";

interface DayField {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onBlur: () => void;
}

// Ein Datumsfeld der Suche. Was es meldet, während jemand den Tag tippt (das Jahr 0002 auf dem Weg zu 2026), bleibt als Entwurf im Feld; erst ein Tag geht in die Adresse. Die Adresse leerte das Feld sonst mitten in der Eingabe.
export function useDayField(day: string | undefined, onDay: (day: string) => void): DayField {
  const [draft, setDraft] = useState<string | null>(null);
  // Ändert sich der Tag der Adresse (die eigene Eingabe, zurück, Filter zurücksetzen), gilt er statt des Entwurfs.
  const [seen, setSeen] = useState(day);
  if (day !== seen) {
    setSeen(day);
    setDraft(null);
  }
  return {
    value: draft ?? day ?? "",
    onChange: (event) => {
      const { value } = event.target;
      setDraft(value);
      if (isEnteredDay(value)) {
        onDay(value);
      }
    },
    // Wer das Feld verlässt, sieht wieder den Tag, nach dem gesucht wird: Ein halber bleibt nicht stehen.
    onBlur: () => setDraft(null),
  };
}
