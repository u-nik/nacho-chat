import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, type Page, request as playwrightRequest } from "@playwright/test";
import { type Conversation, call } from "../support/chat.ts";

// An application, such as an AI assistant, that acts as a person of the pictures (docs/specification.md 3.30). The
// local cluster names one in its values (dev/values.local.yaml, mcp.applications).
const CLIENT = "browser-tests";
/** The name it has there; the pictures show another one (shot.ts). */
export const CLIENT_NAME = "Test assistant";
// Nothing listens there: the browser is stopped on its way back, and its address holds the answer.
const BACK = "http://127.0.0.1:49152/callback";

interface Request {
  /** Where the application sends the browser. */
  path: string;
  verifier: string;
  /** The address of the installation the token is for; the pictures may be taken at another one. */
  endpoint: string;
}

export async function askForAccess(page: Page): Promise<Request> {
  const { endpoint } = await call<{ endpoint: string }>(page, "GET", "/api/v1/account/connected-applications");
  const verifier = randomBytes(32).toString("base64url");
  const parameters = new URLSearchParams({
    client_id: CLIENT,
    redirect_uri: BACK,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: randomBytes(16).toString("base64url"),
    resource: endpoint,
  });
  return { path: `/auth/authorize?${parameters}`, verifier, endpoint };
}

/** The application calls Nacho itself, without the browser and its cookies. */
function outside() {
  return playwrightRequest.newContext();
}

/** Lets the application read and write as the person of the page, in a tab of its own, and answers its token. */
export async function connect(page: Page): Promise<{ token: string; endpoint: string }> {
  const { path, verifier, endpoint } = await askForAccess(page);
  const tab = await page.context().newPage();
  await tab.route(`${BACK}**`, (route) => route.fulfill({ contentType: "text/html", body: "" }));
  await tab.goto(path);
  await tab.getByTestId("connect-application-write").click();
  const back = tab.waitForRequest((request) => request.url().startsWith(BACK));
  await tab.getByTestId("connect-application-allow").click();
  const code = new URL((await back).url()).searchParams.get("code") ?? "";
  await tab.close();
  const response = await (await outside()).post(new URL("/auth/token", endpoint).href, {
    form: {
      grant_type: "authorization_code",
      client_id: CLIENT,
      code,
      code_verifier: verifier,
      redirect_uri: BACK,
      resource: endpoint,
    },
  });
  expect(response.ok(), `the code is exchanged with ${response.status()}`).toBe(true);
  const { access_token: token } = (await response.json()) as { access_token: string };
  return { token, endpoint };
}

/** Has the application send a message in the name of the person. */
export async function sendThrough(
  { token, endpoint }: { token: string; endpoint: string },
  { id, spaceId }: Conversation,
  text: string,
): Promise<void> {
  const response = await (await outside()).post(endpoint, {
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": "2025-11-25",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_message",
        arguments: { space: spaceId, conversation: id, text, clientId: randomUUID() },
      },
    },
  });
  expect(response.ok(), `the application sends with ${response.status()}`).toBe(true);
  const { result } = (await response.json()) as { result?: { isError?: boolean } };
  expect(result?.isError ?? result === undefined, "the application may send").toBe(false);
}
