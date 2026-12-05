import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  channelCreate,
  channelDraft,
  channelLocks,
  channelMenu,
  channelNameProblem,
  channelRights,
  channelSearch,
  channelUpdate,
  descriptionProblem,
  isEditable,
  normalizeChannelName,
  storedText,
  topicProblem,
  withChannelField,
} from "../../src/lib/channels.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import { trimSpace } from "../../src/lib/text.ts";

// Dieselben Fälle wie `TestChannelNames` des Servers (apps/server/internal/chat/chat_test.go): Wert, wie er ankommt, und der Code, mit dem der Server ihn ablehnt.
const NAME_CASES = [
  ["general", null],
  ["team-42", null],
  ["a", null],
  ["7", null],
  ["-a-", null],
  ["größe-éñ-привет", null],
  ["日本語-한국어-عربي", null],
  ["٣-३", null],
  ["  general\t", null],
  ["ä".repeat(80), null],
  ["a".repeat(81), "too_long"],
  ["", "required"],
  [" \n ", "required"],
  ["---", "invalid"],
  ["General", "invalid"],
  ["Привет", "invalid"],
  ["ǅ", "invalid"],
  ["two words", "invalid"],
  ["a_b", "invalid"],
  ["a.b", "invalid"],
  ["#general", "invalid"],
  ["a/b", "invalid"],
  ["party-🎉", "invalid"],
  ["a\nb", "invalid"],
  ["a\x00b", "invalid"],
  // Kaputte Kodierung: im Browser eine halbe Ersatzzeichenfolge.
  ["a\ud800", "invalid"],
  ["a​b", "invalid"],
  ["a‍b", "invalid"],
  ["ä", "invalid"],
  ["a–b", "invalid"],
  ["ⓐ", "invalid"],
  ["ⅳ", "invalid"],
  ["½", "invalid"],
  ["a", "invalid"],
];

test("ein Channel-Name wird geprüft wie im Server, Regel für Regel", () => {
  for (const [value, code] of NAME_CASES) {
    assert.equal(channelNameProblem(trimSpace(value)), code, JSON.stringify(value));
  }
});

test("die Länge eines Namens zählt Zeichen, und zu lang geht vor ungültig", () => {
  const letter = "𠀀";
  assert.equal(letter.length, 2);
  assert.equal(channelNameProblem(letter.repeat(LIMITS.channelNameLength)), null);
  assert.equal(channelNameProblem(letter.repeat(LIMITS.channelNameLength + 1)), "too_long");
  assert.equal(channelNameProblem("A".repeat(LIMITS.channelNameLength + 1)), "too_long");
});

test("ein Zeichen, das dieser Browser noch nicht kennt, entscheidet der Server", () => {
  // Der Server lehnt U+0378 heute ab; der Client ist nie strenger als ein Server mit neuerem Unicode.
  assert.equal(channelNameProblem("a͸"), null);
});

test("die Tipphilfe schreibt klein und macht aus Leerraum Bindestriche, sonst nichts", () => {
  assert.equal(normalizeChannelName("General"), "general");
  assert.equal(normalizeChannelName("Zwei Worte"), "zwei-worte");
  assert.equal(normalizeChannelName("Team "), "team-");
  assert.equal(normalizeChannelName("a \t b"), "a-b");
  assert.equal(normalizeChannelName("  rand"), "rand");
  assert.equal(normalizeChannelName("ПРИВЕТ Größe"), "привет-größe");
  assert.equal(normalizeChannelName("a_b.c#d"), "a_b.c#d");
  assert.equal(normalizeChannelName("日本語"), "日本語");
  assert.equal(normalizeChannelName(""), "");
});

test("was die Tipphilfe aus Buchstaben, Ziffern und Leerraum macht, besteht die Prüfung", () => {
  for (const typed of ["General", "Team 42", "Ärzte Ohne Grenzen", "ΟΔΟΣ", "R2 D2"]) {
    const name = normalizeChannelName(typed);
    assert.equal(channelNameProblem(trimSpace(name)), null, `${typed} → ${name}`);
  }
});

