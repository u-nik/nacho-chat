import { lengthOf } from "./text.ts";

type AddressProblem = "required" | "too_long" | "invalid" | null;

// The address of a system of the Space that the server calls, a command's or an event subscription's (3.10, 3.26): a
// page's address (webAddressProblem) without a fragment, which no server sees.
export function integrationAddressProblem(url: string, maxLength: number): AddressProblem {
  // An empty fragment ("…/#") is none, for the server as here.
  return webAddressProblem(url, maxLength) ?? (new URL(url).hash === "" ? null : "invalid");
}

// The address of a page: absolute, http or https, without credentials, at most maxLength characters.
export function webAddressProblem(url: string, maxLength: number): AddressProblem {
  if (url === "") {
    return "required";
  }
  if (lengthOf(url) > maxLength) {
    return "too_long";
  }
  // As the server reads it: "https:host" and a backslash in the host are no address there, though the browser makes
  // one of them.
  const host = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1];
  if (host === undefined || host.includes("\\")) {
    return "invalid";
  }
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return "invalid";
  }
  const scheme = address.protocol === "http:" || address.protocol === "https:";
  const credentials = address.username !== "" || address.password !== "";
  return scheme && address.hostname !== "" && !credentials ? null : "invalid";
}
