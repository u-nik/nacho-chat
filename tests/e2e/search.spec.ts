import { createSpace, openView, signUp, spacePath } from "./support/app.ts";
import {
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  numbered,
  openConversation,
  ownMemberId,
  postMessages,
  searchBodies,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, replyAt, replyInThread, shortcut, suggestion } from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";

// Die Suche eines Space.
const SEARCH_PATH = /^\/api\/v1\/spaces\/[^/]+\/messages$/;

test("die Suche findet Wörter in jeder Form ihres Stamms, hebt sie hervor und führt zur Nachricht", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, ["Der Bericht ist fertig", "Wir sehen uns morgen"]);
  await postMessages(bensPage, main, ["Die **Berichte** lese ich später"]);
  await expect(messageAt(page, 3)).toBeVisible();
  await openThread(page, inHistory(page, 1));
  const reply = await replyInThread(page, "Zum Bericht noch eine Frage");
  const replyId = await reply.getAttribute("data-message-id");

  await openView(page, "search");
  await expect(page).toHaveTitle(new RegExp(` · ${space.name} · Nacho$`));
  const input = page.getByTestId("search-input");
  await expect(input).toBeFocused();
  await expect(page.getByTestId("search-start")).toBeVisible();

  // Gesucht wird mit dem Absenden; die Suche steht danach in der Adresse.
  await input.fill("bericht");
  await expect(page.getByTestId("search-start")).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=bericht$/);
  const hits = page.getByTestId("search-hit");
  await expect(hits).toHaveCount(3);
  await expect(page.getByTestId("search-results")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("search-count")).toContainText("3");

  // Der jüngste Treffer zuerst; hervorgehoben ist das Wort, wie es im Text steht, auch in einer Auszeichnung.
  await expect(hits.nth(0).getByTestId("message-body")).toHaveText("Zum Bericht noch eine Frage");
  await expect(hits.nth(0).getByTestId("search-hit-reply")).toBeVisible();
  await expect(hits.nth(0).getByTestId("search-match")).toHaveText("Bericht");
  await expect(hits.nth(1).getByTestId("message-body")).toHaveText("Die Berichte lese ich später");
  await expect(hits.nth(1).getByTestId("search-match")).toHaveText("Berichte");
  await expect(hits.nth(1).getByTestId("search-hit-reply")).toHaveCount(0);
  await expect(hits.nth(2).getByTestId("search-match")).toHaveText("Bericht");
  await expect(hits.nth(2).getByTestId("search-match")).toHaveCount(1);

  // Die Suche übersteht das Neuladen: Sie steht in der Adresse.
  await page.reload();
  await expect(page.getByTestId("search-input")).toHaveValue("bericht");
  await expect(hits).toHaveCount(3);

  // Ein Treffer führt zur Nachricht; eine Antwort öffnet ihren Thread.
  await hits.nth(0).getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 1)).toHaveAttribute("data-message-id", replyId ?? "");
  await expect(replyAt(page, 1)).toHaveAttribute("data-highlighted", "true");

  // Zurück steht die Suche da, wie sie war.
  await page.goBack();
  await expect(page.getByTestId("search-input")).toHaveValue("bericht");
  await expect(hits).toHaveCount(3);

  // Was niemand geschrieben hat, findet sich nicht; ein Wortteil ist kein Wort.
  await page.getByTestId("search-input").fill("Beri");
  await page.getByTestId("search-input").press("Enter");
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "false");
  await expect(hits).toHaveCount(0);

  // Eine Wortfolge in Anführungszeichen steht so im Text.
  await page.getByTestId("search-input").fill('"Bericht ist fertig"');
  await page.getByTestId("search-input").press("Enter");
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Der Bericht ist fertig");

  // Länger, als der Server sie nimmt, geht eine Suche nicht hinaus.
  await page.getByTestId("search-input").fill("a".repeat(201));
  await expect(page.getByTestId("search-input-error")).toBeVisible();
  await expect(page.getByTestId("search-submit")).toBeDisabled();
  await expect(page.getByTestId("search-input")).toHaveAttribute("aria-invalid", "true");
});

