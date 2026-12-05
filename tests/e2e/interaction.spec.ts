import type { Locator, Page, Route } from "@playwright/test";
import {
  apiError,
  createSpace,
  expectInSpace,
  holdResponses,
  memberRow,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import {
  bodyAt,
  conversationLink,
  createChannel,
  expectConversation,
  history,
  joinChannel,
  mainChannel,
  messageAt,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  railUnread,
  removeFromChannel,
  sendMessage,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  inHistory,
  openThread,
  pickEmoji,
  presence,
  react,
  reaction,
  replyAt,
  replyInThread,
  shortcut,
  suggestion,
  switcherItem,
  thread,
} from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";
import { unique } from "./support/unique.ts";

// Der Aufruf, der einen Slash-Command ausführt.
const COMMAND_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/commands$/;
// Die Liste der Commands eines Space.
const COMMAND_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/commands$/;
// Die Mitglieder eines Space: ihre Liste und die Suche darin.
const MEMBERS_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;

/** Der Eintrag ist in der Auswahlliste gewählt, und das Eingabefeld nennt ihn Hilfstechnik als den aktiven. */
async function expectActiveSuggestion(input: Locator, entry: Locator): Promise<void> {
  await expect(entry).toHaveAttribute("aria-selected", "true");
  const id = await entry.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(input).toHaveAttribute("aria-activedescendant", id ?? "");
}

async function widthOf(locator: Locator): Promise<number> {
  return (await locator.boundingBox())?.width ?? 0;
}

/** Zieht einen Griff zwischen zwei Spalten mit der Maus um so viele Pixel nach rechts (negativ: nach links). */
async function drag(page: Page, handle: Locator, by: number): Promise<void> {
  const box = await handle.boundingBox();
  if (box === null) {
    throw new Error("der Griff ist nicht zu sehen");
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 8 });
  await page.mouse.up();
}

test("eine Reaction steht sofort bei beiden, lässt sich zurücknehmen und zeigt, wer reagiert hat", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  const annas = await sendMessage(page, "Wer ist dabei?");
  const bens = messageAt(bensPage, 1);
  await expect(bodyAt(bensPage, 1)).toHaveText("Wer ist dabei?");

  // Ben reagiert über die Auswahl an der Nachricht; gesucht wird in der Sprache der Oberfläche.
  await react(bensPage, bens, "rakete", "🚀");
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "1");
  await expect(reaction(bens, "🚀")).toHaveAttribute("aria-pressed", "true");
  // Die eigene trägt einen Haken: Die Farbe allein sagte es nicht.
  await expect(reaction(bens, "🚀").getByTestId("reaction-own")).toBeVisible();
  // Anna sieht sie ohne Neuladen und schließt sich mit einem Klick an.
  await expect(reaction(annas, "🚀")).toHaveAttribute("aria-pressed", "false");
  await expect(reaction(annas, "🚀").getByTestId("reaction-own")).toHaveCount(0);
  await reaction(annas, "🚀").click();
  await expect(reaction(annas, "🚀")).toHaveAttribute("data-count", "2");
  await expect(reaction(annas, "🚀")).toHaveAttribute("aria-pressed", "true");
  await expect(reaction(annas, "🚀").getByTestId("reaction-own")).toBeVisible();
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "2");

  // Neben den vorhandenen steht die Auswahl für ein weiteres Emoji.
  await annas.getByTestId("reaction-add").click();
  await pickEmoji(page, "daumen", "👍");
  await expect(reaction(bens, "👍")).toHaveAttribute("data-count", "1");
  await reaction(annas, "👍").click();
  await expect(reaction(bens, "👍")).toHaveCount(0);

  // Wer reagiert hat, steht im Dialog.
  await openMessageMenu(page, annas);
  await page.getByTestId("message-show-reactions").click();
  const dialog = page.getByTestId("reactions-dialog");
  await expect(dialog.getByTestId("reaction-members")).toHaveAttribute("data-complete", "true");
  await expect(dialog.locator('[data-testid="reaction-member"][data-emoji="🚀"]')).toHaveCount(2);
  await expect(dialog.locator(`[data-testid="reaction-member"][data-name=${JSON.stringify(ben.name)}]`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Ben nimmt seine zurück: Annas bleibt. Mit der letzten verschwindet die Zeile.
  await reaction(bens, "🚀").click();
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "1");
  await expect(reaction(bens, "🚀")).toHaveAttribute("aria-pressed", "false");
  await expect(reaction(annas, "🚀")).toHaveAttribute("data-count", "1");
  await reaction(annas, "🚀").click();
  await expect(annas.getByTestId("reactions")).toHaveCount(0);
  await expect(bens.getByTestId("reactions")).toHaveCount(0);
});

