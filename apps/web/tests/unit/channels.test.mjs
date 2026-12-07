import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  carriedDraft,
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
  leaveWarning,
  normalizeChannelName,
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

test("`addExistingMembers` geht nur neben `default: true` an den Server", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true })), { default: true });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true, addExistingMembers: true })), {
    default: true,
    addExistingMembers: true,
  });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false })), { default: false });
  assert.deepEqual(channelUpdate({ default: false, addExistingMembers: true }), { default: false });
  assert.deepEqual(channelUpdate({ main: true, addExistingMembers: true }), { main: true });
});

test("der Wunsch „alle hinzufügen“ geht auch hinaus, wenn der Channel inzwischen Standard-Channel ist", () => {
  // Nach einem Konflikt ist `default` keine eigene Änderung mehr; ohne `default: true` nähme der Server den Wunsch nicht an, und er ginge still verloren.
  const standard = { ...CHANNEL, isDefault: true };
  assert.deepEqual(channelUpdate(changes(standard, { addExistingMembers: true })), {
    default: true,
    addExistingMembers: true,
  });
  assert.deepEqual(channelUpdate(changes(standard, { addExistingMembers: true, topic: "Neu" })), {
    topic: "Neu",
    default: true,
    addExistingMembers: true,
  });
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

const ALL = { rename: true, describe: true, manage: true, add: true, member: true };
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
  const none = { rename: false, describe: false, manage: false, add: false, member: false };
  const all = locks(none, CHANNEL);
  assert.deepEqual(new Set(Object.values(all)), new Set(["right"]));
  assert.equal(isEditable(all), false);
  // Ein Mitglied des Channels, das ihn nicht angelegt hat: nur Thema und Beschreibung.
  const member = locks({ ...none, describe: true, member: true }, CHANNEL);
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
  const creator = locks({ ...none, describe: true, rename: true, member: true }, CHANNEL);
  assert.equal(creator.name, null);
  assert.equal(creator.private, null);
  assert.equal(creator.archived, "right");
});

