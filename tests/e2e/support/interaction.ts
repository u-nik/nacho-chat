import { expect, type Locator, type Page } from "@playwright/test";
import { history } from "./chat.ts";

/** Die Spalte mit dem offenen Thread. */
export function thread(page: Page): Locator {
  return page.getByTestId("thread");
}

/**
 * Die Nachricht an diesem Platz des Verlaufs. Steht ein Thread offen, trägt dort auch eine Antwort diese Nummer:
 * Antworten zählen je Thread von vorn.
 */
export function inHistory(page: Page, seq: number): Locator {
  return history(page).locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** Die Antwort an diesem Platz des offenen Threads. */
export function replyAt(page: Page, seq: number): Locator {
  return thread(page).getByTestId("thread-replies").locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** Das Eingabefeld der Konversation, auch wenn daneben ein Thread mit seinem eigenen offen steht. */
export function mainInput(page: Page): Locator {
  return page.locator('[data-testid="composer"][data-thread="false"]').getByTestId("composer-input");
}

/** Das Eingabefeld des offenen Threads. */
export function threadInput(page: Page): Locator {
  return thread(page).getByTestId("composer-input");
}

/** Öffnet den Thread einer Nachricht des Verlaufs über die Schaltfläche an ihr. */
export async function openThread(page: Page, message: Locator): Promise<void> {
  const id = await message.getAttribute("data-message-id");
  await message.hover();
  await message.getByTestId("message-thread").click();
  await expect(thread(page)).toHaveAttribute("data-root-id", id ?? "");
  await expect(thread(page).getByTestId("thread-scroller")).toHaveAttribute("data-at-end", "true");
}

/**
 * Antwortet im offenen Thread und liefert die Antwort, sobald der Server sie bestätigt hat. Setzt voraus, dass der
 * Thread bis zum Ende geladen ist und gerade niemand sonst dort antwortet.
 */
export async function replyInThread(page: Page, text: string): Promise<Locator> {
  const before = Number(await thread(page).getByTestId("thread-scroller").getAttribute("data-last-seq"));
  await threadInput(page).fill(text);
  await threadInput(page).press("Enter");
  await expect(threadInput(page)).toHaveValue("");
  const reply = replyAt(page, before + 1);
  await expect(reply).toHaveAttribute("data-own", "true");
  await expect(thread(page).getByTestId("outgoing-message")).toHaveCount(0);
  return reply;
}

/** Sucht in der offenen Emoji-Auswahl und nimmt das Emoji aus den Treffern. */
export async function pickEmoji(page: Page, query: string, emoji: string): Promise<void> {
  const picker = page.getByTestId("emoji-picker");
  await picker.getByTestId("emoji-search").fill(query);
  await picker.locator(`[data-testid="emoji-option"][data-emoji="${emoji}"]`).click();
  await expect(picker).toBeHidden();
}

/** Reagiert auf eine Nachricht über die Emoji-Auswahl an ihr. */
export async function react(page: Page, message: Locator, query: string, emoji: string): Promise<void> {
  await message.hover();
  await message.getByTestId("message-react").click();
  await pickEmoji(page, query, emoji);
}

/** Die Reaction mit diesem Emoji unter einer Nachricht. */
export function reaction(message: Locator, emoji: string): Locator {
  return message.locator(`[data-testid="reaction"][data-emoji="${emoji}"]`);
}

/** Ein Eintrag der Auswahlliste über dem Eingabefeld, gefunden über das, wofür er steht (etwa `member:<ID>`). */
export function suggestion(page: Page, key: string): Locator {
  return page.locator(`[data-testid="suggestion"][data-key=${JSON.stringify(key)}]`);
}

/** Das Zeichen dafür, ob ein Mitglied gerade da ist, innerhalb eines Bereichs der Seite. */
export function presence(scope: Page | Locator, memberId: string): Locator {
  return scope.locator(`[data-testid="presence"][data-member-id="${memberId}"]`);
}

/** Ein Tastenkürzel im Dialog „Tastenkürzel“. */
export function shortcut(page: Page, id: string): Locator {
  return page.locator(`[data-testid="shortcut"][data-id=${JSON.stringify(id)}]`);
}

/** Ein Ziel im Schnellwechsler, gefunden über seine Art und den Namen, unter dem es dort steht. */
export function switcherItem(page: Page, kind: "conversation" | "channel" | "member" | "space", name: string): Locator {
  return page.locator(`[data-testid="switcher-item"][data-kind="${kind}"][data-name=${JSON.stringify(name)}]`);
}
