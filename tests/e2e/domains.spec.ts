import type { Locator, Page } from "@playwright/test";
import {
  addMember,
  apiError,
  confirmAlert,
  createSpace,
  expectInSpace,
  expectShell,
  memberRow,
  muteEvents,
  newSpace,
  openView,
  railItem,
  roleOption,
  type SpaceSeed,
  signUp,
  spacePath,
} from "./support/app.ts";
import { newDomain, setTextRecord } from "./support/dns.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// Joining a Space through the domain of one's email address (docs/specification.md 3.34): an owner proves the domain
// with a record in the DNS, and whoever has a confirmed address under it joins with a click.
const JOIN_PATH = /^\/api\/v1\/spaces\/[^/]+\/join$/;
const ACCOUNT_INVITATIONS_PATH = "/api/v1/account/invitations";
const DOMAIN_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/domains$/;

/** The row of a domain in the settings of the Space. */
function domainRow(page: Page, domain: string): Locator {
  return page.locator(`[data-testid="domain-row"][data-domain="${domain}"]`);
}

/** The Space where the person is offered what they can join: on the start page or in the dialog of the Space rail. */
function offer(area: Page | Locator, space: SpaceSeed): Locator {
  return area.locator(`[data-testid="joinable-space"][data-space-name="${space.name}"]`);
}

/** Adds the domain in the settings of the Space, which are open. */
async function addDomain(page: Page, domain: string): Promise<Locator> {
  await page.getByTestId("domain-add").click();
  await page.getByTestId("add-domain-name").fill(domain);
  await page.getByTestId("add-domain-submit").click();
  await expect(page.getByTestId("add-domain-dialog")).toBeHidden();
  const row = domainRow(page, domain);
  await expect(row).toHaveAttribute("data-standing", "pending");
  return row;
}

/** Puts the record that the row shows into the DNS and has the server look for it. */
async function proveDomain(row: Locator): Promise<void> {
  const name = await row.getByTestId("domain-record-name").textContent();
  const value = await row.getByTestId("domain-record-value").textContent();
  await setTextRecord(name ?? "", value ?? "");
  await row.getByTestId("domain-check").click();
  await expect(row).toHaveAttribute("data-standing", "proven");
}

test("an owner proves a domain, and a new account under it joins the Space with one click", async ({
  page,
  newSession,
  context,
  baseURL,
  guard,
}) => {
  const domain = newDomain();
  const anna = newPerson();
  const ben = newPerson(domain);
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "settings");

  // Domains of mail providers open no Space; the dialog says so at the field.
  guard.allowStatus(400, DOMAIN_LIST_PATH);
  await page.getByTestId("domain-add").click();
  await page.getByTestId("add-domain-name").fill("gmail.com");
  await page.getByTestId("add-domain-submit").click();
  await expect(page.getByTestId("add-domain-name-error")).toHaveAttribute("data-code", "not_allowed");
  await page.getByTestId("add-domain-name").fill(domain.toUpperCase());
  await page.getByTestId("add-domain-submit").click();
  await expect(page.getByTestId("add-domain-dialog")).toBeHidden();
  const row = domainRow(page, domain);
  await expect(row).toHaveAttribute("data-standing", "pending");

  // The record to copy; before it is in the DNS, the check finds nothing.
  await expect(row.getByTestId("domain-record-name")).toHaveText(`_nacho-verification.${domain}`);
  await row.getByTestId("domain-copy-value").click();
  await expect(page.getByTestId("toast-record-copied")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  await expect(row.getByTestId("domain-record-value")).toHaveText(copied);
  await row.getByTestId("domain-check").click();
  await expect(row.getByTestId("domain-remark")).toHaveAttribute("data-result", "missing");
  await expect(row).toHaveAttribute("data-standing", "pending");

  await proveDomain(row);
  await expect(page.getByTestId("toast-domain-found")).toBeVisible();
  // The proof is stored, not just displayed.
  await page.reload();
  await expect(row).toHaveAttribute("data-standing", "proven");

  // Ben registers with an address under the domain; nobody has invited him, and he is in no Space until he clicks.
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const start = bensPage.getByTestId("start");
  await expect(offer(start, space)).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
  await offer(start, space).getByTestId("joinable-space-accept").click();
  await expectInSpace(bensPage, space);
  await expect(bensPage.getByTestId("toast-joined")).toBeVisible();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("account-invitations-button")).toHaveAttribute("data-count", "0");

  await openView(page, "members");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
});

