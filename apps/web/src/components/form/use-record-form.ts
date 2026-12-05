import { useState } from "react";
import { applyChanges, changedFields, hasChanges } from "@/lib/record-form";

interface Versioned {
  etag: string;
}

interface RecordFormState<R, D> {
  // Der Stand, aus dem der Entwurf entstand; sein ETag geht als If-Match an den Server.
  base: R;
  draft: D;
}

export interface RecordForm<R, D> {
  draft: D;
  setField: <K extends keyof D>(field: K, value: D[K]) => void;
  // Für Eingaben, die mehr als ein Feld bewegen.
  change: (edit: (draft: D) => D) => void;
  // Was die Person gegenüber dem gelesenen Stand geändert hat; nur das wird gespeichert.
  changes: Partial<D>;
  dirty: boolean;
  etag: string;
  // Der Server kennt einen neueren Stand als den, auf dem die Eingaben beruhen.
  outdated: boolean;
  // Nach dem Speichern: Die Antwort ist der neue gelesene Stand.
  adopt: (saved: R) => void;
  // Eigene Eingaben verwerfen und den neueren Stand zeigen.
  discard: () => void;
  // Eigene Änderungen auf den neueren Stand übertragen; gespeichert wird erst auf erneuten Wunsch.
  rebase: () => void;
}

// Formularstand für Datensätze mit ETag: Entwurf und ETag stammen immer aus derselben Antwort.
export function useRecordForm<R extends Versioned, D extends Record<string, unknown>>(
  record: R,
  toDraft: (record: R) => D,
): RecordForm<R, D> {
  const [state, setState] = useState<RecordFormState<R, D>>(() => ({ base: record, draft: toDraft(record) }));
  const changes = changedFields(toDraft(state.base), state.draft);
  const dirty = hasChanges(changes);
  const newer = record.etag !== state.base.etag;

  // Ohne eigene Eingaben folgt das Formular dem neueren Stand; mit Eingaben entscheidet die Person (outdated).
  if (newer && !dirty) {
    setState({ base: record, draft: toDraft(record) });
  }

  return {
    draft: state.draft,
    setField: (field, value) => setState((current) => ({ ...current, draft: { ...current.draft, [field]: value } })),
    change: (edit) => setState((current) => ({ ...current, draft: edit(current.draft) })),
    changes,
    dirty,
    etag: state.base.etag,
    outdated: newer && dirty,
    adopt: (saved) => setState({ base: saved, draft: toDraft(saved) }),
    discard: () => setState({ base: record, draft: toDraft(record) }),
    rebase: () => setState({ base: record, draft: applyChanges(toDraft(record), changes) }),
  };
}
