import type { components } from "./api/schema";

type SpaceDomain = components["schemas"]["SpaceDomain"];
type SpaceDomainList = components["schemas"]["SpaceDomainList"];
type SpaceDomainCheck = components["schemas"]["SpaceDomainCheck"];

// How a domain of a Space stands (specification 3.34), as its owners see it: `missing` is a proven domain whose record is
// gone and that still lets people in, until `lapsesAt`.
export type DomainStanding = "pending" | "proven" | "missing" | "lapsed";

// The server looks every day, and again within the hour while the DNS gives no answer: two days without finding the
// record are no hiccup. Once it finds the record after so long, it says so (domainUnseen in the package spaces).
const UNCHECKED_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

export function domainStanding(domain: Pick<SpaceDomain, "state" | "missingSince">): DomainStanding {
  return domain.state === "proven" && domain.missingSince !== null ? "missing" : domain.state;
}

// When the record of a proven domain was last found, if the daily look at it has come to nothing for so long that the
// owners should know; otherwise null. A record that is missing says so by itself (`missing`).
export function uncheckedSince(
  domain: Pick<SpaceDomain, "state" | "missingSince" | "lastSeenAt">,
  now: number,
): string | null {
  const { lastSeenAt } = domain;
  return domainStanding(domain) === "proven" && lastSeenAt !== null && now - Date.parse(lastSeenAt) > UNCHECKED_AFTER_MS
    ? lastSeenAt
    : null;
}

// What is left to say of the last check of a domain, beside how the domain stands: that the DNS gave no answer, or that
// the record is not there. Nothing once it was found, be it by a check of another owner at the same moment, and nothing
// once the domain has changed since: then a later check says more.
export function checkRemark(
  domain: SpaceDomain,
  check: SpaceDomainCheck | undefined,
): Exclude<SpaceDomainCheck["result"], "found"> | null {
  if (check === undefined || check.domain.id !== domain.id || check.result === "found") {
    return null;
  }
  if (check.result === "missing" && domainStanding(domain) === "proven") {
    return null;
  }
  const unchanged =
    check.domain.state === domain.state &&
    check.domain.lastSeenAt === domain.lastSeenAt &&
    check.domain.missingSince === domain.missingSince;
  return unchanged ? check.result : null;
}

// Puts a domain in place of the one the list knows; a new one goes at the end, where the server lists it.
export function withDomain(list: SpaceDomainList | undefined, domain: SpaceDomain): SpaceDomainList | undefined {
  if (list === undefined) {
    return list;
  }
  const known = list.items.some((entry) => entry.id === domain.id);
  return {
    ...list,
    items: known ? list.items.map((entry) => (entry.id === domain.id ? domain : entry)) : [...list.items, domain],
  };
}

export function withoutDomain(list: SpaceDomainList | undefined, domainId: string): SpaceDomainList | undefined {
  return list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== domainId) };
}