test("the offer appears and disappears in the Space rail without reloading, and only under the domain", async ({
  page,
  newSession,
}) => {
  const domain = newDomain();
  const ben = newPerson(domain);
  const carla = newPerson(`mail.${domain}`);
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  const button = bensPage.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-count", "0");

  await openView(page, "settings");
  const row = await addDomain(page, domain);
  await proveDomain(row);
  await expect(button).toHaveAttribute("data-count", "1");
  await button.click();
  const dialog = bensPage.getByTestId("account-invitations-dialog");
  await expect(offer(dialog, space)).toBeVisible();

  // A subdomain is another domain: Carla sees nothing, not even after asking again.
  await carlasPage.reload();
  const carlasButton = carlasPage.getByTestId("account-invitations-button");
  await expect(carlasButton).toHaveAttribute("data-state", "loaded");
  await expect(carlasButton).toHaveAttribute("data-count", "0");

  await row.getByTestId("domain-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-domain-removed")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(offer(dialog, space)).toHaveCount(0);
  await expect(button).toHaveAttribute("data-count", "0");
});

test("a Space that is no longer offered says so to whoever still sees the offer", async ({
  page,
  newSession,
  guard,
}) => {
  const domain = newDomain();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const row = await addDomain(page, domain);
  await proveDomain(row);

  const bensPage = await newSession();
  await signUp(bensPage, newPerson(domain));
  const settled = await muteEvents(bensPage);
  await bensPage.reload();
  await settled();
  const start = bensPage.getByTestId("start");
  await expect(offer(start, space)).toBeVisible();

  await row.getByTestId("domain-remove").click();
  await confirmAlert(page);
  await expect(row).toHaveCount(0);

  guard.allowStatus(404, JOIN_PATH);
  await offer(start, space).getByTestId("joinable-space-accept").click();
  await expect(start.getByTestId("joinable-space-error")).toHaveAttribute("data-code", "not_found");
  await expect(offer(start, space)).toHaveCount(0);
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test("open invitations that fail to load do not hide a Space one is offered", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  guard.allowStatus(500, ACCOUNT_INVITATIONS_PATH);
  await page.route(`**${ACCOUNT_INVITATIONS_PATH}*`, (route) => route.fulfill(apiError(500, "internal")));
  const space = newSpace();
  await page.route("**/api/v1/account/joinable-spaces*", (route) =>
    route.fulfill({
      json: {
        items: [{ id: "00000000-0000-7000-8000-000000000001", space: { name: space.name, icon: "", iconUrl: null } }],
        nextCursor: null,
      },
    }),
  );
  await page.reload();
  await expectShell(page, person);

  // The client retries several times on this error before it says so.
  const start = page.getByTestId("start");
  await expect(offer(start, space)).toBeVisible({ timeout: 20_000 });
  await expect(start.getByTestId("error-panel")).toContainText("e2e-internal");
  await expect(start.getByTestId("account-invitations-empty")).toHaveCount(0);
  await page.unroute(`**${ACCOUNT_INVITATIONS_PATH}*`);
  // Asking again takes nothing away that is there already: the offer stays while the answer is on its way.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(`**${ACCOUNT_INVITATIONS_PATH}*`, async (route) => {
    await answered;
    await route.continue();
  });
  await start.getByTestId("error-panel").getByRole("button").click();
  await expect(start.getByTestId("error-panel")).toHaveCount(0);
  await expect(start.getByTestId("account-invitations").getByRole("status")).toBeVisible();
  await expect(offer(start, space)).toBeVisible();
  answer();
  await expect(start.getByTestId("account-invitations").getByRole("status")).toHaveCount(0);
  await expect(offer(start, space)).toBeVisible();
});

test("the domains of a Space are the owners' alone: an admin does not see them", async ({ page, newSession }) => {
  const ben = newPerson();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");

  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await bensPage.goto(spacePath(space.slug, "settings"));
  await expect(bensPage.getByTestId("space-settings-form")).toBeVisible();
  await expect(bensPage.getByTestId("space-domains")).toHaveCount(0);
  await openView(page, "settings");
  await expect(page.getByTestId("space-domains")).toBeVisible();
});
