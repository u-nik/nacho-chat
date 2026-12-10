import type { HotkeyGroup, HotkeyId } from "@/constants/hotkeys";
import type { FieldErrorCode, KnownErrorCode } from "@/lib/api/errors";
import type { RefusalReason } from "@/lib/attachments";
import type { LoginFailedReason } from "@/lib/auth";
import type { ChannelField, ChannelLock } from "@/lib/channels";
import type { Waiting } from "@/lib/conversations";
import type { EmojiGroup } from "@/lib/emoji";
import type { Trigger } from "@/lib/mentions";
import type { NotificationAccess, PushState } from "@/lib/notifications";
import type { ConnectionStatus } from "@/lib/realtime/store";
import type {
  ConversationKind,
  LocaleSetting,
  MemberStatus,
  NotificationLevel,
  PresenceStatus,
  Role,
  SearchLanguage,
} from "@/types";

const plural = new Intl.PluralRules("de");
const days = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tage`);
// Nach „nach“ steht der Dativ.
const afterDays = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tagen`);
const unread = (count: number) =>
  plural.select(count) === "one" ? `${count} ungelesene Nachricht` : `${count} ungelesene Nachrichten`;
const mentions = (count: number) => (plural.select(count) === "one" ? `${count} Erwähnung` : `${count} Erwähnungen`);
const members = (count: number) => (plural.select(count) === "one" ? `${count} Mitglied` : `${count} Mitglieder`);
const reactions = (count: number) => (plural.select(count) === "one" ? `${count} Reaktion` : `${count} Reaktionen`);
const replies = (count: number) => (plural.select(count) === "one" ? `${count} Antwort` : `${count} Antworten`);
const files = (count: number) => (plural.select(count) === "one" ? `${count} Datei` : `${count} Dateien`);
const hits = (count: number) => `${count} Treffer`;
const threadsWithReplies = (count: number) =>
  plural.select(count) === "one" ? `${count} Thread mit neuen Antworten` : `${count} Threads mit neuen Antworten`;

// Warum sich ein Feld im Formular eines Channels nicht bedienen lässt.
function channelLock(field: ChannelField, lock: ChannelLock): string {
  switch (lock) {
    case "right":
      if (field === "name" || field === "private") {
        return "Das ändern Owner, Admins und wer den Channel angelegt hat.";
      }
      return field === "topic" || field === "description"
        ? "Das ändern die Mitglieder des Channels sowie Owner und Admins."
        : "Das legen Owner und Admins fest.";
    case "member":
      return "Privat macht einen Channel nur, wer ihm angehört. Tritt vorher bei.";
    case "archived":
      return "Das geht nicht, solange der Channel archiviert ist.";
    case "private":
      return field === "private"
        ? "Ein privater Channel lässt sich nicht wieder öffentlich machen."
        : "Das geht nur bei einem öffentlichen Channel.";
    case "default":
      return field === "archived"
        ? "Ein Standard-Channel lässt sich nicht archivieren. Nimm ihm zuerst diese Eigenschaft."
        : "Ein Standard-Channel bleibt öffentlich. Nimm ihm zuerst diese Eigenschaft.";
    case "main":
      if (field === "default") {
        return "Der Haupt-Channel ist immer ein Standard-Channel.";
      }
      if (field === "main") {
        return "Haupt-Channel bleibt er, bis du einen anderen dazu machst.";
      }
      return field === "archived"
        ? "Der Haupt-Channel lässt sich nicht archivieren."
        : "Der Haupt-Channel bleibt öffentlich.";
  }
}

