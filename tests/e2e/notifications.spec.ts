import { createSpace, openProfile, openView, railItem, signOut, signUp, spacePath } from "./support/app.ts";
import {
  addToChannel,
  conversationLink,
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  openConversation,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";
import {
  accountOf,
  clickNotification,
  expectNotified,
  fakeBrowser,
  knownTo,
  recordIn,
  setFocused,
  shownBy,
  shownIn,
  textRequests,
  unsubscribedBy,
  wake,
  workerOf,
} from "./support/notifications.ts";

const SUBSCRIPTION_PATH = "/api/v1/session/push-subscription";
// Der Abruf dessen, was die Benachrichtigung zu einer Nachricht zeigt.
const TEXT_PATH = /^\/api\/v1\/spaces\/[^/]+\/notifications\/[^/]+$/;

// Eine Antwort im Fehlerformat der API, wie sie ein Test an ihrer Stelle gibt.
function refusal(status: number, code: string) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ code, error: "vom Test", requestId: "e2e-test" }),
  };
}

test("eine stumme Konversation meldet Ungelesenes nicht, Erwähnungen schon", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const level = bensPage.getByTestId("notification-level");
  const link = conversationLink(bensPage, main.name);
  const rail = railItem(bensPage, space.slug);

  // Ein Channel meldet von sich aus nur Erwähnungen.
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(link).toHaveAttribute("data-muted", "false");
  await level.click();
  await expect(bensPage.getByTestId("notification-level-content")).toBeVisible();
  await expect(bensPage.getByTestId("notification-level-mentions")).toHaveAttribute("aria-checked", "true");
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(link).toHaveAttribute("data-muted", "true");

  // Ben sieht woanders hin; Anna schreibt, einmal ohne und einmal mit Erwähnung.
  await openView(bensPage, "members");
  await postMessages(page, main, ["ohne Erwähnung", `<@${bensId}> mit Erwähnung`]);
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(link.getByTestId("unread-count")).toHaveCount(0);
  await expect(rail).toHaveAttribute("data-mentions", "1");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Die Wahl gehört zur Mitgliedschaft: Nach dem Laden gilt sie weiter.
  await bensPage.reload();
  await expect(link).toHaveAttribute("data-muted", "true");
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Wieder laut gestellt, zählt sie wie jede andere.
  await openConversation(bensPage, main.name);
  // Ben liest, was sich angesammelt hat: Die Erwähnung ist damit erledigt.
  await expect(link).toHaveAttribute("data-mentions", "0");
  await expect(level).toHaveAttribute("data-level", "muted");
  await level.click();
  await bensPage.getByTestId("notification-level-all").click();
  await expect(level).toHaveAttribute("data-level", "all");
  await expect(link).toHaveAttribute("data-muted", "false");
  await openView(bensPage, "members");
  await postMessages(page, main, ["wieder laut"]);
  await expect(link).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("der Zähler eines anderen Space zählt dessen stumme Konversationen nicht mit", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const loud = await createChannel(page, space, "laut");
  await addToChannel(page, loud, bensId);
  await expect(conversationLink(bensPage, loud.name)).toBeVisible();
  await bensPage.getByTestId("notification-level").click();
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-muted", "true");

  // Ben wechselt in einen eigenen Space: Die Liste des ersten zeigt jetzt niemand mehr.
  const other = await createSpace(bensPage);
  const rail = railItem(bensPage, space.slug);
  await expect(railItem(bensPage, other.slug)).toHaveAttribute("aria-current", "page");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Drei Nachrichten im stummen Channel, eine im lauten: Es zählt nur die eine, und die Erwähnung eigens.
  await postMessages(page, main, ["stumm 1", "stumm 2", `<@${bensId}> stumm, aber gemeint`]);
  await postMessages(page, loud, ["laut 1"]);
  await expect(rail).toHaveAttribute("data-mentions", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("/mute stellt die Konversation stumm, /unmute gibt ihr die Stufe ihrer Art zurück", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const level = page.getByTestId("notification-level");
  const link = conversationLink(page, main.name);
  const input = page.getByTestId("composer-input");
  await expect(level).toHaveAttribute("data-level", "mentions");

  // Was der Command ändert, erfährt die Seite wie jedes andere Gerät der Person: über ein Event.
  await input.fill("/mute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(link).toHaveAttribute("data-muted", "true");
  await expect(input).toHaveValue("");

  await input.fill("/unmute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(link).toHaveAttribute("data-muted", "false");
  await expect(page.getByTestId("message")).toHaveCount(0);
});

test("die Wege der Benachrichtigung stehen im Profil und gehören zum Account", async ({ page }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "denied" });
  await signUp(page, person);
  await openProfile(page);
  const browser = page.getByTestId("profile-notify-browser");
  const push = page.getByTestId("profile-notify-push");
  const email = page.getByTestId("profile-notify-email");

  // Ein neuer Account wird auf allen Wegen benachrichtigt.
  for (const way of [browser, push, email]) {
    await expect(way).toHaveAttribute("aria-checked", "true");
  }
  await email.click();
  await expect(email).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(email).toHaveAttribute("aria-checked", "false");
  await expect(browser).toHaveAttribute("aria-checked", "true");
  await expect(push).toHaveAttribute("aria-checked", "true");

  // Was am Browser hängt, steht eigens da: Hier hat die Person die Benachrichtigungen verboten, und fragen lässt sich nicht noch einmal.
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-access", "denied");
  await expect(device).toHaveAttribute("data-push", "off");
  await expect(page.getByTestId("notification-access")).toBeVisible();
  await expect(page.getByTestId("notification-allow")).toHaveCount(0);
  await expect(page.getByTestId("push-state")).toHaveCount(0);
});

test("der Browser meldet, was die Person angeht, solange sie nicht hinsieht und es will", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await fakeBrowser(bensPage, { access: "granted", focused: false });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const worker = await workerOf(bensPage);
  const asked = textRequests(bensPage);

  // Ein Channel meldet nur Erwähnungen: Von den beiden Nachrichten kommt eine an.
  const [, mention] = await postMessages(page, main, ["nur so", `<@${bensId}> schau mal`]);
  await expect.poll(() => shownBy(bensPage)).toHaveLength(1);
  expect(asked).toEqual([mention?.id]);
  expect(await shownBy(bensPage)).toEqual([
    {
      title: `${anna.name} in #${main.name} (${space.name})`,
      body: `@${ben.name} schau mal`,
      tag: mention?.id,
      data: { spaceId: main.spaceId, conversationId: main.id, messageId: mention?.id, url: mention?.permalink },
    },
  ]);

  // Sitzt Ben vor dem Fenster, sieht er die Zähler: Die Seite hört von der Nachricht und meldet sie nicht.
  await setFocused(bensPage, true);
  const [watched] = await postMessages(page, main, [`<@${bensId}> und das`]);
  await expect.poll(() => knownTo(worker)).toContain(watched?.id);
  expect(await shownBy(bensPage)).toHaveLength(1);
  expect(asked, "wer hinsieht, für den holt die Seite keinen Text").toEqual([mention?.id]);

  // Ohne den Schalter im Profil bleibt es ebenfalls still.
  await setFocused(bensPage, false);
  await openProfile(bensPage);
  await bensPage.getByTestId("profile-notify-browser").click();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("toast-profile-saved")).toBeVisible();
  const [unwanted] = await postMessages(page, main, [`<@${bensId}> und noch eins`]);
  await expect.poll(() => knownTo(worker)).toContain(unwanted?.id);
  expect(await shownBy(bensPage)).toHaveLength(1);
  expect(asked, "ohne den Schalter holt die Seite keinen Text").toEqual([mention?.id]);
});

