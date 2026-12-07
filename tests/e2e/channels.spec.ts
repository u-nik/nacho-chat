import type { Page, Request } from "@playwright/test";
import {
  addMember,
  apiError,
  cancelAlert,
  confirmAlert,
  conversationUrl,
  createSpace,
  errorToast,
  expectInSpace,
  holdResponses,
  muteEvents,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import {
  addToChannel,
  bodyAt,
  changeChannel,
  channelMemberRow,
  channelRow,
  conversationExists,
  conversationLink,
  createChannel,
  createChannelInDialog,
  expectConversation,
  joinChannel,
  mainChannel,
  memberOption,
  messageAt,
  openChannelMembers,
  openChannelMenu,
  openChannelSettings,
  openConversation,
  openMessageMenu,
  ownMemberId,
  removeFromChannel,
  saveChannelSettings,
  sendMessage,
  setMemberStatus,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";
import { unique } from "./support/unique.ts";

// Die öffentlichen Channels eines Space, die eigenen Konversationen dort und eine einzelne Konversation.
const CHANNEL_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;
// Der Lesestand der Person in einer Konversation.
const READ_STATE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/read-state$/;
// Was ein ganzer Space im selben Augenblick hört, reichen Server und Seite über einige Sekunden verteilt weiter (Spezifikation 5.8): Wer darauf wartet, wartet länger als sonst.
const SPREAD_TIMEOUT = { timeout: 15_000 };
// Die Mitgliedschaft einer Person in einer Konversation und die Mitglieder eines Space.
const CHANNEL_MEMBER_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/members\/[^/]+$/;
const SPACE_MEMBERS_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
// Das Ungelesene des Accounts je Space.
const UNREAD_PATH = "/api/v1/account/unread";

/** Die Namen der Channels unter „Channels durchstöbern“, in ihrer Reihenfolge dort. */
async function shownChannels(page: Page): Promise<(string | null)[]> {
  return page.getByTestId("channel-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-name")));
}

/** Wartet unter „Channels durchstöbern“, bis die Liste zu dieser Suche steht. */
async function expectSearch(page: Page, query: string): Promise<void> {
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", query);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-stale", "false");
}

test("ein neuer öffentlicher Channel steht in der Seitenleiste und bei anderen sofort unter „Channels durchstöbern“", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben stöbert: Noch gibt es nur den Haupt-Channel, dem er angehört.
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(channelRow(bensPage, main.name)).toHaveAttribute("data-joined", "true");
  await expect(channelRow(bensPage, main.name).getByTestId("channel-open")).toBeVisible();

  const id = unique();
  const name = `entwurf-${id}`;
  await page.getByTestId("create-channel").click();
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await page.getByTestId("channel-name-input").fill(name);
  await page.getByTestId("channel-topic-input").fill("  Alles zum Entwurf  ");
  await page.getByTestId("channel-description-input").fill("Hier besprechen wir Entwürfe.\nMit Bildern.\n\n");
  const sent = page.waitForRequest((request) => request.method() === "POST");
  await page.getByTestId("create-channel-submit").click();
  // Gesendet wird, was der Server speichert: ohne Leerraum am Rand.
  expect((await sent).postDataJSON()).toEqual({
    name,
    private: false,
    topic: "Alles zum Entwurf",
    description: "Hier besprechen wir Entwürfe.\nMit Bildern.",
  });

  // Danach öffnet der neue Channel.
  await expectConversation(page, name);
  await expect(page.getByTestId("toast-channel-created")).toContainText(name);
  await expect(page.getByTestId("create-channel-dialog")).toBeHidden();
  await expect(page).toHaveURL(conversationUrl(space.slug));
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");
  await expect(conversationLink(page, name)).toHaveAttribute("data-kind", "public");
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "public");
  await expect(page.getByTestId("conversation-topic")).toHaveText("Alles zum Entwurf");
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");
  await sendMessage(page, "Willkommen im neuen Channel");

  // Bei Ben steht er ohne Neuladen in der Liste, aber nicht in der Seitenleiste: Er gehört ihm nicht an.
  const row = channelRow(bensPage, name);
  await expect(row).toHaveAttribute("data-joined", "false");
  await expect(row).toHaveAttribute("data-archived", "false");
  await expect(row.getByTestId("channel-row-about")).toHaveText("Alles zum Entwurf");
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "1");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(2);
  await expect(conversationLink(bensPage, name)).toHaveCount(0);

  // Die Suche nimmt einen Teil des Namens, ohne Rücksicht auf Groß und Klein, und steht in der Adresse.
  await bensPage.getByTestId("channel-search").fill(id.toUpperCase());
  await expectSearch(bensPage, id.toUpperCase());
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(row).toBeVisible();
  expect(new URL(bensPage.url()).searchParams.get("query")).toBe(id.toUpperCase());
  await bensPage.reload();
  await expect(bensPage.getByTestId("channel-search")).toHaveValue(id.toUpperCase());
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(row).toBeVisible();
  await bensPage.getByTestId("channel-search").fill("");
  await expectSearch(bensPage, "");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(2);
  expect(new URL(bensPage.url()).searchParams.has("query")).toBe(false);

  // „Beitreten“ öffnet den Channel: Ben liest, was schon da ist, und schreibt mit.
  await row.getByTestId("channel-join").click();
  await expectConversation(bensPage, name);
  await expect(conversationLink(bensPage, name)).toHaveAttribute("aria-current", "page");
  await expect(bodyAt(bensPage, 1)).toHaveText("Willkommen im neuen Channel");
  await sendMessage(bensPage, "Danke, bin dabei");
  await expect(bodyAt(page, 2)).toHaveText("Danke, bin dabei");
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Unter „Channels durchstöbern“ steht er jetzt als beigetreten und lässt sich von dort öffnen.
  await openView(bensPage, "channels");
  await expect(row).toHaveAttribute("data-joined", "true");
  await expect(row.getByTestId("channel-row-joined")).toBeVisible();
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "2");
  await expect(row.getByTestId("channel-join")).toHaveCount(0);
  await row.getByTestId("channel-open").click();
  await expectConversation(bensPage, name);
});