export const de = {
  common: {
    cancel: "Abbrechen",
    close: "Schließen",
    save: "Speichern",
    saving: "Wird gespeichert …",
    loadMore: "Weitere laden",
    loadingMore: "Wird geladen …",
    home: "Zur Startseite",
    optional: "optional",
    back: "Zurück",
    exporting: "Wird zusammengestellt …",
    // Die Klasse der Exporte gibt nur alle paar Minuten einen neuen frei, nicht nach einem Moment.
    exportsLimited: "Du hast in kurzer Zeit mehrere Exporte gestartet. Versuche es in ein paar Minuten noch einmal.",
  },
  notifications: {
    region: "Benachrichtigungen",
  },
  signedOut: {
    title: "Du bist abgemeldet",
    text: "Deine Sitzung ist in allen Tabs dieses Browsers beendet.",
    signIn: "Wieder anmelden",
  },
  accountDeleted: {
    title: "Dein Account wird gelöscht",
    text: "Du bist auf allen Geräten abgemeldet. In wenigen Minuten sind deine Anmeldung, dein Profil und deine Mitgliedschaften entfernt. Was du geschrieben hast, bleibt in den Spaces stehen, als „Gelöschter Nutzer“.",
  },
  loginFailed: {
    title: "Anmeldung nicht abgeschlossen",
    reasons: {
      expired: "Die Anmeldung hat zu lange gedauert oder wurde in einem anderen Tab neu begonnen.",
      denied: "Die Anmeldung wurde abgebrochen.",
      unverified: "Deine E-Mail-Adresse ist noch nicht bestätigt. Bitte öffne den Link in der E-Mail von Nacho.",
      unavailable: "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.",
      deleted: "Dieser Account wird gelöscht. Danach kannst du dich mit derselben E-Mail-Adresse neu registrieren.",
      incomplete:
        "Die Anmeldung wurde nicht abgeschlossen. Landest du nach dem Anmelden wieder hier, nimmt dein Browser das Cookie dieser Seite nicht an.",
    } satisfies Record<LoginFailedReason, string>,
    retry: "Erneut anmelden",
    register: "Neu registrieren",
  },
  connection: {
    connecting: "Verbindung wird aufgebaut …",
    open: "Verbunden",
    closed: "Keine Verbindung. Nacho versucht es erneut.",
  } satisfies Record<ConnectionStatus, string>,
  errors: {
    channel_name_taken: "Einen Channel mit diesem Namen gibt es schon.",
    conversation_archived: "Dieser Channel ist archiviert. Hier ändert sich nichts mehr.",
    default_channel: "Das geht nicht, solange der Channel ein Standard-Channel ist.",
    file_not_released: "Diese Datei ist noch nicht freigegeben.",
    forbidden: "Dafür fehlt dir das Recht.",
    insufficient_scope: "Dem Token fehlt dafür die Berechtigung.",
    internal: "Auf dem Server ist ein Fehler aufgetreten.",
    invalid_request: "Die Eingaben wurden nicht angenommen.",
    invitation_gone: "Diese Einladung gilt nicht mehr.",
    invitation_not_for_you: "Diese Einladung ist für eine andere E-Mail-Adresse.",
    last_owner: "Ein Space braucht mindestens einen Owner. Ernenne zuerst einen weiteren.",
    limit_reached: "Eine Grenze ist erreicht. Bitte versuche es später noch einmal.",
    main_channel: "Dem Haupt-Channel gehören alle an. Er lässt sich nicht verlassen.",
    member_deactivated: "Deine Mitgliedschaft in diesem Space ist deaktiviert.",
    name_required: "Bitte gib zuerst deinen Namen an.",
    not_found: "Das gibt es nicht oder nicht mehr.",
    origin_rejected: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.",
    precondition_failed: "Jemand hat das inzwischen geändert. Deine Eingaben sind nicht gespeichert.",
    precondition_required: "Der Stand zum Speichern fehlt. Bitte lade die Seite neu.",
    rate_limited: "Das war zu viel in kurzer Zeit. Bitte warte einen Moment und versuche es dann noch einmal.",
    slug_taken: "Diese Adresse ist schon vergeben.",
    unauthenticated: "Du bist nicht mehr angemeldet.",
    unknown_command: "Diesen Command gibt es nicht. /help zeigt alle.",
    upload_incomplete: "Die Datei ist nicht vollständig angekommen.",
    network: "Der Server ist nicht erreichbar. Bitte prüfe deine Verbindung.",
    timeout: "Der Server hat zu lange nicht geantwortet.",
    unknown: "Etwas ist schiefgegangen.",
  } satisfies Record<KnownErrorCode, string>,
  fieldErrors: {
    required: "Bitte ausfüllen.",
    too_short: "Das ist zu kurz.",
    too_long: "Das ist zu lang.",
    invalid: "Das ist so nicht gültig.",
    reserved: "Dieser Name ist reserviert.",
    not_allowed: "Das ist hier nicht erlaubt.",
  } satisfies Record<FieldErrorCode, string>,
  errorView: {
    retry: "Erneut versuchen",
    reference: (requestId: string) => `Referenz: ${requestId}`,
  },
  notFound: {
    title: "Seite nicht gefunden",
    text: "Unter dieser Adresse gibt es nichts.",
    home: "Zur Startseite",
  },
  noAccess: {
    title: "Kein Zugriff",
    settings: "Die Einstellungen eines Space ändern nur Owner und Admins.",
    invitations: "In diesem Space laden nur Owner und Admins ein.",
    integrations: "Die Bots dieses Space verwalten nur Owner und Admins.",
  },
  loading: "Wird geladen …",
  discard: {
    title: "Eingaben verwerfen?",
    text: "Deine Eingaben sind noch nicht gespeichert.",
    confirm: "Verwerfen",
    cancel: "Weiter bearbeiten",
  },
  leavePage: {
    title: "Seite verlassen?",
    text: "Deine Änderungen sind noch nicht gespeichert.",
    confirm: "Verlassen",
    cancel: "Bleiben",
  },
  dialogFailed: {
    title: "Die Rückfrage konnte nicht angezeigt werden",
    text: "Es wurde nichts geändert. Bitte versuche es noch einmal.",
  },
  conflict: {
    title: "Inzwischen hat jemand anderes gespeichert",
    text: "Deine Eingaben stehen noch im Formular, sind aber nicht gespeichert. Entscheide, wie es weitergeht.",
    discard: "Neuen Stand laden",
    keep: "Meine Änderungen übernehmen",
  },
  form: {
    unsaved: "Ungespeicherte Änderungen",
  },
  shell: {
    spaces: "Spaces",
    createSpace: "Space anlegen",
    invitations: "Offene Einladungen",
    invitationsWithCount: (count: string) => `Offene Einladungen: ${count}`,
    account: "Konto",
    deletedSpace: (name: string) => `${name} (gelöscht)`,
    invitationsFailed: "Offene Einladungen konnten nicht geladen werden.",
    spacesFailed: "Deine Spaces konnten nicht geladen werden.",
    // Ein Space in der Space-Leiste mit dem, was dort wartet (waitingIn).
    waiting: { unread, threads: threadsWithReplies, mentions } satisfies Record<Waiting["kind"], unknown>,
    spaceLabel: (name: string, waiting: readonly string[]) => [name, ...waiting].join(", "),
  },
  accountMenu: {
    signedInAs: "Angemeldet als",
    profile: "Profil",
    signOut: "Abmelden",
    signingOut: "Abmelden …",
  },
  nameGate: {
    title: "Wie heißt du?",
    text: "Unter diesem Namen sehen dich andere in deinen Spaces. Du kannst ihn später im Profil ändern.",
    label: "Name",
    submit: "Weiter",
    signedInAs: (email: string) => `Angemeldet als ${email}`,
  },
  start: {
    pageTitle: "Start",
    title: (name: string) => `Willkommen, ${name}`,
    text: "Du bist noch in keinem Space. Lege einen an oder nimm eine Einladung an.",
    textWithoutCreating:
      "Du bist noch in keinem Space. Auf dieser Installation legen nur ihre Plattform-Admins Spaces an. Nimm eine Einladung an, um einem beizutreten.",
    create: "Space anlegen",
    invitations: "Offene Einladungen",
  },
  createSpace: {
    title: "Space anlegen",
    description: "Ein Space ist der gemeinsame Ort für ein Team, mit eigenen Mitgliedern und Channels.",
    name: "Name",
    namePlaceholder: "z. B. Team Nacho",
    slug: "Adresse",
    slugHint: (path: string) => `Erreichbar unter ${path}. Die Adresse lässt sich später nicht ändern.`,
    slugErrors: (min: number, max: number): Record<FieldErrorCode | "taken", string> => ({
      required: "Bitte gib eine Adresse an.",
      too_short: `Mindestens ${min} Zeichen.`,
      too_long: `Höchstens ${max} Zeichen.`,
      invalid: "Nur Kleinbuchstaben, Ziffern und Bindestriche, kein Bindestrich am Anfang oder Ende.",
      reserved: "Diese Adresse ist reserviert. Bitte wähle eine andere.",
      not_allowed: "Diese Adresse ist nicht erlaubt.",
      taken: "Diese Adresse ist schon vergeben.",
    }),
    icon: "Icon",
    iconHint: "Ein Emoji. Ohne Icon zeigt Nacho die Initialen des Namens.",
    iconInvalid: "Bitte nur ein Emoji, ohne Buchstaben, Ziffern oder Leerzeichen.",
    pickIcon: (emoji: string) => `Icon ${emoji} wählen`,
    submit: "Space anlegen",
    submitting: "Wird angelegt …",
    limitReached: (perAccount: number, perDay: number) =>
      `Mehr Spaces gehen gerade nicht: höchstens ${perAccount} je Account und ${perDay} neue in 24 Stunden.`,
    created: (name: string) => `${name} ist angelegt`,
  },
  space: {
    notFound: {
      title: "Space nicht gefunden",
      text: "Diesen Space gibt es nicht, oder du bist dort kein Mitglied.",
    },
    deleted: {
      badge: "Gelöscht",
      title: (name: string) => `${name} ist gelöscht`,
      text: (date: string) =>
        `Der Space ist für niemanden mehr nutzbar und wird am ${date} endgültig entfernt. Bis dahin kann jeder Owner ihn wiederherstellen.`,
      restore: "Wiederherstellen",
      restoring: "Wird wiederhergestellt …",
      export: "Vorher exportieren",
      restored: (name: string) => `${name} ist wiederhergestellt`,
      limitReached: (perAccount: number) =>
        `Zum Wiederherstellen fehlt ein freier Platz: Ein Account ist in höchstens ${perAccount} Spaces. Verlasse einen anderen Space und versuche es dann noch einmal.`,
    },
    nav: {
      manage: "Verwaltung",
      members: "Mitglieder",
      invitations: "Einladungen",
      integrations: "Integrationen",
      settings: "Einstellungen",
    },
  },
  sidebar: {
    channels: "Channels",
    directs: "Direktnachrichten",
    noChannels: "Du gehörst noch keinem Channel an.",
    noDirects: "Noch keine Direktnachrichten.",
    unread,
    mentions,
    failed: "Deine Unterhaltungen konnten nicht geladen werden.",
    createChannel: "Channel anlegen",
    browseChannels: "Channels durchstöbern",
    newDirect: "Neue Direktnachricht",
    resize: "Breite der Seitenleiste",
  },
  conversation: {
    channelTitle: (name: string) => `#${name}`,
    kinds: {
      public: "Öffentlicher Channel",
      private: "Privater Channel",
      dm: "Direktnachricht",
      group_dm: "Direktnachricht in der Gruppe",
    } satisfies Record<ConversationKind, string>,
    members,
    archived: "Archiviert",
    inactive: "Nicht mehr alle sind im Space aktiv",
    archivedNotice: {
      title: "Dieser Channel ist archiviert",
      text: "Er lässt sich weiter lesen, nimmt aber keine Nachrichten mehr an.",
    },
    join: {
      title: (name: string) => `Du bist #${name} noch nicht beigetreten`,
      text: "Tritt bei, um den Verlauf zu lesen und mitzuschreiben.",
      submit: "Beitreten",
      submitting: "Wird beigetreten …",
      failed: "Der Beitritt hat nicht geklappt",
    },
    gone: "Diese Unterhaltung gibt es für dich nicht mehr.",
  },
  channel: {
    name: "Name",
    nameHint: "Kleinbuchstaben, Ziffern und Bindestriche. Leerzeichen werden zu Bindestrichen.",
    nameErrors: (max: number): Record<FieldErrorCode | "taken", string> => ({
      required: "Bitte gib einen Namen an.",
      too_short: "Das ist zu kurz.",
      too_long: `Höchstens ${max} Zeichen.`,
      invalid: "Nur Kleinbuchstaben, Ziffern und Bindestriche, und nicht nur Bindestriche.",
      reserved: "Dieser Name ist reserviert. Bitte wähle einen anderen.",
      not_allowed: "Dieser Name ist nicht erlaubt.",
      taken: "Einen Channel mit diesem Namen gibt es schon.",
    }),
    topic: "Thema",
    topicHint: "Eine Zeile, die in der Kopfzeile des Channels steht.",
    description: "Beschreibung",
    descriptionHint: "Wozu der Channel da ist. Das sieht auch, wer noch nicht beigetreten ist.",
    tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
    private: "Privat",
    create: {
      title: "Channel anlegen",
      description: "Ein Channel bündelt die Unterhaltung zu einem Thema.",
      namePlaceholder: "z. B. team-design",
      privateHint:
        "Nur wer hinzugefügt wird, sieht den Channel. Ein privater Channel lässt sich später nicht öffentlich machen.",
      submit: "Channel anlegen",
      submitting: "Wird angelegt …",
      created: (name: string) => `#${name} ist angelegt`,
      limitReached: (perSpace: number) =>
        `Dieser Space hat schon ${perSpace} Channels, archivierte mitgezählt. Ein neuer geht erst, wenn einer gelöscht ist.`,
    },
    browse: {
      title: "Channels",
      description: "Alle öffentlichen Channels dieses Space.",
      search: "Channels suchen",
      searchPlaceholder: "Teil des Namens",
      empty: "In diesem Space gibt es noch keinen öffentlichen Channel.",
      noMatch: (query: string) => `Kein Channel passt zu „${query}“.`,
      joined: "Beigetreten",
      join: "Beitreten",
      joining: "Wird beigetreten …",
      joinChannel: (name: string) => `#${name} beitreten`,
      open: "Öffnen",
      openChannel: (name: string) => `#${name} öffnen`,
      leave: "Verlassen",
      leaving: "Wird verlassen …",
      leaveChannel: (name: string) => `#${name} verlassen`,
    },
    menu: {
      label: (name: string) => `Aktionen für #${name}`,
      settings: "Einstellungen",
      details: "Details",
      members: "Mitglieder",
      leave: "Channel verlassen",
      leaveMain: "Dem Haupt-Channel gehören alle an. Niemand kann ihn verlassen.",
      delete: "Channel löschen",
      deleteDefault: "Ein Standard-Channel lässt sich nicht löschen. Nimm ihm zuerst diese Eigenschaft.",
      deleteMain: "Der Haupt-Channel lässt sich nicht löschen. Mach zuerst einen anderen zum Haupt-Channel.",
    },
    settings: {
      title: (name: string) => `#${name}`,
      description: "Angaben und Eigenschaften dieses Channels.",
      readOnly: "Du kannst an diesem Channel nichts ändern.",
      readOnlyArchived: "Dieser Channel ist archiviert. Zurückholen können ihn Owner und Admins.",
      properties: "Eigenschaften",
      privateHint: "Nur seine Mitglieder sehen den Channel.",
      default: "Standard-Channel",
      defaultHint: "Wer dem Space neu beitritt, gehört ihm von selbst an.",
      addExistingMembers: "Auch alle jetzigen Mitglieder des Space hinzufügen",
      addExistingMembersHint: "Sonst kommen nur dazu, die dem Space künftig beitreten.",
      main: "Haupt-Channel",
      mainHint: "Ihm gehören alle Mitglieder des Space an, und niemand kann ihn verlassen. Hier öffnet der Space.",
      archived: "Archiviert",
      archivedHint: "Der Channel bleibt lesbar, nimmt aber keine Nachrichten mehr an.",
      lock: channelLock,
      saved: "Channel gespeichert",
      confirmMain: {
        title: (name: string) => `#${name} zum Haupt-Channel machen?`,
        text: "Alle Mitglieder des Space werden hinzugefügt, und niemand kann den Channel mehr verlassen. Der bisherige Haupt-Channel bleibt ein Standard-Channel.",
        confirm: "Zum Haupt-Channel machen",
      },
      confirmPrivate: {
        title: (name: string) => `#${name} privat machen?`,
        text: "Nur die jetzigen Mitglieder sehen den Channel dann noch; neue kommen nur dazu, wenn jemand sie hinzufügt. Das lässt sich nicht zurücknehmen.",
        confirm: "Privat machen",
      },
    },
    members: {
      title: (name: string) => `Mitglieder von #${name}`,
      description: "Wer diesem Channel angehört.",
      count: members,
      add: "Hinzufügen",
      main: "Dem Haupt-Channel gehören alle Personen des Space an, ein Bot nur, wenn ihn jemand hinzufügt.",
      remove: (name: string) => `${name} aus dem Channel entfernen`,
      removed: (name: string) => `${name} gehört dem Channel nicht mehr an`,
      removeFailed: "Das Mitglied wurde nicht entfernt",
      confirmRemove: {
        title: (name: string, channel: string) => `${name} aus #${channel} entfernen?`,
        public: "Die Person kann dem Channel wieder beitreten.",
        private: "Die Person sieht den Channel danach nicht mehr, bis jemand sie wieder hinzufügt.",
        confirm: "Entfernen",
      },
      adding: {
        title: "Mitglieder hinzufügen",
        none: "Alle aktiven Mitglieder des Space gehören dem Channel schon an.",
        submit: (count: number) => (count === 0 ? "Hinzufügen" : `${members(count)} hinzufügen`),
        submitting: "Wird hinzugefügt …",
        added: (count: number) => `${members(count)} hinzugefügt`,
        failed: "Nicht alle wurden hinzugefügt",
      },
    },
    leave: {
      confirm: {
        title: (name: string) => `#${name} verlassen?`,
        public: "Du kannst dem Channel jederzeit wieder beitreten.",
        private: "Zurück kommst du nur, wenn dich jemand wieder hinzufügt.",
        archived: "Der Channel ist archiviert. Beitreten kannst du ihm erst wieder, wenn ihn jemand zurückholt.",
        last: "Du bist das letzte Mitglied. Mit dir verschwindet der Channel endgültig, mit allen Nachrichten.",
        confirm: "Verlassen",
      },
      done: (name: string) => `Du hast #${name} verlassen`,
      failed: "Du hast den Channel nicht verlassen",
    },
    delete: {
      confirm: {
        title: (name: string) => `#${name} löschen?`,
        text: (name: string) =>
          `#${name} und alle seine Nachrichten sind danach für alle weg. Das ist endgültig und lässt sich nicht zurücknehmen.`,
        confirm: "Channel löschen",
      },
      done: (name: string) => `#${name} ist gelöscht`,
      failed: "Der Channel wurde nicht gelöscht",
    },
  },
  memberPicker: {
    search: "Personen suchen",
    searchPlaceholder: "Name",
    options: "Personen",
    searching: "Mitglieder werden gesucht …",
    noMatch: "Niemand passt zur Suche.",
  },
  direct: {
    title: "Neue Direktnachricht",
    description: (max: number) => `Wähle eine oder bis zu ${max} Personen aus diesem Space.`,
    none: "Außer dir ist niemand in diesem Space aktiv.",
    selected: (count: number, max: number) => `${count} von ${max} ausgewählt`,
    full: (max: number) => `Mehr als ${max} Personen passen nicht in eine Direktnachricht.`,
    unavailable: "Mindestens eine der gewählten Personen ist in diesem Space nicht mehr aktiv. Bitte wähle neu.",
    submit: "Unterhaltung öffnen",
    submitting: "Wird geöffnet …",
  },
  history: {
    label: (name: string) => `Verlauf: ${name}`,
    empty: {
      title: "Noch keine Nachrichten",
      text: "Schreib die erste.",
    },
    start: "Hier beginnt die Unterhaltung.",
    loadingOlder: "Ältere Nachrichten werden geladen …",
    loadingNewer: "Neuere Nachrichten werden geladen …",
    loadFailed: "Der Verlauf konnte nicht weiter geladen werden.",
    newMessages: "Neue Nachrichten",
    unreadDivider: "Neu",
    announce: (author: string, text: string) => `${author}: ${text}`,
  },
  message: {
    edited: "(bearbeitet)",
    deleted: "Nachricht gelöscht",
    actionsFor: (author: string) => `Aktionen für die Nachricht von ${author}`,
    copyLink: "Link kopieren",
    linkCopied: "Link kopiert",
    copyFailed: "Der Link wurde nicht kopiert",
    copyRefused: "Der Browser hat den Zugriff auf die Zwischenablage abgelehnt.",
    markUnread: "Als ungelesen markieren",
    markUnreadFailed: "Die Nachricht wurde nicht als ungelesen markiert",
    edit: "Bearbeiten",
    editLabel: "Nachricht bearbeiten",
    editHint: "Enter speichert, Umschalt+Enter beginnt eine neue Zeile, Escape bricht ab.",
    editFailed: "Die Nachricht wurde nicht geändert",
    delete: "Löschen",
    deleteFailed: "Die Nachricht wurde nicht gelöscht",
    confirmDelete: {
      title: "Nachricht löschen?",
      own: "Der Text ist sofort für alle weg. Das lässt sich nicht zurücknehmen.",
      other: (author: string) =>
        `Du löschst eine Nachricht von ${author}. Der Text ist sofort für alle weg. Das lässt sich nicht zurücknehmen.`,
      confirm: "Löschen",
    },
    sending: "Wird gesendet …",
    notSent: (reason: string) => `Nicht gesendet: ${reason}`,
    retry: "Erneut versuchen",
    discard: "Verwerfen",
    newTab: "(öffnet in einem neuen Tab)",
    unknownChannel: "unbekannter Channel",
  },
  files: {
    attach: "Dateien anhängen",
    pending: "Angehängte Dateien",
    count: files,
    uploading: (percent: number) => `Wird hochgeladen … ${percent} %`,
    uploaded: "Hochgeladen",
    failed: (reason: string) => `Nicht hochgeladen: ${reason}`,
    // Der Objektspeicher nennt keinen Grund, den die Person lesen könnte.
    refusedByStore: "Der Speicher hat die Datei nicht angenommen.",
    quota: "Der Speicherplatz dieses Space ist voll.",
    uploadsPerHour: (perHour: number) =>
      `Du hast in diesem Space in der letzten Stunde ${perHour} Dateien angemeldet. Versuche es später noch einmal.`,
    retry: "Erneut versuchen",
    remove: (name: string) => `${name} entfernen`,
    refused: {
      empty: (name: string) => `${name} ist leer und wurde nicht angehängt.`,
      too_large: (name: string, limit: string) => `${name} ist größer als ${limit} und wurde nicht angehängt.`,
      too_many: (name: string, limit: number) =>
        `${name} wurde nicht angehängt: An eine Nachricht passen höchstens ${limit} Dateien.`,
    } satisfies Record<RefusalReason, (name: string, limit: never) => string>,
    dismiss: "Hinweis schließen",
    dropHere: "Dateien hier ablegen",
    list: "Dateien",
    scanning: "Wird geprüft …",
    blocked: "Blockiert",
    blockedNotice: (name: string) => `„${name}“ ist blockiert`,
    blockedNoticeUnnamed: "Eine Datei ist blockiert",
    blockedNameMissing: (reason: string) => `Ihr Name ließ sich nicht laden: ${reason}`,
    blockedReason: "Der Virenscan hat darin Schadsoftware gefunden. Niemand kann die Datei abrufen.",
    blockedPending: "Blockiert: Schadsoftware gefunden",
    unscanned: "Nicht geprüft",
    download: (name: string) => `${name} herunterladen`,
    open: (name: string) => `${name} in voller Größe öffnen`,
  },
  emoji: {
    title: "Emoji auswählen",
    search: "Emoji suchen",
    none: "Kein Emoji gefunden.",
    loading: "Emoji werden geladen …",
    groups: {
      0: "Smileys und Emotionen",
      1: "Menschen und Körper",
      3: "Tiere und Natur",
      4: "Essen und Trinken",
      5: "Reisen und Orte",
      6: "Aktivitäten",
      7: "Gegenstände",
      8: "Symbole",
      9: "Flaggen",
    } satisfies Record<EmojiGroup, string>,
  },
  reactions: {
    label: "Reaktionen",
    add: "Reagieren",
    // Die Beschriftung eines Emoji unter einer Nachricht: Der Zustand „gedrückt“ sagt, ob man selbst so reagiert hat.
    toggle: (emoji: string, count: number) => `${emoji}, ${reactions(count)}`,
    show: "Reaktionen anzeigen",
    title: "Reaktionen",
    description: "Wer wie auf die Nachricht reagiert hat.",
    empty: "Auf diese Nachricht hat niemand reagiert.",
    addFailed: "Die Reaktion wurde nicht gespeichert",
    removeFailed: "Die Reaktion wurde nicht entfernt",
    limit: "Mehr verschiedene Emoji nimmt eine Nachricht nicht auf.",
  },
  thread: {
    reply: "Im Thread antworten",
    replies,
    lastReply: (when: string) => `Letzte Antwort ${when}`,
    participants: (names: string) => `Beteiligt: ${names}.`,
    title: "Thread",
    label: (name: string) => `Thread in ${name}`,
    close: "Thread schließen",
    follow: "Folgen",
    following: "Du folgst",
    followHint: "Wer folgt, sieht neue Antworten unter „Threads“.",
    followFailed: "Das Folgen wurde nicht geändert",
    loadOlder: "Ältere Antworten laden",
    loadFailed: "Die Antworten konnten nicht weiter geladen werden.",
    none: "Noch keine Antworten.",
    composer: "Antwort im Thread",
    resize: "Breite der Thread-Spalte",
  },
  threads: {
    title: "Threads",
    description: "Die Threads, denen du folgst; der mit der jüngsten Antwort steht oben.",
    empty: {
      title: "Du folgst noch keinem Thread",
      text: "Wer in einem Thread antwortet oder ihm folgt, findet ihn hier wieder.",
    },
    unread: (count: number) => (plural.select(count) === "one" ? `${count} neue Antwort` : `${count} neue Antworten`),
    unreadTotal: threadsWithReplies,
    failed: "Die Threads konnten nicht geladen werden.",
  },
  search: {
    title: "Suche",
    description: "Nachrichten und Dateinamen aus den Konversationen, denen du angehörst.",
    label: "Wonach suchst du?",
    placeholder: "Wörter aus einer Nachricht oder einem Dateinamen",
    submit: "Suchen",
    tooLong: (max: number) => `Die Suche fasst höchstens ${max} Zeichen.`,
    hint: "Alle Wörter müssen vorkommen, in jeder Form ihres Stamms. Ein Text in Anführungszeichen steht als Wortfolge, „or“ zwischen zwei Wörtern lässt eines genügen, ein Minus vor einem Wort schließt es aus.",
    filters: {
      title: "Suche einengen",
      conversation: "Konversation",
      anyConversation: "Alle Konversationen",
      unknownConversation: "Eine andere Konversation",
      author: "Geschrieben von",
      anyAuthor: "Allen",
      unknownAuthor: "Jemand anderem",
      authorsFailed: "Die Mitglieder für „Geschrieben von“ wurden nicht geladen",
      authorFailed: "Wer unter „Geschrieben von“ gewählt ist, wurde nicht geladen",
      authorSearch: "Verfasser suchen",
      authorSearchPlaceholder: "Name",
      authorsMore: "Es gibt weitere; das Suchfeld grenzt die Auswahl ein.",
      since: "Von",
      until: "Bis",
      hasFile: "Nur Nachrichten mit Datei",
      reset: "Filter zurücksetzen",
    },
    start: {
      title: "Noch keine Suche",
      text: "Gib oben ein, wonach du suchst, und drücke Enter.",
    },
    pending: "Suche läuft …",
    empty: {
      title: (query: string) => `Nichts gefunden für „${query}“`,
      text: "Die Suche findet ganze Wörter, keine Wortteile. Prüfe die Schreibweise oder nimm ein Wort heraus.",
      filtered: "Die Suche ist eingeengt. Ohne Filter gibt es vielleicht Treffer.",
    },
    results: "Treffer",
    count: (count: number, more: boolean) => (more ? `${hits(count)}, weitere folgen` : hits(count)),
    open: "Zur Nachricht",
    inThread: "Antwort in einem Thread",
  },
  composer: {
    label: (name: string) => `Nachricht an ${name}`,
    hint: "Enter sendet, Umschalt+Enter beginnt eine neue Zeile.",
    send: "Senden",
    remaining: (count: number) => `Noch ${count} Zeichen`,
    tooLong: (count: number) => `${count} Zeichen zu viel`,
    emoji: "Emoji einfügen",
    suggestions: {
      label: {
        member: "Mitglieder zum Erwähnen",
        channel: "Channels zum Verweisen",
        emoji: "Emoji",
        command: "Commands",
      } satisfies Record<Trigger["kind"], string>,
      broadcast: {
        channel: "Alle in dieser Konversation",
        here: "Alle, die gerade da sind",
      },
    },
    command: {
      onlyYou: "Nur du siehst das.",
      dismiss: "Antwort ausblenden",
      failed: "Der Command wurde nicht ausgeführt.",
    },
    typing: {
      one: (name: string) => `${name} tippt …`,
      two: (first: string, second: string) => `${first} und ${second} tippen …`,
      three: (first: string, second: string, third: string) => `${first}, ${second} und ${third} tippen …`,
      several: "Mehrere Personen tippen …",
    },
  },
  presence: {
    status: {
      online: "Online",
      away: "Abwesend",
      offline: "Offline",
    } satisfies Record<PresenceStatus, string>,
    own: {
      label: (status: string) => `Dein Status in diesem Space: ${status}`,
      title: "Dein Status in diesem Space",
      active: "Anwesend",
      activeHint: "Online, solange du hier etwas tust",
      away: "Abwesend",
      awayHint: "Bis du es zurücknimmst",
      failed: "Der Status wurde nicht geändert",
    },
  },
  hotkeys: {
    title: "Tastenkürzel",
    description: "Jedes Kürzel lässt sich neu belegen. Die Belegung gilt an diesem Gerät.",
    open: "Tastenkürzel",
    groups: {
      navigation: "Navigation",
      help: "Hilfe",
    } satisfies Record<HotkeyGroup, string>,
    names: {
      "switcher.open": "Schnellwechsler öffnen",
      "conversation.previous": "Vorige Konversation",
      "conversation.next": "Nächste Konversation",
      "conversation.previousUnread": "Vorige ungelesene Konversation",
      "conversation.nextUnread": "Nächste ungelesene Konversation",
      "threads.open": "Threads öffnen",
      "search.open": "Suche öffnen",
      "shortcuts.show": "Tastenkürzel anzeigen",
    } satisfies Record<HotkeyId, string>,
    unbound: "Nicht belegt",
    custom: "Eigene Belegung",
    change: "Ändern",
    changeFor: (name: string) => `Kürzel für „${name}“ ändern`,
    reset: "Zurücksetzen",
    resetFor: (name: string) => `Kürzel für „${name}“ zurücksetzen`,
    cancel: "Abbrechen",
    recording: "Drücke die neue Tastenkombination. Escape bricht ab, die Rücktaste entfernt das Kürzel.",
    conflict: (name: string) => `Schon belegt: ${name}`,
    needsModifier:
      "Ein Kürzel braucht Strg oder die Befehlstaste, damit es beim Schreiben nicht auslöst. Alt genügt nur mit einer Taste, die nichts schreibt, etwa einem Pfeil.",
    rejected: "Diese Tastenkombination lässt sich nicht verwenden.",
  },
  switcher: {
    title: "Schnellwechsler",
    description: "Zu einer Konversation, einer Person oder einem anderen Space wechseln.",
    open: "Wechseln zu …",
    placeholder: "Channel, Person oder Space suchen",
    results: "Ziele",
    empty: "Nichts gefunden",
    searching: "Suche läuft …",
    groups: {
      conversations: "Konversationen",
      people: "Personen",
      channels: "Weitere Channels",
      spaces: "Spaces",
    },
    unread: (count: number) => `${count} ungelesen`,
    mentions,
    directFailed: "Die Direktnachricht wurde nicht geöffnet",
  },
  roles: {
    owner: "Owner",
    admin: "Admin",
    member: "Mitglied",
  } satisfies Record<Role, string>,
  members: {
    title: "Mitglieder",
    description: "Wer zu diesem Space gehört und welche Rolle die Person hat.",
    you: "Du",
    bot: "Bot",
    deletedAccount: "Gelöschter Nutzer",
    status: {
      active: "Aktiv",
      deactivated: "Deaktiviert",
      removed: "Entfernt",
    } satisfies Record<MemberStatus, string>,
    actionsFor: (name: string) => `Aktionen für ${name}`,
    role: "Rolle",
    deactivate: "Deaktivieren",
    activate: "Wieder aktivieren",
    remove: "Aus dem Space entfernen",
    rename: "Anzeigename ändern",
    leave: "Space verlassen",
    confirmRemove: {
      title: (name: string) => `${name} entfernen?`,
      text: "Die Person verliert sofort den Zugang zu diesem Space. Ihre Nachrichten bleiben erhalten.",
      confirm: "Entfernen",
    },
    confirmLeave: {
      title: (space: string) => `${space} verlassen?`,
      text: "Du verlierst den Zugang zu diesem Space. Zurück kommst du nur mit einer neuen Einladung.",
      confirm: "Verlassen",
    },
    confirmDemote: {
      title: (role: string) => `Eigene Rolle auf ${role} herabstufen?`,
      text: "Du gibst damit Rechte in diesem Space ab und kannst sie dir nicht selbst zurückgeben.",
      confirm: "Herabstufen",
    },
    roleChanged: (name: string, role: string) => `${name} ist jetzt ${role}`,
    deactivated: (name: string) => `${name} ist deaktiviert`,
    activated: (name: string) => `${name} ist wieder aktiv`,
    removed: "Das Mitglied ist entfernt",
    left: (space: string) => `Du hast ${space} verlassen`,
    renamed: "Anzeigename gespeichert",
    roleFailed: "Die Rolle wurde nicht geändert",
    statusFailed: "Der Status wurde nicht geändert",
    removeFailed: "Das Mitglied wurde nicht entfernt",
    leaveFailed: "Du hast den Space nicht verlassen",
    displayName: {
      title: "Anzeigename in diesem Space",
      description: (space: string) => `So erscheinst du in ${space}. Ohne Angabe gilt der Name aus deinem Profil.`,
      label: "Anzeigename",
    },
  },
  invitations: {
    title: "Einladungen",
    description: "Lade Personen per E-Mail ein oder teile einen Link.",
    limitReached: (perDay: number) =>
      `In diesem Space wurden in den letzten 24 Stunden schon ${perDay} Einladungen verschickt. Mehr geht erst, wenn die ältesten davon einen Tag zurückliegen.`,
    email: {
      title: "Per E-Mail einladen",
      text: (count: number) =>
        `Die Person bekommt einen Link, der ${days(count)} gilt und nur mit dieser Adresse funktioniert.`,
      label: "E-Mail-Adresse",
      placeholder: "name@beispiel.de",
      invalid: "Bitte gib eine gültige E-Mail-Adresse an.",
      submit: "Einladen",
      sent: (email: string) => `Einladung an ${email} gesendet`,
    },
    link: {
      title: "Einladungslink",
      text: "Wer den Link hat, kann beitreten, bis er abläuft, aufgebraucht ist oder zurückgezogen wird.",
      days: "Gültig für (Tage)",
      daysInvalid: (min: number, max: number) => `Bitte eine ganze Zahl von ${min} bis ${max}.`,
      uses: "Höchstens so oft nutzbar",
      usesHint: "Ohne Angabe unbegrenzt.",
      usesInvalid: (min: number, max: number) => `Bitte eine ganze Zahl von ${min} bis ${max} oder leer lassen.`,
      submit: "Link erzeugen",
      disabled: "Einladungslinks sind für diesen Space abgeschaltet.",
      enable: "In den Einstellungen einschalten",
      created: {
        title: "Dein Einladungslink",
        warning: "Kopiere den Link jetzt. Später lässt er sich nicht mehr anzeigen.",
        label: "Einladungslink",
        copy: "Kopieren",
        copied: "Link kopiert",
        copyFailed: "Kopieren war nicht möglich. Markiere den Link und kopiere ihn von Hand.",
        done: "Fertig",
        missing: "Der Server hat den Link nicht mitgeliefert. Ziehe die Einladung zurück und erzeuge eine neue.",
        pending: "Kopiere zuerst den Link oben oder bestätige ihn mit „Fertig“. Ein neuer Link würde ihn ersetzen.",
        leave: {
          title: "Einladungslink noch nicht kopiert",
          text: "Der Link lässt sich später nicht mehr anzeigen. Verlässt du die Seite, ist er weg.",
          confirm: "Verlassen",
          cancel: "Bleiben",
        },
      },
    },
    list: {
      title: "Offene Einladungen",
      empty: "Zurzeit ist niemand eingeladen.",
      link: "Einladungslink",
      expires: (date: string) => `Gültig bis ${date}`,
      uses: (used: number, max: number | null) => (max === null ? `${used}-mal genutzt` : `${used} von ${max} genutzt`),
      resend: "Erneut senden",
      resent: "Einladung erneut gesendet",
      resendFailed: "Die Einladung wurde nicht erneut gesendet",
      revoke: "Zurückziehen",
      revoked: "Einladung zurückgezogen",
      revokeFailed: "Die Einladung wurde nicht zurückgezogen",
      confirmRevoke: {
        title: "Einladung zurückziehen?",
        text: "Der Link gilt danach nicht mehr. Wer schon beigetreten ist, bleibt Mitglied.",
        confirm: "Zurückziehen",
      },
    },
  },
  settings: {
    title: "Einstellungen",
    description: "Name, Icon und Regeln dieses Space.",
    general: "Allgemein",
    name: "Name",
    icon: "Icon",
    slug: "Adresse",
    slugHint: "Die Adresse steht seit dem Anlegen fest.",
    picture: "Bild als Icon",
    pictureHint: "Hat Vorrang vor dem Emoji. Nacho schneidet es quadratisch zu.",
    rights: "Rechte der Mitglieder",
    switches: {
      membersMayInvite: {
        label: "Mitglieder dürfen einladen",
        hint: "Sonst laden nur Owner und Admins ein.",
      },
      invitationLinksEnabled: {
        label: "Einladungslinks erlauben",
        hint: "Abgeschaltet lassen sich Einladungslinks weder erzeugen noch annehmen.",
      },
      membersMayCreateChannels: {
        label: "Mitglieder dürfen Channels anlegen",
        hint: "Sonst legen nur Owner und Admins Channels an.",
      },
      membersMayMentionChannel: {
        label: "Mitglieder dürfen @channel und @here verwenden",
        hint: "Sonst erwähnen nur Owner und Admins einen ganzen Channel. In Direktnachrichten darf es jede Person.",
      },
      membersMayManageBots: {
        label: "Mitglieder dürfen Bots verwalten",
        hint: "Sonst legen nur Owner und Admins Bots an, entfernen sie und geben ihnen Tokens.",
      },
    },
    search: {
      title: "Suche",
      language: "Suchsprache",
      languageHint:
        "In dieser Sprache bringt die Suche Wörter auf ihren Stamm: „Bericht“ findet dann auch „Berichte“. Nach einem Wechsel dauert es einen Moment, bis sich ältere Nachrichten so finden lassen.",
      languages: { de: "Deutsch", en: "Englisch" } satisfies Record<SearchLanguage, string>,
    },
    saved: "Einstellungen gespeichert",
    export: {
      title: "Export",
      text: "Eine JSON-Datei mit Einstellungen, Mitgliedern und Audit-Protokoll, mit den öffentlichen Channels und den Konversationen, denen du angehörst, samt Nachrichten. Dateien stehen darin als Verweise. Jeder Export steht im Audit-Protokoll.",
      button: "Space exportieren",
    },
    danger: {
      title: "Gefahrenzone",
      deleteTitle: "Space löschen",
      deleteText: (count: number) =>
        `Der Space ist danach für niemanden mehr nutzbar. ${days(count)} lang kann jeder Owner ihn wiederherstellen, dann wird er endgültig entfernt.`,
      deleteButton: "Space löschen …",
      dialog: {
        title: (name: string) => `${name} löschen?`,
        text: (count: number) =>
          `Alle Mitglieder verlieren sofort den Zugang, und alle Owner erfahren es per E-Mail. Nach ${afterDays(count)} wird der Space mit allen Nachrichten und Dateien endgültig entfernt.`,
        confirmLabel: (slug: string) => `Gib zur Bestätigung die Adresse des Space ein: ${slug}`,
        confirm: "Space löschen",
        deleting: "Wird gelöscht …",
      },
      deleted: (name: string) => `${name} ist gelöscht`,
      deleteFailed: "Der Space wurde nicht gelöscht",
    },
  },
  integrations: {
    title: "Integrationen",
    description: "Bots, mit denen Skripte und Dienste über die API in diesem Space handeln.",
    spaceId: "Space-ID",
    spaceIdHint: "Die Pfade der API beginnen mit /api/v1/spaces/ und dieser ID.",
    botId: "Bot-ID",
    bots: {
      title: "Bots",
      text: (max: number) =>
        `Ein Bot ist ein Mitglied ohne Konto mit der Rolle Mitglied. Er sieht nur die Unterhaltungen, denen ihn jemand hinzufügt. Ein Space hat höchstens ${max} Bots.`,
      create: "Bot anlegen",
      empty: "Dieser Space hat noch keine Bots.",
    },
    form: {
      name: "Name",
      description: "Beschreibung",
      descriptionHint: "Wofür der Bot da ist. Alle, die ihn verwalten, sehen sie.",
      tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      create: "Anlegen",
      creating: "Wird angelegt …",
      save: "Speichern",
      saving: "Wird gespeichert …",
    },
    create: {
      title: "Bot anlegen",
      description: "Danach fügst du ihn den Channels hinzu, in denen er handeln soll, und gibst ihm ein Token.",
      created: (name: string) => `Bot ${name} angelegt`,
      limitReached: (max: number) => `Ein Space hat höchstens ${max} Bots. Entferne zuerst einen.`,
    },
    edit: {
      title: (name: string) => `${name} bearbeiten`,
      description: "Name, Beschreibung und Bild des Bots.",
      button: "Bearbeiten",
      saved: "Bot gespeichert",
      picture: "Bild",
      pictureHint: "Erscheint neben allem, was der Bot schreibt. Nacho schneidet es quadratisch zu.",
    },
    remove: {
      button: "Entfernen",
      title: (name: string) => `${name} entfernen?`,
      text: "Seine Tokens gelten sofort nicht mehr, und er verlässt alle Channels. Was er geschrieben hat, bleibt.",
      confirm: "Entfernen",
      removed: (name: string) => `${name} entfernt`,
      failed: "Der Bot wurde nicht entfernt",
    },
    tokens: {
      title: "Tokens",
      empty: "Noch kein Token. Ohne Token kann kein Skript als dieser Bot handeln.",
      create: "Token erzeugen",
      scopes: "Berechtigungen",
      created: (date: string) => `Erzeugt am ${date}`,
      expires: (date: string) => `Läuft ab am ${date}`,
      expired: (date: string) => `Abgelaufen am ${date}`,
      noExpiry: "Läuft nicht ab",
      lastUsed: (date: string) => `Zuletzt benutzt am ${date}`,
      neverUsed: "Noch nie benutzt",
      failed: "Die Tokens ließen sich nicht laden.",
      revoke: "Widerrufen",
      revoked: "Token widerrufen",
      revokeFailed: "Das Token wurde nicht widerrufen",
      confirmRevoke: {
        title: (name: string) => `Token „${name}“ widerrufen?`,
        text: "Wer es benutzt, wird sofort abgewiesen, auch über eine offene Echtzeit-Verbindung.",
        confirm: "Widerrufen",
      },
    },
    token: {
      title: (bot: string) => `Token für ${bot}`,
      description: "Ein Skript schickt das Token im Header „Authorization: Bearer …“ und handelt dann als dieser Bot.",
      name: "Name",
      nameHint: "Wofür das Token ist, damit klar ist, welches man widerruft.",
      scopes: "Berechtigungen",
      scopesHint: "Das Token darf nur, was hier angekreuzt ist, und nur in den Unterhaltungen des Bots.",
      scopesRequired: "Wähle mindestens eine Berechtigung.",
      lifetime: "Gültig",
      lifetimes: { never: "Unbegrenzt", days: (count: number) => `${days(count)}` },
      submit: "Token erzeugen",
      submitting: "Wird erzeugt …",
      limitReached: (max: number) => `Ein Bot hat höchstens ${max} gültige Tokens. Widerrufe zuerst eines.`,
      scope: {
        "spaces:read": "Den Space lesen: Name, Icon, Einstellungen",
        "members:read": "Die Mitgliederliste und den Status der Mitglieder lesen",
        "conversations:read": "Seine Unterhaltungen und die Channels des Space sehen",
        "conversations:write": "Channels anlegen, ändern, beitreten und verlassen, Direktnachrichten öffnen",
        "messages:read":
          "Nachrichten und Threads lesen und durchsuchen, Ereignisse über die Echtzeit-Verbindung empfangen",
        "messages:write": "Nachrichten schreiben, bearbeiten und löschen, Tippen anzeigen",
        "reactions:write": "Reagieren",
        "files:read": "Dateien herunterladen",
        "files:write": "Dateien hochladen und löschen",
      },
      created: {
        title: "Dein neues Token",
        warning: "Kopiere das Token jetzt. Später lässt es sich nicht mehr anzeigen.",
        label: "Token",
        copy: "Kopieren",
        copied: "Token kopiert",
        copyFailed: "Kopieren war nicht möglich. Markiere das Token und kopiere es von Hand.",
        done: "Fertig",
      },
    },
  },
  invitation: {
    title: (space: string) => `Einladung zu ${space}`,
    text: "Du wurdest eingeladen, diesem Space beizutreten.",
    expires: (date: string) => `Die Einladung gilt bis ${date}.`,
    join: "Beitreten",
    joining: "Du trittst bei …",
    joined: (space: string) => `Willkommen in ${space}`,
    alreadyMember: "Du bist schon Mitglied. Einen Moment …",
    problems: {
      gone: {
        title: "Diese Einladung gilt nicht mehr",
        text: "Sie ist abgelaufen, wurde zurückgezogen oder ist aufgebraucht. Bitte die Person, die dich eingeladen hat, um eine neue.",
      },
      notForYou: {
        title: "Diese Einladung ist für eine andere Adresse",
        text: (email: string) =>
          `Du bist als ${email} angemeldet. Die Einladung gilt nur für die Adresse, an die sie geschickt wurde. Melde dich ab, öffne den Link erneut und melde dich mit der eingeladenen Adresse an.`,
      },
      deactivated: {
        title: "Deine Mitgliedschaft ist deaktiviert",
        text: "Ein Admin hat deine Mitgliedschaft in diesem Space deaktiviert. Wende dich an die Admins des Space.",
      },
      notFound: {
        title: "Einladung nicht gefunden",
        text: "Der Link ist unvollständig oder falsch. Öffne ihn am besten direkt aus der E-Mail.",
      },
      limit: {
        title: "Mehr Spaces gehen nicht",
        text: (max: number) =>
          `Ein Account kann in höchstens ${max} Spaces Mitglied sein. Verlasse einen Space, um diesem beizutreten.`,
      },
    },
  },
  picture: {
    choose: "Bild wählen …",
    change: "Anderes Bild …",
    remove: "Bild entfernen",
    saved: "Bild gespeichert",
    removed: "Bild entfernt",
    unreadable: "Diese Datei lässt sich nicht als Bild lesen.",
    refused: "Das Bild wurde nicht angenommen.",
    confirmRemove: {
      avatar: {
        title: "Profilbild entfernen?",
        description: "In allen Spaces stehen dann wieder deine Initialen neben deinem Namen.",
      },
      icon: {
        title: "Icon des Space entfernen?",
        description: "Alle Mitglieder sehen dann sofort wieder das Emoji oder die Initialen des Space.",
      },
      bot: {
        title: "Bild des Bots entfernen?",
        description: "Neben allem, was der Bot geschrieben hat, stehen dann wieder seine Initialen.",
      },
      confirm: "Bild entfernen",
    },
  },
  accountInvitations: {
    title: "Offene Einladungen",
    description: "Einladungen an deine E-Mail-Adresse.",
    empty: "Zurzeit gibt es keine Einladung für dich.",
    invitedBy: (name: string) => `Eingeladen von ${name}`,
    expires: (date: string) => `Gültig bis ${date}`,
    accept: "Beitreten",
    acceptSpace: (space: string) => `${space} beitreten`,
  },
  notify: {
    level: {
      label: (level: string) => `Benachrichtigungen dieser Konversation: ${level}`,
      title: "Benachrichtigen bei",
      levels: {
        all: "Allen Nachrichten",
        mentions: "Nur Erwähnungen",
        muted: "Nichts (stumm)",
      } satisfies Record<NotificationLevel, string>,
      hints: {
        all: "Jede neue Nachricht meldet sich.",
        mentions: "Wenn dich jemand erwähnt, und bei Antworten in Threads, denen du folgst.",
        muted: "Keine Benachrichtigung, auch nicht bei Erwähnungen. Ungelesenes zählt nicht mit.",
      } satisfies Record<NotificationLevel, string>,
      failed: "Die Benachrichtigungen wurden nicht geändert",
      muted: "Stumm",
    },
    profile: {
      title: "Benachrichtigungen",
      text: "Auf welchen Wegen Nacho dich erreicht. Worüber, legst du an jeder Konversation fest.",
      browser: "Im Browser",
      browserHint: "Eine Benachrichtigung, solange Nacho in einem Tab offen ist und du gerade nicht hinsiehst.",
      push: "Web Push",
      pushHint: "Auch wenn kein Tab offen ist, in jedem Browser, in dem du Benachrichtigungen erlaubt hast.",
      email: "E-Mail",
      emailHint:
        "Wenn etwas 15 Minuten ungelesen bleibt und du nicht bei Nacho bist. Die E-Mail nennt, wo etwas wartet, nicht was geschrieben wurde.",
    },
    // Die Benachrichtigung zu einer Nachricht, deren Text gerade nicht zu holen war; denselben Text zeigt der Service Worker (public/sw.js).
    fallback: {
      title: "Nacho",
      body: "Es gibt Neues für dich.",
    },
    device: {
      title: "Dieser Browser",
      text: "Ob ein Browser Benachrichtigungen zeigen darf, entscheidest du in jedem Browser einzeln.",
      access: {
        unsupported: "Dieser Browser kann keine Benachrichtigungen zeigen.",
        default: "Benachrichtigungen sind in diesem Browser noch nicht erlaubt.",
        granted: "Benachrichtigungen sind in diesem Browser erlaubt.",
        denied:
          "Benachrichtigungen sind in diesem Browser blockiert. Erlauben kannst du sie in seinen Einstellungen für diese Seite.",
      } satisfies Record<NotificationAccess, string>,
      allow: "Benachrichtigungen erlauben",
      asking: "Der Browser fragt …",
      push: {
        unsupported: "Web Push: Dieser Browser kann es nicht.",
        off: "Web Push: aus",
        pending: "Web Push: wird eingerichtet …",
        on: "Web Push: eingerichtet",
        unavailable: "Web Push: In dieser Umgebung nicht eingerichtet.",
        refused: "Web Push: Der Push-Dienst dieses Browsers hat die Anmeldung nicht angenommen.",
        failed: "Web Push: Nacho konnte diesen Browser gerade nicht anmelden.",
      } satisfies Record<PushState, string>,
      retry: "Erneut versuchen",
    },
    // Die Leiste über dem Inhalt, solange dieser Browser noch nicht gefragt wurde.
    prompt: {
      label: "Benachrichtigungen erlauben",
      text: "Erlaube Benachrichtigungen, damit Nacho dir Direktnachrichten, Erwähnungen und Antworten meldet, während du woanders bist. Im Profil geht das auch später.",
      allow: "Erlauben",
      dismiss: "Ausblenden",
      allowed: "Benachrichtigungen sind erlaubt",
    },
  },
  profile: {
    title: "Profil",
    description: "Dein Name, deine Sprache und deine Benachrichtigungen gelten in allen Spaces.",
    name: "Name",
    locale: "Sprache",
    locales: {
      auto: "Wie im Browser",
      de: "Deutsch",
      en: "English",
    } satisfies Record<LocaleSetting, string>,
    saved: "Profil gespeichert",
    picture: "Bild",
    pictureHint: "Steht in allen Spaces neben deinem Namen. Nacho schneidet es quadratisch zu.",
    security: {
      title: "Anmeldung und Sicherheit",
      text: "E-Mail-Adresse, Passwort und Zwei-Faktor-Anmeldung verwaltest du auf den Kontoseiten der Anmeldung.",
      email: "E-Mail-Adresse",
      link: "Kontoseiten öffnen",
      newTab: "(öffnet in einem neuen Tab)",
    },
    export: {
      title: "Deine Daten",
      text: "Eine JSON-Datei mit deinem Profil, deinen Anmeldungen und allem, was du in deinen Spaces geschrieben hast. Passwort und Anmeldungen über Google oder Microsoft zeigen die Kontoeinstellungen.",
      button: "Daten herunterladen",
    },
    deletion: {
      title: "Account löschen",
      text: "Entfernt deine Anmeldung, dein Profil und deine Mitgliedschaft in allen Spaces. Das lässt sich nicht rückgängig machen.",
      button: "Account löschen …",
      dialog: {
        title: "Account löschen?",
        text: "Du wirst sofort auf allen Geräten abgemeldet. Deine Nachrichten und Dateien bleiben in den Spaces stehen; statt deines Namens steht dort „Gelöschter Nutzer“.",
        lastOwner:
          "Du bist der einzige Owner dieser Spaces. Ernenne dort zuerst einen weiteren Owner oder lösche den Space, dann kannst du deinen Account löschen.",
        confirmLabel: (email: string) => `Gib zur Bestätigung deine E-Mail-Adresse ein: ${email}`,
        confirm: "Account löschen",
        deleting: "Wird gelöscht …",
      },
    },
  },
};

export type Messages = typeof de;
