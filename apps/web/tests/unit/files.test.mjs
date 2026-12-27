import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  downloadUrl,
  fileExtension,
  fileProblem,
  formatFileSize,
  pasteCarriesFiles,
  previewBox,
} from "../../src/lib/files.ts";

// Between number and unit, Intl puts a normal or a non-breaking space, depending on the unit.
const size = (locale, bytes) => formatFileSize(locale, bytes).replace(/\s/gu, " ");

test("by size, only what the server also rejects is rejected: empty files and more than the limit", () => {
  assert.equal(fileProblem(0), "empty");
  assert.equal(fileProblem(1), null);
  assert.equal(fileProblem(LIMITS.fileSize), null);
  assert.equal(fileProblem(LIMITS.fileSize + 1), "too_large");
});

test("a size is shown in the unit in which it reads well", () => {
  assert.equal(size("de", 0), "0 Byte");
  assert.equal(size("de", 1023), "1.023 Byte");
  assert.equal(size("de", 1536), "1,5 kB");
  assert.equal(size("en", 1536), "1.5 kB");
  assert.equal(size("de", 20 * 1024), "20 kB");
  assert.equal(size("de", 5 * 1024 * 1024 + 300 * 1024), "5,3 MB");
  assert.equal(size("de", 3 * 1024 ** 3), "3 GB");
  assert.equal(size("de", 5000 * 1024 ** 3), "5.000 GB");
});

test("the per-file limit reads as 100 MB", () => {
  assert.equal(size("de", LIMITS.fileSize), "100 MB");
});

test("the extension of a name is the short label for the file type", () => {
  assert.equal(fileExtension("Bericht.pdf"), "PDF");
  assert.equal(fileExtension("archiv.tar.gz"), "GZ");
  assert.equal(fileExtension("Übersicht.DocX"), "DOCX");
  assert.equal(fileExtension("LIESMICH"), null);
  assert.equal(fileExtension(".gitignore"), null);
  assert.equal(fileExtension("ende."), null);
  assert.equal(fileExtension("seltsam.so lang ist keine"), null);
});

test("a preview image is never shown larger than it is, and never larger than the box", () => {
  assert.deepEqual(previewBox(720, 540), { width: 360, height: 270 });
  assert.deepEqual(previewBox(720, 200), { width: 360, height: 100 });
  assert.deepEqual(previewBox(200, 540), { width: 100, height: 270 });
  assert.deepEqual(previewBox(120, 80), { width: 120, height: 80 });
  assert.deepEqual(previewBox(720, 1), { width: 360, height: 1 });
  assert.deepEqual(previewBox(0, 0), { width: 360, height: 270 });
});

test("a paste means files when no text from an application comes with it", () => {
  // A screenshot.
  assert.equal(pasteCarriesFiles(1, "", false), true);
  // An image copied from a page: HTML, but no text.
  assert.equal(pasteCarriesFiles(1, "", true), true);
  // A copied file: its name as text, no HTML.
  assert.equal(pasteCarriesFiles(1, "bericht.pdf", false), true);
  // Spreadsheet cells: text, HTML and an image of the cells.
  assert.equal(pasteCarriesFiles(1, "1\t2", true), false);
  assert.equal(pasteCarriesFiles(0, "Text", false), false);
});

test("the address for saving a file asks the server for a download", () => {
  assert.equal(downloadUrl("/api/v1/spaces/s/files/f/content"), "/api/v1/spaces/s/files/f/content?download=true");
});