test("ein privater Channel bleibt Außenstehenden verborgen und erscheint, sobald jemand sie hinzufügt", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");

  const name = `geheim-${unique()}`;
  const sent = page.waitForRequest((request) => request.method() === "POST");
  await createChannelInDialog(page, name, { private: true });
  expect((await sent).postDataJSON()).toEqual({ name, private: true });
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(page, name)).toHaveAttribute("data-kind", "private");
  await sendMessage(page, "Nur für uns");

  // Für Ben gibt es ihn nicht: weder in der Seitenleiste noch beim Stöbern, auch nicht mit der Suche nach dem Namen.
  await expect(conversationLink(bensPage, name)).toHaveCount(0);
  await bensPage.getByTestId("channel-search").fill(name);
  await expectSearch(bensPage, name);
  await expect(bensPage.getByTestId("channels-empty")).toContainText(name);
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(0);
  await expect(conversationLink(bensPage, name)).toHaveCount(0);

  // Anna fügt ihn hinzu. Zur Wahl stehen die aktiven Mitglieder des Space, die noch nicht dabei sind.
  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-row")).toHaveCount(1);
  await expect(page.getByTestId("channel-member-row")).toHaveAttribute("data-self", "true");
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await expect(page.getByTestId("add-channel-members-submit")).toBeDisabled();
  // Gesucht wird auf dem Server; wer gewählt ist, steht oben, auch wenn die Suche ihn nicht findet.
  await page.getByTestId("member-search").fill("niemand, der so heißt");
  await expect(page.getByTestId("member-picker-empty")).toBeVisible();
  await page.getByTestId("member-search").fill(ben.name.toLowerCase());
  await memberOption(page, ben).click();
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  // Enter im Suchfeld gehört der Suche: Hinzugefügt wird erst mit der Schaltfläche.
  let added = 0;
  const countAdded = (request: Request) => {
    if (request.method() === "PUT" && CHANNEL_MEMBER_PATH.test(new URL(request.url()).pathname)) {
      added += 1;
    }
  };
  page.on("request", countAdded);
  await page.getByTestId("member-search").press("Enter");
  // Bestätigt Enter die Auswahl einer Eingabemethode (IME), lässt das Feld die Taste in Ruhe; sonst nimmt es sie dem Formular.
  const taken = (isComposing: boolean) =>
    page.getByTestId("member-search").evaluate((field, composing) => {
      const press = new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: composing,
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(press);
      return press.defaultPrevented;
    }, isComposing);
  expect(await taken(true)).toBe(false);
  expect(await taken(false)).toBe(true);
  await page.getByTestId("member-search").fill("niemand, der so heißt");
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("member-search").fill("");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("add-channel-members-submit")).toBeEnabled();
  expect(added).toBe(0);
  page.off("request", countAdded);
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(2);
  // Jetzt gehören alle dazu: Niemand bleibt zur Wahl.
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("add-channel-members-none")).toBeVisible();
  await page.getByTestId("add-channel-members-back").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-members-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Bei Ben steht der Channel ohne Neuladen in der Seitenleiste; beim Stöbern bleibt er verborgen.
  await expect(conversationLink(bensPage, name)).toHaveAttribute("data-kind", "private");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(0);
  await openConversation(bensPage, name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Nur für uns");
  await sendMessage(bensPage, "Jetzt lese ich mit");
  await expect(bodyAt(page, 2)).toHaveText("Jetzt lese ich mit");
});

test("der Name eines Channels: Tipphilfe, Prüfung und „schon vergeben“ am Feld", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && CHANNEL_LIST_PATH.test(new URL(request.url()).pathname)) {
      requests.push(request.url());
    }
  });

  await page.getByTestId("create-channel").click();
  const dialog = page.getByTestId("create-channel-dialog");
  const input = page.getByTestId("channel-name-input");
  const error = page.getByTestId("channel-name-input-error");
  await expect(dialog).toBeVisible();

  // Ohne Namen: Der Fehler steht erst nach dem Absenden am Feld, gesendet wird nichts.
  await expect(error).toHaveCount(0);
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "required");
  await expect(input).toHaveAttribute("aria-invalid", "true");

  // Die Tipphilfe schreibt klein und macht aus Leerzeichen Bindestriche, beim Tippen wie beim Einfügen.
  await input.fill("");
  await input.pressSequentially("Team Rot");
  await expect(input).toHaveValue("team-rot");
  // Mitten im Namen bleibt die Schreibmarke, wo getippt wird.
  await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(0, 0));
  await input.pressSequentially("Das ");
  await expect(input).toHaveValue("das-team-rot");
  await input.pressSequentially("X");
  await expect(input).toHaveValue("das-xteam-rot");
  await input.fill("  Größe  UND Maß ");
  await expect(input).toHaveValue("größe-und-maß-");
  await expect(error).toHaveCount(0);

  // Was die Tipphilfe nicht richtet, sagt die Prüfung: andere Zeichen und nur Bindestriche.
  for (const invalid of ["team_rot", "team.rot!", "---"]) {
    await input.fill(invalid);
    await page.getByTestId("create-channel-submit").click();
    await expect(error).toHaveAttribute("data-code", "invalid");
  }
  await input.fill("a".repeat(81));
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "too_long");
  await page.getByTestId("channel-topic-input").fill("t".repeat(251));
  await page.getByTestId("create-channel-submit").click();
  await expect(page.getByTestId("channel-topic-input-error")).toHaveAttribute("data-code", "too_long");
  await page.getByTestId("channel-topic-input").fill("");
  expect(requests).toHaveLength(0);

  // Den Namen des Haupt-Channels gibt es schon: Das weiß nur der Server, und es steht am Feld.
  guard.allowStatus(409, CHANNEL_LIST_PATH);
  await input.fill(main.name);
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "taken");
  await expect(page.getByTestId("create-channel-error")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(requests).toHaveLength(1);

  // Schließen mit ungespeicherten Eingaben fragt nach.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue(main.name);

  // Mit einem freien Namen entsteht der Channel; Buchstaben anderer Schriften gehören dazu.
  const name = `größe-日本-${unique()}`;
  await input.fill(name);
  await expect(error).toHaveCount(0);
  await page.getByTestId("create-channel-submit").click();
  await expectConversation(page, name);
  await expect(dialog).toBeHidden();
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");

  // Ein leerer Dialog schließt mit Escape ohne Rückfrage und gibt den Fokus zurück.
  await page.getByTestId("create-channel").click();
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("create-channel")).toBeFocused();
});

test("hat der Space schon so viele Channels wie erlaubt, sagt der Dialog es mit der Grenze und bleibt offen", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  // Der Server antwortet, als hätte der Space schon 1000 Channels.
  guard.allowStatus(429, CHANNEL_LIST_PATH);
  await page.route(
    (url) => CHANNEL_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill(apiError(429, "limit_reached"));
        return;
      }
      await route.fallback();
    },
  );

  await page.getByTestId("create-channel").click();
  await page.getByTestId("channel-name-input").fill("einer-zu-viel");
  await page.getByTestId("create-channel-submit").click();
  const error = page.getByTestId("create-channel-error");
  await expect(error).toHaveAttribute("data-code", "limit_reached");
  await expect(error).toContainText("1000 Channels");
  await expect(error).toContainText("archivierte mitgezählt");
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-name-input")).toHaveValue("einer-zu-viel");
});

