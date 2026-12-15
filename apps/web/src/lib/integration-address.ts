import { lengthOf } from "./text.ts";

// The address of a system of the Space that the server calls, a command's or an event subscription's (3.10, 3.26):
// absolute, http or https, without credentials or fragment, at most maxLength characters.
export function integrationAddressProblem(url: string, maxLength: number): "required" | "too_long" | "invalid" | null {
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
  // An empty fragment ("…/#") is none, for the server as here.
  return scheme && address.hostname !== "" && !credentials && address.hash === "" ? null : "invalid";
}