test("die Tipphilfe ändert nichts an einem Namen, den der Server annimmt", () => {
  for (const [value, code] of NAME_CASES) {
    if (code === null) {
      assert.equal(normalizeChannelName(trimSpace(value)), trimSpace(value), JSON.stringify(value));
    }
  }
});

test("das Thema ist höchstens so lang wie im Vertrag, gezählt in Zeichen", () => {
  assert.equal(topicProblem(""), null);
  assert.equal(topicProblem("🎉".repeat(LIMITS.channelTopicLength)), null);
  assert.equal(topicProblem("a".repeat(LIMITS.channelTopicLength + 1)), "too_long");
});

// Dieselben Fälle wie `TestText` des Servers (apps/server/internal/validate/validate_test.go), soweit sie die gespeicherte Form betreffen.
test("mehrzeiliger Text wird gezählt, wie der Server ihn speichert", () => {
  const cases = [
    ["hello", "hello"],
    ["one\ntwo\n\nfour", "one\ntwo\n\nfour"],
    ["one\r\ntwo\rthree", "one\ntwo\nthree"],
    ["hello \t\n\n ", "hello"],
    ["\n  \n\t\nhello", "hello"],
    ["\n    code\nmore", "    code\nmore"],
    ["a  b\tc", "a  b\tc"],
    ["one  \ntwo", "one  \ntwo"],
    ["", ""],
    [" \r\n\t\n ", ""],
    ["👩‍💻", "👩‍💻"],
  ];
  for (const [value, stored] of cases) {
    assert.equal(storedText(value), stored, JSON.stringify(value));
  }
});

test("die Beschreibung ist höchstens so lang wie im Vertrag, ohne den Leerraum, den der Server entfernt", () => {
  const longest = "a".repeat(LIMITS.channelDescriptionLength);
  assert.equal(descriptionProblem(longest), null);
  assert.equal(descriptionProblem(`\n \n${longest}  \n\n`), null);
  assert.equal(descriptionProblem(`${longest}b`), "too_long");
  assert.equal(descriptionProblem(`${"a".repeat(LIMITS.channelDescriptionLength - 1)}\r\n`), null);
  assert.equal(descriptionProblem(`a${"\n".repeat(LIMITS.channelDescriptionLength - 1)}b`), "too_long");
  assert.equal(descriptionProblem("🎉".repeat(LIMITS.channelDescriptionLength)), null);
});

test("„Channel anlegen“ sendet Thema und Beschreibung nur, wenn sie etwas enthalten", () => {
  assert.deepEqual(channelCreate({ name: " team ", private: false, topic: "  ", description: "\n \n" }), {
    name: "team",
    private: false,
  });
  assert.deepEqual(
    channelCreate({ name: "team", private: true, topic: " Worum es geht ", description: "Eins\r\nZwei \n" }),
    {
      name: "team",
      private: true,
      topic: "Worum es geht",
      description: "Eins\nZwei",
    },
  );
});

const CHANNEL = {
  id: "c1",
  etag: '"1"',
  kind: "public",
  name: "team",
  topic: "Thema",
  description: "Beschreibung",
  isDefault: false,
  isMain: false,
  archivedAt: null,
  createdBy: "m1",
  memberCount: 2,
  participants: [],
  lastSeq: 0,
  membership: { joinedAt: "2026-01-01T00:00:00Z", lastReadSeq: 0, unreadCount: 0 },
  createdAt: "2026-01-01T00:00:00Z",
};

const changes = (channel, edit) => changedFields(channelDraft(channel), { ...channelDraft(channel), ...edit });

test("der Entwurf trägt Angaben und Eigenschaften des Channels nebeneinander", () => {
  assert.deepEqual(channelDraft(CHANNEL), {
    name: "team",
    topic: "Thema",
    description: "Beschreibung",
    private: false,
    default: false,
    main: false,
    archived: false,
    addExistingMembers: false,
  });
  const special = channelDraft({ ...CHANNEL, kind: "private", archivedAt: "2026-01-02T00:00:00Z" });
  assert.equal(special.private, true);
  assert.equal(special.archived, true);
  const main = channelDraft({ ...CHANNEL, isDefault: true, isMain: true });
  assert.equal(main.default, true);
  assert.equal(main.main, true);
});