test("Antworten stehen im Thread, zählen bei denen, die ihm folgen, und fallen mit dem Lesen", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const rail = railItem(page, space.slug);
  await sendMessage(page, "Wann treffen wir uns?");
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");

  // Ben antwortet im Thread. Im Verlauf steht die Antwort nicht, nur ihre Zahl an der Ausgangsnachricht.
  await openThread(bensPage, messageAt(bensPage, 1));
  await expect(thread(bensPage).getByTestId("thread-replies-count")).toHaveAttribute("data-count", "0");
  await replyInThread(bensPage, "Um zehn");
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  await expect(history(bensPage).getByTestId("message")).toHaveCount(1);
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  // Wer geantwortet hat, steht an der Zusammenfassung, auch für die, die keine Kreise mit Initialen sehen.
  await expect(messageAt(page, 1).getByTestId("thread-participants")).toHaveAttribute("data-names", ben.name);

  // Anna schrieb die Ausgangsnachricht: Mit der ersten Antwort folgt sie dem Thread, und er zählt als ungelesen. Der Channel selbst zählt Antworten nicht.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await expect(page.getByTestId("threads-unread")).toHaveText("1");
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  // Die Space-Leiste zählt ihn mit: Sonst zeigte sie nichts an, obwohl im Space etwas wartet.
  await expect(rail).toHaveAttribute("data-threads", "1");
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(railUnread(rail)).toHaveText("1");

  // Die Ansicht „Threads“ führt ihn; von dort öffnet er sich neben seiner Konversation.
  await page.getByTestId("nav-threads").click();
  const link = page.getByTestId("thread-link");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("data-unread", "1");
  await link.click();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Um zehn");
  await expect(thread(page).getByTestId("thread-follow")).toHaveAttribute("data-following", "true");
  // Gelesen: Der Zähler fällt.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await expect(railUnread(rail)).toHaveCount(0);

  // Annas Antwort steht bei Ben sofort im offenen Thread.
  await replyInThread(page, "Passt");
  await expect(replyAt(bensPage, 2).getByTestId("message-body")).toHaveText("Passt");
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "2");

  // Der offene Thread steht in der Adresse und übersteht das Neuladen.
  await expect(page).toHaveURL(/[?&]thread=/);
  await page.reload();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("Passt");

  // Wer das Folgen abschaltet, bei dem zählt eine neue Antwort nicht mehr.
  await thread(page).getByTestId("thread-follow").click();
  await expect(thread(page).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]thread=/);
  await replyInThread(bensPage, "Bis dann");
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "3");
  // Frisch vom Server gefragt: Unter „Threads“ steht keiner mehr, und gezählt wird nichts.
  await page.reload();
  await expectConversation(page, main.name);
  await page.getByTestId("nav-threads").click();
  await expect(page.getByTestId("threads-empty")).toBeVisible();
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-threads", "0");
});

test("wer aus einem Channel genommen wird, bei dem zählt dessen Thread sofort nicht mehr", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const side = await createChannel(page, space, `runde-${unique()}`);
  await joinChannel(bensPage, space, side);
  const rail = railItem(bensPage, space.slug);

  // Ben fragt im Channel, Anna antwortet im Thread: Ben folgt ihm und hat dort Ungelesenes, während er woanders liest.
  await openConversation(bensPage, side.name);
  await sendMessage(bensPage, "Wer bringt Kuchen mit?");
  await openConversation(bensPage, main.name);
  await openConversation(page, side.name);
  await expect(bodyAt(page, 1)).toHaveText("Wer bringt Kuchen mit?");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Ich");
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-threads", "1");
  // Er sieht ihn in der Ansicht „Threads“ und liest woanders weiter: Die Liste ist geladen und bliebe so stehen, wenn nichts sie erneuerte.
  await bensPage.getByTestId("nav-threads").click();
  await expect(bensPage.getByTestId("thread-list").getByRole("listitem")).toHaveCount(1);
  await openConversation(bensPage, main.name);
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");

  // Anna nimmt ihn aus dem Channel. Ohne Neuladen zählt der Thread nicht mehr, und die Ansicht „Threads“ führt ihn nicht: Ein Thread zählt nur, solange man seiner Konversation angehört.
  await removeFromChannel(page, side, bensId);
  await expect(conversationLink(bensPage, side.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await bensPage.getByTestId("nav-threads").click();
  await expect(bensPage.getByTestId("threads-empty")).toBeVisible();
});

test("ein wieder geöffneter Thread zeigt den Trenner „Neu“ vor dem, was seit dem letzten Lesen dazukam", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Frage");
  await expect(bodyAt(bensPage, 1)).toHaveText("Frage");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "eins");
  const unreadRow = thread(page)
    .getByRole("listitem")
    .filter({ has: page.getByTestId("unread-divider") });

  // Anna liest die erste Antwort und schließt den Thread.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await messageAt(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("eins");
  await expect(unreadRow.getByTestId("message")).toHaveAttribute("data-seq", "1");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);

  // Ben antwortet weiter. Der Stand von eben gilt nicht mehr: Beim Öffnen steht der Trenner vor der neuen Antwort.
  await replyInThread(bensPage, "zwei");
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "2");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await messageAt(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("zwei");
  await expect(unreadRow.getByTestId("message")).toHaveAttribute("data-seq", "2");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
});

test("in einem schmalen Fenster steht der Thread statt der Konversation", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Antwort");
  await expect(page.getByTestId("conversation")).toBeVisible();
  await expect(page).toHaveTitle(`#${main.name} · ${space.name} · Nacho`);

  // Unter der Breite für Spalten bleibt nur der Thread; er nennt sich im Titel des Fensters.
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(thread(page).getByTestId("thread-context")).toHaveText(main.name);
  await expect(page.getByTestId("conversation")).toHaveCount(0);
  await expect(page).toHaveTitle(`Thread in ${main.name} · ${space.name} · Nacho`);

  // Schließen führt zur Konversation zurück, die Zusammenfassung wieder in den Thread.
  await thread(page).getByTestId("thread-close").click();
  await expectConversation(page, main.name);
  await expect(thread(page)).toHaveCount(0);
  await expect(page).toHaveTitle(`#${main.name} · ${space.name} · Nacho`);
  await messageAt(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(page.getByTestId("conversation")).toHaveCount(0);

  // Wird das Fenster wieder breit, stehen beide nebeneinander.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectConversation(page, main.name);
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
});