test("Filter engen die Suche ein, und niemand findet, was er nicht lesen darf", async ({ page, newSession, guard }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Dem Channel gehört nur Anna an.
  const project = await createChannel(page, space, "projekt");
  await postMessages(page, main, ["Plan für Montag"]);
  await postMessages(bensPage, main, ["Plan für Dienstag"]);
  await postMessages(page, project, ["Plan für das Projekt"]);
  await expect(messageAt(page, 2)).toBeVisible();
  const sketch = textFile("Plan-Skizze_final.txt", "Ein Entwurf\n");
  await attach(page, [sketch]);
  await expect(pending(page, sketch.name)).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Anbei");

  await openView(page, "search");
  const input = page.getByTestId("search-input");
  const hits = page.getByTestId("search-hit");
  const filters = page.getByTestId("search-filters");
  await input.fill("Plan");
  await input.press("Enter");
  // Auch der Name einer Datei zählt, in seinen Teilen.
  await expect(hits).toHaveCount(4);
  await expect(filters).toHaveAttribute("data-count", "0");
  await expect(page.getByTestId("search-reset")).toHaveCount(0);

  // Eine Konversation.
  await page.getByTestId("search-conversation").selectOption(project.id);
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Plan für das Projekt");
  await expect(filters).toHaveAttribute("data-count", "1");
  await expect(page).toHaveURL(new RegExp(`[?&]in=${project.id}`));
  await page.getByTestId("search-reset").click();
  await expect(hits).toHaveCount(4);
  await expect(page.getByTestId("search-conversation")).toHaveValue("");

  // Wer geschrieben hat.
  await page.getByTestId("search-author").selectOption(bensId);
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Plan für Dienstag");
  await page.getByTestId("search-author").selectOption("");
  await expect(hits).toHaveCount(4);
  await expect(filters).toHaveAttribute("data-count", "0");

  // Nur was eine Datei trägt: Der Treffer liegt hier im Namen der Datei, nicht im Text.
  await page.getByTestId("search-has-file").click();
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Anbei");
  await expect(hits.getByTestId("search-hit-file")).toHaveText(sketch.name);
  await expect(hits.getByTestId("search-match")).toHaveCount(0);

  // Der Zeitraum: Vor einem Tag in ferner Zukunft liegt alles, danach nichts.
  await page.getByTestId("search-until").fill("2099-01-01");
  await expect(filters).toHaveAttribute("data-count", "2");
  await expect(hits).toHaveCount(1);
  await page.getByTestId("search-since").fill("2098-12-31");
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "true");
  // Die Filter stehen in der Adresse und überstehen das Neuladen.
  await page.reload();
  await expect(page.getByTestId("search-since")).toHaveValue("2098-12-31");
  await expect(page.getByTestId("search-has-file")).toBeChecked();
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "true");
  await page.getByTestId("search-reset").click();
  await expect(hits).toHaveCount(4);

  // Ben gehört dem Channel nicht an: Was dort steht, findet er nicht, und der Channel steht nicht zur Wahl.
  await openView(bensPage, "search");
  await bensPage.getByTestId("search-input").fill("Plan");
  await bensPage.getByTestId("search-input").press("Enter");
  const bensHits = bensPage.getByTestId("search-hit");
  await expect(bensHits).toHaveCount(3);
  await expect(bensHits.getByText("Plan für das Projekt")).toHaveCount(0);
  await expect(bensPage.getByTestId("search-conversation").locator(`option[value="${project.id}"]`)).toHaveCount(0);
  expect(await searchBodies(bensPage, main.spaceId, "Projekt")).toEqual([]);

  // Auch eine Adresse, die den Channel nennt, führt nicht hinein: Der Server lehnt ab, die Ansicht sagt es.
  guard.allowStatus(403, SEARCH_PATH);
  await bensPage.goto(`${spacePath(space.slug, "search")}?q=Plan&in=${project.id}`);
  await expect(bensPage.getByTestId("search").getByTestId("error-panel")).toHaveAttribute("data-code", "forbidden");
  await expect(bensHits).toHaveCount(0);
  await bensPage.getByTestId("search-reset").click();
  await expect(bensHits).toHaveCount(3);
});