test("schaltet ein anderer Tab die Benachrichtigungen im Profil ab, bleibt auch der Tab im Hintergrund still", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await fakeBrowser(bensPage, { access: "granted", focused: false });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  // Der Tab im Hintergrund zeigt das Profil: An seinem Schalter ist zu sehen, was er vom Account weiß.
  await openProfile(bensPage);
  const known = bensPage.getByTestId("profile-notify-browser");
  await expect(known).toHaveAttribute("aria-checked", "true");
  const [first] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect.poll(() => shownBy(bensPage)).toHaveLength(1);

  // Ein zweiter Tab desselben Browsers, vor dem Ben sitzt: Dort schaltet er ab.
  const front = await bensPage.context().newPage();
  await fakeBrowser(front, { access: "granted", focused: true });
  await front.goto(spacePath(space.slug));
  await openProfile(front);
  await front.getByTestId("profile-notify-browser").click();
  await front.getByTestId("profile-save").click();
  await expect(front.getByTestId("toast-profile-saved")).toBeVisible();
  // Vom Speichern hört der Tab im Hintergrund nichts.
  await expect(known).toHaveAttribute("aria-checked", "true");

  // Er fragt, bevor er etwas zeigt: Mit der nächsten Nachricht weiß er es und bleibt still.
  await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expect(known).toHaveAttribute("aria-checked", "false");
  expect((await shownBy(bensPage)).map((notification) => notification.tag)).toEqual([first?.id]);
});

