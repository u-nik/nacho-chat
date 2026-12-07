import { type APIRequestContext, request } from "@playwright/test";

// The local mailbox (Mailpit) accepts every email of the cluster. The tests read from it what a person would
// find in their mailbox.
const MAIL_ORIGIN = process.env.NACHO_E2E_MAIL_ORIGIN ?? "https://mail.nacho.localhost:8443";
const POLL_INTERVAL_MS = 250;
const TIMEOUT_MS = 15_000;
// The search for a link looks at this many of the most recent emails to an address.
const SEARCH_LIMIT = 10;

let context: APIRequestContext | undefined;

async function mailbox(): Promise<APIRequestContext> {
  context ??= await request.newContext({ baseURL: MAIL_ORIGIN });
  return context;
}

interface Summary {
  ID: string;
}

interface Message {
  Subject: string;
  Text: string;
}

async function read<T>(api: APIRequestContext, path: string, params?: Record<string, string | number>): Promise<T> {
  const response = await api.get(path, params === undefined ? {} : { params });
  if (!response.ok()) {
    throw new Error(`Mailbox responds with ${response.status()}`);
  }
  return (await response.json()) as T;
}

function findLink(message: Message, prefix: string): string | undefined {
  return message.Text.split(/\s+/).find((word) => word.startsWith(prefix));
}

/** The links with the given prefix from the most recent emails to the address, the newest first; does not wait. */
export async function linksTo(address: string, prefix: string): Promise<string[]> {
  const api = await mailbox();
  const found = await read<{ messages?: Summary[] }>(api, "/api/v1/search", {
    query: `to:"${address}"`,
    limit: SEARCH_LIMIT,
  });
  const links: string[] = [];
  for (const summary of found.messages ?? []) {
    const link = findLink(await read<Message>(api, `/api/v1/message/${summary.ID}`), prefix);
    if (link !== undefined) {
      links.push(link);
    }
  }
  return links;
}

/**
 * Waits until at least `count` emails to the address with a link with the given prefix are there, and returns them, the
 * newest first; the search skips other emails.
 */
export async function mailsWithLinkTo(address: string, prefix: string, count: number): Promise<Message[]> {
  const api = await mailbox();
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const found = await read<{ messages?: Summary[] }>(api, "/api/v1/search", {
      query: `to:"${address}"`,
      limit: SEARCH_LIMIT,
    });
    const matching: Message[] = [];
    for (const summary of found.messages ?? []) {
      const message = await read<Message>(api, `/api/v1/message/${summary.ID}`);
      if (findLink(message, prefix) !== undefined) {
        matching.push(message);
      }
    }
    if (matching.length >= count) {
      return matching;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`No ${count} email(s) to ${address} with a link to ${prefix} after ${TIMEOUT_MS} ms`);
}

/** Waits for the newest email to the address with a link with the given prefix; the search skips other emails. */
export async function mailWithLinkTo(address: string, prefix: string): Promise<Message> {
  const [latest] = await mailsWithLinkTo(address, prefix, 1);
  if (latest === undefined) {
    throw new Error(`No email to ${address} with a link to ${prefix}`);
  }
  return latest;
}

/** The first link of an email that matches the given prefix. */
export function linkIn(message: Message, prefix: string): string {
  const link = findLink(message, prefix);
  if (!link) {
    throw new Error(`Email "${message.Subject}" contains no link to ${prefix}`);
  }
  return link;
}
