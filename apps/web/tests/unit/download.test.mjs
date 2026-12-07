import assert from "node:assert/strict";
import test from "node:test";
import { attachmentName } from "../../src/lib/download.ts";

test("der Name eines Anhangs kommt aus Content-Disposition, mit und ohne Anführungszeichen", () => {
  assert.equal(
    attachmentName("attachment; filename=nacho-acme-2026-12-06.json", "x.json"),
    "nacho-acme-2026-12-06.json",
  );
  assert.equal(attachmentName('attachment; filename="nacho account.json"', "x.json"), "nacho account.json");
  assert.equal(attachmentName("attachment;filename=a.json;size=3", "x.json"), "a.json");
  assert.equal(attachmentName("ATTACHMENT; FILENAME=a.json", "x.json"), "a.json");
});

test("ohne brauchbaren Namen gilt der Ersatz", () => {
  assert.equal(attachmentName(null, "x.json"), "x.json");
  assert.equal(attachmentName("attachment", "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename=""', "x.json"), "x.json");
  assert.equal(attachmentName("attachment; filename*=UTF-8''a.json", "x.json"), "x.json");
});

test("ein Name mit Pfad oder Steuerzeichen gilt nicht", () => {
  assert.equal(attachmentName("attachment; filename=../a.json", "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename="a\\b.json"', "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename="a\u0007.json"', "x.json"), "x.json");
});