test("Umbenennen und ein neues Thema stehen sofort im Kopf und in der Seitenleiste der anderen", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `alt-${unique()}`, { topic: "Altes Thema" });
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);

  // Das Menü lässt sich mit der Tastatur bedienen; wer etwas ändern darf, findet dort „Einstellungen“.
  await page.getByTestId("conversation-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("conversation-menu-content")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-details")).toHaveAttribute("data-editable", "true");
  await expect(page.getByTestId("conversation-menu-details")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("channel-settings-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();

  const renamed = `neu-${unique()}`;
  await page.getByTestId("channel-settings-name").fill(renamed.toUpperCase());
  await expect(page.getByTestId("channel-settings-name")).toHaveValue(renamed);
  await page.getByTestId("channel-settings-topic").fill("Neues Thema");
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  // Gesendet wird nur, was sich geändert hat, zusammen mit dem Stand, auf dem die Eingaben beruhen.
  const request = await sent;
  expect(request.postDataJSON()).toEqual({ name: renamed, topic: "Neues Thema" });
  expect(request.headers()["if-match"]).toBe(channel.etag);
  // Der Fokus ist zurück an der Schaltfläche, die das Menü öffnet.
  await expect(page.getByTestId("conversation-menu")).toBeFocused();

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("conversation-name")).toHaveText(renamed);
    await expect(view.getByTestId("conversation-topic")).toHaveText("Neues Thema");
    await expect(conversationLink(view, renamed)).toHaveAttribute("aria-current", "page");
    await expect(conversationLink(view, channel.name)).toHaveCount(0);
    await expect(view).toHaveTitle(`#${renamed} · ${space.name} · Nacho`);
  }

  // Ben gehört dem Channel an und darf Thema und Beschreibung ändern, den Namen und die Eigenschaften nicht.
  await openChannelSettings(bensPage);
  await expect(bensPage.getByTestId("channel-settings-form")).toHaveAttribute("data-editable", "true");
  await expect(bensPage.getByTestId("channel-settings-name")).not.toBeEditable();
  await expect(bensPage.getByTestId("channel-settings-topic")).toBeEditable();
  for (const key of ["private", "default", "main", "archived"]) {
    await expect(bensPage.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(bensPage.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "right");
  }
  await bensPage.getByTestId("channel-settings-topic").fill("Bens Thema");

  // Während Ben tippt, speichert Anna etwas anderes: Sein Formular sagt es und lässt ihn wählen.
  await openChannelSettings(page);
  await page.getByTestId("channel-settings-description").fill("Wozu das hier da ist");
  await saveChannelSettings(page);
  await expect(bensPage.getByTestId("conflict-notice")).toBeVisible();
  await expect(bensPage.getByTestId("channel-settings-save")).toBeDisabled();
  await bensPage.getByTestId("conflict-keep").click();
  await expect(bensPage.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(bensPage.getByTestId("channel-settings-description")).toHaveValue("Wozu das hier da ist");
  await expect(bensPage.getByTestId("channel-settings-topic")).toHaveValue("Bens Thema");
  const bensSave = bensPage.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(bensPage);
  expect((await bensSave).postDataJSON()).toEqual({ topic: "Bens Thema" });
  await expect(page.getByTestId("conversation-topic")).toHaveText("Bens Thema");
});

