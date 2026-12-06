// Dateien, die die API als Anhang schickt (Export), und wie der Browser sie speichert.

// Der Name aus `Content-Disposition`, sonst fallback. Ein Name mit Pfad oder Steuerzeichen gilt nicht: Der Browser bekäme sonst vorgeschrieben, wohin er speichert.
export function attachmentName(disposition: string | null, fallback: string): string {
  if (disposition === null) {
    return fallback;
  }
  const match = /(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;\s]*))/i.exec(disposition);
  const name = (match?.[1] ?? match?.[2] ?? "").trim();
  const unsafe = [...name].some(
    (char) => char === "/" || char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
  );
  return name === "" || unsafe ? fallback : name;
}

// Wie lange die Adresse des Blobs gilt: Manche Browser lesen sie erst, nachdem der Klick zurückgekehrt ist.
const OBJECT_URL_LIFETIME_MS = 60_000;

// Gibt einen Blob dem Browser zum Speichern, wie ein Link mit `download`.
export function saveFile(blob: Blob, name: string): void {
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), OBJECT_URL_LIFETIME_MS);
}
