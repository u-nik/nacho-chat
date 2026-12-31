import type { Page } from "@playwright/test";
import {
  addMember,
  cancelAlert,
  chooseView,
  confirmAlert,
  conversationUrl,
  createSpace,
  memberRow,
  openView,
  railItem,
  roleOption,
  type SpaceSeed,
  signUp,
  spacePath,
} from "./support/app.ts";
import {
  bodyAt,
  type Conversation,
  call,
  conversationLink,
  joinChannel,
  mainChannel,
  messageAt,
  openConversation,
  railUnread,
  readState,
  searchBodies,
  spaceWithTwo,
  untilFound,
} from "./support/chat.ts";
import { textFile, type Upload } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { mailWithLinkTo } from "./support/mailbox.ts";
import { closeProfileCard, profileCard } from "./support/profile.ts";
import { newPerson } from "./support/sign-in.ts";
import { workspaceExport } from "./support/workspace.ts";

const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// Upload, scan and import go through several jobs, one after the other.
const JOBS_MS = 60_000;

/** Opens the import the way an owner finds it: from the settings of the Space. */
async function openImports(page: Page): Promise<void> {
  await openView(page, "settings");
  await page.getByTestId("space-import-link").click();
  await expect(page.getByTestId("imports")).toBeVisible();
}

async function upload(page: Page, archive: Upload): Promise<void> {
  await page.getByTestId("import-file-input").setInputFiles(archive);
}

function channelRow(page: Page, name: string) {
  return page.locator(`[data-testid="import-channel"][data-channel="${name}"]`);
}

/** The card of somebody of the workspace is open: a name and the mark, no way to reach them, and no word of leaving. */
async function expectImportedCard(page: Page, name: string): Promise<void> {
  const card = profileCard(page);
  await expect(card.getByTestId("profile-card-content")).toHaveAttribute("data-loaded", "true");
  await expect(card.getByTestId("profile-card-name")).toHaveText(name);
  await expect(card.getByTestId("imported-mark")).toBeVisible();
  for (const other of ["member-role", "profile-inactive", "profile-member-since", "profile-actions"]) {
    await expect(card.getByTestId(other)).toHaveCount(0);
  }
}

/** The channels of the Space, as the person of the page sees them. */
async function channelNames(page: Page, spaceId: string): Promise<string[]> {
  const list = await call<{ items: Conversation[] }>(page, "GET", `/api/v1/spaces/${spaceId}/channels?limit=100`);
  return list.items.map((channel) => channel.name).sort();
}

