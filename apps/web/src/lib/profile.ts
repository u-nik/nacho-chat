import type { Account, ProfileDraft, Schema } from "../types/index.ts";
import { trimSpace } from "./text.ts";

export function profileDraft(account: Account): ProfileDraft {
  return { name: account.name, locale: account.locale };
}

// Nur was sich geändert hat, geht an den Server.
export function profileUpdate(changes: Partial<ProfileDraft>): Schema<"AccountUpdate"> {
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.locale === undefined ? {} : { locale: changes.locale }),
  };
}