test("der Permalink einer Antwort öffnet ihren Thread und hebt sie hervor", async ({
  page,
  newSession,
  context,
  baseURL,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "erste Antwort");
  const reply = await replyInThread(page, "zweite Antwort");
  const rootId = await thread(page).getAttribute("data-root-id");
  const replyId = await reply.getAttribute("data-message-id");

  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openMessageMenu(page, reply);
  await page.getByTestId("message-copy-link").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  const permalink = await page.evaluate(() => navigator.clipboard.readText());
  expect(permalink).toContain(`/m/${replyId}`);

  // Ben folgt dem Link: Die Adresse nennt danach den Thread, und die Antwort ist hervorgehoben.
  await bensPage.goto(permalink);
  await expectConversation(bensPage, main.name);
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", rootId ?? "");
  await expect(replyAt(bensPage, 2)).toHaveAttribute("data-highlighted", "true");
  await expect(replyAt(bensPage, 2).getByTestId("message-body")).toHaveText("zweite Antwort");
  await expect(bensPage).toHaveURL(new RegExp(`[?&]thread=${rootId}`));

  // Der Thread geht zu und wieder auf, die verlinkte Nachricht bleibt in der Adresse: Der Verlauf öffnet nicht neu an anderer Stelle.
  await thread(bensPage).getByTestId("thread-close").click();
  await expect(thread(bensPage)).toHaveCount(0);
  await expect(bensPage).toHaveURL(new RegExp(`/m/${rootId}$`));
  await expect(inHistory(bensPage, 1)).toHaveAttribute("data-anchor", "true");
  await inHistory(bensPage, 1).getByTestId("thread-summary").click();
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", rootId ?? "");
  await expect(bensPage).toHaveURL(new RegExp(`/m/${rootId}\\?thread=${rootId}$`));
});

