import { expect, type Locator, type Page } from "@playwright/test";
import { type Person, register } from "./keycloak.ts";
import { linkIn, mailWithLinkTo } from "./mailbox.ts";
import { unique } from "./unique.ts";

const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// So beginnt der Link in der E-Mail zu einer Einladung und der, den „Link erzeugen“ anzeigt.
const INVITATION_PREFIX = `${APP_ORIGIN}/invitations/`;

export interface SpaceSeed {
  name: string;
  slug: string;
}

export type SpaceView = "members" | "invitations" | "settings";

/** Ein Space, den es noch nicht gibt. */
export function newSpace(): SpaceSeed {
  const id = unique();
  return { name: `Space ${id}`, slug: `e2e-${id}` };
}

/** Das Grundgerüst der angemeldeten Person, mit stehender Echtzeit-Verbindung. */
export async function expectShell(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("account-menu")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}

/** Beantwortet die Frage nach dem Namen, die vor dem ersten Schritt in der Anwendung steht. */
export async function answerName(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("name-gate")).toBeVisible();
  await page.getByTestId("name-input").fill(person.name);
  await page.getByTestId("name-submit").click();
  await expect(page.getByTestId("name-gate")).toBeHidden();
}

/** Registriert die Person und gibt ihren Namen an. Danach steht sie auf der Startseite, noch ohne Space. */
export async function signUp(page: Page, person: Person): Promise<void> {
  await register(page, person);
  await answerName(page, person);
  await expectShell(page, person);
  await expect(page.getByTestId("start")).toBeVisible();
}

/** Meldet über das Konto-Menü ab. */
export async function signOut(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("signed-out")).toBeVisible();
}

/** Der Eintrag eines Space in der Space-Leiste. */
export function railItem(page: Page, slug: string): Locator {
  return page.locator(`[data-testid="space-rail-item"][data-slug="${slug}"]`);
}

/** Wartet, bis die Ansicht des Space steht: Er ist in der Leiste markiert, seine Seitenleiste trägt seinen Namen. */
export async function expectInSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await expect(railItem(page, space.slug)).toHaveAttribute("aria-current", "page");
}

/** Füllt den Dialog „Space anlegen“ aus, der schon offen ist, und schickt ihn ab. */
export async function submitSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.getByTestId("space-name-input").fill(space.name);
  await page.getByTestId("space-slug-input").fill(space.slug);
  await page.getByTestId("create-space-submit").click();
}

/** Legt über die Space-Leiste einen Space an; danach steht die Seite in ihm. */
export async function createSpace(page: Page, space: SpaceSeed = newSpace()): Promise<SpaceSeed> {
  await page.getByTestId("create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  return space;
}

/** Die Adresse einer Ansicht eines Space; die einzige Stelle der Tests, die sie zusammensetzt. */
export function spacePath(slug: string, view: SpaceView = "members"): string {
  return `/s/${slug}/${view}`;
}

/** Wechselt über die Seitenleiste des Space in eine seiner Ansichten. */
export async function openView(page: Page, view: SpaceView): Promise<void> {
  await page.getByTestId(`nav-${view}`).click();
  await expect(page.getByTestId(view)).toBeVisible();
}

/** Die Zeile einer Person in der Mitgliederliste, gefunden über ihren eindeutigen Namen. */
export function memberRow(page: Page, person: Person): Locator {
  return page
    .getByTestId("member-row")
    .filter({ has: page.getByTestId("member-name").getByText(person.name, { exact: true }) });
}

/** Die eigene Zeile in der Mitgliederliste. */
export function ownMemberRow(page: Page): Locator {
  return page.locator('[data-testid="member-row"][data-self="true"]');
}

/** Die Zeile einer offenen Einladung per E-Mail in der Liste des Space. */
export function invitationRow(page: Page, email: string): Locator {
  return page.locator(`[data-testid="invitation-row"][data-email="${email}"]`);
}

/** Lädt in der Ansicht „Einladungen“ eine Adresse ein und liefert den Link aus der E-Mail. */
export async function inviteByEmail(page: Page, email: string): Promise<string> {
  await page.getByTestId("invite-email").fill(email);
  await page.getByTestId("invite-email-submit").click();
  await expect(invitationRow(page, email)).toBeVisible();
  return linkIn(await mailWithLinkTo(email, INVITATION_PREFIX), INVITATION_PREFIX);
}

/** Erzeugt in der Ansicht „Einladungen“ einen Einladungslink und liefert ihn, wie die Seite ihn einmal anzeigt. */
export async function createInvitationLink(page: Page): Promise<string> {
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("created-link")).toBeVisible();
  const link = await page.getByTestId("created-link-url").inputValue();
  expect(link.startsWith(INVITATION_PREFIX)).toBe(true);
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  return link;
}

/** Öffnet einen Einladungslink als angemeldete Person und tritt bei. */
export async function acceptInvitation(page: Page, link: string, space: SpaceSeed): Promise<void> {
  await page.goto(link);
  await expect(page.getByTestId("invitation")).toBeVisible();
  await page.getByTestId("invitation-accept").click();
  await expectInSpace(page, space);
}

/** Holt die zweite Person über einen Einladungslink in den Space, in dessen Ansicht die erste gerade steht. */
export async function addMember(owner: Page, member: Page, space: SpaceSeed): Promise<void> {
  await openView(owner, "invitations");
  const link = await createInvitationLink(owner);
  await acceptInvitation(member, link, space);
}

/** Bestätigt die Rückfrage, die gerade offen ist. */
export async function confirmAlert(page: Page): Promise<void> {
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
}
