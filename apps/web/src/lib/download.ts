// Files that the API sends as an attachment (export), and how the browser saves them.

// The name from `Content-Disposition`, otherwise fallback. A name with a path or control characters does not count:
// otherwise the browser would be told where to save.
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

// How long the blob's address stays valid: some browsers read it only after the click has returned.
const OBJECT_URL_LIFETIME_MS = 60_000;

// Hands a blob to the browser for saving, like a link with `download`.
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
