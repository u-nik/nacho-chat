// Helpers for forms that save a record with If-Match: the draft is compared with the version it was created from.
type Draft = Record<string, unknown>;

// The fields the person has changed compared with the version that was read.
export function changedFields<D extends Draft>(base: D, draft: D): Partial<D> {
  const changes: Partial<D> = {};
  for (const key of Object.keys(draft) as (keyof D)[]) {
    if (!Object.is(base[key], draft[key])) {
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
