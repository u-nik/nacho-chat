import { type APIRequestContext, request } from "@playwright/test";

// Das lokale Postfach (Mailpit) nimmt jede E-Mail des Clusters an. Die Tests lesen daraus, was eine Person
// in ihrem Postfach fände.
const MAIL_ORIGIN = process.env.NACHO_E2E_MAIL_ORIGIN ?? "https://mail.nacho.localhost:8443";
const POLL_INTERVAL_MS = 250;
const TIMEOUT_MS = 15_000;
// So viele der jüngsten E-Mails an eine Adresse sieht sich die Suche nach einem Link an.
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
    throw new Error(`Postfach antwortet mit ${response.status()}`);
  }
  return (await response.json()) as T;
}

function findLink(message: Message, prefix: string): string | undefined {
  return message.Text.split(/\s+/).find((word) => word.startsWith(prefix));
}

/** Die Links auf den angegebenen Anfang aus den jüngsten E-Mails an die Adresse, der jüngste zuerst; wartet nicht. */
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
 * Wartet, bis mindestens `count` E-Mails an die Adresse mit einem Link auf den angegebenen Anfang vorliegen, und
 * liefert sie, die jüngste zuerst; andere übergeht die Suche.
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
  throw new Error(`Keine ${count} E-Mail(s) an ${address} mit einem Link auf ${prefix} nach ${TIMEOUT_MS} ms`);
}

/** Wartet auf die jüngste E-Mail an die Adresse mit einem Link auf den angegebenen Anfang; andere übergeht die Suche. */
export async function mailWithLinkTo(address: string, prefix: string): Promise<Message> {
  const [latest] = await mailsWithLinkTo(address, prefix, 1);
  if (latest === undefined) {
    throw new Error(`Keine E-Mail an ${address} mit einem Link auf ${prefix}`);
  }
  return latest;
}

/** Der erste Link einer E-Mail, der auf den angegebenen Anfang passt. */
export function linkIn(message: Message, prefix: string): string {
  const link = findLink(message, prefix);
  if (!link) {
    throw new Error(`E-Mail „${message.Subject}“ enthält keinen Link auf ${prefix}`);
  }
  return link;
}