test("an Owner imports the export of a workspace and finds a message of years ago, and nobody is disturbed", {
  tag: "@stores",
}, async ({ page, newSession, guard }) => {
  test.slow();
  // The name that is taken: only the server knows all of them.
  guard.allowStatus(400, /\/imports\/[^/]+\/selection$/);
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const archive = workspaceExport(
    "workspace.zip",
    [
      { key: "ben", name: "Ben of old", email: ben.email },
      { key: "finn", name: "Finn Lang", email: "finn@example.com" },
    ],
    [
      {
        name: main.name,
        topic: "Alles, was alle angeht",
        messages: [
          { by: "finn", at: "2019-03-04T09:00:00Z", text: "Der *Leuchtturm* ist gestrichen, <@ben>" },
          {
            by: "ben",
            at: "2019-03-05T10:00:00Z",
            text: "Wer kommt mit?",
            reactions: { tada: ["finn"] },
            replies: [{ by: "finn", at: "2019-03-05T10:05:00Z", text: "Ich" }],
          },
          {
            by: "finn",
            at: "2019-03-06T08:00:00Z",
            text: "Der Plan",
            files: [{ name: "plan.pdf", size: 2048 }],
          },
        ],
      },
      { name: "ideen", messages: [{ by: "ben", at: "2020-01-10T12:00:00Z", text: "Eine Idee" }] },
      { name: "unwichtig", messages: [{ by: "finn", at: "2020-01-11T12:00:00Z", text: "Nichts von Belang" }] },
    ],
  );

  await openImports(page);
  await expect(page.getByTestId("import-start")).toBeVisible();
  await upload(page, archive);

  // Nothing has happened in the Space yet; the owner sees what is in the export.
  await expect(page.getByTestId("import-preview")).toBeVisible({ timeout: JOBS_MS });
  await expect(page.getByTestId("import-channels")).toHaveAttribute("data-count", "3");
  await expect(page.getByTestId("import-messages")).toHaveAttribute("data-count", "6");
  await expect(page.getByTestId("import-left-out").locator('[data-kind="files"]')).toHaveAttribute("data-count", "1");
  expect(await channelNames(page, main.spaceId)).toEqual([main.name]);
  await expect(channelRow(page, main.name).getByTestId("import-channel-name")).toHaveValue(`${main.name}-slack`);
  const people = page.getByTestId("import-person");
  await expect(people.and(page.locator('[data-name="Ben of old"]')).getByTestId("import-person-member")).toContainText(
    ben.name,
  );
  await expect(people.and(page.locator('[data-name="Finn Lang"]')).getByTestId("imported-mark")).toBeVisible();

  // A channel stays out, another gets a name that turns out to be taken.
  await channelRow(page, "unwichtig").getByTestId("import-channel-choose").click();
  await expect(page.getByTestId("import-chosen")).toHaveAttribute("data-count", "2");
  await channelRow(page, "ideen").getByTestId("import-channel-name").fill(main.name);
  await page.getByTestId("import-begin").click();
  await expect(page.getByTestId("import-channel")).toHaveCount(1);
  await expect(channelRow(page, "ideen").getByTestId("import-channel-problem")).toHaveAttribute(
    "data-problem",
    "taken",
  );
  await channelRow(page, "ideen").getByTestId("import-channel-name").fill("ideen von früher");
  await expect(channelRow(page, "ideen").getByTestId("import-channel-name")).toHaveValue("ideen-von-früher");
  await page.getByTestId("import-begin").click();

  await expect(page.getByTestId("import-done")).toBeVisible({ timeout: JOBS_MS });
  await expect(page.getByTestId("import-channels")).toHaveAttribute("data-count", "2");
  await expect(page.getByTestId("import-members")).toHaveAttribute("data-count", "1");
  await expect(page.getByTestId("import-standIns")).toHaveAttribute("data-count", "1");
  await expect(conversationLink(page, "ideen-von-früher")).toBeVisible();
  expect(await channelNames(bensPage, main.spaceId)).toEqual(
    [main.name, `${main.name}-slack`, "ideen-von-früher"].sort(),
  );

  // The message of 2019 is found, with its author and its time.
  await untilFound(page, main.spaceId, "leuchtturm", 1);
  await page.goto(`${spacePath(space.slug, "search")}?q=leuchtturm`);
  const hit = page.getByTestId("search-hit");
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText("Finn Lang");
  await expect(hit.getByTestId("imported-mark")).toBeVisible();
  await expect(hit).toContainText("2019");

  // In the channel it stands as it was: the author, the mention of a member, the thread, the reaction, the file by name.
  await conversationLink(page, `${main.name}-slack`).click();
  await expect(bodyAt(page, 1)).toHaveText(`Der Leuchtturm ist gestrichen, @${ben.name}`);
  await expect(messageAt(page, 1).getByTestId("message-author")).toHaveText("Finn Lang");
  await expect(messageAt(page, 1).getByTestId("imported-mark")).toBeVisible();
  // Finn never was here: their card says so, and gives the address only to an owner, who could still invite them (3.3).
  await messageAt(page, 1).getByTestId("message-author").click();
  await expectImportedCard(page, "Finn Lang");
  await expect(profileCard(page).getByTestId("profile-email")).toContainText("finn@example.com");
  await closeProfileCard(page);
  await expect(messageAt(page, 2).getByTestId("message-author")).toHaveText(ben.name);
  await expect(messageAt(page, 2).getByTestId("imported-mark")).toHaveCount(0);
  await expect(messageAt(page, 2)).toContainText("🎉");
  await expect(bodyAt(page, 3)).toContainText("plan.pdf (2 KB)");

  // Ben was mentioned and wrote there, and hears of nothing; once he joins, nothing is unread and the search finds it.
  const imported = await call<{ items: Conversation[] }>(
    bensPage,
    "GET",
    `/api/v1/spaces/${main.spaceId}/channels?limit=100`,
  );
  const channel = imported.items.find((entry) => entry.name === `${main.name}-slack`);
  expect(channel).toBeDefined();
  const joined: Conversation = { ...(channel as Conversation), spaceId: main.spaceId };
  await joinChannel(bensPage, space, joined);
  expect((await readState(bensPage, joined)).unreadCount).toBe(0);
  await expect(conversationLink(bensPage, joined.name)).toBeVisible();
  await expect(railUnread(railItem(bensPage, space.slug))).toHaveCount(0);
  expect(await searchBodies(bensPage, main.spaceId, "leuchtturm")).toHaveLength(1);
  await openConversation(bensPage, joined.name);
  await messageAt(bensPage, 1).getByTestId("message-author").click();
  await expectImportedCard(bensPage, "Finn Lang");
  await expect(profileCard(bensPage).getByTestId("profile-email")).toHaveCount(0);
  await closeProfileCard(bensPage);

  // The email leads back to the report, and the audit log keeps the import.
  const mail = await mailWithLinkTo(anna.email, `${APP_ORIGIN}${spacePath(space.slug, "imports")}`);
  expect(mail.Subject).toContain(space.name);
  await openView(page, "settings");
  await page.getByTestId("space-audit-log-link").click();
  await expect(page.getByTestId("audit-entry").first()).toHaveAttribute("data-action", "import.finished");
});

