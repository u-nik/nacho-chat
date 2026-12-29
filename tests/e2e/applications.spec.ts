import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type APIResponse, type Page, request as playwrightRequest } from "@playwright/test";
import {
  addMember,
  confirmAlert,
  createSpace,
  memberRow,
  openProfile,
  openView,
  roleOption,
  signUp,
} from "./support/app.ts";
import { conversationLink, history, messageAt, ownMemberId, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, newPerson, signIn } from "./support/sign-in.ts";

// Connecting an application (docs/specification.md 3.30, 5.3). The installation of the tests names one in its values
// (dev/values.local.yaml, mcp.applications); like an assistant on somebody's computer, it waits for the browser at a
// port of this machine.

const APPLICATION = "browser-tests";

/** The application: what it waits for, and what the browser brought back to it. */
class Application {
  readonly verifier = randomBytes(32).toString("base64url");
  readonly state = randomBytes(16).toString("base64url");
  answers: URLSearchParams[] = [];
  #server: Server | null = null;

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      const address = new URL(request.url ?? "/", "http://127.0.0.1");
      if (address.pathname === "/callback") {
        // As applications do that take the answer at one address and go on at another: no policy of the page that asked
        // may stop the browser on this way.
        this.answers.push(address.searchParams);
        response.writeHead(302, { Location: `http://localhost:${this.port}/done` }).end();
        return;
      }
      response.setHeader("Content-Type", "text/html");
      response.end("<!doctype html><title>Test assistant</title><p>Back at the application</p>");
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    this.#server = server;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => (this.#server === null ? resolve(null) : this.#server.close(resolve)));
  }

  get port(): number {
    return (this.#server?.address() as AddressInfo).port;
  }

  get back(): string {
    return `http://127.0.0.1:${this.port}/callback`;
  }

  /** Where the application sends the browser, with what a test changes about it. */
  asks(origin: string, changed: Record<string, string> = {}): string {
    const challenge = createHash("sha256").update(this.verifier).digest("base64url");
    return `/auth/authorize?${new URLSearchParams({
      client_id: APPLICATION,
      redirect_uri: this.back,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: this.state,
      resource: `${origin}/mcp`,
      ...changed,
    })}`;
  }

  /** Exchanges the code of the last answer for the token that opens /mcp. */
  async exchange(origin: string): Promise<string> {
    const client = await playwrightRequest.newContext({ baseURL: origin });
    const response = await client.post("/auth/token", {
      form: {
        grant_type: "authorization_code",
        client_id: APPLICATION,
        code: this.answers.at(-1)?.get("code") ?? "",
        code_verifier: this.verifier,
        redirect_uri: this.back,
        resource: `${origin}/mcp`,
      },
    });
    expect(response.status()).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    await client.dispose();
    return token;
  }
}

/** Calls a tool as an application does: without a cookie, with nothing but the token. */
async function callTool(
  origin: string,
  token: string,
  name: string,
  given: Record<string, unknown> = {},
): Promise<{ status: number; answer: unknown }> {
  const client = await playwrightRequest.newContext({ baseURL: origin });
  const response: APIResponse = await client.post("/mcp", {
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": "2025-11-25",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: given } },
  });
  const status = response.status();
  const body = (await response.json()) as { result?: { structuredContent?: unknown } };
  await client.dispose();
  return { status, answer: body.result?.structuredContent };
}

/** Opens the space the page is in to applications, as its owner does in the settings. */
async function openToApplications(page: Page): Promise<void> {
  await openView(page, "settings");
  const open = page.getByTestId("setting-membersMayConnectApps");
  await expect(open).toHaveAttribute("aria-checked", "false");
  await open.click();
  // The version tells when it is saved: with two Spaces in a row, two messages say so at once.
  const form = page.getByTestId("space-settings-form");
  const before = (await form.getAttribute("data-etag")) ?? "";
  await page.getByTestId("settings-save").click();
  await expect(form).not.toHaveAttribute("data-etag", before);
  await expect(open).toHaveAttribute("aria-checked", "true");
}

const applicationTest = test.extend<{ application: Application }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures a fixture needs from this pattern.
  application: async ({}, use) => {
    const application = new Application();
    await application.start();
    await use(application);
    await application.stop();
  },
});

