import { PREVIEW_BOX } from "../constants/files.ts";
import { LIMITS } from "../constants/limits.ts";
import { clientError } from "./api/errors.ts";

export type FileProblem = "empty" | "too_large";

// What the server would already reject on registration, by size alone. Only the server checks the name.
export function fileProblem(size: number): FileProblem | null {
  if (size < 1) {
    return "empty";
  }
  return size > LIMITS.fileSize ? "too_large" : null;
}

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

// A size in the unit in which it reads well. Computed in steps of 1024, like the server's limit: 100 MB there are 100 ×
// 1024 × 1024 bytes.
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

// The extension of a file name as a short label for the kind of file ("PDF"); null if the name has none.
export function fileExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) {
    return null;
  }
  const extension = name.slice(dot + 1);
  return /^[\p{L}\p{N}]{1,8}$/u.test(extension) ? extension.toUpperCase() : null;
}

// The address of a file (`FileAttachment.url`) for saving it. The address itself shows or plays what a browser can
// (specification 5.10), also where the client does not know that yet: a server of the previous release leaves `media` out.
export function downloadUrl(url: string): string {
  return `${url}?download=true`;
}

// Whether pasting from the clipboard means files. A spreadsheet puts an image of its cells next to their text: then the
// text is meant. A screenshot or a copied file comes without text or without HTML.
export function pasteCarriesFiles(fileCount: number, plainText: string, hasHtml: boolean): boolean {
  return fileCount > 0 && (plainText === "" || !hasHtml);
}

export interface Box {
  width: number;
  height: number;
}

// How large a preview image appears in the history: never larger than it is and never larger than the box. The
// dimensions are fixed before it loads, so that the history does not jump.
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

// The one call that does not go to the app's own API: the PUT to the signed URL of the object storage. XMLHttpRequest
// instead of fetch, because only it reports how much has arrived. `onProgress` gets the share from 0 to 1.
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
    // The headers are part of the signature: with others, the object storage rejects the request.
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
