import type { Account, ProfileDraft, Schema } from "../types/index.ts";
import { trimSpace } from "./text.ts";

export function profileDraft(account: Account): ProfileDraft {
  return {
    name: account.name,
    locale: account.locale,
    notifyBrowser: account.notifications.browser,
    notifyPush: account.notifications.push,
    notifyEmail: account.notifications.email,
  };
}

// Nur was sich geändert hat, geht an den Server.
export function profileUpdate(changes: Partial<ProfileDraft>): Schema<"AccountUpdate"> {
  const notifications = {
    ...(changes.notifyBrowser === undefined ? {} : { browser: changes.notifyBrowser }),
    ...(changes.notifyPush === undefined ? {} : { push: changes.notifyPush }),
    ...(changes.notifyEmail === undefined ? {} : { email: changes.notifyEmail }),
  };
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.locale === undefined ? {} : { locale: changes.locale }),
    ...(Object.keys(notifications).length === 0 ? {} : { notifications }),
  };
}