test("/search und ein Tastenkürzel führen in die Suche", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await postMessages(page, main, ["Der Vertrag liegt bei"]);
  await expect(messageAt(page, 1)).toBeVisible();
  const input = page.getByTestId("composer-input");

  // Der Command steht in der Liste; ausgeführt öffnet er die Suche mit dem, was hinter ihm stand.
  await input.pressSequentially("/sea");
  await expect(suggestion(page, "command:search")).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await expect(input).toHaveValue("/search ");
  await input.pressSequentially("Vertrag");
  await input.press("Enter");
  await expect(page.getByTestId("search")).toBeVisible();
  await expect(page).toHaveURL(/\/search\?q=Vertrag$/);
  await expect(page.getByTestId("search-input")).toHaveValue("Vertrag");
  const hits = page.getByTestId("search-hit");
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("search-match")).toHaveText("Vertrag");

  // Der Treffer führt zur Nachricht in ihrer Konversation; der Command steht dort nicht mehr im Feld.
  await hits.getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);
  await expect(messageAt(page, 1)).toHaveAttribute("data-highlighted", "true");
  await expect(input).toHaveValue("");

  // Das Kürzel öffnet eine leere Suche, auch aus dem Eingabefeld heraus; die Hilfe nennt es.
  await input.focus();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.getByTestId("search")).toBeVisible();
  await expect(page.getByTestId("search-input")).toBeFocused();
  await expect(page.getByTestId("search-input")).toHaveValue("");
  await expect(page.getByTestId("search-start")).toBeVisible();
  await page.getByTestId("search-input").blur();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(shortcut(page, "search.open")).toBeVisible();
});

test("eine lange Trefferliste kommt in Seiten", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Die älteste trägt einen Link: Sein Hinweis nur für Screenreader ist absolut gesetzt und steht am Ende der Liste.
  await postMessages(page, main, ["Serie https://example.com/plan", ...numbered(54, "Serie")]);

  await openView(page, "search");
  await page.getByTestId("search-input").fill("Serie");
  await page.getByTestId("search-input").press("Enter");
  const hits = page.getByTestId("search-hit");
  const list = page.getByTestId("search-results");
  await expect(hits).toHaveCount(50);
  await expect(list).toHaveAttribute("data-complete", "false");
  await expect(hits.first().getByTestId("message-body")).toHaveText("Serie 54");

  await page.getByTestId("search-more").click();
  await expect(hits).toHaveCount(55);
  await expect(list).toHaveAttribute("data-complete", "true");
  await expect(hits.last().getByTestId("message-body")).toContainText("Serie https://example.com/plan");
  await expect(page.getByTestId("search-more")).toHaveCount(0);

  // Die Liste rollt in ihrer Ansicht; das Dokument selbst wird nie höher als das Fenster.
  await hits.last().scrollIntoViewIfNeeded();
  await expect(hits.last()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("die Suchsprache des Space bestimmt, welche Wortformen zusammengehören", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await postMessages(page, main, ["We are running late"]);
  // Deutsch kennt den Stamm nicht, auf den Englisch „running“ bringt.
  expect(await searchBodies(page, main.spaceId, "run")).toEqual([]);

  await openView(page, "settings");
  const language = page.getByTestId("setting-searchLanguage");
  await expect(language).toHaveValue("de");
  await language.selectOption("en");
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("settings-save").click();
  expect((await sent).postDataJSON()).toEqual({ settings: { searchLanguage: "en" } });
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // Den Index schreibt ein Job neu; danach findet die Suche auch, was vorher dastand.
  await expect.poll(() => searchBodies(page, main.spaceId, "run")).toEqual(["We are running late"]);
  await openView(page, "search");
  await page.getByTestId("search-input").fill("run");
  await page.getByTestId("search-input").press("Enter");
  await expect(page.getByTestId("search-hit")).toHaveCount(1);
  await expect(page.getByTestId("search-hit").getByTestId("search-match")).toHaveText("running");
});
