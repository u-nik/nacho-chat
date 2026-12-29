import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogs } from "../../src/messages/catalogs.ts";

// Languages whose texts arrive when the test says so.
function setUp() {
  const requests = [];
  const load = (language) => () =>
    new Promise((resolve, reject) => {
      requests.push({ language, arrive: () => resolve(`texts ${language}`), fail: () => reject(new Error(language)) });
    });
  const catalogs = createCatalogs({ de: load("de"), en: load("en") });
  const seen = [];
  const stop = catalogs.subscribe(() => seen.push(catalogs.shown()));
  return { catalogs, requests, seen, stop };
}

async function started(language) {
  const page = setUp();
  const shown = page.catalogs.show(language);
  page.requests[0].arrive();
  await shown;
  return page;
}

test("only the language that is shown is loaded, and nothing is there before it", async () => {
  const { catalogs, requests } = setUp();
  assert.throws(() => catalogs.shown(), /no texts are loaded/);
  assert.throws(() => catalogs.texts("de"), /no texts are loaded/);
  const shown = catalogs.show("de");
  assert.throws(() => catalogs.shown(), /no texts are loaded/);
  requests[0].arrive();
  await shown;
  assert.equal(catalogs.shown(), "de");
  assert.equal(catalogs.texts("de"), "texts de");
  assert.deepEqual(
    requests.map(({ language }) => language),
    ["de"],
  );
});

test("the texts before stay until those of another language are there", async () => {
  const { catalogs, requests, seen } = await started("de");
  const shown = catalogs.show("en");
  assert.equal(catalogs.shown(), "de");
  assert.equal(catalogs.texts("en"), "texts de");
  requests[1].arrive();
  await shown;
  assert.equal(catalogs.shown(), "en");
  assert.equal(catalogs.texts("en"), "texts en");
  assert.deepEqual(seen, ["de", "en"]);
});

test("a language that is there appears at once and is not loaded again", async () => {
  const { catalogs, requests, stop, seen } = await started("de");
  const shown = catalogs.show("en");
  // Whoever asks for the same language meanwhile waits for the same texts.
  const again = catalogs.show("en");
  requests[1].arrive();
  await Promise.all([shown, again]);
  stop();
  void catalogs.show("de");
  assert.equal(catalogs.shown(), "de");
  assert.equal(requests.length, 2);
  assert.deepEqual(seen, ["de", "en"]);
});

test("what was asked for last counts, whichever texts arrive last", async () => {
  const { catalogs, requests, seen } = await started("de");
  const shown = catalogs.show("en");
  await catalogs.show("de");
  requests[1].arrive();
  await shown;
  assert.equal(catalogs.shown(), "de");
  assert.deepEqual(seen, ["de"]);
});

test("texts that cannot be loaded leave those before, and the next attempt loads them again", async () => {
  const { catalogs, requests } = await started("de");
  const shown = catalogs.show("en");
  requests[1].fail();
  await assert.rejects(shown, /^Error: en$/);
  assert.equal(catalogs.shown(), "de");
  const next = catalogs.show("en");
  requests[2].arrive();
  await next;
  assert.equal(catalogs.shown(), "en");
});
