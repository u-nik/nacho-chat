import { LIMITS } from "../constants/limits.ts";
import type { ChannelCreateDraft, ChannelDraft, Conversation, Schema } from "../types/index.ts";
import {
  type ChannelActor,
  canAddToChannel,
  canDescribeChannel,
  canManageChannels,
  canRenameChannel,
} from "./permissions.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";

const LEADING_SPACE = /^\p{White_Space}+/u;
const SPACE = /\p{White_Space}+/gu;

// Tipphilfe für den Namen eines Channels: klein geschrieben, Leerraum wird zum Bindestrich. Mehr schreibt sie nicht um; was dann nicht stimmt, sagt die Prüfung.
export function normalizeChannelName(input: string): string {
  return input.toLowerCase().replace(LEADING_SPACE, "").replace(SPACE, "-");
}

// Woraus ein Channel-Name besteht (apps/server/internal/chat): Kleinbuchstaben, Buchstaben aus Schriften ohne Groß und Klein, Ziffern und der Bindestrich. Was dieser Browser noch nicht kennt (`\p{Cn}`), entscheidet der Server.
const NAME_CHARACTERS = /^[-\p{Ll}\p{Lo}\p{Nd}\p{Cn}]+$/u;
const ONLY_HYPHENS = /^-+$/;

// Erwartet den Namen ohne Leerraum am Rand; die Reihenfolge der Regeln ist die des Servers. Ob der Name vergeben ist, weiß nur er.
export function channelNameProblem(name: string): "required" | "too_long" | "invalid" | null {
  if (name === "") {
    return "required";
  }
  if (lengthOf(name) > LIMITS.channelNameLength) {
    return "too_long";
  }
  return NAME_CHARACTERS.test(name) && !ONLY_HYPHENS.test(name) ? null : "invalid";
}

// Erwartet das Thema ohne Leerraum am Rand. Ob es sich in einer Zeile zeigen lässt, prüft der Server.
export function topicProblem(topic: string): "too_long" | null {
  return lengthOf(topic) > LIMITS.channelTopicLength ? "too_long" : null;
}

export function descriptionProblem(description: string): "too_long" | null {
  return lengthOf(storedText(description)) > LIMITS.channelDescriptionLength ? "too_long" : null;
}

// Was „Channel anlegen“ sendet: Thema und Beschreibung nur, wenn sie etwas enthalten.
export function channelCreate(draft: ChannelCreateDraft): Schema<"ChannelCreate"> {
  const topic = trimSpace(draft.topic);
  const description = storedText(draft.description);
  return {
    name: trimSpace(draft.name),
    private: draft.private,
    ...(topic === "" ? {} : { topic }),
    ...(description === "" ? {} : { description }),
  };
}

export function channelDraft(conversation: Conversation): ChannelDraft {
  return {
    name: conversation.name,
    topic: conversation.topic,
    description: conversation.description,
    private: conversation.kind === "private",
    default: conversation.isDefault,
    main: conversation.isMain,
    archived: conversation.archivedAt !== null,
    addExistingMembers: false,
  };
}

// Eine Eingabe im Formular. Wer den Schritt zum Standard-Channel zurücknimmt, nimmt auch zurück, was ihn nur begleitet.
export function withChannelField<K extends keyof ChannelDraft>(
  draft: ChannelDraft,
  field: K,
  value: ChannelDraft[K],
): ChannelDraft {
  const next = { ...draft, [field]: value };
  return next.default && !next.main ? next : { ...next, addExistingMembers: false };
}

// Nur was sich geändert hat, geht an den Server, und nur in den Verbindungen, die er annimmt: `private` und `main` kennen nur `true`, der Haupt-Channel ist von selbst Standard-Channel, und `addExistingMembers` geht nur neben `default: true`.
export function channelUpdate(changes: Partial<ChannelDraft>): Schema<"ConversationUpdate"> {
  const update: Schema<"ConversationUpdate"> = {};
  if (changes.name !== undefined) {
    update.name = trimSpace(changes.name);
  }
  if (changes.topic !== undefined) {
    update.topic = trimSpace(changes.topic);
  }
  if (changes.description !== undefined) {
    update.description = storedText(changes.description);
  }
  if (changes.private === true) {
    update.private = true;
  }
  if (changes.archived !== undefined) {
    update.archived = changes.archived;
  }
  if (changes.main === true) {
    update.main = true;
  } else if (changes.default === false) {
    update.default = false;
  } else if (changes.addExistingMembers === true) {
    // Der Wunsch gilt auch, wenn der Channel inzwischen Standard-Channel ist; der Server nimmt ihn nur neben `default: true` an.
    update.default = true;
    update.addExistingMembers = true;
  } else if (changes.default === true) {
    update.default = true;
  }
  return update;
}