test("gesendet wird nur, was sich geändert hat, in der Form des Servers", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, {})), {});
  assert.deepEqual(channelUpdate(changes(CHANNEL, { name: " neu " })), { name: "neu" });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { topic: "  " })), { topic: "" });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { description: "\nEins\r\nZwei \n" })), {
    description: "Eins\nZwei",
  });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { name: "neu", topic: "Neues Thema", description: "" })), {
    name: "neu",
    topic: "Neues Thema",
    description: "",
  });
});

test("„privat“ und „Haupt-Channel“ kennen nur den einen Schritt", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { private: true })), { private: true });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, kind: "private" }, { private: false })), {});
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true, isMain: true }, { main: false })), {});
});

test("der Haupt-Channel ist von selbst Standard-Channel: `default` geht dann nie mit", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { main: true })), { main: true });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { main: true, default: true })), { main: true });
  // Wer erst „Standard“ abwählt und dann „Haupt“ wählt, schickte sonst `default: false` mit `main: true`; das lehnt der Server ab.
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, main: true })), {
    main: true,
  });
});

test("`addExistingMembers` begleitet nur den Schritt zum Standard-Channel", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true })), { default: true });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true, addExistingMembers: true })), {
    default: true,
    addExistingMembers: true,
  });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false })), { default: false });
  assert.deepEqual(channelUpdate({ addExistingMembers: true }), {});
  assert.deepEqual(channelUpdate({ default: false, addExistingMembers: true }), { default: false });
  assert.deepEqual(channelUpdate({ main: true, addExistingMembers: true }), { main: true });
});

test("archivieren und zurückholen gehen zusammen mit anderen Änderungen", () => {
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, archived: true })), {
    archived: true,
    default: false,
  });
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(channelUpdate(changes(archived, { archived: false, topic: "Wieder da", default: true })), {
    topic: "Wieder da",
    archived: false,
    default: true,
  });
  assert.deepEqual(channelUpdate(changes(archived, { archived: false, main: true })), { archived: false, main: true });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, private: true })), {
    private: true,
    default: false,
  });
});

test("wer „Standard-Channel“ wieder abwählt, nimmt auch „alle hinzufügen“ zurück", () => {
  const base = channelDraft(CHANNEL);
  let draft = withChannelField(base, "default", true);
  draft = withChannelField(draft, "addExistingMembers", true);
  assert.equal(draft.addExistingMembers, true);
  assert.deepEqual(withChannelField(draft, "default", false), base);
  // Der Haupt-Channel nimmt ohnehin alle auf.
  assert.equal(withChannelField(draft, "main", true).addExistingMembers, false);
  assert.equal(withChannelField(base, "addExistingMembers", true).addExistingMembers, false);
  assert.equal(withChannelField(base, "name", "neu").name, "neu");
});

const ALL = { rename: true, describe: true, manage: true, add: true };
const locks = (rights, channel, edit = {}) =>
  channelLocks(rights, channelDraft(channel), { ...channelDraft(channel), ...edit });

test("wer alles darf, bedient an einem gewöhnlichen Channel jedes Feld", () => {
  assert.deepEqual(locks(ALL, CHANNEL), {
    name: null,
    topic: null,
    description: null,
    private: null,
    default: null,
    main: null,
    archived: null,
  });
});

test("ohne das Recht ist ein Feld gesperrt, gleich in welchem Zustand der Channel ist", () => {
  const none = { rename: false, describe: false, manage: false, add: false };
  const all = locks(none, CHANNEL);
  assert.deepEqual(new Set(Object.values(all)), new Set(["right"]));
  assert.equal(isEditable(all), false);
  // Ein Mitglied des Channels, das ihn nicht angelegt hat: nur Thema und Beschreibung.
  const member = locks({ ...none, describe: true }, CHANNEL);
  assert.deepEqual(member, {
    name: "right",
    topic: null,
    description: null,
    private: "right",
    default: "right",
    main: "right",
    archived: "right",
  });
  assert.equal(isEditable(member), true);
  // Wer ihn angelegt hat, darf dazu umbenennen und privat machen.
  const creator = locks({ ...none, describe: true, rename: true }, CHANNEL);
  assert.equal(creator.name, null);
  assert.equal(creator.private, null);
  assert.equal(creator.archived, "right");
});

