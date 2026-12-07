// Nur Ziffern gelten: „1e3“, „0x10“, „7,5“ und Leeres ergeben null, damit nichts davon als Zahl oder als „keine Angabe“ durchgeht.
export function parseIntegerInRange(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
