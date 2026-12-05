import type { Account, ProfileDraft, Schema } from "../types/index.ts";

export function profileDraft(account: Account): ProfileDraft {
  return { name: account.name, locale: account.locale };
}

// Nur was sich geändert hat, geht an den Server.
export function profileUpdate(changes: Partial<ProfileDraft>): Schema<"AccountUpdate"> {
  return {
    ...(changes.name === undefined ? {} : { name: changes.name.trim() }),
    ...(changes.locale === undefined ? {} : { locale: changes.locale }),
  };
}