test("eine Erwähnung aus der Auswahlliste geht als Kennung hinaus, hebt hervor und zählt eigens", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Ben ist im Space, aber nicht in der Konversation.
  await openView(bensPage, "members");
  const link = conversationLink(bensPage, main.name);
  await expect(link).toHaveAttribute("data-mentions", "0");

  // Anna tippt den Namen an und nimmt ihn mit Enter aus der Liste: Enter sendet hier nicht.
  const input = page.getByTestId("composer-input");
  await input.pressSequentially(`@${ben.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expect(input).toHaveValue(`@${ben.name} `);
  await expect(page.getByTestId("message")).toHaveCount(0);
  await input.pressSequentially("schau mal");
  await input.press("Enter");

  // Im Feld stand der Name, gespeichert ist die Kennung; angezeigt wird wieder der Name.
  await expect(bodyAt(page, 1)).toHaveText(`@${ben.name} schau mal`);
  const annasMention = bodyAt(page, 1).getByTestId("mention");
  await expect(annasMention).toHaveAttribute("data-member-id", bensId);
  await expect(annasMention).toHaveAttribute("data-own", "false");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`<@${bensId}> schau mal`]);

  // Bei Ben zählt die Erwähnung eigens: am Channel und am Space.
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link.getByTestId("mention-count")).toHaveText("@1");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "1");

  // Er öffnet den Channel: Seine Erwähnung ist hervorgehoben, der Zähler fällt.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");
  await expect(link).toHaveAttribute("data-mentions", "0");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "0");

  // Beim Bearbeiten steht wieder der Name im Feld, und die Erwähnung bleibt eine.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expect(editor).toHaveValue(`@${ben.name} schau mal`);
  await editor.fill(`@${ben.name} schau mal bitte`);
  await page.getByTestId("message-editor-save").click();
  await expect(bodyAt(bensPage, 1)).toHaveText(`@${ben.name} schau mal bitte`);
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`<@${bensId}> schau mal bitte`]);

  // Die Auswahl bleibt gemerkt, solange das Feld nicht leer war: Wer den Namen löscht und von Hand wieder hinschreibt, erwähnt weiter. Die Liste, die sich dabei öffnet, schließt Escape; Enter sendet dann.
  await input.pressSequentially(`@${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue(`@${ben.name} `);
  await input.fill("Noch eine Frage an");
  await input.pressSequentially(` @${ben.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await input.press("Escape");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await input.press("Enter");
  await expect(bodyAt(page, 2).getByTestId("mention")).toHaveAttribute("data-member-id", bensId);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    `<@${bensId}> schau mal bitte`,
    `Noch eine Frage an <@${bensId}>`,
  ]);
});

test("ein Verweis auf einen Channel kommt aus der Auswahlliste, geht als Kennung hinaus und führt dorthin", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const target = await createChannel(page, space, `ziel-${unique()}`);
  const secret = await createChannel(page, space, `geheim-${unique()}`, { private: true });
  await expect(conversationLink(page, target.name)).toBeVisible();
  await expect(conversationLink(page, secret.name)).toBeVisible();
  const input = page.getByTestId("composer-input");

  // Ein `#` öffnet die Liste der Channels; Enter setzt den gewählten ein und sendet nicht.
  await input.pressSequentially(`Steht in #${target.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "channel");
  await expect(suggestion(page, `channel:${target.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expect(input).toHaveValue(`Steht in #${target.name} `);
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText(`Steht in #${target.name}`);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`Steht in <#${target.id}>`]);

  // Ben gehört dem Channel nicht an: Den Namen eines öffentlichen fragt sein Browser einzeln ab, und der Verweis führt hin.
  const reference = bodyAt(bensPage, 1).getByTestId("mention");
  await expect(reference).toHaveAttribute("data-mention", "conversation");
  await expect(reference).toHaveAttribute("data-known", "true");
  await expect(reference).toHaveText(`#${target.name}`);

  // Ein privater Channel bleibt dem, der ihm nicht angehört, unbekannt: Sein Name steht nicht da.
  guard.allowStatus(404, new RegExp(`/conversations/${secret.id}$`));
  await input.pressSequentially(`und in #${secret.name}`);
  await expect(suggestion(page, `channel:${secret.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await expect(input).toHaveValue(`und in #${secret.name} `);
  await input.press("Enter");
  await expect(bodyAt(page, 2).getByTestId("mention")).toHaveText(`#${secret.name}`);
  const hidden = bodyAt(bensPage, 2).getByTestId("mention");
  await expect(hidden).toHaveAttribute("data-known", "false");
  await expect(hidden).not.toContainText(secret.name);

  await reference.click();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(target.name);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
});

test("`@channel` erreicht alle, solange der Space es Mitgliedern erlaubt", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const composer = bensPage.getByTestId("composer");
  const input = bensPage.getByTestId("composer-input");
  await expect(composer).toHaveAttribute("data-broadcast", "true");

  // Ben darf: Die Auswahlliste bietet es an, und bei Anna ist es eine Erwähnung.
  await input.pressSequentially("@chan");
  await suggestion(bensPage, "broadcast:channel").click();
  await expect(input).toHaveValue("@channel ");
  await input.pressSequentially("Kuchen ist da");
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("@channel Kuchen ist da");
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-mention", "channel");
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");

  // Anna nimmt Mitgliedern das Recht; bei Ben gilt das ohne Neuladen.
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayMentionChannel").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(composer).toHaveAttribute("data-broadcast", "false");

  // Die Liste bietet es ihm nicht mehr an, und getippt bleibt es Text.
  await input.pressSequentially("@");
  await expect(bensPage.locator('[data-testid="suggestion"][data-kind="member"]').first()).toBeVisible();
  await expect(bensPage.locator('[data-testid="suggestion"][data-kind="broadcast"]')).toHaveCount(0);
  await input.pressSequentially("channel nochmal");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 2)).toHaveText("@channel nochmal");
  await expect(bodyAt(bensPage, 2).getByTestId("mention")).toHaveCount(0);
  expect((await storedMessages(bensPage, main)).map((message) => message.body)).toEqual([
    "<@channel> Kuchen ist da",
    "@channel nochmal",
  ]);
});

test("Slash-Commands: Die Liste setzt ein, der Server führt aus, und manche Antwort sieht nur, wer fragt", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const input = page.getByTestId("composer-input");

  // Ein `/` am Anfang öffnet die Liste der Commands. Das Feld nennt Hilfstechnik den Eintrag, der gerade gewählt ist, nicht den davor: nach dem Öffnen, nach einem Pfeil und wenn unter dem Getippten andere Einträge stehen.
  await input.pressSequentially("/");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "command");
  const entries = page.getByTestId("suggestion");
  await expectActiveSuggestion(input, entries.first());
  await input.press("ArrowDown");
  await expectActiveSuggestion(input, entries.nth(1));
  await input.pressSequentially("sh");
  await expectActiveSuggestion(input, suggestion(page, "command:shrug"));
  // Tab setzt den gewählten ein.
  await input.press("Tab");
  await expect(input).toHaveValue("/shrug ");
  await input.pressSequentially("passt schon");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 1)).toContainText("passt schon");
  await expect(bodyAt(bensPage, 1)).toContainText("ツ");
  await expect(input).toHaveValue("");

  // `/me` ist eine Nachricht eigener Art.
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-kind", "action");
  await expect(messageAt(bensPage, 2).getByTestId("message-action")).toContainText("winkt");

  // `/help` steht schon ganz da: Enter führt es aus, statt es noch einmal einzusetzen. Die Antwort sieht nur Anna.
  await input.pressSequentially("/help");
  await expect(suggestion(page, "command:help")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  const reply = page.getByTestId("command-reply");
  await expect(reply).toContainText("/shrug");
  await expect(input).toHaveValue("");
  // Eine lange Antwort rollt auch mit der Tastatur: Ihr Bereich nimmt den Fokus.
  await reply.getByTestId("command-reply-body").focus();
  await expect(reply.getByTestId("command-reply-body")).toBeFocused();
  await reply.getByTestId("command-reply-dismiss").click();
  await expect(reply).toHaveCount(0);
  // Groß geschrieben ist es derselbe Command: Auch er läuft mit einem Enter.
  await input.pressSequentially("/HELP");
  await expect(suggestion(page, "command:help")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(reply).toContainText("/shrug");
  await expect(input).toHaveValue("");
  await reply.getByTestId("command-reply-dismiss").click();
  await expect(reply).toHaveCount(0);

  // Einen Command, den es nicht gibt, lehnt der Server ab: Der Text bleibt im Feld, gesendet ist nichts.
  guard.allowStatus(400, COMMAND_PATH);
  await input.fill("/gibtsnicht jetzt");
  await input.press("Enter");
  await expect(page.getByTestId("composer-command-error")).toBeVisible();
  await expect(input).toHaveValue("/gibtsnicht jetzt");

  // `//` leitet einen Text ein, der mit `/` beginnt.
  await input.fill("//gibtsnicht ist kein Command");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 3)).toHaveText("/gibtsnicht ist kein Command");
  await expect(page.getByTestId("composer-command-error")).toHaveCount(0);
  // Was nur Anna sah, steht bei Ben nicht.
  await expect(bensPage.getByTestId("message")).toHaveCount(3);

  // Commands ändern, was sonst Menüs ändern: das Thema des Channels und den eigenen Status.
  await input.fill("/topic Kuchenplanung");
  await input.press("Enter");
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText("Kuchenplanung");
  await expect(input).toHaveValue("");
  // Das Thema kennt keine Mentions: Ein Name aus der Auswahlliste steht dort als Name, nicht als Kennung.
  await input.pressSequentially(`/topic Frag @${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue(`/topic Frag @${ben.name} `);
  await input.press("Enter");
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText(`Frag @${ben.name}`);
  await expect(input).toHaveValue("");
  await input.fill("/away");
  await input.press("Enter");
  await expect(page.getByTestId("own-status")).toHaveAttribute("data-away", "true");
  await input.fill("/active");
  await input.press("Enter");
  await expect(page.getByTestId("own-status")).toHaveAttribute("data-away", "false");

  // Auch hinter einer Leerzeile ist es ein Command: Der Server kürzt sie weg. Die Liste der Commands lädt dann ebenso, und der Name im Thema bleibt ein Name, statt als Kennung hinauszugehen.
  await page.reload();
  await expect(input).toBeEditable();
  const lists = await holdResponses(page, COMMAND_LIST_PATH);
  const send = page.getByTestId("composer-send");
  await input.press("Shift+Enter");
  await input.pressSequentially(`/topic Danke @${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue(`\n/topic Danke @${ben.name} `);
  // Abgeschickt, bevor die Liste da ist: Der Command wartet auf sie und gilt so lange als unterwegs. Wer schneller tippt, als sie lädt, setzte sonst ein Thema mit einer Kennung darin.
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  await expect(send).toBeEnabled();
  await input.press("Enter");
  await expect(send).toBeDisabled();
  await expect(input).toHaveAttribute("readonly", "");
  await expect(input).toHaveValue(`\n/topic Danke @${ben.name} `);
  await lists.release();
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText(`Danke @${ben.name}`);
  await expect(input).toHaveValue("");
  await expect(input).toBeEditable();
});

