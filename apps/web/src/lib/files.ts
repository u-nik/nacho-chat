import { PREVIEW_BOX } from "../constants/files.ts";
import { LIMITS } from "../constants/limits.ts";
import { clientError } from "./api/errors.ts";

export type FileProblem = "empty" | "too_large";

// Was der Server schon beim Anmelden ablehnte, an der Größe allein. Den Namen prüft nur er.
export function fileProblem(size: number): FileProblem | null {
  if (size < 1) {
    return "empty";
  }
  return size > LIMITS.fileSize ? "too_large" : null;
}

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

// Eine Größe in der Einheit, in der sie sich lesen lässt. Gerechnet wird in Schritten von 1024, wie die Grenze des Servers: 100 MB sind dort 100 × 1024 × 1024 Byte.
export function formatFileSize(locale: string, bytes: number): string {
  let value = Math.max(bytes, 0);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: UNITS[unit],
    unitDisplay: "short",
    maximumFractionDigits: unit > 0 && value < 10 ? 1 : 0,
  }).format(value);
}

// Die Endung eines Dateinamens als Kürzel für die Art der Datei („PDF“); null, wenn der Name keine hat.
export function fileExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) {
    return null;
  }
  const extension = name.slice(dot + 1);
  return /^[\p{L}\p{N}]{1,8}$/u.test(extension) ? extension.toUpperCase() : null;
}

// Ob das Einfügen aus der Zwischenablage Dateien meint. Eine Tabellenkalkulation legt neben den Text ihrer Zellen auch deren Bild: Dann ist der Text gemeint. Ein Bildschirmfoto oder eine kopierte Datei kommt ohne Text oder ohne HTML.
export function pasteCarriesFiles(fileCount: number, plainText: string, hasHtml: boolean): boolean {
  return fileCount > 0 && (plainText === "" || !hasHtml);
}

export interface Box {
  width: number;
  height: number;
}

// Wie groß ein Vorschaubild im Verlauf steht: nie größer als es ist und nie größer als der Kasten. Die Maße stehen fest, bevor es geladen ist, damit der Verlauf nicht springt.
export function previewBox(width: number, height: number): Box {
  if (width < 1 || height < 1) {
    return { width: PREVIEW_BOX.width, height: PREVIEW_BOX.height };
  }
  const scale = Math.min(1, PREVIEW_BOX.width / width, PREVIEW_BOX.height / height);
  return { width: Math.max(Math.round(width * scale), 1), height: Math.max(Math.round(height * scale), 1) };
}

interface Target {
  url: string;
  headers: Record<string, string>;
}

// Der eine Aufruf, der nicht an die eigene API geht: das PUT an die signierte Adresse des Objektspeichers. XMLHttpRequest statt fetch, weil nur es meldet, wie viel schon angekommen ist. `onProgress` bekommt den Anteil von 0 bis 1.
export function uploadFile(
  target: Target,
  content: Blob,
  onProgress: (share: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const request = new XMLHttpRequest();
    request.open("PUT", target.url);
    // Die Header gehören zur Signatur: Mit anderen lehnt der Objektspeicher ab.
    for (const [name, value] of Object.entries(target.headers)) {
      request.setRequestHeader(name, value);
    }
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
      } else {
        reject(clientError("unknown", `the object store answered ${request.status}`));
      }
    };
    request.onerror = () => reject(clientError("network", "the upload did not get through"));
    request.onabort = () => reject(signal.reason);
    signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(content);
  });
}