export interface ChannelRights {
  // Name und „privat“.
  rename: boolean;
  // Thema und Beschreibung.
  describe: boolean;
  // Standard- und Haupt-Channel, archivieren, löschen, Mitglieder herausnehmen.
  manage: boolean;
  // Andere hinzufügen.
  add: boolean;
  // Gehört dem Channel an: Privat macht ihn nur, wer ihn danach noch sieht.
  member: boolean;
}

type ChannelFacts = Pick<Conversation, "kind" | "createdBy" | "membership">;

export function channelRights(actor: ChannelActor, channel: ChannelFacts): ChannelRights {
  const inChannel = channel.membership !== null;
  return {
    rename: canRenameChannel(actor, channel.createdBy),
    describe: canDescribeChannel(actor.role, inChannel),
    manage: canManageChannels(actor.role),
    add: canAddToChannel(actor.role, inChannel, channel.kind === "public"),
    member: inChannel,
  };
}

// Warum sich ein Feld nicht bedienen lässt: Das Recht fehlt, die Person gehört dem Channel nicht an, oder der Channel ist archiviert, privat, Standard- oder Haupt-Channel und der Server lehnte die Änderung deshalb ab.
export type ChannelLock = "right" | "member" | "archived" | "private" | "default" | "main";

export type ChannelField = "name" | "topic" | "description" | "private" | "default" | "main" | "archived";

export type ChannelLocks = Record<ChannelField, ChannelLock | null>;

// Welche Felder des Formulars bedienbar sind: nach den Rechten der Person und nach dem, was der Entwurf gerade verlangt. So lässt sich nur zusammenstellen, was der Server annimmt.
export function channelLocks(rights: ChannelRights, base: ChannelDraft, draft: ChannelDraft): ChannelLocks {
  // Archiviert und nicht zurückgeholt: Der Server nimmt dann nichts als „archiviert“ an.
  const frozen = base.archived && draft.archived;
  const gate = (allowed: boolean, state: ChannelLock | null): ChannelLock | null => {
    if (!allowed) {
      return "right";
    }
    return frozen ? "archived" : state;
  };
  // Standard- oder Haupt-Channel wird nur ein öffentlicher Channel, der nicht archiviert ist.
  const rank = draft.private ? "private" : draft.archived ? "archived" : null;
  // Was einen Channel öffentlich und offen hält: Den Rang des Haupt-Channels nimmt ihm niemand, den des Standard-Channels schon.
  const held = draft.main ? "main" : draft.default ? "default" : null;
  return {
    name: gate(rights.rename, null),
    topic: gate(rights.describe, null),
    description: gate(rights.describe, null),
    // Ein privater Channel wird nie öffentlich, ein Standard-Channel nie privat; privat macht ihn nur, wer ihm angehört.
    private: gate(rights.rename, base.private ? "private" : rights.member ? held : "member"),
    // Der Haupt-Channel ist immer Standard-Channel.
    default: gate(rights.manage, draft.main ? "main" : rank),
    // Den Rang verliert der Haupt-Channel nur an einen anderen.
    main: gate(rights.manage, base.main ? "main" : rank),
    // Zurückholen geht immer; archivieren lässt sich kein Standard-Channel.
    archived: rights.manage ? held : "right",
  };
}

// In dieser Reihenfolge kommen eigene Änderungen auf einen Stand; schließen sich zwei aus, bleibt die frühere.
const CARRIED: ChannelField[] = ["archived", "default", "main", "private", "name", "topic", "description"];

