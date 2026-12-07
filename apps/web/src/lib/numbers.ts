// Only digits count: "1e3", "0x10", "7,5" and empty input give null, so that none of it passes as a number or as "not
// specified".
export function parseIntegerInRange(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
