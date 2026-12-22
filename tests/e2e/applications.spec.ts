import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { createSpace, signUp } from "./support/app.ts";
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
    expect(new URL(other.url()).pathname).toBe("/done");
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
