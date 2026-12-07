import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { fileExtension, fileProblem, formatFileSize, pasteCarriesFiles, previewBox } from "../../src/lib/files.ts";

// Zwischen Zahl und Einheit setzt Intl je nach Einheit ein gewöhnliches oder ein geschütztes Leerzeichen.
const size = (locale, bytes) => formatFileSize(locale, bytes).replace(/\s/gu, " ");

test("abgelehnt wird an der Größe nur, was auch der Server ablehnt: Leeres und mehr als die Grenze", () => {
  assert.equal(fileProblem(0), "empty");
  assert.equal(fileProblem(1), null);
  assert.equal(fileProblem(LIMITS.fileSize), null);
  assert.equal(fileProblem(LIMITS.fileSize + 1), "too_large");
});

test("eine Größe steht in der Einheit da, in der sie sich lesen lässt", () => {
  assert.equal(size("de", 0), "0 Byte");
  assert.equal(size("de", 1023), "1.023 Byte");
  assert.equal(size("de", 1536), "1,5 kB");
  assert.equal(size("en", 1536), "1.5 kB");
  assert.equal(size("de", 20 * 1024), "20 kB");
  assert.equal(size("de", 5 * 1024 * 1024 + 300 * 1024), "5,3 MB");
  assert.equal(size("de", 3 * 1024 ** 3), "3 GB");
  assert.equal(size("de", 5000 * 1024 ** 3), "5.000 GB");
});

test("die Grenze je Datei liest sich als 100 MB", () => {
  assert.equal(size("de", LIMITS.fileSize), "100 MB");
});

test("die Endung eines Namens ist das Kürzel für die Art der Datei", () => {
  assert.equal(fileExtension("Bericht.pdf"), "PDF");
  assert.equal(fileExtension("archiv.tar.gz"), "GZ");
  assert.equal(fileExtension("Übersicht.DocX"), "DOCX");
  assert.equal(fileExtension("LIESMICH"), null);
  assert.equal(fileExtension(".gitignore"), null);
  assert.equal(fileExtension("ende."), null);
  assert.equal(fileExtension("seltsam.so lang ist keine"), null);
});

test("ein Vorschaubild steht nie größer da, als es ist, und nie größer als der Kasten", () => {
  assert.deepEqual(previewBox(720, 540), { width: 360, height: 270 });
  assert.deepEqual(previewBox(720, 200), { width: 360, height: 100 });
  assert.deepEqual(previewBox(200, 540), { width: 100, height: 270 });
  assert.deepEqual(previewBox(120, 80), { width: 120, height: 80 });
  assert.deepEqual(previewBox(720, 1), { width: 360, height: 1 });
  assert.deepEqual(previewBox(0, 0), { width: 360, height: 270 });
});

test("Einfügen meint Dateien, wenn kein Text einer Anwendung dabei ist", () => {
  // Ein Bildschirmfoto.
  assert.equal(pasteCarriesFiles(1, "", false), true);
  // Ein kopiertes Bild aus einer Seite: HTML, aber kein Text.
  assert.equal(pasteCarriesFiles(1, "", true), true);
  // Eine kopierte Datei: ihr Name als Text, kein HTML.
  assert.equal(pasteCarriesFiles(1, "bericht.pdf", false), true);
  // Zellen einer Tabellenkalkulation: Text, HTML und ein Bild der Zellen.
  assert.equal(pasteCarriesFiles(1, "1\t2", true), false);
  assert.equal(pasteCarriesFiles(0, "Text", false), false);
});