test("ein privater Channel bleibt privat und wird weder Standard- noch Haupt-Channel", () => {
  const all = locks(ALL, { ...CHANNEL, kind: "private" });
  assert.equal(all.private, "private");
  assert.equal(all.default, "private");
  assert.equal(all.main, "private");
  assert.equal(all.archived, null);
  // Auch wer ihn gerade erst privat macht, kann ihm im selben Schritt keinen Rang geben.
  const becoming = locks(ALL, CHANNEL, { private: true });
  assert.equal(becoming.private, null);
  assert.equal(becoming.default, "private");
  assert.equal(becoming.main, "private");
});

test("ein Standard-Channel wird weder privat noch archiviert, solange er es ist", () => {
  const standard = { ...CHANNEL, isDefault: true };
  const all = locks(ALL, standard);
  assert.equal(all.private, "default");
  assert.equal(all.archived, "default");
  assert.equal(all.default, null);
  assert.equal(all.main, null);
  // Im selben Schritt abgewählt, geht beides: Der Server nimmt `default: false` mit `private` oder `archived` an.
  const leaving = locks(ALL, standard, { default: false });
  assert.equal(leaving.private, null);
  assert.equal(leaving.archived, null);
  // Wer einen Channel zum Standard-Channel macht, kann ihn nicht zugleich schließen.
  const becoming = locks(ALL, CHANNEL, { default: true });
  assert.equal(becoming.private, "default");
  assert.equal(becoming.archived, "default");
});

test("der Haupt-Channel behält Rang und Eigenschaft, bis ein anderer ihn ablöst", () => {
  const all = locks(ALL, { ...CHANNEL, isDefault: true, isMain: true });
  assert.equal(all.main, "main");
  assert.equal(all.default, "main");
  // Der Grund ist der Rang, nicht die Eigenschaft: Die ließe sich dem Haupt-Channel nicht nehmen.
  assert.equal(all.private, "main");
  assert.equal(all.archived, "main");
  assert.equal(all.name, null);
  // Wer einen Channel zum Haupt-Channel macht, legt damit auch „Standard“ fest.
  const becoming = locks(ALL, CHANNEL, { main: true });
  assert.equal(becoming.main, null);
  assert.equal(becoming.default, "main");
  assert.equal(becoming.private, "main");
  assert.equal(becoming.archived, "main");
});

test("ein archivierter Channel nimmt nur das Zurückholen an; damit zusammen geht alles andere", () => {
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(locks(ALL, archived), {
    name: "archived",
    topic: "archived",
    description: "archived",
    private: "archived",
    default: "archived",
    main: "archived",
    archived: null,
  });
  assert.deepEqual(locks(ALL, archived, { archived: false }), {
    name: null,
    topic: null,
    description: null,
    private: null,
    default: null,
    main: null,
    archived: null,
  });
  // Ohne das Recht zum Zurückholen bleibt nichts zu ändern.
  assert.equal(isEditable(locks({ ...ALL, manage: false }, archived)), false);
  // Wer gerade archiviert, ändert Name und Thema noch mit, gibt aber keinen Rang mehr.
  const archiving = locks(ALL, CHANNEL, { archived: true });
  assert.equal(archiving.name, null);
  assert.equal(archiving.default, "archived");
  assert.equal(archiving.main, "archived");
  assert.equal(archiving.private, null);
});

const OWNER = { memberId: "m9", role: "owner" };
const ADMIN = { memberId: "m8", role: "admin" };
const CREATOR = { memberId: "m1", role: "member" };
const MEMBER = { memberId: "m2", role: "member" };
const OUTSIDE = { ...CHANNEL, membership: null };