test("ist der Text nicht zu holen, sagt die Seite nur, dass es Neues gibt", async ({ page, newSession, guard }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Der Tab liegt im Hintergrund: Dort ruht jede Wiederholung eines Abrufs, bis er wieder vorn ist.
  await fakeBrowser(bensPage, { access: "granted", focused: false, hidden: true });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const asked = textRequests(bensPage);
  guard.allowStatus(503, TEXT_PATH);
  guard.allowStatus(404, TEXT_PATH);
  let answer: ReturnType<typeof refusal> | null = refusal(503, "internal");
  await bensPage.route(
    (url) => TEXT_PATH.test(url.pathname),
    (route) => (answer === null ? route.fallback() : route.fulfill(answer)),
  );

  const [failed] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect
    .poll(() => shownBy(bensPage))
    .toEqual([
      {
        title: "Nacho",
        body: "Es gibt Neues für dich.",
        tag: failed?.id,
        data: { spaceId: main.spaceId, conversationId: main.id, messageId: failed?.id, url: "/" },
      },
    ]);

  // Eine Nachricht, die es nicht mehr gibt, meldet niemand; die nächste kommt danach wie gewohnt.
  answer = refusal(404, "not_found");
  const [gone] = await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expect.poll(() => asked).toContain(gone?.id);
  answer = null;
  const [third] = await postMessages(page, main, [`<@${bensId}> drei`]);
  await expect
    .poll(async () => (await shownBy(bensPage)).map((notification) => notification.tag))
    .toEqual([failed?.id, third?.id]);
});

test("mit der Abmeldung vergisst der Browser, was er zum Account wusste", async ({ page, guard }) => {
  guard.allowSignedOut();
  const person = newPerson();
  await fakeBrowser(page, { access: "granted" });
  await signUp(page, person);
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-push", "on");
  const worker = await workerOf(page);
  // Die Seite hat dem Service Worker gesagt, wer angemeldet ist.
  await expect.poll(() => accountOf(worker)).not.toBeNull();
  // Was eine offene Seite ihm meldet, wenn sie von einer Benachrichtigung hört.
  const heard = "0193a5b0-0000-7000-8000-000000000001";
  await page.evaluate(async (messageId) => {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: "seen", messageId });
  }, heard);
  await expect.poll(() => knownTo(worker)).toEqual([heard]);

  // Der nächste Push an diesen Browser begänne von vorn, für wen auch immer er dann angemeldet ist; und der Push-Dienst weckt ihn nicht mehr.
  await signOut(page);
  await expect.poll(() => knownTo(worker)).toEqual([]);
  expect(await accountOf(worker)).toBeNull();
  expect(await unsubscribedBy(page)).toBe(1);
});

