import { useState } from "react";
import { applyChanges, changedFields, hasChanges } from "@/lib/record-form";

interface Versioned {
  etag: string;
}

interface RecordFormState<R, D> {
  // The state that the draft came from; its ETag goes to the server as If-Match.
  base: R;
  draft: D;
}

export interface RecordForm<R, D> {
  draft: D;
  setField: <K extends keyof D>(field: K, value: D[K]) => void;
  // For inputs that change more than one field.
  change: (edit: (draft: D) => D) => void;
  // What the person changed compared with the state that was read; only that is saved.
  changes: Partial<D>;
  dirty: boolean;
  etag: string;
  // The server knows a newer state than the one the input is based on.
  outdated: boolean;
  // After saving: the response is the new state that was read.
  adopt: (saved: R) => void;
  // Discard the person's own input and show the newer state.
  discard: () => void;
  // Carry the person's own changes over to the newer state; saving happens only when the person asks again.
  rebase: () => void;
}

// Form state for records with an ETag: draft and ETag always come from the same response.
export function useRecordForm<R extends Versioned, D extends Record<string, unknown>>(
  record: R,
  toDraft: (record: R) => D,
): RecordForm<R, D> {
  const [state, setState] = useState<RecordFormState<R, D>>(() => ({ base: record, draft: toDraft(record) }));
  const changes = changedFields(toDraft(state.base), state.draft);
  const dirty = hasChanges(changes);
  const newer = record.etag !== state.base.etag;
  // A newer state that changed none of the form's fields (a setting saved elsewhere on the page) is no conflict.
  const theirs = newer && hasChanges(changedFields(toDraft(state.base), toDraft(record)));

  // Without input of its own, the form follows the newer state; with input, the person decides (outdated).
  if (newer && !dirty) {
    setState({ base: record, draft: toDraft(record) });
  } else if (newer && !theirs) {
    setState({ base: record, draft: state.draft });
  }

  return {
    draft: state.draft,
    setField: (field, value) => setState((current) => ({ ...current, draft: { ...current.draft, [field]: value } })),
    change: (edit) => setState((current) => ({ ...current, draft: edit(current.draft) })),
    changes,
    dirty,
    etag: state.base.etag,
    outdated: newer && dirty && theirs,
    adopt: (saved) => setState({ base: saved, draft: toDraft(saved) }),
    discard: () => setState({ base: record, draft: toDraft(record) }),
    rebase: () => setState({ base: record, draft: applyChanges(toDraft(record), changes) }),
  };
}