test("ein Command wartet auf die Liste der Commands, auch ohne Netz, aber nicht auf eine, die ausbleibt", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  // Der Abruf der Liste scheitert, aber erst nach dem Absenden: Bis dahin ist der Command vorgemerkt, mit dem ersten Fehlschlag geht er hinaus. Was seine Argumente bedeuten, entscheidet dann der Server.
  guard.allowStatus(500, COMMAND_LIST_PATH);
  let asked = 0;
  let fail = () => {};
  const failed = new Promise<void>((resolve) => {
    fail = resolve;
  });
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  // Nur der erste Abruf scheitert gleich; seine Wiederholungen bleiben unterwegs, bis der Command draußen ist.
  const failing = async (route: Route) => {
    asked += 1;
    await (asked === 1 ? failed : finished);
    await route.fulfill(apiError(500, "internal"));
  };
  const isList = (url: URL) => COMMAND_LIST_PATH.test(url.pathname);
  await page.route(isList, failing);
  await input.fill("/shrug egal");
  await input.press("Enter");
  await expect(input).toHaveAttribute("readonly", "");
  await expect.poll(() => asked).toBe(1);
  await expect(page.getByTestId("message")).toHaveCount(0);
  // Was vorgemerkt ist, ändert auch die Emoji-Auswahl nicht mehr.
  await expect(page.getByTestId("composer-emoji")).toBeDisabled();
  fail();
  await expect(bodyAt(page, 1)).toContainText("egal");
  await expect(bodyAt(page, 1)).toContainText("ツ");
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("composer-emoji")).toBeEnabled();
  finish();
  await page.unroute(isList, failing);

  // Meldet der Browser, dass das Netz fehlt, ruht der Abruf. Der Command wartet auch dann, statt mit einer Kennung im Thema hinauszugehen.
  await page.reload();
  await expect(input).toBeEditable();
  let listed = 0;
  page.on("request", (request) => {
    listed += isList(new URL(request.url())) ? 1 : 0;
  });
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await input.fill("/topic @here ist der Stand");
  await input.press("Enter");
  await expect(input).toHaveAttribute("readonly", "");
  await expect(page.getByTestId("composer-emoji")).toBeDisabled();
  expect(listed).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByTestId("conversation-topic")).toHaveText("@here ist der Stand");
  await expect(input).toHaveValue("");
});