test("zwei Tabs: Wer auf einem veralteten Stand speichert, überschreibt nichts und kann wählen", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const channel = await createChannel(page, space, `konflikt-${unique()}`);
  await openConversation(page, channel.name);
  // Der zweite Tab hört keine Events: Sein Stand bleibt alt, bis er selbst fragt.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expectConversation(secondTab, channel.name);

  await openChannelSettings(page);
  await page.getByTestId("channel-settings-topic").fill("aus Tab 1");
  await saveChannelSettings(page);
  await expect(page.getByTestId("conversation-topic")).toHaveText("aus Tab 1");

  guard.allowStatus(412, CONVERSATION_PATH);
  await openChannelSettings(secondTab);
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("");
  await secondTab.getByTestId("channel-settings-description").fill("aus Tab 2");
  await secondTab.getByTestId("channel-settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-channel-saved")).toHaveCount(0);
  await expect(secondTab.getByTestId("channel-settings-error")).toHaveCount(0);
  // Solange der Konflikt offen ist, lässt sich nicht speichern; die eigenen Eingaben stehen noch da.
  await expect(secondTab.getByTestId("channel-settings-save")).toBeDisabled();
  await expect(secondTab.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");

  // „Meine Änderungen übernehmen“ legt sie auf den neueren Stand: Das Thema aus Tab 1 bleibt.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 1");
  await expect(secondTab.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");
  await saveChannelSettings(secondTab);

  await openChannelSettings(page);
  await expect(page.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 1");
  await expect(page.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");
});

test("zwei Tabs: Nach einem Konflikt bleibt vom eigenen Entwurf, was auf dem neueren Stand noch geht", async ({
  context,
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const everyone = await createChannel(page, space, `alle-${unique()}`);
  const closing = await createChannel(page, space, `zu-${unique()}`);
  // Der zweite Tab hört keine Events: Sein Stand bleibt alt, bis er selbst fragt.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await openConversation(secondTab, everyone.name);
  guard.allowStatus(412, CONVERSATION_PATH);

  // Tab 2 will den Channel zum Standard-Channel machen und alle hinzufügen; Tab 1 macht ihn inzwischen dazu, ohne jemanden hinzuzufügen.
  await openChannelSettings(secondTab);
  await secondTab.getByTestId("channel-setting-default").click();
  await secondTab.getByTestId("channel-setting-addExistingMembers").click();
  await changeChannel(page, everyone, { default: true });
  await secondTab.getByTestId("channel-settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  // Der Wunsch steht noch da, obwohl „Standard-Channel“ jetzt keine eigene Änderung mehr ist, und geht so an den Server, wie der ihn annimmt.
  await expect(secondTab.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(secondTab.getByTestId("channel-setting-addExistingMembers")).toHaveAttribute("aria-checked", "true");
  const wished = secondTab.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(secondTab);
  expect((await wished).postDataJSON()).toEqual({ default: true, addExistingMembers: true });
  await expect(conversationLink(bensPage, everyone.name)).toBeVisible(SPREAD_TIMEOUT);

  // Tab 2 will einen Channel privat machen und ihm ein Thema geben; Tab 1 macht ihn inzwischen zum Standard-Channel, und der wird nie privat.
  await openConversation(secondTab, closing.name);
  await openChannelSettings(secondTab);
  await secondTab.getByTestId("channel-setting-private").click();
  await secondTab.getByTestId("channel-settings-topic").fill("aus Tab 2");
  await changeChannel(page, closing, { default: true });
  await secondTab.getByTestId("channel-settings-save").click();
  await confirmAlert(secondTab);
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  // Was auf dem neueren Stand gesperrt ist, fällt aus dem Entwurf, statt den anderen Schalter mitzusperren; der Rest bleibt.
  await expect(secondTab.getByTestId("channel-setting-private")).toHaveAttribute("aria-checked", "false");
  await expect(secondTab.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(secondTab.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "default");
  await expect(secondTab.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(secondTab.getByTestId("channel-setting-default")).toBeEnabled();
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 2");
  const kept = secondTab.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(secondTab);
  expect((await kept).postDataJSON()).toEqual({ topic: "aus Tab 2" });
  await expect(secondTab.getByTestId("conversation-header")).toHaveAttribute("data-kind", "public");
  await expect(secondTab.getByTestId("conversation-topic")).toHaveText("aus Tab 2");
});

test("der Dialog „Mitglieder“ zeigt die Rollen aus der Liste des Channels, ohne die Mitglieder des Space zu laden", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Neu geladen kennt die Seite die Mitglieder des Space nicht; der Dialog fragt trotzdem nicht nach ihnen.
  await openConversation(page, main.name);
  await page.reload();
  await expectConversation(page, main.name);
  const asked: string[] = [];
  const noteAsked = (request: Request) => {
    const url = new URL(request.url());
    if (SPACE_MEMBERS_PATH.test(url.pathname)) {
      asked.push(url.search);
    }
  };
  page.on("request", noteAsked);

  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-row")).toHaveCount(1);
  await expect(page.getByTestId("channel-member-row").getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  page.off("request", noteAsked);
  expect(asked).toEqual([]);
});

test("ein archivierter Channel zeigt allen den Hinweis statt des Eingabefelds, bis ihn jemand zurückholt", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `ablage-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Von Anna");
  // Erst wenn sie bei Ben steht, kennt sein Verlauf den Platz für die eigene.
  await expect(bodyAt(bensPage, 1)).toHaveText("Von Anna");
  await sendMessage(bensPage, "Von Ben");
  await expect(bodyAt(page, 2)).toHaveText("Von Ben");

  await openChannelSettings(page);
  await page.getByTestId("channel-setting-archived").click();
  const archiving = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await archiving).postDataJSON()).toEqual({ archived: true });

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("archived-notice")).toBeVisible();
    await expect(view.getByTestId("composer")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toBeVisible();
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "true");
  }
  // An der eigenen Nachricht bleibt nur, was nichts ändert.
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-edit")).toHaveCount(0);
  await expect(bensPage.getByTestId("message-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);

  // Ben kann nichts mehr ändern: Das Menü zeigt „Details“, der Dialog nur noch den Stand.
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-details")).toHaveAttribute("data-editable", "false");
  await bensPage.getByTestId("conversation-menu-details").click();
  await expect(bensPage.getByTestId("channel-settings-readonly")).toBeVisible();
  await expect(bensPage.getByTestId("channel-settings-topic")).not.toBeEditable();
  await expect(bensPage.getByTestId("channel-settings-save")).toHaveCount(0);
  await bensPage.getByTestId("channel-settings-close").click();
  await expect(bensPage.getByTestId("channel-settings-dialog")).toBeHidden();
  // Hinzufügen lässt sich niemand mehr.
  await openChannelMembers(bensPage);
  await expect(bensPage.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(bensPage.getByTestId("channel-members-add")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("channel-members-dialog")).toBeHidden();

  // Anna sieht, warum sich sonst nichts ändern lässt, und holt den Channel zurück.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-settings-name")).not.toBeEditable();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "archived");
  await expect(page.getByTestId("channel-setting-archived")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("channel-setting-archived").click();
  await expect(page.getByTestId("channel-settings-name")).toBeEditable();
  const restoring = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await restoring).postDataJSON()).toEqual({ archived: false });

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("composer-input")).toBeVisible();
    await expect(view.getByTestId("archived-notice")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toHaveCount(0);
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "false");
  }
  await sendMessage(bensPage, "Es geht weiter");
  await expect(bodyAt(page, 3)).toHaveText("Es geht weiter");
});

test("einem Standard-Channel gehört an, wer dem Space beitritt; archivieren und löschen lässt er sich nicht", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `fuer-alle-${unique()}`);
  await openConversation(page, channel.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  // Mit dem Schritt zum Standard-Channel lassen sich die jetzigen Mitglieder des Space gleich hinzufügen.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-addExistingMembers")).toHaveCount(0);
  await page.getByTestId("channel-setting-default").click();
  await page.getByTestId("channel-setting-addExistingMembers").click();
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await sent).postDataJSON()).toEqual({ default: true, addExistingMembers: true });
  // Ben ist ohne sein Zutun dabei.
  await expect(conversationLink(bensPage, channel.name)).toHaveAttribute("data-kind", "public", SPREAD_TIMEOUT);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Was der Server an einem Standard-Channel ablehnt, bietet die Oberfläche nicht an und sagt, warum.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  for (const key of ["private", "archived"]) {
    await expect(page.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(page.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "default");
  }
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveAttribute("data-reason", "default");
  await expect(page.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-leave")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);

  // Wer dem Space neu beitritt, gehört dem Haupt-Channel und diesem an.
  const carlasPage = await newSession();
  await signUp(carlasPage, newPerson());
  await addMember(page, carlasPage, space);
  await expect(conversationLink(carlasPage, channel.name)).toBeVisible();
  await expect(carlasPage.getByTestId("channel-list").getByTestId("conversation-link")).toHaveCount(2);

  // Ohne die Eigenschaft lässt sich der Channel wieder löschen.
  await openConversation(page, channel.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "3", SPREAD_TIMEOUT);
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-default").click();
  await expect(page.getByTestId("channel-setting-archived")).toBeEnabled();
  const undone = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await undone).postDataJSON()).toEqual({ default: false });
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-delete")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveCount(0);
});

test("ein neuer Haupt-Channel: Alle gehören ihm an, und niemand kann ihn verlassen", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `zentrale-${unique()}`);
  await openConversation(page, channel.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  await openChannelSettings(page);
  await page.getByTestId("channel-setting-main").click();
  // Der Haupt-Channel ist von selbst Standard-Channel.
  await expect(page.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("channel-setting-default")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-default-lock")).toHaveAttribute("data-lock", "main");
  await expect(page.getByTestId("channel-setting-archived")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();

  // Vor dem Schritt steht eine Rückfrage; wer ablehnt, hat nichts geändert.
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await cancelAlert(page);
  await expect(page.getByTestId("channel-settings-dialog")).toBeVisible();
  expect(saves).toBe(0);
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("channel-settings-save").click();
  await confirmAlert(page);
  expect((await sent).postDataJSON()).toEqual({ main: true });
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();
  expect((await mainChannel(page, space)).id).toBe(channel.id);

  // Ben ist ohne sein Zutun dabei und kann nicht hinaus: Das Menü sagt es, statt es anzubieten.
  await expect(conversationLink(bensPage, channel.name)).toBeVisible(SPREAD_TIMEOUT);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await openConversation(bensPage, channel.name);
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-leave-note")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("conversation-menu-content")).toHaveCount(0);

  // Auch die Ownerin nicht; herausnehmen und hinzufügen lässt sich im Haupt-Channel niemand.
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-leave-note")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveAttribute("data-reason", "main");
  await expect(page.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await page.getByTestId("conversation-menu-members").click();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(page.getByTestId("channel-member-remove")).toHaveCount(0);
  await expect(page.getByTestId("channel-members-add")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-members-dialog")).toBeHidden();
  // Den Rang gibt er nur an einen anderen Channel ab; solange bleibt er öffentlich und offen.
  await openChannelSettings(page);
  for (const key of ["main", "default", "private", "archived"]) {
    await expect(page.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(page.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "main");
  }
  await expect(page.getByTestId("channel-settings-name")).toBeEditable();
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();

  // Der bisherige Haupt-Channel ist ein Standard-Channel geblieben und lässt sich jetzt verlassen: Danach geht es in den neuen.
  await openConversation(bensPage, main.name);
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(main.name);
  await expectConversation(bensPage, channel.name);
  await expect(conversationLink(bensPage, main.name)).toHaveCount(0);
});

test("einen Channel verlassen; mit dem letzten Mitglied verschwindet ein privater", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await joinChannel(bensPage, space, open);
  await openConversation(page, open.name);
  await openConversation(bensPage, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Ben verlässt den öffentlichen Channel: Vorher wird er gefragt, danach steht er im Haupt-Channel.
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await cancelAlert(bensPage);
  await expectConversation(bensPage, open.name);
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(open.name);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
  // Anna sieht ohne Neuladen, dass er fehlt; für Ben steht der Channel wieder zum Beitreten bereit.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");
  await openView(bensPage, "channels");
  await expect(channelRow(bensPage, open.name)).toHaveAttribute("data-joined", "false");
  await expect(channelRow(bensPage, open.name).getByTestId("channel-join")).toBeVisible();

  // Anna ist das einzige Mitglied eines privaten Channels: Die Rückfrage sagt, dass er mit ihr verschwindet.
  const closed = await createChannel(page, space, `allein-${unique()}`, { private: true });
  await openConversation(page, closed.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-leave").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("letzte Mitglied");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-left")).toContainText(closed.name);
  await expectConversation(page, main.name);
  await expect(conversationLink(page, closed.name)).toHaveCount(0);
  await expect(page.getByTestId("toast-conversation-gone")).toHaveCount(0);
  expect(await conversationExists(page, closed)).toBe(false);
});

test("wer aus dem zuletzt geöffneten Channel genommen wird, während die Seite einen anderen Space zeigt, kommt beim Zurückwechseln im Haupt-Channel an", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  // Ben hat einen zweiten Space. Er öffnet im ersten den Channel und wechselt dann hinüber, ohne neu zu laden: Vom ersten kennt die Seite noch die Liste mit dem Channel.
  const elsewhere = await createSpace(bensPage);
  await expectInSpace(bensPage, elsewhere);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await openConversation(bensPage, closed.name);
  await railItem(bensPage, elsewhere.slug).click();
  await expectInSpace(bensPage, elsewhere);

  // Anna nimmt ihn heraus. Seine Seite hört davon und fragt als Erstes nach den Zählern; sonst gibt es dafür gerade keinen Anlass.
  const heard = bensPage.waitForRequest((request) => new URL(request.url()).pathname === UNREAD_PATH);
  await removeFromChannel(page, closed, bensId);
  await heard;

  // Zurück im Space wählt die Seite nicht aus der Liste von vorhin: Den Channel gibt es für ihn nicht mehr.
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
});

test("„Channels durchstöbern“ bietet auch das Verlassen an; solange ein Beitritt läuft, führt „Öffnen“ nirgends hin", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `raus-${unique()}`);
  await joinChannel(bensPage, space, open);
  await openConversation(page, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await openView(bensPage, "channels");
  const row = channelRow(bensPage, open.name);
  const mainRow = channelRow(bensPage, main.name);
  await expect(row).toHaveAttribute("data-joined", "true");
  // Den Haupt-Channel verlässt niemand.
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("href", /.+/);
  await expect(mainRow.getByTestId("channel-leave")).toHaveCount(0);

  // „Verlassen“ fragt vorher; wer abbricht, bleibt.
  await row.getByTestId("channel-leave").click();
  await expect(bensPage.getByTestId("alert-dialog")).toContainText(open.name);
  await cancelAlert(bensPage);
  await expect(row).toHaveAttribute("data-joined", "true");
  await row.getByTestId("channel-leave").click();
  // Die neue Übersicht hat der Server schon geliefert, die Seite hat sie noch nicht: Bis dahin bleibt die Zeile gesperrt, statt den Channel ein zweites Mal zum Verlassen anzubieten.
  const lists = await holdResponses(bensPage, CHANNEL_LIST_PATH);
  await confirmAlert(bensPage);
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  await expect(row.getByTestId("channel-leave")).toHaveAttribute("aria-busy", "true");
  await expect(row.getByTestId("channel-leave")).toBeDisabled();
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("aria-disabled", "true");
  await lists.release();
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(open.name);
  // Die Übersicht bleibt stehen und bietet den Channel wieder zum Beitreten an; bei Anna fehlt Ben ohne Neuladen.
  await expect(row).toHaveAttribute("data-joined", "false");
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "1");
  await expect(row.getByTestId("channel-join")).toBeVisible();
  await expect(row.getByTestId("channel-leave")).toHaveCount(0);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");

  // Der Beitritt hängt: Bis er durch ist, hat „Öffnen“ in den anderen Zeilen kein Ziel, weder für die Maus noch für die Tastatur.
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await bensPage.route(
    (url) => CHANNEL_MEMBER_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "PUT") {
        await held;
      }
      await route.fallback();
    },
  );
  await row.getByTestId("channel-join").click();
  await expect(row.getByTestId("channel-join")).toHaveAttribute("aria-busy", "true");
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("aria-disabled", "true");
  await expect(mainRow.getByTestId("channel-open")).not.toHaveAttribute("href");
  letThrough();
  await expectConversation(bensPage, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
});

test("wer aus einem Channel entfernt wird, verliert ihn sofort; die offene Ansicht führt zurück", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  await openConversation(page, closed.name);
  await openConversation(bensPage, closed.name);
  await sendMessage(bensPage, "Noch bin ich da");
  await expect(bodyAt(page, 1)).toHaveText("Noch bin ich da");

  // Ben kann niemanden herausnehmen; Anna als Ownerin schon, nach einer Rückfrage.
  await openChannelMembers(bensPage);
  await expect(bensPage.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(bensPage.getByTestId("channel-member-remove")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("channel-members-dialog")).toBeHidden();

  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-remove")).toHaveCount(1);
  await channelMemberRow(page, ben).getByTestId("channel-member-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(ben.name);
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-member-removed")).toContainText(ben.name);
  await expect(channelMemberRow(page, ben)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-members-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");

  // Den privaten Channel gibt es für Ben nicht mehr: Die Ansicht sagt es und führt in den Haupt-Channel.
  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveCount(0);

  // Aus einem öffentlichen entfernt, bleibt der Channel sichtbar: Ben steht vor dem Beitritt.
  const open = await createChannel(page, space, `offen-${unique()}`);
  await addToChannel(page, open, bensId);
  await openConversation(bensPage, open.name);
  await openConversation(page, open.name);
  await openChannelMembers(page);
  await channelMemberRow(page, ben).getByTestId("channel-member-remove").click();
  await confirmAlert(page);
  await expect(channelMemberRow(page, ben)).toHaveCount(0);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(open.name);
  await expect(bensPage.getByTestId("composer")).toHaveCount(0);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
});

test("eine Antwort von vorher bringt nicht zurück, was inzwischen ging, und meldet nicht als weg, was inzwischen kam", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const channel = await createChannel(page, space, `kurz-${unique()}`, { private: true });
  await addToChannel(page, channel, bensId);
  await expect(conversationLink(bensPage, channel.name)).toBeVisible();

  // Der Channel ändert sich; Bens Seite fragt nach ihm, und die Antwort bleibt unterwegs hängen.
  const details = await holdResponses(bensPage, CONVERSATION_PATH);
  await changeChannel(page, channel, { topic: "vorher" });
  await expect.poll(() => details.waiting()).toBeGreaterThan(0);
  // Inzwischen nimmt Anna ihn heraus: Für Ben gibt es den Channel nicht mehr.
  await removeFromChannel(page, channel, bensId);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);
  // Die Antwort von vorher nennt ihn noch Mitglied. Sie trägt den Channel nicht wieder ein.
  await details.release();
  await sendMessage(page, "Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("Marke");
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  // Umgekehrt: Bens Liste lädt gerade neu, als er selbst einen privaten Channel anlegt. Die Antwort von vorher kennt ihn nicht.
  const lists = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  const other = await createChannel(page, space, `dazu-${unique()}`, { private: true });
  await addToChannel(page, other, bensId);
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  const own = `eigener-${unique()}`;
  await createChannelInDialog(bensPage, own, { private: true });
  await lists.release();
  // Die neuere Liste steht da, und der eigene Channel ist nicht „weg“.
  await expect(conversationLink(bensPage, other.name)).toBeVisible();
  await expectConversation(bensPage, own);
  await expect(conversationLink(bensPage, own)).toHaveAttribute("aria-current", "page");
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
});

test("ein gelöschter Channel verschwindet bei allen sofort; die offene Ansicht führt zurück", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `weg-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(bensPage, "Gleich ist alles weg");
  await expect(bodyAt(page, 1)).toHaveText("Gleich ist alles weg");

  // Wer den Channel noch offen hat, fragt nach ihm und erfährt so, dass es ihn nicht mehr gibt. Eine Meldung des Lesestands, die kurz vor dem Löschen fällig wurde, kommt erst danach an und findet ihn ebenso nicht mehr.
  guard.allowStatus(404, CONVERSATION_PATH);
  guard.allowStatus(404, READ_STATE_PATH);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-delete").click();
  // Die Rückfrage nennt den Channel und sagt, dass es endgültig ist.
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await expect(page.getByTestId("alert-dialog")).toContainText("endgültig");
  await cancelAlert(page);
  await expectConversation(page, channel.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-deleted")).toContainText(channel.name);
  await expectConversation(page, main.name);
  await expect(conversationLink(page, channel.name)).toHaveCount(0);
  await expect(page.getByTestId("toast-conversation-gone")).toHaveCount(0);

  // Ben hatte ihn offen: Die Ansicht sagt, dass es ihn nicht mehr gibt, und führt in den Haupt-Channel.
  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(channelRow(bensPage, channel.name)).toHaveCount(0);
  expect(await conversationExists(page, channel)).toBe(false);
});

test("wird ein Channel privat, verlieren ihn alle, die ihm nicht angehören", async ({ page, newSession, guard }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `bald-privat-${unique()}`);
  await openConversation(page, channel.name);
  const path = new URL(page.url()).pathname;

  // Ben sieht den öffentlichen Channel, ohne ihm anzugehören; ein Menü hat er dort nicht.
  await bensPage.goto(path);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(channel.name);
  await expect(bensPage.getByTestId("conversation-menu")).toHaveCount(0);
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");

  // Wer ihn offen hat, fragt nach der Änderung nach ihm und erfährt so, dass es ihn für ihn nicht mehr gibt.
  guard.allowStatus(404, CONVERSATION_PATH);
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-private").click();
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(page, channel.name)).toHaveAttribute("data-kind", "private");

  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(channelRow(bensPage, channel.name)).toHaveCount(0);

  // Öffentlich wird ein privater Channel nie wieder: Der Schalter steht fest und sagt, warum.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-private")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "private");
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();

  // Eine Ownerin verwaltet auch einen Channel, dem sie nicht angehört. Privat macht ihn aber nur, wer ihm angehört: Sonst wäre er auch für sie weg, und einen Channel ohne Mitglieder sähe niemand mehr.
  await openConversation(bensPage, main.name);
  const bens = `bens-${unique()}`;
  await createChannelInDialog(bensPage, bens);
  await page.goto(new URL(bensPage.url()).pathname);
  await expect(page.getByTestId("join-channel")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-leave-note")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-delete")).toBeVisible();
  await page.getByTestId("conversation-menu-details").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-settings-name")).toBeEnabled();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "member");
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();

  // Nach dem Beitritt geht es, und der Channel bleibt für beide da.
  await page.getByTestId("join-channel-submit").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-private")).toBeEnabled();
  await page.getByTestId("channel-setting-private").click();
  await page.getByTestId("channel-settings-save").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-saved").last()).toBeVisible();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(bensPage.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(bensPage, bens)).toHaveAttribute("data-kind", "private");
});

test("eine Direktnachricht eröffnen: zu zweit und zu dritt, und wer sie wieder eröffnet, landet in derselben", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const dialog = page.getByTestId("new-direct-dialog");
  const directs = page.getByTestId("direct-list").getByTestId("conversation-link");

  // Zur Wahl stehen die anderen aktiven Mitglieder des Space; ohne Auswahl lässt sich nichts öffnen. Die Auswahl fragt den Server nach einer Seite aktiver Mitglieder, nie nach der ganzen Liste.
  const asked: URLSearchParams[] = [];
  const noteAsked = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && SPACE_MEMBERS_PATH.test(url.pathname)) {
      asked.push(url.searchParams);
    }
  };
  page.on("request", noteAsked);
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  page.off("request", noteAsked);
  expect(asked.length).toBeGreaterThan(0);
  for (const params of asked) {
    expect(params.get("status")).toBe("active");
    expect(params.get("cursor")).toBeNull();
  }
  await expect(page.getByTestId("member-option")).toHaveCount(2);
  await expect(memberOption(page, anna)).toHaveCount(0);
  await expect(page.getByTestId("new-direct-submit")).toBeDisabled();
  await page.getByTestId("member-search").fill(ben.name);
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await memberOption(page, ben).click();
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "1");
  await page.getByTestId("new-direct-submit").click();

  // Die Unterhaltung öffnet und heißt nach dem Gegenüber; ein Menü wie ein Channel hat sie nicht.
  await expectConversation(page, ben.name);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "dm");
  await expect(page.getByTestId("conversation-menu")).toHaveCount(0);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("aria-current", "page");
  const first = page.url();
  // Bei Ben steht sie ohne Neuladen unter Annas Namen.
  await expect(conversationLink(bensPage, anna.name)).toHaveAttribute("data-kind", "dm");
  await sendMessage(page, "Hallo Ben");
  await expect(conversationLink(bensPage, anna.name)).toHaveAttribute("data-unread", "1");

  // Wer dieselbe Person wieder wählt, landet in derselben Unterhaltung; eine zweite entsteht nicht.
  await openView(page, "members");
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await memberOption(page, ben).click();
  await page.getByTestId("new-direct-submit").click();
  await expectConversation(page, ben.name);
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(first);
  await expect(bodyAt(page, 1)).toHaveText("Hallo Ben");
  await expect(directs).toHaveCount(1);

  // Zu dritt ist es eine eigene Unterhaltung, die nach den beiden anderen heißt.
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await memberOption(page, ben).click();
  await memberOption(page, carla).click();
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "2");
  // Schließen mit einer Auswahl fragt nach.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await page.getByTestId("new-direct-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "group_dm");
  await expect(page.getByTestId("conversation-name")).toContainText(ben.name);
  await expect(page.getByTestId("conversation-name")).toContainText(carla.name);
  await expect(page.getByTestId("conversation-menu")).toHaveCount(0);
  expect(page.url()).not.toBe(first);
  await expect(directs).toHaveCount(2);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await sendMessage(page, "Hallo ihr beiden");

  // Bei beiden steht sie ohne Neuladen in der Seitenleiste, mit dem Ungelesenen.
  for (const view of [bensPage, carlasPage]) {
    const group = view.locator('[data-testid="conversation-link"][data-kind="group_dm"]');
    await expect(group).toHaveAttribute("data-unread", "1");
    await expect(group).toContainText(anna.name);
  }
  await carlasPage.locator('[data-testid="conversation-link"][data-kind="group_dm"]').click();
  await expect(carlasPage.getByTestId("conversation-header")).toHaveAttribute("data-kind", "group_dm");
  await expect(bodyAt(carlasPage, 1)).toHaveText("Hallo ihr beiden");
  await sendMessage(carlasPage, "Hallo zurück");
  await expect(bodyAt(page, 2)).toHaveText("Hallo zurück");
});

