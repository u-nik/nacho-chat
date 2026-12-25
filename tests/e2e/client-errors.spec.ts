import type { Page } from "@playwright/test";
import { createSpace, openView, ownMemberRow, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// The reports of errors in the web client (docs/specification.md 4.4): what goes out, seen from the browser, and that
// the server takes it.
const REPORTS_PATH = "/api/v1/client-errors";
const MEMBER_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
const FRAME = /^assets\/[\w.-]+\.js:\d+:\d+$/;
// A page of the application that works without sign-in and loads nothing.
const PAGE = "/gibt-es-nicht";
const ENTRY_SCRIPT = /\/assets\/index-[^/]+\.js$/;

interface Report {
  build: string;
  kind: string;
  name: string;
  stack: string[];
  route?: string;
}

/** Collects the reports of a page together with the status the server answers. */
function collectReports(page: Page): { report: Report; raw: string; status: number }[] {
  const reports: { report: Report; raw: string; status: number }[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (new URL(response.url()).pathname === REPORTS_PATH) {
      const raw = request.postData() ?? "";
      reports.push({ report: JSON.parse(raw) as Report, raw, status: response.status() });
    }
  });
  return reports;
}

/** Throws in the page, outside of any handler. */
async function throwInPage(page: Page, name: string, message: string): Promise<void> {
  await page.evaluate(
    ([errorName, text]) => {
      setTimeout(() => {
        const error = new Error(text);
        error.name = errorName ?? "";
        throw error;
      }, 0);
    },
    [name, message],
  );
}

test("an error nobody catches arrives once, without its message and before the sign-in", async ({ page, guard }) => {
  guard.allowConsole(/Treffen in der Klinik/);
  const reports = collectReports(page);
  await page.goto(PAGE);
  await expect(page.getByTestId("not-found")).toBeVisible();

  for (let i = 0; i < 3; i++) {
    await throwInPage(page, "E2eFehler", "Treffen in der Klinik um acht");
  }
  await page.evaluate(() => void Promise.reject(new TypeError("Treffen in der Klinik um neun")));
  // The reports go out in the order of the errors: after the second one, no further one of the first is on its way.
  await expect.poll(() => reports.map(({ report }) => report.name)).toEqual(["E2eFehler", "TypeError"]);
  expect(reports.map(({ report }) => report.kind)).toEqual(["uncaught", "rejection"]);
  for (const { report, raw, status } of reports) {
    expect(status).toBe(204);
    expect(report.build).not.toBe("");
    expect(raw).not.toMatch(/Klinik|gibt-es-nicht|https/);
  }
});

test("an error that an area of the interface catches arrives with its place and the pattern of the route", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  await openView(page, "members");
  // The list delivers an entry the form cannot process: in the contract, the display name is never null.
  await page.route(
    (url) => MEMBER_LIST_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const list = (await response.json()) as { items: Record<string, unknown>[] };
      const items = list.items.map((member) => ({ ...member, displayName: null }));
      await route.fulfill({ response, json: { ...list, items } });
    },
  );
  await page.reload();
  await expect(ownMemberRow(page)).toBeVisible();
  guard.allowConsole(/TypeError/);
  const reports = collectReports(page);

  await ownMemberRow(page).getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await expect(page.getByTestId("display-name-dialog").getByTestId("error-panel")).toBeVisible();
  await expect.poll(() => reports.length).toBe(1);
  const [arrived] = reports;
  expect(arrived?.status).toBe(204);
  expect(arrived?.report).toMatchObject({ kind: "render", name: "TypeError", route: "/s/$slug/members" });
  expect(arrived?.report.stack[0]).toMatch(FRAME);
  expect(arrived?.raw).not.toContain(space.slug);
  expect(arrived?.raw).not.toContain(person.name);
});

test("a build the browser cannot read is reported by the page itself", async ({ page, guard }) => {
  guard.allowConsole(/SyntaxError/);
  const reports = collectReports(page);
  await page.route(ENTRY_SCRIPT, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "const = 'Treffen in der Klinik';" }),
  );
  await page.goto(PAGE);
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]?.status).toBe(204);
  expect(reports[0]?.report).toMatchObject({ kind: "uncaught", name: "SyntaxError" });
  expect(reports[0]?.report.stack[0]).toMatch(FRAME);
  expect(reports[0]?.raw).not.toContain("Klinik");
});

test("so is a build that does not load", async ({ page, guard }) => {
  guard.allowConsole(/404/);
  const reports = collectReports(page);
  await page.route(ENTRY_SCRIPT, (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto(PAGE);
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]?.status).toBe(204);
  expect(reports[0]?.report).toMatchObject({ kind: "uncaught", name: "ChunkLoadError", stack: [] });
});
