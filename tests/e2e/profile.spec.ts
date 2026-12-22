import { countReads, createSpace, expectShell, memberRow, openProfile, openView, signUp } from "./support/app.ts";
import { messageAt, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { builtInSignIn, newPerson } from "./support/sign-in.ts";

test("the language in the profile switches the interface immediately", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);

  // Without a setting of its own, the browser's language applies (de-DE from playwright.config.ts).
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { level: 1, name: "Profil", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Profil · Nacho");

  await page.getByTestId("profile-locale").selectOption("en");
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1, name: "Profile", exact: true })).toBeVisible();
  // The window title follows the language too.
  await expect(page).toHaveTitle("Profile · Nacho");
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);

  // The setting belongs to the account, not to the browser.
  await page.reload();
  await expectShell(page, person);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  await expect(page.getByTestId("profile-locale")).toHaveValue("en");
  await expect(page).toHaveTitle("Profile · Nacho");
});

test("a new name in the profile applies in the person's Spaces", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  await openView(page, "members");
  await expect(memberRow(page, person)).toBeVisible();

  await openProfile(page);
  const renamed = { ...person, name: `${person.name} neu` };
  await page.getByTestId("profile-name").fill(renamed.name);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  await page.getByTestId("space-rail-item").click();
  await openView(page, "members");
  await expect(memberRow(page, renamed)).toBeVisible();
  await expect(page).toHaveTitle(`Mitglieder · ${space.name} · Nacho`);
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(renamed.name);
});

test("a new name in the profile changes a message that another person already has on screen", async ({
  page,
  newSession,
}) => {
  const { anna, bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Hallo Ben");
  const author = messageAt(bensPage, 1).getByTestId("message-author");
  await expect(author).toHaveText(anna.name);
  // Ben's page fetches only Anna again, neither the history nor the list of members.
  const lists = countReads(bensPage, /^\/api\/v1\/spaces\/[^/]+\/(members|conversations\/[^/]+\/messages)$/);

  await openProfile(page);
  const renamed = `${anna.name} neu`;
  await page.getByTestId("profile-name").fill(renamed);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  await expect(author).toHaveText(renamed);
  expect(lists()).toBe(0);
});

test("an empty name shows as an error at the field only after saving", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });

  await page.getByTestId("profile-name").fill("   ");
  // The input has arrived; as long as nobody saves, the field does not complain.
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();
  await expect(page.getByTestId("profile-name-error")).toHaveCount(0);

  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("profile-name-error")).toHaveAttribute("data-code", "required");
  expect(saves).toBe(0);

  // The old name is what is saved.
  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(person.name);
});

test("two tabs: the profile does not overwrite the change from the other tab", async ({ context, page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const secondTab = await context.newPage();
  await secondTab.goto("/account");
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(person.name);

  const renamed = `${person.name} aus Tab 1`;
  await page.getByTestId("profile-name").fill(renamed);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  // The second tab still knows the old version and changes the other field.
  guard.allowStatus(412, "/api/v1/account");
  await secondTab.getByTestId("profile-locale").selectOption("en");
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-profile-saved")).toHaveCount(0);
  // While the conflict is open, saving is not possible; one's own input is still there.
  await expect(secondTab.getByTestId("profile-save")).toBeDisabled();
  await expect(secondTab.getByTestId("profile-locale")).toHaveValue("en");
  await expect(secondTab.getByRole("document")).toHaveAttribute("lang", "de");

  // "Apply my changes" puts them on top of the newer version: the name from tab 1 stays.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("profile-locale")).toHaveValue("en");
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("toast-profile-saved")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(page.getByTestId("profile-locale")).toHaveValue("en");
});

test('two tabs: "Load the new version" discards the unsaved input in the profile', async ({ context, page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const secondTab = await context.newPage();
  await secondTab.goto("/account");
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(person.name);

  const renamed = `${person.name} aus Tab 1`;
  await page.getByTestId("profile-name").fill(renamed);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  guard.allowStatus(412, "/api/v1/account");
  await secondTab.getByTestId("profile-name").fill(`${person.name} aus Tab 2`);
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-discard").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("profile-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(renamed);
});

test("unsaved input in the profile: switching the page asks for confirmation", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  await openProfile(page);

  const draft = `${person.name} Entwurf`;
  await page.getByTestId("profile-name").fill(draft);
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();

  // "Cancel" stays on the page, and the input is still there.
  await page.getByTestId("space-rail-item").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(page.getByTestId("profile-name")).toHaveValue(draft);

  // Once confirmed, navigation continues; nothing was saved.
  await page.getByTestId("space-rail-item").click();
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await openView(page, "members");
  await expect(memberRow(page, person)).toBeVisible();
});

test("for address and password, the profile links to the Keycloak account pages", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.goto("/account");

  const link = page.getByTestId("account-console-link");
  if (builtInSignIn) {
    // Without Keycloak there are no such pages; the profile shows the address and no link.
    await expect(page.getByTestId("profile-email")).toHaveText(person.email);
    await expect(link).toHaveCount(0);
    return;
  }
  await expect(link).toHaveAttribute("href", /\/realms\/nacho\/account/);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
});