test("wer inzwischen nicht mehr aktiv ist, fällt aus der Auswahl; die anderen bleiben gewählt", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const carlasId = await ownMemberId(carlasPage, space);
  // Der Server lehnt ab, wen er nicht mehr als aktives Mitglied kennt: die Direktnachricht am Feld, das Hinzufügen mit not_found.
  guard.allowStatus(400, /^\/api\/v1\/spaces\/[^/]+\/direct-conversations$/);
  guard.allowStatus(404, CHANNEL_MEMBER_PATH);

  // Anna wählt Ben und Carla für eine Direktnachricht; bevor sie öffnet, deaktiviert jemand Carla.
  await page.getByTestId("new-direct").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await memberOption(page, carla).click();
  await memberOption(page, ben).click();
  await setMemberStatus(page, space, carlasId, "deactivated");
  await page.getByTestId("new-direct-submit").click();
  await expect(page.getByTestId("new-direct-error")).toBeVisible();
  await expect(memberOption(page, carla)).toHaveCount(0);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "1");
  await page.getByTestId("new-direct-submit").click();
  await expectConversation(page, ben.name);

  // Ebenso beim Hinzufügen zu einem Channel: Wen der Server nicht mehr kennt, der fällt heraus; wer übrig ist, kommt mit dem nächsten Versuch dazu.
  await setMemberStatus(page, space, carlasId, "active");
  const channel = await createChannel(page, space, `auswahl-${unique()}`, { private: true });
  await openConversation(page, channel.name);
  await openChannelMembers(page);
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await memberOption(page, carla).click();
  await memberOption(page, ben).click();
  await setMemberStatus(page, space, carlasId, "deactivated");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(memberOption(page, carla)).toHaveCount(0);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(channelMemberRow(page, carla)).toHaveCount(0);
});

