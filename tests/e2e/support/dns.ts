import { type APIRequestContext, expect, request } from "@playwright/test";
import { unique } from "./unique.ts";

// The name server of the local cluster for the zone of the tests (dev/manifests/test-dns.yaml). A test puts records
// there as whoever runs the DNS of a domain would.
const DNS_ORIGIN = process.env.NACHO_E2E_DNS_ORIGIN ?? "https://dns.nacho.localhost:8443";
const ZONE = "nacho.test";

let context: APIRequestContext | undefined;

async function post(path: string, data: Record<string, string>): Promise<void> {
  context ??= await request.newContext({ baseURL: DNS_ORIGIN });
  const response = await context.post(path, { data });
  expect(response.ok(), `the name server of the tests responds with ${response.status()}`).toBe(true);
}

/** A domain that no other test has, below the zone of the tests. */
export function newDomain(): string {
  return `e2e-${unique()}.${ZONE}`;
}

/** Puts a TXT record into the DNS. */
export async function setTextRecord(name: string, value: string): Promise<void> {
  await post("/set-txt", { host: `${name}.`, value });
}