test("ein Command, dessen Antwort verloren geht, legt beim zweiten Versuch keine zweite Nachricht an", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const error = page.getByTestId("composer-command-error");

  // Der Server führt aus, die Antwort erreicht die Seite nicht.
  guard.allowConsole(/net::ERR_FAILED/);
  const sent: string[] = [];
  let lose = 1;
  await page.route(
    (url) => COMMAND_PATH.test(url.pathname),
    async (route) => {
      const body: unknown = route.request().postDataJSON();
      sent.push(String((body as { clientId?: unknown }).clientId));
      if (lose === 0) {
        await route.fallback();
        return;
      }
      lose -= 1;
      await route.fetch();
      await route.abort("failed");
    },
  );
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(error).toBeVisible();
  await expect(input).toHaveValue("/me winkt");
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Derselbe Text noch einmal trägt dieselbe Kennung: Der Server antwortet mit der Nachricht, die er schon hat.
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(messageAt(page, 1)).toHaveAttribute("data-kind", "action");
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Wer das Feld nach einem Fehlschlag leert und denselben Text neu schreibt, meint einen neuen Command: Er geht unter einer neuen Kennung hinaus und wird nicht als der alte verschluckt.
  lose = 1;
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(error).toBeVisible();
  await expect(messageAt(page, 2)).toHaveAttribute("data-kind", "action");
  await input.fill("");
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(messageAt(page, 3)).toHaveAttribute("data-kind", "action");
  expect(sent).toHaveLength(4);
  expect(sent[2]).not.toBe(sent[0]);
  expect(sent[3]).not.toBe(sent[2]);
  expect(await storedMessages(page, main)).toHaveLength(3);
});

test("wer tippt, steht beim anderen unter dem Verlauf, bis er sendet oder das Feld leert", async ({
  page,
  newSession,
}) => {
  const { anna, bensPage } = await spaceWithTwo(page, newSession);
  const notice = bensPage.getByTestId("typing-notice");
  const input = page.getByTestId("composer-input");
  await expect(notice).toHaveAttribute("data-typing", "false");

  await input.pressSequentially("Ich schreibe");
  await expect(notice).toHaveAttribute("data-typing", "true");
  await expect(notice).toContainText(anna.name);
  // Wer selbst tippt, liest das nicht über sich.
  await expect(page.getByTestId("typing-notice")).toHaveAttribute("data-typing", "false");

  // Ein geleertes Feld nimmt die Anzeige zurück, ohne dass ihre Frist abläuft.
  await input.fill("");
  await expect(notice).toHaveAttribute("data-typing", "false");

  // Mit der Nachricht endet sie ebenfalls.
  await input.pressSequentially("Fertig");
  await expect(notice).toHaveAttribute("data-typing", "true");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 1)).toHaveText("Fertig");
  await expect(notice).toHaveAttribute("data-typing", "false");
});

test("ob jemand da ist, steht an Mitgliedern und Direktnachrichten und folgt dem, was die Person einstellt", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);

  // In der Mitgliederliste steht Ben als online.
  await openView(page, "members");
  const listed = presence(memberRow(page, ben), bensId);
  await expect(listed).toHaveAttribute("data-status", "online");

  // Ben stellt sich auf „abwesend“ und wieder zurück: Anna sieht beides ohne Neuladen.
  await bensPage.getByTestId("own-status").click();
  await bensPage.getByTestId("own-status-away").click();
  await expect(bensPage.getByTestId("own-status")).toHaveAttribute("data-away", "true");
  await expect(listed).toHaveAttribute("data-status", "away");
  await bensPage.getByTestId("own-status").click();
  await bensPage.getByTestId("own-status-active").click();
  await expect(bensPage.getByTestId("own-status")).toHaveAttribute("data-away", "false");
  await expect(listed).toHaveAttribute("data-status", "online");

  // Die Direktnachricht mit ihm zeigt es in der Seitenleiste und im Kopf.
  await openDirect(page, space, [bensId]);
  const link = conversationLink(page, ben.name);
  await expect(presence(link, bensId)).toHaveAttribute("data-status", "online");
  await openConversation(page, ben.name);
  const header = page.getByTestId("conversation-header");
  await expect(presence(header, bensId)).toHaveAttribute("data-status", "online");

  // Schließt Ben sein Fenster, gilt er nach einer kurzen Frist als offline.
  await bensPage.close();
  await expect(presence(link, bensId)).toHaveAttribute("data-status", "offline", { timeout: 20_000 });
  await expect(presence(header, bensId)).toHaveAttribute("data-status", "offline");
});

test("die Breiten der Spalten lassen sich ziehen und bleiben am Gerät gemerkt", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const sidebar = page.getByTestId("space-sidebar");
  const sidebarBefore = await widthOf(sidebar);

  await drag(page, page.getByTestId("sidebar-resize"), 80);
  await expect.poll(() => widthOf(sidebar)).toBeGreaterThan(sidebarBefore + 60);
  const sidebarAfter = await widthOf(sidebar);

  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  const threadBefore = await widthOf(thread(page));
  await drag(page, page.getByTestId("thread-resize"), -100);
  await expect.poll(() => widthOf(thread(page))).toBeGreaterThan(threadBefore + 80);
  const threadAfter = await widthOf(thread(page));

  // Nach dem Neuladen stehen beide Spalten, wie sie gezogen wurden.
  await page.reload();
  await expectConversation(page, main.name);
  await expect(thread(page).getByTestId("thread-scroller")).toBeVisible();
  await expect.poll(async () => Math.abs((await widthOf(sidebar)) - sidebarAfter)).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await widthOf(thread(page))) - threadAfter)).toBeLessThan(2);
});

