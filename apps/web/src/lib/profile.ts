import type { Account, ProfileDraft, Schema } from "../types/index.ts";
import { trimSpace } from "./text.ts";

export function profileDraft(account: Account): ProfileDraft {
  return {
    name: account.name,
    locale: account.locale,
    notifyBrowser: account.notifications.browser,
    notifyPush: account.notifications.push,
    notifyEmail: account.notifications.email,
    // A pod of an earlier release does not name it: then it is off.
    notifySound: account.notifications.sound ?? false,
  };
}

// Only what has changed goes to the server.
export function profileUpdate(changes: Partial<ProfileDraft>): Schema<"AccountUpdate"> {
  const notifications = {
    ...(changes.notifyBrowser === undefined ? {} : { browser: changes.notifyBrowser }),
    ...(changes.notifyPush === undefined ? {} : { push: changes.notifyPush }),
    ...(changes.notifyEmail === undefined ? {} : { email: changes.notifyEmail }),
    ...(changes.notifySound === undefined ? {} : { sound: changes.notifySound }),
  };
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.locale === undefined ? {} : { locale: changes.locale }),
    ...(Object.keys(notifications).length === 0 ? {} : { notifications }),
  };
}