test("mit Erlaubnis und Schalter meldet sich der Browser für Web Push an und ohne wieder ab", async ({ page }) => {
  const person = newPerson();
  const endpoint = await fakeBrowser(page, { access: "default" });
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-access", "default");
  await expect(device).toHaveAttribute("data-push", "off");

  // Der Browser fragt erst auf den Klick hin. Mit der Erlaubnis nennt er dem Server die Adresse seines Push-Dienstes.
  const signedUp = page.waitForRequest(
    (request) => request.method() === "PUT" && new URL(request.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("notification-allow").click();
  await expect(device).toHaveAttribute("data-access", "granted");
  await expect(device).toHaveAttribute("data-push", "on");
  expect((await signedUp).postDataJSON()).toEqual({ endpoint });
  // Die Schaltfläche ist weg; der Fokus steht auf dem Bereich, der jetzt sagt, wie es steht.
  await expect(page.getByTestId("notification-allow")).toHaveCount(0);
  await expect(device).toBeFocused();
  await expect(page.getByTestId("push-state")).toBeVisible();
  await expect(page.getByTestId("push-retry")).toHaveCount(0);

  // Der Schalter im Profil nimmt die Anmeldung zurück: beim Push-Dienst und beim Server.
  const signedOff = page.waitForRequest(
    (request) => request.method() === "DELETE" && new URL(request.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("profile-notify-push").click();
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(device).toHaveAttribute("data-push", "off");
  expect((await (await signedOff).response())?.status()).toBe(204);
  expect(await unsubscribedBy(page)).toBe(1);
});

test("eine Adresse, die kein Push-Dienst ist, nimmt der Server nicht an", async ({ page, guard }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted", endpoint: "https://nacho-postgres.nacho.svc/wecken" });
  guard.allowStatus(400, SUBSCRIPTION_PATH);
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  // Es lag am Server, nicht am Push-Dienst: Das Profil sagt es mit der Referenz seiner Antwort.
  await expect(device).toHaveAttribute("data-push", "failed");
  await expect(page.getByTestId("push-state")).toBeVisible();
  await expect(page.getByTestId("push-reference")).toBeVisible();

  // Die Person kann es noch einmal versuchen; der Server bleibt dabei.
  const again = page.waitForResponse(
    (response) => response.request().method() === "PUT" && new URL(response.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("push-retry").click();
  expect((await again).status()).toBe(400);
  await expect(device).toHaveAttribute("data-push", "failed");
});

test("lehnt der Push-Dienst des Browsers ab, sagt das Profil, dass es an ihm lag", async ({ page }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted", pushRefused: true });
  await signUp(page, person);
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-push", "refused");
  await expect(page.getByTestId("push-retry")).toBeVisible();
  await expect(page.getByTestId("push-reference")).toHaveCount(0);
});

test("antwortet der Server gerade nicht, versucht der Browser die Anmeldung noch einmal; abgemeldet ist er auch ohne ihn", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted" });
  guard.allowStatus(503, SUBSCRIPTION_PATH);
  // Die erste Anmeldung und jede Abmeldung scheitern am Server.
  let puts = 0;
  await page.route(
    (url) => url.pathname === SUBSCRIPTION_PATH,
    (route) => {
      const method = route.request().method();
      if (method === "PUT") {
        puts += 1;
      }
      return method === "DELETE" || (method === "PUT" && puts === 1)
        ? route.fulfill(refusal(503, "internal"))
        : route.fallback();
    },
  );
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-push", "on");
  expect(puts).toBe(2);

  // Beim Push-Dienst ist der Browser abgemeldet; der Server vergisst die Adresse mit dem nächsten Push.
  const signedOff = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("profile-notify-push").click();
  await page.getByTestId("profile-save").click();
  expect((await signedOff).status()).toBe(503);
  await expect(device).toHaveAttribute("data-push", "off");
  expect(await unsubscribedBy(page)).toBe(1);
});

test("ein Push zeigt, was neu ist; der Klick öffnet die Nachricht im offenen Fenster", async ({ page, newSession }) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  // Ben schließt die Anwendung: Von hier an erfährt nur noch der Service Worker, was geschieht.
  await bensPage.goto("about:blank");

  // Der Test wartet auf jede Benachrichtigung, bevor er weiterschreibt: So steht fest, in welcher Reihenfolge sie entstehen.
  const [first] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expectNotified(bensPage, [first?.id ?? ""]);
  const [second] = await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expectNotified(bensPage, [second?.id ?? "", first?.id ?? ""]);
  // Der erste Push eines Geräts zeigt nur die neueste Benachrichtigung, nicht alles, was sich angesammelt hat.
  await wake(worker);
  expect(await shownIn(worker)).toEqual([
    {
      title: `${anna.name} in #${main.name} (${space.name})`,
      body: `@${ben.name} zwei`,
      tag: second?.id,
      data: { spaceId: main.spaceId, conversationId: main.id, messageId: second?.id, url: second?.permalink },
    },
  ]);
  // Was er dabei vorfand, kennt das Gerät: Die erste Nachricht kommt nicht später als neu.
  expect(await knownTo(worker)).toEqual([first?.id, second?.id]);

  // Jeder weitere zeigt, was das Gerät noch nicht kennt, in der Reihenfolge des Entstehens.
  const [third] = await postMessages(page, main, [`<@${bensId}> drei`]);
  await expectNotified(bensPage, [third?.id ?? "", second?.id ?? "", first?.id ?? ""]);
  const [fourth] = await postMessages(page, main, [`<@${bensId}> vier`]);
  await expectNotified(bensPage, [fourth?.id ?? "", third?.id ?? "", second?.id ?? "", first?.id ?? ""]);
  await wake(worker);
  // Ein Push ohne Neues stellt die neueste noch einmal hin, an ihre alte Stelle: Der Browser will zu jedem eine sehen.
  await wake(worker);
  const shown = await shownIn(worker);
  expect(shown.map((notification) => notification.tag)).toEqual([second?.id, third?.id, fourth?.id, fourth?.id]);

  // Ben öffnet die Anwendung wieder und klickt auf die Benachrichtigung zur dritten Nachricht.
  await bensPage.goto(spacePath(space.slug));
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const clicked = shown[1];
  expect(clicked).toBeDefined();
  if (clicked !== undefined) {
    await clickNotification(worker, clicked);
  }
  await expect(bensPage).toHaveURL(new RegExp(`/s/${space.slug}/c/${main.id}/m/${third?.id}$`));
  await expectConversation(bensPage, main.name);
  await expect(messageAt(bensPage, 3)).toHaveAttribute("data-anchor", "true");
});