test("die Auswahl zum Hinzufügen blättert mit denselben Filtern weiter und zeigt einen Fehler an Ort und Stelle", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const channel = await createChannel(page, space, `blaettern-${unique()}`, { private: true });
  await openConversation(page, channel.name);
  await openChannelMembers(page);

  // Der Server gibt die Auswahl in Seiten von 50; der Test lässt ihn in Seiten von 1 antworten und hält fest, wonach gefragt wurde.
  let failing = false;
  const asked: URLSearchParams[] = [];
  await page.route(
    (url) => SPACE_MEMBERS_PATH.test(url.pathname) && url.searchParams.has("outside"),
    async (route) => {
      const url = new URL(route.request().url());
      asked.push(new URLSearchParams(url.searchParams));
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      url.searchParams.set("limit", "1");
      await route.continue({ url: url.toString() });
    },
  );
  guard.allowStatus(500, SPACE_MEMBERS_PATH);

  await page.getByTestId("channel-members-add").click();
  const picker = page.getByTestId("member-picker");
  const options = page.getByTestId("member-option");
  await expect(picker).toHaveAttribute("data-settled", "true");
  await expect(options).toHaveCount(1);

  // Scheitert die nächste Seite, steht der Fehler unter der Liste, und die erste Seite bleibt.
  failing = true;
  await page.getByTestId("member-picker-more").click();
  const failure = picker.getByTestId("error-panel");
  await expect(failure).toHaveAttribute("data-code", "internal", { timeout: 20_000 });
  await expect(failure).toContainText("e2e-internal");
  await expect(options).toHaveCount(1);
  await expect(page.getByTestId("member-picker-more")).toHaveCount(0);
  failing = false;
  await failure.getByRole("button").click();
  await expect(options).toHaveCount(2);
  await expect(failure).toHaveCount(0);
  await expect(memberOption(page, ben)).toBeVisible();
  await expect(memberOption(page, carla)).toBeVisible();

  // Jede weitere Seite fragt mit dem Cursor der vorigen und denselben Filtern wie die erste.
  const later = asked.filter((params) => params.has("cursor"));
  expect(later.length).toBeGreaterThan(0);
  for (const params of later) {
    expect(params.get("outside")).toBe(channel.id);
    expect(params.get("status")).toBe("active");
    expect(params.get("query")).toBeNull();
  }
});

