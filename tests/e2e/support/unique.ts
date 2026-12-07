let counter = 0;

/** Eine Kennung, die es in keinem anderen Test und keinem anderen Lauf gibt; taugt für Adressen und Slugs. */
export function unique(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${process.pid}-${counter}`;
}
