import { crc32, deflateSync } from "node:zlib";
import { expect, type Locator, type Page } from "@playwright/test";

/** Unter dieser Adresse erreicht der Browser den Objektspeicher (dev/values.local.yaml, hosts.files). */
export const FILES_ORIGIN = process.env.NACHO_E2E_FILES_ORIGIN ?? "https://files.nacho.localhost:8443";

/** Eine Datei, wie der Test sie dem Eingabefeld gibt. */
export interface Upload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export function textFile(name: string, content: string): Upload {
  return { name, mimeType: "text/plain", buffer: Buffer.from(content, "utf8") };
}

/** Die Testdatei der Hersteller von Virenscannern: harmlos, aber jeder Scanner meldet sie, auch der im lokalen Cluster, der nur ihre Signatur kennt. */
export function eicarFile(name: string): Upload {
  return textFile(name, "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

/** Ein PNG dieser Größe mit einem Farbverlauf, damit ein Vorschaubild davon nach etwas aussieht. */
export function pngFile(name: string, width: number, height: number): Upload {
  const row = 1 + width * 3;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * row + 1 + x * 3;
      pixels[at] = Math.round((x / width) * 255);
      pixels[at + 1] = Math.round((y / height) * 255);
      pixels[at + 2] = 160;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Acht Bit je Kanal, Rot, Grün, Blau.
  header[8] = 8;
  header[9] = 2;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const buffer = Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { name, mimeType: "image/png", buffer };
}

/** Wählt Dateien über den Dialog des Systems aus, wie es die Büroklammer am Eingabefeld tut. */
export async function attach(page: Page, files: Upload[]): Promise<void> {
  await page.getByTestId("composer-file-input").setInputFiles(files);
}

/** Die Datei dieses Namens am Eingabefeld, bevor sie mit einer Nachricht hinausgeht. */
export function pending(page: Page, name: string): Locator {
  return page
    .getByTestId("pending-attachment")
    .filter({ has: page.getByTestId("pending-attachment-name").getByText(name, { exact: true }) });
}

/** Die Karte der Datei dieses Namens an einer Nachricht. */
export function card(message: Locator, name: string): Locator {
  return message
    .getByTestId("attachment-card")
    .filter({ has: message.page().getByTestId("attachment-name").getByText(name, { exact: true }) });
}

/** Wartet, bis der Browser das Vorschaubild geladen hat: aus dem Objektspeicher, über die Weiterleitung der API. */
export async function expectImageLoaded(image: Locator): Promise<void> {
  await expect
    .poll(() => image.locator("img").evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth))
    .toBeGreaterThan(0);
}