function space(page: Page, name: string) {
  return page.getByTestId("connect-application-space").filter({ hasText: name });
}

applicationTest(
  "an application asks: the sign-in comes first, a closed space cannot be chosen, and a no reaches the application",
  async ({ page, newSession, application, baseURL, guard }) => {
    const origin = baseURL ?? "";
    const person = newPerson();
    await signUp(page, person);
    const closed = await createSpace(page);

    // Another browser, without a session: the application's request outlives the sign-in.
    guard.allowSignedOut();
    const other = await newSession();
    await other.goto(application.asks(origin));
    await expectSignInPage(other);
    await signIn(other, person);
    await expect(other.getByTestId("connect-application-question")).toContainText("Test assistant");
    await expect(other.getByTestId("connect-application-question")).toContainText(person.email);
    await expect(other.getByTestId("connect-application-return")).toContainText(new URL(application.back).host);
    await expect(other.getByTestId("connect-application-device")).toBeVisible();

    // A space is closed until an owner opens it, for its owner as well.
    await expect(space(other, closed.name)).toHaveAttribute("data-access", "closed");
    await expect(space(other, closed.name).getByRole("checkbox")).toBeDisabled();
    await expect(other.getByTestId("connect-application-none-open")).toBeVisible();
    await expect(other.getByTestId("connect-application-write")).toHaveAttribute("data-state", "unchecked");
    await expect(other.getByTestId("connect-application-allow")).toHaveCount(0);

    await other.getByTestId("connect-application-refuse").click();
    await expect(other).toHaveTitle("Test assistant");
    await expect.poll(() => new URL(other.url()).pathname).toBe("/done");
    expect(application.answers.map((answer) => Object.fromEntries(answer))).toEqual([
      { error: "access_denied", state: application.state, iss: origin },
    ]);
  },
);

applicationTest(
  "a request that is wrong stays on the page and leads to no address",
  async ({ page, application, baseURL, guard }) => {
    const origin = baseURL ?? "";
    await signUp(page, newPerson());
    for (const [changed, problem] of [
      [{ code_challenge_method: "plain" }, "request"],
      [{ resource: `${origin}/api/v1` }, "request"],
      [{ client_id: "somebody" }, "application"],
      [{ redirect_uri: "https://example.com/callback" }, "return_address"],
    ] as const) {
      await page.goto(application.asks(origin, { ...changed }));
      await expect(page.getByTestId("connect-application-ended")).toHaveAttribute("data-code", problem);
      expect(new URL(page.url()).origin).toBe(origin);
    }
    guard.allowStatus(404, "/api/v1/account/application-request");
    await page.goto("/connect-application?request=made-up");
    await expect(page.getByTestId("connect-application-ended")).toHaveAttribute("data-code", "expired");
    expect(application.answers).toEqual([]);
  },
);

applicationTest(
  "after a no from the server the page still has what was chosen, and an address cannot choose for the person",
  async ({ page, application, baseURL }) => {
    const origin = baseURL ?? "";
    await signUp(page, newPerson());
    const chosen = await createSpace(page);
    await openToApplications(page);
    const other = await createSpace(page);
    await openToApplications(page);
    await page.goto(application.asks(origin));
    const write = page.getByTestId("connect-application-write");
    await expect(write).toHaveAttribute("data-state", "unchecked");

    // A link to the page with the right to write switched on: it does not count.
    const again = new URL(page.url());
    again.searchParams.set("problem", "limit");
    const link = new URL(again);
    link.searchParams.set("write", "true");
    await page.goto(link.href);
    await expect(page.getByTestId("connect-application-problem")).toHaveAttribute("data-code", "limit");
    await expect(write).toHaveAttribute("data-state", "unchecked");
    await expect(space(page, chosen.name).getByRole("checkbox")).not.toBeChecked();

    // The server leads back here after a decision it does not take. Fifty connections would be a long way to that, so
    // the test answers in its place.
    await page.route("**/auth/authorize/confirm", (route) =>
      route.fulfill({ status: 303, headers: { Location: again.href } }),
    );
    await space(page, chosen.name).getByRole("checkbox").click();
    await write.click();
    await page.getByTestId("connect-application-allow").click();
    await expect(page).toHaveURL(again.href);
    await expect(page.getByTestId("connect-application-problem")).toHaveAttribute("data-code", "limit");
    await expect(write).toHaveAttribute("data-state", "checked");
    await expect(space(page, chosen.name).getByRole("checkbox")).toBeChecked();
    await expect(space(page, other.name).getByRole("checkbox")).not.toBeChecked();

    // Neither is it lost by way of another sign-in, which comes back without the reason.
    again.searchParams.delete("problem");
    await page.goto(again.href);
    await expect(write).toHaveAttribute("data-state", "checked");
    await expect(space(page, chosen.name).getByRole("checkbox")).toBeChecked();
    expect(application.answers).toEqual([]);
  },
);

