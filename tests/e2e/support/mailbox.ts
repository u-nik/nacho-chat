import { type APIRequestContext, request } from "@playwright/test";

// Das lokale Postfach (Mailpit) nimmt jede E-Mail des Clusters an. Die Tests lesen daraus, was eine Person
// in ihrem Postfach fände.
const MAIL_ORIGIN = process.env.NACHO_E2E_MAIL_ORIGIN ?? "https://mail.nacho.localhost:8443";
const POLL_INTERVAL_MS = 250;
const TIMEOUT_MS = 15_000;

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

/** Wartet auf die jüngste E-Mail an die Adresse und liefert ihren Text. */
export async function latestMailTo(address: string): Promise<Message> {
  const api = await mailbox();
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await api.get("/api/v1/search", { params: { query: `to:"${address}"`, limit: 1 } });
    if (!response.ok()) {
      throw new Error(`Postfach antwortet mit ${response.status()}`);
    }
    const found = (await response.json()) as { messages?: Summary[] };
    const id = found.messages?.[0]?.ID;
    if (id) {
      const message = await api.get(`/api/v1/message/${id}`);
      if (!message.ok()) {
        throw new Error(`Postfach antwortet mit ${message.status()}`);
      }
      return (await message.json()) as Message;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Keine E-Mail an ${address} nach ${TIMEOUT_MS} ms`);
}

/** Der erste Link einer E-Mail, der auf den angegebenen Anfang passt. */
export function linkIn(message: Message, prefix: string): string {
  const link = message.Text.split(/\s+/).find((word) => word.startsWith(prefix));
  if (!link) {
    throw new Error(`E-Mail „${message.Subject}“ enthält keinen Link auf ${prefix}`);
  }
  return link;
}
