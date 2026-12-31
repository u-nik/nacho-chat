import { LIMITS } from "../constants/limits.ts";
import type { Account, Member, ProfileDraft, Schema } from "../types/index.ts";
import { trimSpace } from "./text.ts";
import { displayNameProblem, memberLineProblem } from "./validation.ts";

// What an account starts with, for one that a pod of an earlier release sent: it names no working hours.
const NO_HOURS: Schema<"WorkingHours"> = { enabled: false, weekdays: [], from: "", to: "" };

export function profileDraft(account: Account): ProfileDraft {
  const hours = account.workingHours ?? NO_HOURS;
  return {
    name: account.name,
    locale: account.locale,
    notifyBrowser: account.notifications.browser,
    notifyPush: account.notifications.push,
    notifyEmail: account.notifications.email,
    // A pod of an earlier release does not name it: then it is off.
    notifySound: account.notifications.sound ?? false,
    // Empty as long as the person has chosen none: then the zone follows the browser.
    timeZone: account.timeZoneChosen === true ? (account.timeZone ?? "") : "",
    hoursEnabled: hours.enabled,
    hoursWeekdays: hours.weekdays,
    hoursFrom: hours.from,
    hoursTo: hours.to,
    // Both on by default; a pod of an earlier release does not name them, and then the form does not offer them.
    showLocalTime: account.showLocalTime ?? true,
    showSeen: account.showSeen ?? true,
  };
}

// Only what has changed goes to the server. The days and times of working hours that are off are not shown, and what is
// not shown is not sent. Working hours need a time zone: whoever switches them on without having chosen one goes by the
// one of the browser (`browserZone`), which does not count as chosen.
export function profileUpdate(
  changes: Partial<ProfileDraft>,
  draft: Pick<ProfileDraft, "hoursEnabled" | "timeZone">,
  browserZone: string,
): Schema<"AccountUpdate"> {
  const notifications = {
    ...(changes.notifyBrowser === undefined ? {} : { browser: changes.notifyBrowser }),
    ...(changes.notifyPush === undefined ? {} : { push: changes.notifyPush }),
    ...(changes.notifyEmail === undefined ? {} : { email: changes.notifyEmail }),
    ...(changes.notifySound === undefined ? {} : { sound: changes.notifySound }),
  };
  const workingHours = {
    ...(changes.hoursEnabled === undefined ? {} : { enabled: changes.hoursEnabled }),
    ...(changes.hoursWeekdays === undefined || !draft.hoursEnabled ? {} : { weekdays: changes.hoursWeekdays }),
    ...(changes.hoursFrom === undefined || !draft.hoursEnabled ? {} : { from: changes.hoursFrom }),
    ...(changes.hoursTo === undefined || !draft.hoursEnabled ? {} : { to: changes.hoursTo }),
  };
  const zoneless = draft.timeZone === "" && changes.hoursEnabled === true;
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.locale === undefined ? {} : { locale: changes.locale }),
    ...(Object.keys(notifications).length === 0 ? {} : { notifications }),
    ...(changes.timeZone === undefined || changes.timeZone === "" ? {} : { timeZone: changes.timeZone }),
    ...(zoneless ? { timeZone: browserZone, timeZoneChosen: false } : {}),
    ...(Object.keys(workingHours).length === 0 ? {} : { workingHours }),
    ...(changes.showLocalTime === undefined ? {} : { showLocalTime: changes.showLocalTime }),
    ...(changes.showSeen === undefined ? {} : { showSeen: changes.showSeen }),
  };
}

// The zone the account goes by as long as the person chooses none, once the form is saved: the one it has, which may
// come from another device, or this browser's, where `profileUpdate` sends that or the one it has was chosen.
export function automaticZone(
  account: Pick<Account, "timeZone" | "timeZoneChosen">,
  changes: Pick<Partial<ProfileDraft>, "hoursEnabled">,
  browserZone: string,
): string {
  const kept = account.timeZoneChosen !== true && changes.hoursEnabled !== true;
  return (kept ? account.timeZone : null) ?? browserZone;
}

// What a person says about themselves in one Space ("Your profile in this space").
export type MemberProfileField = "displayName" | "title" | "phone";

export function memberProfileDraft(
  member: Pick<Member, "displayName" | "title" | "phone">,
): Record<MemberProfileField, string> {
  return { displayName: member.displayName, title: member.title ?? "", phone: member.phone ?? "" };
}

// What goes to the server: only what differs from `member`, with which the draft began. What another tab has changed
// since then stays.
export function memberProfileUpdate(
  member: Pick<Member, "displayName" | "title" | "phone">,
  draft: Record<MemberProfileField, string>,
): Partial<Record<MemberProfileField, string>> {
  const displayName = trimSpace(draft.displayName);
  const title = trimSpace(draft.title);
  const phone = trimSpace(draft.phone);
  return {
    ...(displayName === member.displayName ? {} : { displayName }),
    ...(title === (member.title ?? "") ? {} : { title }),
    ...(phone === (member.phone ?? "") ? {} : { phone }),
  };
}

export function memberProfileProblems(
  draft: Record<MemberProfileField, string>,
): Record<MemberProfileField, "too_long" | null> {
  return {
    displayName: displayNameProblem(trimSpace(draft.displayName)),
    title: memberLineProblem(trimSpace(draft.title), LIMITS.memberTitleLength),
    phone: memberLineProblem(trimSpace(draft.phone), LIMITS.memberPhoneLength),
  };
}