applicationTest(
  "an application reaches the space it was allowed in, shows in the profile, and is out once it is disconnected",
  async ({ page, application, baseURL }) => {
    const origin = baseURL ?? "";
    await signUp(page, newPerson());
    const chosen = await createSpace(page);
    await openToApplications(page);
    const other = await createSpace(page);
    await openToApplications(page);

    // The profile names the address to enter in the application, before there is any.
    await openProfile(page);
    await expect(page.getByTestId("applications-endpoint")).toHaveValue(`${origin}/mcp`);
    await expect(page.getByTestId("connected-applications-empty")).toBeVisible();

    // The application opens Nacho in a tab of its own; the profile stays open in this one.
    const asked = await page.context().newPage();
    await asked.goto(application.asks(origin));
    await space(asked, chosen.name).getByRole("checkbox").click();
    await expect(space(asked, other.name).getByRole("checkbox")).not.toBeChecked();
    // Nobody asks for the password: the sign-in is only minutes old.
    await expect(asked.getByTestId("connect-application-password")).toHaveCount(0);
    await asked.getByTestId("connect-application-allow").click();
    await expect(asked).toHaveTitle("Test assistant");
    const token = await application.exchange(origin);
    await asked.close();

    // It sees the one space, although the person is in two that are open.
    const reached = await callTool(origin, token, "list_spaces");
    expect(reached.status).toBe(200);
    expect(reached.answer).toMatchObject({ spaces: [{ name: chosen.name }] });

    // Back in the tab with the profile, the application is there. A browser without a window tells no tab that it is
    // looked at again, so the test says it.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    const row = page.getByTestId("connected-application");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Test assistant");
    await expect(row).toHaveAttribute("data-write", "false");
    await expect(row).toHaveAttribute("data-used", "true");
    await expect(row.getByTestId("connected-application-space")).toHaveText([new RegExp(chosen.name)]);
    await expect(row.getByTestId("connected-application-space")).toHaveAttribute("data-access", "open");

    await row.getByTestId("connected-application-disconnect").click();
    await confirmAlert(page);
    await expect(page.getByTestId("toast-application-disconnected")).toBeVisible();
    await expect(page.getByTestId("connected-applications-empty")).toBeVisible();
    expect((await callTool(origin, token, "list_spaces")).status).toBe(401);
  },
);

applicationTest(
  "a new password ends the connected applications, and the profile no longer shows them",
  async ({ page, application, baseURL }) => {
    const origin = baseURL ?? "";
    const person = newPerson();
    await signUp(page, person);
    await createSpace(page);
    await openToApplications(page);
    await page.goto(application.asks(origin));
    await page.getByTestId("connect-application-allow").click();
    await expect(page).toHaveTitle("Test assistant");
    const token = await application.exchange(origin);

    await page.goto("/");
    await openProfile(page);
    await expect(page.getByTestId("connected-application")).toHaveCount(1);
    await page.getByTestId("password-change").click();
    await page.getByTestId("password-change-current").fill(person.password);
    await page.getByTestId("password-change-new").fill(`${person.password}-new`);
    await page.getByTestId("password-change-submit").click();
    await expect(page.getByTestId("toast-password-changed")).toBeVisible();
    await expect(page.getByTestId("connected-applications-empty")).toBeVisible();
    expect((await callTool(origin, token, "list_spaces")).status).toBe(401);
  },
);