test("privat macht einen Channel nur, wer ihm angehört, welche Rolle er auch hat", () => {
  const outside = { ...ALL, member: false };
  const all = locks(outside, CHANNEL);
  assert.equal(all.private, "member");
  // Alles andere bleibt, wie die Rolle es erlaubt.
  assert.deepEqual({ ...all, private: null }, locks(ALL, CHANNEL));
  // Der Grund gilt vor dem Rang des Channels, aber nach dem, was niemand ändern kann.
  assert.equal(locks(outside, { ...CHANNEL, isDefault: true }).private, "member");
  assert.equal(locks(outside, { ...CHANNEL, kind: "private" }).private, "private");
  assert.equal(locks(outside, { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" }).private, "archived");
  // Ohne das Recht nennt das Feld das Recht: Beitreten allein hülfe nicht.
  assert.equal(locks({ ...outside, rename: false }, CHANNEL).private, "right");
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
  const none = { rename: false, describe: false, manage: false, add: false, member: false };
  assert.deepEqual(channelRights(OWNER, CHANNEL), ALL);
  assert.deepEqual(channelRights(ADMIN, OUTSIDE), { ...ALL, member: false });
  assert.deepEqual(channelRights(CREATOR, CHANNEL), { ...ALL, manage: false });
  assert.deepEqual(channelRights(MEMBER, CHANNEL), { ...ALL, rename: false, manage: false });
  assert.deepEqual(channelRights(MEMBER, OUTSIDE), none);
  // Wer den Channel angelegt und verlassen hat, benennt ihn noch um, beschreibt ihn aber nicht mehr.
  assert.deepEqual(channelRights(CREATOR, OUTSIDE), { ...none, rename: true });
  assert.deepEqual(channelRights(OWNER, { ...CHANNEL, kind: "private" }).add, true);
});

const carried = (rights, channel, edit) => carriedDraft(rights, channelDraft(channel), edit);
const ARCHIVED = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
const STANDARD = { ...CHANNEL, isDefault: true };

test("eigene Änderungen gehen auf einen neueren Stand über, soweit er sie zulässt", () => {
  const edit = { name: "neu", topic: "Neues Thema", private: true };
  assert.deepEqual(carried(ALL, CHANNEL, edit), { ...channelDraft(CHANNEL), ...edit });
  assert.deepEqual(carried(ALL, CHANNEL, {}), channelDraft(CHANNEL));
  // Der Channel wurde inzwischen archiviert: Was dort gesperrt ist, fällt weg, statt gesendet zu werden.
  assert.deepEqual(carried(ALL, ARCHIVED, edit), channelDraft(ARCHIVED));
  // Wer ihn im selben Zug zurückholt, behält den Rest: Eine Änderung macht die nächste erst möglich.
  assert.deepEqual(carried(ALL, ARCHIVED, { ...edit, archived: false }), {
    ...channelDraft(ARCHIVED),
    ...edit,
    archived: false,
  });
  // Ein Recht ging verloren: Das Feld zeigt wieder den Stand des Servers.
  assert.deepEqual(carried({ ...ALL, rename: false }, CHANNEL, edit), {
    ...channelDraft(CHANNEL),
    topic: "Neues Thema",
  });
  // Wer dem Channel nicht mehr angehört, macht ihn nicht privat.
  assert.equal(carried({ ...ALL, member: false }, CHANNEL, edit).private, false);
});

test("nach einem Konflikt sperren sich „privat“ und „Standard-Channel“ nicht gegenseitig", () => {
  // Die Person wählte „privat“, jemand anderes machte den Channel inzwischen zum Standard-Channel.
  const privateOnStandard = carried(ALL, STANDARD, { private: true });
  assert.equal(privateOnStandard.private, false);
  assert.equal(privateOnStandard.default, true);
  const after = channelLocks(ALL, channelDraft(STANDARD), privateOnStandard);
  assert.equal(after.private, "default");
  assert.equal(after.default, null);
  // Umgekehrt: Die Person wählte „Standard-Channel“, der Channel ist inzwischen privat.
  const closed = { ...CHANNEL, kind: "private" };
  assert.deepEqual(carried(ALL, closed, { default: true, addExistingMembers: true }), channelDraft(closed));
  // Wer beides selbst will und den Rang dafür abwählt, behält beides.
  assert.deepEqual(carried(ALL, STANDARD, { default: false, private: true }), {
    ...channelDraft(STANDARD),
    default: false,
    private: true,
  });
  assert.deepEqual(carried(ALL, STANDARD, { default: false, archived: true }), {
    ...channelDraft(STANDARD),
    default: false,
    archived: true,
  });
});

test("„alle hinzufügen“ übersteht den Konflikt, solange der Channel Standard-Channel wird oder ist", () => {
  const wish = { default: true, addExistingMembers: true };
  assert.deepEqual(carried(ALL, CHANNEL, wish), { ...channelDraft(CHANNEL), ...wish });
  // Jemand anderes hat ihn inzwischen zum Standard-Channel gemacht: Der Wunsch bleibt und geht hinaus.
  const kept = carried(ALL, STANDARD, changes(CHANNEL, wish));
  assert.deepEqual(kept, { ...channelDraft(STANDARD), addExistingMembers: true });
  assert.deepEqual(channelUpdate(changedFields(channelDraft(STANDARD), kept)), wish);
  // Der Haupt-Channel nimmt ohnehin alle auf, und ohne das Recht bleibt nichts zu wünschen.
  const main = { ...CHANNEL, isDefault: true, isMain: true };
  assert.equal(carried(ALL, main, wish).addExistingMembers, false);
  assert.equal(carried(ALL, CHANNEL, { ...wish, main: true }).addExistingMembers, false);
  assert.equal(carried({ ...ALL, manage: false }, STANDARD, wish).addExistingMembers, false);
  assert.equal(carried(ALL, CHANNEL, { addExistingMembers: true }).addExistingMembers, false);
});

test("ein übertragener Entwurf bleibt, wie er ist, wenn er noch einmal übertragen wird", () => {
  // Das Formular überträgt bei jedem Zeichnen; schwankte das Ergebnis, zeichnete es ohne Ende.
  const edits = [
    { name: "neu" },
    { private: true },
    { default: true },
    { default: false },
    { main: true },
    { archived: true },
    { archived: false },
    { addExistingMembers: true },
  ];
  const combined = edits.flatMap((first) => edits.map((second) => ({ ...first, ...second })));
  const rights = [ALL, { ...ALL, member: false }, { ...ALL, manage: false }, { ...ALL, rename: false, manage: false }];
  const channels = [CHANNEL, STANDARD, ARCHIVED, { ...CHANNEL, kind: "private" }, { ...STANDARD, isMain: true }];
  for (const right of rights) {
    for (const channel of channels) {
      const base = channelDraft(channel);
      for (const edit of combined) {
        const once = carriedDraft(right, base, edit);
        const twice = carriedDraft(right, base, changedFields(base, once));
        assert.deepEqual(twice, once, `${JSON.stringify(right)} ${JSON.stringify(channel)} ${JSON.stringify(edit)}`);
        // Was hinausgeht, nimmt der Server an: mit dem Recht dazu und nie in einer Verbindung, die er ablehnt.
        const update = channelUpdate(changedFields(base, once));
        const sent = (...fields) => fields.some((field) => update[field] !== undefined);
        const where = JSON.stringify({ right, channel, edit, update });
        assert.equal(sent("name", "private") && !right.rename, false, where);
        assert.equal(sent("archived", "default", "main", "addExistingMembers") && !right.manage, false, where);
        assert.equal(sent("private") && (!right.member || once.default || once.main), false, where);
        assert.equal(update.archived === true && (once.default || once.main), false, where);
        assert.equal((update.default === true || sent("main")) && (once.private || once.archived), false, where);
        assert.equal(base.archived && once.archived && Object.keys(update).length > 0, false, where);
      }
    }
  }
});

test("die Rückfrage vor dem Verlassen nennt, was danach nicht mehr geht", () => {
  assert.equal(leaveWarning(CHANNEL), "public");
  assert.equal(leaveWarning(ARCHIVED), "archived");
  assert.equal(leaveWarning({ ...CHANNEL, kind: "private" }), "private");
  assert.equal(leaveWarning({ ...CHANNEL, kind: "private", memberCount: 1 }), "last");
  // Ein öffentlicher Channel verschwindet nicht mit seinem letzten Mitglied.
  assert.equal(leaveWarning({ ...CHANNEL, memberCount: 1 }), "public");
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
