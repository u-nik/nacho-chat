import assert from "node:assert/strict";
import test from "node:test";
import { attachmentName } from "../../src/lib/download.ts";

test("the name of an attachment comes from Content-Disposition, with and without quotes", () => {
  assert.equal(
    attachmentName("attachment; filename=nacho-acme-2026-12-06.json", "x.json"),
    "nacho-acme-2026-12-06.json",
  );
  assert.equal(attachmentName('attachment; filename="nacho account.json"', "x.json"), "nacho account.json");
  assert.equal(attachmentName("attachment;filename=a.json;size=3", "x.json"), "a.json");
  assert.equal(attachmentName("ATTACHMENT; FILENAME=a.json", "x.json"), "a.json");
});

test("without a usable name the fallback applies", () => {
  assert.equal(attachmentName(null, "x.json"), "x.json");
  assert.equal(attachmentName("attachment", "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename=""', "x.json"), "x.json");
  assert.equal(attachmentName("attachment; filename*=UTF-8''a.json", "x.json"), "x.json");
});

test("a name with a path or control characters is not accepted", () => {
  assert.equal(attachmentName("attachment; filename=../a.json", "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename="a\\b.json"', "x.json"), "x.json");
  assert.equal(attachmentName('attachment; filename="a\u0007.json"', "x.json"), "x.json");
});