test("only an owner opens a space to applications: an admin sees the switch locked", async ({ page, newSession }) => {
  const ben = newPerson();
  await signUp(page, newPerson());
  const main = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, main);
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  await bensPage.reload();
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("setting-membersMayConnectApps")).toBeDisabled();
  await expect(bensPage.getByTestId("setting-membersMayConnectApps-lock")).toHaveAttribute("data-lock", "owner");
  await expect(bensPage.getByTestId("setting-invitationLinksEnabled")).toBeEnabled();
});

applicationTest(
  "an application writes for a person: everybody reads via whom at once, and what they had not read stays unread",
  async ({ page, newSession, application, baseURL }) => {
    const origin = baseURL ?? "";
    const { ben, space: shared, bensPage, main } = await spaceWithTwo(page, newSession);
    await openToApplications(page);
    await conversationLink(page, main.name).click();

    // Ben allows it to write, which is off until he says so.
    const asked = await bensPage.context().newPage();
    await asked.goto(application.asks(origin));
    await asked.getByTestId("connect-application-write").click();
    await asked.getByTestId("connect-application-allow").click();
    await expect(asked).toHaveTitle("Test assistant");
    const token = await application.exchange(origin);
    await asked.close();

    // Ben is elsewhere in the space while Anna asks. The application reads what is unread and answers in the thread.
    await openView(bensPage, "members");
    await sendMessage(page, "Who brings the cake?");
    await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "1");
    expect((await callTool(origin, token, "list_unread")).answer).toMatchObject({
      spaces: [{ name: shared.name, conversations: [{ id: main.id, unread: 1 }] }],
    });
    const read = await callTool(origin, token, "read_messages", { conversation: main.id });
    const unread = read.answer as { messages: { url: string }[] };
    expect(unread).toMatchObject({ messages: [{ text: "Who brings the cake?" }] });
    const clientId = randomUUID();
    const reply = { replyTo: unread.messages[0]?.url, text: "I do", clientId };
    expect((await callTool(origin, token, "send_message", reply)).answer).toMatchObject({ message: { text: "I do" } });
    // The same call once more, as after a lost answer: nothing is sent twice.
    expect((await callTool(origin, token, "send_message", reply)).answer).toMatchObject({ alreadySent: true });

    await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
    await messageAt(page, 1).getByTestId("thread-summary").click();
    const answer = page.getByTestId("thread-replies").getByTestId("message");
    await expect(answer).toHaveCount(1);
    await expect(answer.getByTestId("message-author")).toHaveText(ben.name);
    await expect(answer.getByTestId("message-via")).toHaveText("via Test assistant");
    await expect(answer.getByTestId("message-body")).toHaveText("I do");
    await page.getByTestId("thread-close").click();

    // Into the channel, with a mention: the model's text next to one by hand gets a header of its own.
    const anna = await ownMemberId(page, shared);
    await callTool(origin, token, "send_message", {
      conversation: main.id,
      text: `<@${anna}> and the coffee as well`,
      clientId: randomUUID(),
    });
    await expect(messageAt(page, 2).getByTestId("message-via")).toHaveText("via Test assistant");
    await expect(messageAt(page, 1).getByTestId("message-via")).toHaveCount(0);

    // Ben has seen none of it: both count, until he opens the channel. There he reads the mark on his message as well.
    await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "2");
    await conversationLink(bensPage, main.name).click();
    await expect(messageAt(bensPage, 2).getByTestId("message-via")).toHaveText("via Test assistant");
    await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
    await sendMessage(bensPage, "And this is me");
    await expect(messageAt(page, 3)).toHaveAttribute("data-grouped", "false");
    await expect(messageAt(page, 3).getByTestId("message-via")).toHaveCount(0);
    await expect(history(page).getByTestId("message-via")).toHaveCount(1);

    // What it schedules waits in the person's list, with the mark; there the person can take it back.
    const sendAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await callTool(origin, token, "schedule_message", {
      conversation: main.id,
      text: "See you tomorrow",
      sendAt,
      clientId: randomUUID(),
    });
    await bensPage.getByTestId("nav-drafts").click();
    const waiting = bensPage.getByTestId("scheduled-row");
    await expect(waiting).toHaveCount(1);
    await expect(waiting.getByTestId("message-via")).toHaveText("via Test assistant");
  },
);