test("an Owner takes an import back before it starts, and nothing of it is left", async ({ page, guard }) => {
  guard.allowStatus(409, /\/imports$/);
  await page.clock.install();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openImports(page);

  // Another tab was first: this one is refused and shows that import instead.
  const { spaceId } = await mainChannel(page, space);
  const other = await call<{ import: { id: string } }>(page, "POST", `/api/v1/spaces/${spaceId}/imports`, {
    name: "other.zip",
    size: 10,
  });
  await upload(page, textFile("export.zip", "Kommt nie an."));
  await expect(page.getByTestId("import-elsewhere")).toBeVisible();
  // It ends there too. Once this tab asks again, nothing is left of the refusal: the way is free.
  await call(page, "PUT", `/api/v1/spaces/${spaceId}/imports/${other.import.id}/cancellation`);
  await openView(page, "settings");
  await page.clock.fastForward("01:00");
  await page.getByTestId("space-import-link").click();
  await expect(page.getByTestId("import-start")).toBeVisible({ timeout: JOBS_MS });
  await expect(page.getByTestId("import-start-error")).toHaveCount(0);

  await upload(
    page,
    workspaceExport(
      "workspace.zip",
      [{ key: "finn", name: "Finn Lang" }],
      [
        { name: "eins", messages: [{ by: "finn", at: "2019-03-04T09:00:00Z", text: "Eins" }] },
        { name: "zwei", archived: true, messages: [] },
      ],
    ),
  );
  await expect(page.getByTestId("import-preview")).toBeVisible({ timeout: JOBS_MS });

  // Another owner has the Space delete old messages meanwhile: the preview says that the import is left out of it.
  await expect(page.getByTestId("import-kept")).toHaveCount(0);
  const { etag } = await call<{ etag: string }>(page, "GET", `/api/v1/spaces/${spaceId}`);
  const period = { channels: 90, directMessages: null };
  await call(page, "PUT", `/api/v1/spaces/${spaceId}/retention`, period, etag);
  await expect(page.getByTestId("import-kept")).toContainText("Aufbewahrung");

  // Two channels cannot have the same name: only the one it is about shows, until all of them are asked for again.
  await channelRow(page, "zwei").getByTestId("import-channel-name").fill("eins");
  await page.getByTestId("import-begin").click();
  await expect(page.getByTestId("import-channel")).toHaveCount(1);
  await expect(channelRow(page, "zwei").getByTestId("import-channel-problem")).toBeVisible();
  await page.getByTestId("import-show-all").click();
  await expect(page.getByTestId("import-channel")).toHaveCount(2);

  // Nothing chosen is no import; the filter narrows what "none" and "all" mean, by the names there and here.
  await page.getByTestId("import-choose-none").click();
  await page.getByTestId("import-begin").click();
  await expect(page.getByTestId("import-refusal")).toHaveAttribute("data-refusal", "none");
  await page.getByTestId("import-channel-filter").fill("zwei");
  await page.getByTestId("import-choose-all").click();
  await expect(page.getByTestId("import-chosen")).toHaveAttribute("data-count", "1");

  // The choice exists only on this page: leaving asks first.
  await chooseView(page, "members");
  await cancelAlert(page);
  await expect(page.getByTestId("import-preview")).toBeVisible();

  await page.getByTestId("import-cancel").click();
  await confirmAlert(page);
  await expect(page.getByTestId("import-cancelled")).toBeVisible({ timeout: JOBS_MS });
  await expect(page.getByTestId("import-start")).toBeVisible();
  await expect(conversationLink(page, "eins")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug, "imports")}$`));
});

test("what is no export is turned down with the reason, and only Owners get to the import", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowConsole(/net::ERR_FAILED/);
  const ben = newPerson();
  await signUp(page, newPerson());
  const space: SpaceSeed = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  await openImports(page);
  await upload(page, textFile("export.json", "{}"));
  await expect(page.getByTestId("import-file-error")).toHaveAttribute("data-problem", "not_zip");
  // The server hears that the file has arrived, and its answer gets lost: the import goes on without this tab.
  await page.route(
    /\/imports\/[^/]+\/completion$/,
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await upload(page, textFile("export.zip", "Das ist kein Archiv."));
  await expect(page.getByTestId("import-failed").locator("[data-failure]")).toHaveAttribute(
    "data-failure",
    "no_export",
    { timeout: JOBS_MS },
  );
  // Of the lost answer nothing is left where the next one begins.
  await expect(page.getByTestId("import-start")).toBeVisible();
  await expect(page.getByTestId("import-start-error")).toHaveCount(0);

  // An admin changes the settings but does not import: no way there, and the address says why.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("space-emoji")).toBeVisible();
  await expect(bensPage.getByTestId("space-import")).toHaveCount(0);
  await bensPage.goto(spacePath(space.slug, "imports"));
  await expect(bensPage.getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("import-start")).toHaveCount(0);
  await bensPage.goto("/");
  await expect(bensPage).toHaveURL(conversationUrl(space.slug));
});
