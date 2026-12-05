// Hilfen für Formulare, die einen Datensatz mit If-Match speichern: Der Entwurf wird mit dem Stand verglichen, aus dem er entstand.
type Draft = Record<string, unknown>;

// Die Felder, die die Person gegenüber dem gelesenen Stand geändert hat.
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

// Eigene Änderungen auf einen neueren Stand übertragen; alles Unberührte kommt vom neueren.
export function applyChanges<D extends Draft>(latest: D, changes: Partial<D>): D {
  return { ...latest, ...changes };
}