function withChange<K extends ChannelField>(
  draft: ChannelDraft,
  changes: Partial<ChannelDraft>,
  field: K,
): ChannelDraft {
  const value: ChannelDraft[K] | undefined = changes[field];
  return value === undefined ? draft : { ...draft, [field]: value };
}

// Eigene Änderungen auf einem Stand des Channels: Übernommen wird, was sich dort bedienen lässt, der Rest fällt weg. So enthält der Entwurf nichts, was der Server in dieser Verbindung ablehnt, und zwei Schalter sperren sich nicht gegenseitig.
export function carriedDraft(rights: ChannelRights, base: ChannelDraft, changes: Partial<ChannelDraft>): ChannelDraft {
  let draft = base;
  const open = new Set(CARRIED.filter((field) => changes[field] !== undefined));
  for (;;) {
    // Eine Änderung kann die nächste erst möglich machen: Wer einen Channel zurückholt, darf ihn danach auch umbenennen.
    const locks = channelLocks(rights, base, draft);
    const field = CARRIED.find((candidate) => open.has(candidate) && locks[candidate] === null);
    if (field === undefined) {
      break;
    }
    draft = withChange(draft, changes, field);
    open.delete(field);
  }
  // „Alle hinzufügen“ begleitet den Standard-Channel, auch den, der es inzwischen ohne eigenes Zutun ist.
  const everyone =
    changes.addExistingMembers === true &&
    draft.default &&
    !draft.main &&
    channelLocks(rights, base, draft).default === null;
  return { ...draft, addExistingMembers: everyone };
}

export function isEditable(locks: ChannelLocks): boolean {
  return Object.values(locks).some((lock) => lock === null);
}

export interface ChannelMenu {
  // Etwas lässt sich ändern: Der Eintrag heißt „Einstellungen“, sonst „Details“.
  editable: boolean;
  // "main": Den Haupt-Channel verlässt niemand; das Menü sagt es, statt den Eintrag anzubieten.
  leave: "offered" | "main" | "absent";
  // "default" und "main": Ein Standard-Channel lässt sich nicht löschen; das Menü sagt es, statt den Eintrag anzubieten, und was vorher zu tun ist.
  remove: "offered" | "default" | "main" | "absent";
}

type MenuFacts = Pick<Conversation, "kind" | "createdBy" | "membership" | "isMain" | "isDefault" | "archivedAt">;

// Was das Menü einer Konversation anbietet. null: Es gibt keines, bei Direktnachrichten und bei einem Channel, dem man weder angehört noch ihn verwaltet.
export function channelMenu(actor: ChannelActor, conversation: MenuFacts): ChannelMenu | null {
  if (conversation.kind !== "public" && conversation.kind !== "private") {
    return null;
  }
  const rights = channelRights(actor, conversation);
  const member = conversation.membership !== null;
  if (!member && !rights.manage) {
    return null;
  }
  const archived = conversation.archivedAt !== null;
  return {
    editable: rights.manage || (!archived && (rights.rename || rights.describe)),
    leave: !member ? "absent" : conversation.isMain ? "main" : "offered",
    remove: !rights.manage ? "absent" : conversation.isMain ? "main" : conversation.isDefault ? "default" : "offered",
  };
}

export type LeaveWarning = "last" | "private" | "archived" | "public";

// Was die Rückfrage vor dem Verlassen sagt: Mit dem letzten Mitglied verschwindet ein privater Channel, in einen privaten kommt niemand von selbst zurück, in einen archivierten erst, wenn ihn jemand zurückholt.
export function leaveWarning(channel: Pick<Conversation, "kind" | "memberCount" | "archivedAt">): LeaveWarning {
  if (channel.kind === "private") {
    return channel.memberCount <= 1 ? "last" : "private";
  }
  return channel.archivedAt !== null ? "archived" : "public";
}

// Die Suche in „Channels durchstöbern“, wie sie an den Server geht. null: Kein Channel kann passen (länger als jeder Name), der Aufruf entfällt.
export function channelSearch(input: string): string | null {
  const query = trimSpace(input);
  return lengthOf(query) > LIMITS.channelNameLength || query.includes("\0") ? null : query;
}
