import { type ChangeEvent, useState } from "react";
import { isEnteredDay } from "@/lib/search";

interface DayField {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onBlur: () => void;
}

// A date field of the search. What it reports while someone types the day (the year 0002 on the way to 2026) stays in
// the field as a draft; only a complete day goes into the URL. The URL would otherwise empty the field in the middle of
// typing.
export function useDayField(day: string | undefined, onDay: (day: string) => void): DayField {
  const [draft, setDraft] = useState<string | null>(null);
  // If the day in the URL changes (the person's own input, back, resetting the filters), it applies instead of the
  // draft.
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
    // Whoever leaves the field sees the day that is searched for again: a half-typed one does not stay.
    onBlur: () => setDraft(null),
  };
}