test("der Schnellwechsler führt zu Konversationen, Personen, Channels und Spaces", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const own = await createChannel(page, space, `eigener-${unique()}`);
  const foreign = await createChannel(bensPage, space, `fremder-${unique()}`);
  await expect(conversationLink(page, own.name)).toBeVisible();
  const dialog = page.getByTestId("quick-switcher");
  const search = page.getByTestId("switcher-input");

  // Mit dem Kürzel öffnen, tippen, Enter: Die Konversation steht da, und das Eingabefeld hat den Fokus.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(search).toBeFocused();
  await search.fill(own.name);
  await expect(switcherItem(page, "conversation", own.name)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expectConversation(page, own.name);
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // Eine Person: Die Direktnachricht mit ihr entsteht und öffnet sich.
  await page.getByTestId("switcher-open").click();
  await search.fill(ben.name);
  await switcherItem(page, "member", ben.name).click();
  await expect(dialog).toBeHidden();
  await expectConversation(page, ben.name);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // Strg+N gehört dem Browser und dem Schreiben, nicht der Liste: Die Auswahl bewegen nur die Pfeile.
  await page.keyboard.press("ControlOrMeta+k");
  const items = page.getByTestId("switcher-item");
  await expect(items.nth(2)).toBeVisible();
  await expect(items.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+n");
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(items.nth(2)).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Ein öffentlicher Channel, dem Anna nicht angehört.
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(foreign.name);
  await switcherItem(page, "channel", foreign.name).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-name")).toHaveText(foreign.name);

  // Ein anderer Space.
  await createSpace(page);
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(space.name);
  await switcherItem(page, "space", space.name).click();
  await expect(dialog).toBeHidden();
  await expectInSpace(page, space);

  // Wozu es nichts gibt, das sagt die Liste erst, wenn die Suche beim Server fertig ist.
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(`nichts-${unique()}`);
  await expect(page.getByTestId("switcher-list")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("switcher-empty")).toHaveAttribute("data-searching", "false");
  await expect(page.getByTestId("switcher-item")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Scheitert die Suche beim Server, steht das da: Was aus dem Cache zu sehen ist, ist dann nicht alles.
  guard.allowStatus(403, MEMBERS_PATH);
  const failing = (url: URL) => MEMBERS_PATH.test(url.pathname) && url.searchParams.has("query");
  await page.route(failing, (route) => route.fulfill(apiError(403, "forbidden")));
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(`gesucht-${unique()}`);
  await expect(page.getByTestId("switcher-search-error")).toBeVisible();
  await expect(page.getByTestId("switcher-empty")).toHaveCount(0);
  await page.unroute(failing);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Über einem offenen Menü gilt das Kürzel nicht: Der Schnellwechsler legte sich sonst darüber, und Escape schlösse das falsche. Die Tastatur bleibt beim Menü.
  await page.getByTestId("account-menu").click();
  const menu = page.getByTestId("account-menu-content");
  await expect(menu).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Dasselbe Kürzel schließt ihn wieder, Escape ebenso.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Tastenkürzel lassen sich neu belegen: Die Belegung gilt sofort, bleibt am Gerät und lässt sich zurücksetzen", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const dialog = page.getByTestId("shortcuts-dialog");
  const switcher = page.getByTestId("quick-switcher");
  const row = shortcut(page, "switcher.open");

  await page.keyboard.press("ControlOrMeta+/");
  await expect(dialog).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "false");
  const preset = await row.getByTestId("shortcut-keys").textContent();

  // Eine Kombination, die schon vergeben ist, nimmt die Aufnahme nicht an und sagt, wem sie gehört.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  // Escape bricht nur die Aufnahme ab; der Dialog bleibt offen.
  await page.keyboard.press("Escape");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(dialog).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);

  // Alt mit einem Buchstaben schreibt auf manchen Tastaturen ein Zeichen: Die Aufnahme nimmt es nicht an.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("Alt+l");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  await page.keyboard.press("Escape");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row).toHaveAttribute("data-custom", "false");

  // Eine Taste ohne Strg oder Befehlstaste löste beim Schreiben aus: Die Aufnahme nimmt sie nicht an.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("j");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  // „Abbrechen“ gehorcht auch der Tastatur, obwohl die Aufnahme jede Taste abfängt: mit Enter und mit der Leertaste.
  await row.getByTestId("shortcut-cancel").focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await row.getByTestId("shortcut-cancel").focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(dialog).toBeVisible();

  // Eine freie Kombination gilt sofort.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(row).toHaveAttribute("data-custom", "true");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row.getByTestId("shortcut-keys")).not.toHaveText(preset ?? "");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(switcher).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeHidden();

  // Sie bleibt nach dem Neuladen, und die Schaltfläche in der Seitenleiste nennt sie.
  await page.reload();
  await expectConversation(page, main.name);
  await expect(page.getByTestId("switcher-keys")).not.toHaveText(preset ?? "");
  await page.keyboard.press("ControlOrMeta+j");
  await expect(switcher).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeHidden();

  // Zurücksetzen stellt die Vorgabe wieder her; der Dialog steht auch im Menü des Kontos.
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-shortcuts").click();
  await expect(dialog).toBeVisible();
  // Die Vorgabe gehört inzwischen einem anderen Kürzel: Zurücksetzen lehnt ab und sagt, wem. Zwei mit derselben Belegung lösten sonst beide aus.
  const other = shortcut(page, "threads.open");
  await other.getByTestId("shortcut-change").click();
  await expect(other.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(other).toHaveAttribute("data-custom", "true");
  await expect(other).toHaveAttribute("data-recording", "false");
  await row.getByTestId("shortcut-reset").click();
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "true");
  // Die Rücktaste nimmt einem Kürzel die Belegung; danach ist die Vorgabe des ersten wieder frei.
  await other.getByTestId("shortcut-change").click();
  await expect(other.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(other).toHaveAttribute("data-bound", "false");
  await expect(other).toHaveAttribute("data-recording", "false");
  await row.getByTestId("shortcut-reset").click();
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(row.getByTestId("shortcut-keys")).toHaveText(preset ?? "");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);
  await other.getByTestId("shortcut-reset").click();
  await expect(other).toHaveAttribute("data-bound", "true");
  await expect(other).toHaveAttribute("data-custom", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(switcher).toBeVisible();
});

test("Alt mit den Pfeiltasten geht durch die Konversationen der Seitenleiste, mit Umschalt nur zu Ungelesenem", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const second = await createChannel(page, space, `zwei-${unique()}`);
  const third = await createChannel(page, space, `drei-${unique()}`);
  await joinChannel(bensPage, space, third);
  await expect(conversationLink(page, second.name)).toBeVisible();
  await expect(conversationLink(page, third.name)).toBeVisible();
  const order = await page
    .getByTestId("conversation-link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("data-name") ?? ""));
  expect(order).toHaveLength(3);
  const start = order.indexOf(main.name);
  const next = order[(start + 1) % 3] ?? "";
  const previous = order[(start + 2) % 3] ?? "";

  // Nach unten zur nächsten; das Eingabefeld dort hat den Fokus, und von dort geht es weiter.
  await page.keyboard.press("Alt+ArrowDown");
  await expectConversation(page, next);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expectConversation(page, main.name);
  // Über den Rand hinaus beginnt die Liste am anderen Ende.
  await page.keyboard.press("Alt+ArrowUp");
  await expectConversation(page, previous);

  // Mit Umschalt nur dorthin, wo Ungelesenes steht.
  await openConversation(page, main.name);
  await postMessages(bensPage, third, ["Neu hier"]);
  await expect(conversationLink(page, third.name)).toHaveAttribute("data-unread", "1");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expectConversation(page, third.name);
  await expect(bodyAt(page, 1)).toHaveText("Neu hier");

  // Ein eigenes Kürzel führt zu den Threads, auch aus dem Eingabefeld heraus.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+y");
  await expect(page.getByTestId("threads")).toBeVisible();
  await expect(page.getByTestId("threads-empty")).toBeVisible();
});

test("ein Codeblock mit Sprache wird hervorgehoben, einer ohne bleibt schlicht", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  // Die Farben setzt der Client am Element: Der Wächter des Tests ließe eine Verletzung der CSP nicht durch.
  await input.fill("```ts\nconst answer: number = 42;\n```");
  await input.press("Enter");
  const block = messageAt(page, 1).getByTestId("code-block");
  await expect(block).toHaveAttribute("data-language", "typescript");
  await expect(block).toHaveAttribute("data-highlighted", "true");
  await expect(block).toContainText("const answer: number = 42;");
  const colors = await block
    .getByTestId("code-token")
    .evaluateAll((tokens) => [...new Set(tokens.map((token) => getComputedStyle(token).color))]);
  expect(colors.length).toBeGreaterThan(1);

  await input.fill("```\nnur Text\n```");
  await input.press("Enter");
  const plain = messageAt(page, 2).getByTestId("code-block");
  await expect(plain).toContainText("nur Text");
  await expect(plain).toHaveAttribute("data-language", "");
  await expect(plain).toHaveAttribute("data-highlighted", "false");
});

