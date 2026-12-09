import { readFile } from "node:fs/promises";
import type { Download, Page } from "@playwright/test";
import { apiError, createSpace, deleteSpace, openProfile, openView, signUp } from "./support/app.ts";
import { mainChannel, openConversation, sendMessage } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

interface ExportedMessage {
  body: string;
}

interface AccountExport {
  format: string;
  account: { email: string; name: string };
  spaces: { slug: string; messages: ExportedMessage[] }[];
}

interface SpaceExport {
  format: string;
  space: { slug: string; deletedAt: string | null };
  members: { email: string | null }[];
  messages: ExportedMessage[];
  auditEvents: { action: string }[];
}

const ACCOUNT_EXPORT_PATH = /^\/api\/v1\/account\/export$/;

/** Clicks the button, waits for the download and returns the name and content of the saved file. */
async function downloadFrom<T>(page: Page, testId: string): Promise<{ name: string; content: T }> {
  const started = page.waitForEvent("download");
  await page.getByTestId(testId).click();
  const download: Download = await started;
  const path = await download.path();
  return { name: download.suggestedFilename(), content: JSON.parse(await readFile(path, "utf8")) as T };
}

test("the data export of one's own account comes as a file with profile and written messages", { tag: "@stores" }, async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await sendMessage(page, "Für die Akten");

  await openProfile(page);
  await expect(page.getByTestId("account-export")).toBeVisible();
  const { name, content } = await downloadFrom<AccountExport>(page, "account-export-button");

  expect(name).toMatch(/^nacho-account-\d{4}-\d{2}-\d{2}\.json$/);
  expect(content.format).toBe("nacho.account-export");
  expect(content.account.email).toBe(person.email);
  expect(content.account.name).toBe(person.name);
  expect(content.spaces.map((own) => own.slug)).toEqual([space.slug]);
  expect(content.spaces[0]?.messages.map((message) => message.body)).toEqual(["Für die Akten"]);
  await expect(page.getByTestId("account-export-button")).toBeEnabled();
  await expect(page.getByTestId("account-export-button-error")).toHaveCount(0);
});

test("an Owner exports their Space, even after deleting it", { tag: "@stores" }, async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await sendMessage(page, "Protokoll der Sitzung");

  await openView(page, "settings");
  const { name, content } = await downloadFrom<SpaceExport>(page, "space-export-button");
  expect(name).toMatch(new RegExp(`^nacho-${space.slug}-\\d{4}-\\d{2}-\\d{2}\\.json$`));
  expect(content.format).toBe("nacho.space-export");
  expect(content.space.slug).toBe(space.slug);
  expect(content.members.map((member) => member.email)).toEqual([person.email]);
  expect(content.messages.map((message) => message.body)).toEqual(["Protokoll der Sitzung"]);
  expect(content.auditEvents.map((event) => event.action)).toContain("space.exported");

  // Until it is removed for good, a deleted Space can still be taken along.
  await deleteSpace(page, space);
  const deleted = await downloadFrom<SpaceExport>(page, "deleted-space-export");
  expect(deleted.content.space.deletedAt).not.toBeNull();
  expect(deleted.content.messages.map((message) => message.body)).toEqual(["Protokoll der Sitzung"]);
});

test("if the server rate-limits exports, the button says the next one works only in a few minutes", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openProfile(page);
  // The server answers as if five exports had already run in the last few minutes.
  guard.allowStatus(429, ACCOUNT_EXPORT_PATH);
  let limited = true;
  await page.route(
    (url) => ACCOUNT_EXPORT_PATH.test(url.pathname),
    async (route) => {
      if (limited) {
        await route.fulfill(apiError(429, "rate_limited"));
        return;
      }
      await route.fallback();
    },
  );

  await page.getByTestId("account-export-button").click();
  const alert = page.getByTestId("account-export-button-error");
  await expect(alert).toHaveAttribute("data-code", "rate_limited");
  await expect(alert).toContainText("ein paar Minuten");

  // Later the export goes through, and the notice disappears.
  limited = false;
  const { content } = await downloadFrom<AccountExport>(page, "account-export-button");
  expect(content.format).toBe("nacho.account-export");
  await expect(alert).toHaveCount(0);
});