test("„Channels durchstöbern“ blättert, sagt, wenn nichts passt, und zeigt einen Fehler an Ort und Stelle", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const id = unique();
  // Die Namen beginnen so, dass sie nach dem Namen geordnet beieinanderstehen.
  const names = [`zz-${id}-a`, `zz-${id}-b`, `zz-${id}-c`];
  for (const name of names) {
    await createChannel(page, space, name, { description: `Beschreibung von ${name}` });
  }

  // Der Server blättert in Seiten von 50; der Test lässt ihn in Seiten von 2 antworten und zählt die Aufrufe.
  let failing = false;
  const asked: (string | null)[] = [];
  await page.route(
    (url) => CHANNEL_LIST_PATH.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url());
      asked.push(url.searchParams.get("query"));
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      url.searchParams.set("limit", "2");
      await route.continue({ url: url.toString() });
    },
  );

  await openView(page, "channels");
  await expect(page.getByTestId("channel-rows")).toHaveAttribute("data-complete", "false");
  await expect(page.getByTestId("channel-row")).toHaveCount(2);
  await page.getByTestId("channels-more").click();
  await expect(page.getByTestId("channel-row")).toHaveCount(4);
  await expect(page.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("channels-more")).toHaveCount(0);
  // Geordnet nach dem Namen; ohne Thema steht die Beschreibung in der Zeile.
  expect(await shownChannels(page)).toEqual([main.name, ...names].sort());
  await expect(channelRow(page, names[0] ?? "").getByTestId("channel-row-about")).toHaveText(
    `Beschreibung von ${names[0]}`,
  );

  // Die Suche fragt nicht bei jedem Tastendruck: Für das ganze Wort geht ein Aufruf hinaus.
  asked.length = 0;
  await page.getByTestId("channel-search").pressSequentially(`${id}-b`);
  await expectSearch(page, `${id}-b`);
  await expect(page.getByTestId("channel-row")).toHaveCount(1);
  await expect(channelRow(page, names[1] ?? "")).toBeVisible();
  expect(asked).toEqual([`${id}-b`]);

  // Passt nichts, sagt es die Liste mit dem Gesuchten.
  await page.getByTestId("channel-search").fill("gibt-es-nicht");
  await expectSearch(page, "gibt-es-nicht");
  await expect(page.getByTestId("channels-empty")).toContainText("gibt-es-nicht");
  await expect(page.getByTestId("channel-row")).toHaveCount(0);
  // Solange die nächste Suche aussteht, behauptet die Liste nicht, es gebe nichts: Noch weiß das niemand.
  const held = await holdResponses(page, CHANNEL_LIST_PATH);
  await page.getByTestId("channel-search").fill(`${id}-c`);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", `${id}-c`);
  await expect.poll(held.waiting).toBe(1);
  await expect(page.getByTestId("channels-pending")).toBeVisible();
  await expect(page.getByTestId("channels-empty")).toHaveCount(0);
  await held.release();
  await expectSearch(page, `${id}-c`);
  await expect(channelRow(page, names[2] ?? "")).toBeVisible();
  // Was länger ist als jeder Name, kann nicht passen: Danach fragt die Seite den Server gar nicht.
  asked.length = 0;
  const endless = "x".repeat(81);
  await page.getByTestId("channel-search").fill(endless);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", endless);
  await expect(page.getByTestId("channels-empty")).toBeVisible();
  expect(asked).toEqual([]);
  // Zurück bei der Liste ohne Suche stehen wieder alle Seiten, die schon geladen waren.
  await page.getByTestId("channel-search").fill("");
  await expectSearch(page, "");
  await expect(page.getByTestId("channel-row")).toHaveCount(4);

  // Scheitert das Laden, steht der Fehler dort, wo die Liste stünde, mit einem neuen Versuch.
  guard.allowStatus(500, CHANNEL_LIST_PATH);
  failing = true;
  await page.reload();
  await expect(page.getByTestId("channels").getByTestId("error-panel")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("channel-search")).toBeVisible();
  failing = false;
  await page.getByTestId("channels").getByTestId("error-panel").getByRole("button").click();
  await expect(page.getByTestId("channel-row")).toHaveCount(2);
});