test("Emoji kommen über das Stichwort hinter einem Doppelpunkt und über die Auswahl ins Eingabefeld", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  await input.pressSequentially("Start :rak");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "emoji");
  await expect(suggestion(page, "emoji:🚀")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue("Start 🚀 ");

  // Die Auswahl setzt an der Schreibmarke ein und gibt den Fokus ans Feld zurück.
  await page.getByTestId("composer-emoji").click();
  await pickEmoji(page, "daumen", "👍");
  await expect(input).toHaveValue("Start 🚀 👍 ");
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Start 🚀 👍");
});

test("während einer Komposition (IME) wählt Enter kein Emoji, und Escape verwirft keine Bearbeitung", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  // So meldet der Browser die Taste, mit der eine Eingabemethode ihre Auswahl bestätigt oder verwirft.
  const composing = { isComposing: true };

  // In der Suche der Emoji-Auswahl bestätigt Enter die Komposition und wählt nichts.
  await page.getByTestId("composer-emoji").click();
  const picker = page.getByTestId("emoji-picker");
  const search = picker.getByTestId("emoji-search");
  await search.fill("daumen");
  await expect(picker.locator('[data-testid="emoji-option"][data-emoji="👍"]')).toBeVisible();
  await search.dispatchEvent("keydown", { key: "Enter", ...composing });
  await expect(picker).toBeVisible();
  await expect(input).toHaveValue("");
  // Ohne Komposition nimmt Enter den ersten Treffer.
  await search.press("Enter");
  await expect(picker).toBeHidden();
  await expect(input).not.toHaveValue("");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");

  // Beim Bearbeiten verwirft Escape nur die Auswahl der Eingabemethode, und Enter speichert nicht.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await editor.fill("Neue Fassung");
  await editor.dispatchEvent("keydown", { key: "Escape", ...composing });
  await editor.dispatchEvent("keydown", { key: "Enter", ...composing });
  await expect(editor).toHaveValue("Neue Fassung");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");
  await editor.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");
  expect((await storedMessages(page, main)).map((message) => message.body)).not.toContain("Neue Fassung");
});
