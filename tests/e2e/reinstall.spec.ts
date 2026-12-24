import { readFileSync, writeFileSync } from "node:fs";
import { createSpace, expectShell, signUp } from "./support/app.ts";
import { mainChannel, messageAt, openConversation, sendMessage } from "./support/chat.ts";
import { attach, card, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, type Person, signIn } from "./support/sign-in.ts";

// What an installation holds outlives its release (docs/specification.md 7.1). task test:install:reinstall runs the
// first test, uninstalls the chart, installs it again and runs the second one; the file NACHO_E2E_KEPT carries what the
// first wrote over to the second. Every other run has no such file and skips both.
const keptFile = process.env.NACHO_E2E_KEPT ?? "";
test.skip(keptFile === "", "only in the installation of task test:install:reinstall");

interface Kept {
  person: Person;
  path: string;
  message: string;
  file: { name: string; content: string };
}

test("an account, a message and a file from before the chart is uninstalled", { tag: "@before-uninstall" }, async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const channel = await mainChannel(page, space);
  await openConversation(page, channel.name);

  const message = "Das bleibt";
  const file = { name: "Bleibt.txt", content: "Auch nach helm uninstall\n" };
  await attach(page, [textFile(file.name, file.content)]);
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, message);
  await expect(card(sent, file.name)).toHaveAttribute("data-status", "released");

  const kept: Kept = { person, path: new URL(page.url()).pathname, message, file };
  writeFileSync(keptFile, JSON.stringify(kept));
});

test("after a new installation, the account signs in and finds both", { tag: "@after-reinstall" }, async ({
  page,
  guard,
}) => {
  const kept = JSON.parse(readFileSync(keptFile, "utf8")) as Kept;
  guard.allowSignedOut();
  await page.goto(kept.path);
  await signIn(page, kept.person);
  await expectShell(page, kept.person);
  await expect(page).toHaveURL(new RegExp(`${kept.path}$`));

  const message = messageAt(page, 1);
  await expect(message.getByTestId("message-body")).toHaveText(kept.message);
  const href = await card(message, kept.file.name).getByTestId("attachment-download").getAttribute("href");
  const download = await page.request.get(href ?? "");
  expect(download.ok()).toBe(true);
  expect(await download.text()).toBe(kept.file.content);
});
