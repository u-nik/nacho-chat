// Helpers for forms that save a record with If-Match: the draft is compared with the version it was created from.
type Draft = Record<string, unknown>;

// Whether two values of a field are the same: by value, also for a field that holds a list or an object (the steps of a
// workflow), which a response brings as new objects even where nothing changed.
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((entry, i) => sameValue(entry, b[i]))
    );
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const keys = Object.keys(a);
  const record = b as Record<string, unknown>;
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue((a as Record<string, unknown>)[key], record[key]))
  );
}

// The fields the person has changed compared with the version that was read.
export function changedFields<D extends Draft>(base: D, draft: D): Partial<D> {
  const changes: Partial<D> = {};
  for (const key of Object.keys(draft) as (keyof D)[]) {
    if (!sameValue(base[key], draft[key])) {
      changes[key] = draft[key];
    }
  }
  return changes;
}

export function hasChanges(changes: Draft): boolean {
  return Object.keys(changes).length > 0;
}

// Carries the person's own changes over to a newer version; everything untouched comes from the newer one.
export function applyChanges<D extends Draft>(latest: D, changes: Partial<D>): D {
  return { ...latest, ...changes };
}