test("die Rechte an einem Channel folgen Rolle, Urheberschaft und Mitgliedschaft", () => {
  assert.deepEqual(channelRights(OWNER, CHANNEL), ALL);
  assert.deepEqual(channelRights(ADMIN, OUTSIDE), ALL);
  assert.deepEqual(channelRights(CREATOR, CHANNEL), { rename: true, describe: true, manage: false, add: true });
  assert.deepEqual(channelRights(MEMBER, CHANNEL), { rename: false, describe: true, manage: false, add: true });
  assert.deepEqual(channelRights(MEMBER, OUTSIDE), { rename: false, describe: false, manage: false, add: false });
  // Wer den Channel angelegt und verlassen hat, benennt ihn noch um, beschreibt ihn aber nicht mehr.
  assert.deepEqual(channelRights(CREATOR, OUTSIDE), { rename: true, describe: false, manage: false, add: false });
  assert.deepEqual(channelRights(OWNER, { ...CHANNEL, kind: "private" }).add, true);
});

test("Direktnachrichten haben kein Menü, ein fremder Channel nur für Owner und Admins", () => {
  for (const kind of ["dm", "group_dm"]) {
    assert.equal(channelMenu(OWNER, { ...CHANNEL, kind }), null, kind);
  }
  assert.equal(channelMenu(MEMBER, OUTSIDE), null);
  assert.equal(channelMenu(CREATOR, OUTSIDE), null);
  assert.deepEqual(channelMenu(ADMIN, OUTSIDE), { editable: true, leave: "absent", remove: "offered" });
});

test("das Menü bietet nur an, was die Person darf und der Server annimmt", () => {
  assert.deepEqual(channelMenu(MEMBER, CHANNEL), { editable: true, leave: "offered", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, CHANNEL), { editable: true, leave: "offered", remove: "offered" });
  // Den Haupt-Channel verlässt niemand, einen Standard-Channel löscht niemand.
  const main = { ...CHANNEL, isDefault: true, isMain: true };
  assert.deepEqual(channelMenu(MEMBER, main), { editable: true, leave: "main", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, main), { editable: true, leave: "main", remove: "main" });
  assert.deepEqual(channelMenu(ADMIN, { ...CHANNEL, isDefault: true }), {
    editable: true,
    leave: "offered",
    remove: "default",
  });
  // Archiviert: Mitglieder sehen nur noch die Details, Owner und Admins holen ihn zurück oder löschen ihn.
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(channelMenu(CREATOR, archived), { editable: false, leave: "offered", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, archived), { editable: true, leave: "offered", remove: "offered" });
});

test("das Menü nennt „Einstellungen“ genau dann, wenn das Formular etwas bedienen lässt", () => {
  const channels = [
    CHANNEL,
    OUTSIDE,
    { ...CHANNEL, kind: "private" },
    { ...CHANNEL, isDefault: true },
    { ...CHANNEL, isDefault: true, isMain: true },
    { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" },
    { ...CHANNEL, createdBy: null },
  ];
  for (const actor of [OWNER, ADMIN, CREATOR, MEMBER]) {
    for (const channel of channels) {
      const menu = channelMenu(actor, channel);
      if (menu === null) {
        continue;
      }
      const draft = channelDraft(channel);
      const editable = isEditable(channelLocks(channelRights(actor, channel), draft, draft));
      assert.equal(menu.editable, editable, `${actor.role} ${JSON.stringify(channel)}`);
    }
  }
});

test("die Suche geht ohne Leerraum am Rand an den Server; was länger ist als jeder Name, gar nicht", () => {
  assert.equal(channelSearch("  Team "), "Team");
  assert.equal(channelSearch(""), "");
  assert.equal(channelSearch("a".repeat(LIMITS.channelNameLength)), "a".repeat(LIMITS.channelNameLength));
  assert.equal(channelSearch("𠀀".repeat(LIMITS.channelNameLength)), "𠀀".repeat(LIMITS.channelNameLength));
  assert.equal(channelSearch("a".repeat(LIMITS.channelNameLength + 1)), null);
  assert.equal(channelSearch("a\0b"), null);
});
