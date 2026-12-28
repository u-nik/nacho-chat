import type { AuditGroup } from "@/constants/audit";
import type { StatusSuggestionKind } from "@/constants/custom-status";
import type { HotkeyGroup, HotkeyId } from "@/constants/hotkeys";
import type { OwnerOnly, PermissionGroup } from "@/constants/roles";
import type { ThemePresetId } from "@/constants/themes";
import type { FieldErrorCode, KnownErrorCode } from "@/lib/api/errors";
import type { RefusalReason } from "@/lib/attachments";
import type { AuditParts } from "@/lib/audit";
import type { LoginFailedReason } from "@/lib/auth";
import type { CallDevice, CallEnd } from "@/lib/call-session";
import type { ChannelField, ChannelLock } from "@/lib/channels";
import type { ConnectEnding, ConnectProblem } from "@/lib/connect-application";
import type { Waiting } from "@/lib/conversations";
import type { CommandPause } from "@/lib/custom-commands";
import type { StatusEnd } from "@/lib/custom-status";
import type { EmojiGroup } from "@/lib/emoji";
import type { DeliveryError, DeliveryOutcome, EventType, SubscriptionState } from "@/lib/event-subscriptions";
import type { ArchiveProblem, ImportNameProblem, LeftOut } from "@/lib/imports";
import type { KeywordProblem } from "@/lib/keywords";
import type { Trigger } from "@/lib/mentions";
import type { NotificationAccess, PushState } from "@/lib/notifications";
import type { DirectChoiceLock } from "@/lib/participants";
import type { AnimationLimit } from "@/lib/picture";
import type { PauseChoice } from "@/lib/quiet";
import type { RoleLock } from "@/lib/roles";
import type { EndProblem, ScheduleProblem } from "@/lib/scheduling";
import type {
  AuditAction,
  ColorScheme,
  ConversationKind,
  EmojiSkinTone,
  LocaleSetting,
  MemberStatus,
  NotificationLevel,
  Permission,
  PresenceStatus,
  Role,
  ScheduledFailure,
  SearchLanguage,
  SpaceImportFailure,
  SpaceImportStatus,
  ThemeColors,
  WorkflowTriggerVariableType,
} from "@/types";

// Was eine Berechtigung einer Rolle erlaubt, und wo nötig ein Hinweis, was sie damit öffnet.
interface PermissionText {
  label: string;
  hint: string;
  note?: string;
}

const plural = new Intl.PluralRules("de");
// Zahlen, die groß werden können, mit Tausenderpunkt.
const number = new Intl.NumberFormat("de");
const days = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tage`);
// Nach „nach“ steht der Dativ.
const afterDays = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tagen`);
const unread = (count: number) =>
  plural.select(count) === "one" ? `${count} ungelesene Nachricht` : `${count} ungelesene Nachrichten`;
const mentions = (count: number) => (plural.select(count) === "one" ? `${count} Erwähnung` : `${count} Erwähnungen`);
const members = (count: number) => (plural.select(count) === "one" ? `${count} Mitglied` : `${count} Mitglieder`);
// Wer weg ist, mit der Rolle des Space, die für die Person galt; `role` ist leer bei einer Rolle, die jeder Space hat.
const withRole = (name: string, role: string) => (role === "" ? name : `${name} mit der Rolle „${role}“`);
const people = (count: number) => (plural.select(count) === "one" ? `${count} Person` : `${count} Personen`);
const guests = (count: number) => (plural.select(count) === "one" ? `${count} Gast` : `${count} Gäste`);
const channels = (count: number) => (plural.select(count) === "one" ? `${count} Channel` : `${count} Channels`);
const groups = (count: number) => (plural.select(count) === "one" ? `${count} Gruppe` : `${count} Gruppen`);
// Was „Hinzufügen“ im Channel aufnimmt: Mitglieder und Gruppen, die es gewählt hat.
const chosen = (memberCount: number, groupCount: number) =>
  [memberCount > 0 ? members(memberCount) : null, groupCount > 0 ? groups(groupCount) : null]
    .filter((part) => part !== null)
    .join(" und ");
// Nachrichten in Mengen, wie ein Import sie bringt.
const manyMessages = (count: number) =>
  plural.select(count) === "one" ? `${number.format(count)} Nachricht` : `${number.format(count)} Nachrichten`;
const reactions = (count: number) => (plural.select(count) === "one" ? `${count} Reaktion` : `${count} Reaktionen`);
const replies = (count: number) => (plural.select(count) === "one" ? `${count} Antwort` : `${count} Antworten`);
const files = (count: number) => (plural.select(count) === "one" ? `${count} Datei` : `${count} Dateien`);
// Wie weit die Uhr einer anderen Person von der eigenen abweicht: „1 Stunde“, „5 Stunden 30 Minuten“.
const clockDifference = (hours: number, minutes: number) =>
  [
    hours === 0 ? null : plural.select(hours) === "one" ? `${hours} Stunde` : `${hours} Stunden`,
    minutes === 0 ? null : plural.select(minutes) === "one" ? `${minutes} Minute` : `${minutes} Minuten`,
  ]
    .filter((part) => part !== null)
    .join(" ");
// Was mit einem Mitglied geht, das entfernt wird oder den Space verlässt: die privaten Channels, zu denen sonst niemand
// gehört.
const deletesPrivateChannels = (count: number) =>
  plural.select(count) === "one"
    ? `Damit wird auch ${count} privater Channel gelöscht, der kein anderes Mitglied hat.`
    : `Damit werden auch ${count} private Channels gelöscht, die kein anderes Mitglied haben.`;
// Was mit einem Mitglied gehen kann, das entfernt wird: die offenen Einladungen, die es erzeugt hat, per E-Mail und als
// Link.
const revokesInvitations = (count: number) =>
  plural.select(count) === "one"
    ? `Auch ${count} offene Einladung dieser Person zurückziehen`
    : `Auch ${count} offene Einladungen und Links dieser Person zurückziehen`;
const hits = (count: number) => `${count} Treffer`;
const entries = (count: number) => (plural.select(count) === "one" ? `${count} Eintrag` : `${count} Einträge`);
// What a GIF may have at most to move as an emoji; the side is in pixels.
interface EmojiAnimationLimits {
  kilobytes: number;
  side: number;
  frames: number;
}

const list = new Intl.ListFormat("de", { style: "long", type: "conjunction" });
const threadsWithReplies = (count: number) =>
  plural.select(count) === "one" ? `${count} Thread mit neuen Antworten` : `${count} Threads mit neuen Antworten`;
const drafts = (count: number) => (plural.select(count) === "one" ? `${count} Entwurf` : `${count} Entwürfe`);
const unreadMentions = (count: number) =>
  plural.select(count) === "one" ? `${count} ungelesene Erwähnung` : `${count} ungelesene Erwähnungen`;
const dueReminders = (count: number) =>
  plural.select(count) === "one" ? `${count} fällige Erinnerung` : `${count} fällige Erinnerungen`;
const scheduledMessages = (count: number) =>
  plural.select(count) === "one" ? `${count} geplante Nachricht` : `${count} geplante Nachrichten`;
// Wie lange Nachrichten bleiben, und ab wann das gilt; leer, wenn sofort.
const kept = (count: number | null) => (count === null ? "unbegrenzt" : days(count));
const fromDay = (date: string) => (date === "" ? "" : `, gültig ab ${date}`);
// Der andere Space eines geteilten Channels im Audit-Protokoll; ein Eintrag ohne seinen Namen nennt keinen.
const toSpace = (space: string) => (space === "" ? "einem anderen Space" : `dem Space ${space}`);
const theSpace = (space: string) => (space === "" ? "Der andere Space" : `Der Space ${space}`);

// Eine Anwendung im Audit-Protokoll, mit dem Host, von dem sie kommt; eine, die die Installation nennt, hat keinen.
const withHost = (application: string, host: string) => (host === "" ? application : `${application} (${host})`);

// Warum eine verbundene Anwendung endete (apps/server/internal/audit); null für einen Grund, den dieser Stand nicht kennt.
function connectionEnd(reason: string): string | null {
  switch (reason) {
    case "disconnected":
      return "Das Mitglied hat sie getrennt";
    case "revoked":
      return "Sie hat ihren Zugriff zurückgegeben";
    case "reused":
      return "Einer ihrer Codes oder Tokens wurde zweimal verwendet";
    case "security":
      return "An der Anmeldung des Accounts hat sich etwas geändert";
    case "account_deleted":
      return "Der Account wurde gelöscht";
    case "expired":
      return "Ihre Zeit ist abgelaufen";
    default:
      return null;
  }
}

// Warum sich ein Feld im Formular eines Channels nicht bedienen lässt.
function channelLock(field: ChannelField, lock: ChannelLock): string {
  switch (lock) {
    case "right":
      if (field === "name" || field === "private") {
        return "Das ändert nur, wer Channels verwalten darf oder diesen angelegt hat.";
      }
      if (field === "postingRestricted" || field === "repliesRestricted") {
        return "Das legt nur fest, wer Channels verwalten darf oder diesen angelegt hat.";
      }
      return field === "topic" || field === "description"
        ? "Das ändern nur Mitglieder des Channels und wer Channels verwalten darf."
        : "Das legt nur fest, wer Channels verwalten darf.";
    case "member":
      return field === "private"
        ? "Privat macht einen Channel nur, wer ihm angehört. Tritt vorher bei."
        : "Wer in einem Channel schreiben darf, legt nur fest, wer ihm angehört. Tritt vorher bei.";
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
    case "guests":
      return "Ein Channel mit Gästen wird erst Haupt-Channel, wenn sie ihn verlassen haben.";
    case "shared":
      if (field === "archived") {
        return "Ein geteilter Channel lässt sich nicht archivieren. Beende zuerst das Teilen.";
      }
      if (field === "main") {
        return "Ein geteilter Channel wird nicht Haupt-Channel. Beende zuerst das Teilen.";
      }
      if (field === "postingRestricted") {
        return "In einem geteilten Channel dürfen alle schreiben. Beende zuerst das Teilen.";
      }
      return field === "default"
        ? "Ein geteilter Channel wird kein Standard-Channel. Beende zuerst das Teilen."
        : "Das geht nicht, solange der Channel geteilt ist.";
    case "open":
      return "Das zählt nur, solange nur bestimmte Personen schreiben dürfen.";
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
  connectApplication: {
    title: "Anwendung verbinden",
    question: (name: string, email: string) => `${name} möchte hier als du handeln, ${email}.`,
    from: "Die Anwendung kommt von",
    // Für eine Anwendung ohne eigene Angaben im Netz, die in den Werten der Installation steht.
    named: "Der Liste des Betreibers dieser Installation",
    back: "Dein Browser geht zurück zu",
    device: (host: string) => `Einem Programm auf diesem Gerät (${host})`,
    deviceWarning:
      "Die Antwort geht an ein Programm auf diesem Gerät, und jedes Programm hier könnte fragen. Erlaube es nur, wenn du das eben selbst gestartet hast.",
    startedByYou: "Erlaube es nur, wenn du das eben selbst in der Anwendung gestartet hast.",
    spaces: "Spaces, die sie erreicht",
    closed: "Für Anwendungen geschlossen, bis ein Owner ihn öffnet.",
    guest: "Du bist hier Gast. Gäste verbinden keine Anwendungen.",
    noneOpen: "Keiner deiner Spaces ist für Anwendungen offen.",
    write: "Darf auch schreiben",
    writeHint:
      "Nachrichten senden und bearbeiten, reagieren und Direktnachrichten beginnen, in deinem Namen. Andere sehen neben deinem Namen „via“ und den Namen der Anwendung. Was andere schreiben, kann eine Anwendung in die Irre führen: Lass das aus, wenn sie nur lesen muss.",
    reads: (name: string) =>
      `Wer ${name} anbietet, erhält, was die Anwendung liest. Sie kann alles lesen, was du in den gewählten Spaces siehst, auch private Channels und Direktnachrichten.`,
    password: "Dein Passwort",
    signInAgain: "Deine Anmeldung ist eine Weile her. Melde dich noch einmal an, dann kannst du es erlauben.",
    signIn: "Anmelden",
    allow: "Erlauben",
    refuse: "Nicht erlauben",
    ends: "Der Zugriff endet nach 30 Tagen ohne Nutzung, spätestens nach 90 Tagen, wenn du dein Passwort änderst, und jederzeit in deinem Profil unter „Verbundene Anwendungen“.",
    signedOut: "Du bist in diesem Browser nicht angemeldet.",
    home: "Zur Startseite",
    problems: {
      request: "Die Anwendung hat eine unvollständige oder ungültige Anfrage geschickt. Beginne dort noch einmal.",
      application:
        "Die Anwendung ließ sich nicht prüfen. Vielleicht sind ihre Angaben gerade nicht erreichbar; versuche es später noch einmal.",
      return_address:
        "Die Anwendung möchte zu einer Adresse zurück, die nicht ihre eigene ist. Es wurde nichts erlaubt.",
      expired: "Diese Anfrage gilt nicht mehr. Beginne in der Anwendung noch einmal.",
      unavailable: "Das hat nicht geklappt. Bitte versuche es in ein paar Minuten noch einmal.",
      wait: "Zu viele Versuche in kurzer Zeit. Warte einen Moment und versuche es dann noch einmal.",
      account:
        "In diesem Browser ist inzwischen ein anderer Account angemeldet. Prüfe, als wer die Anwendung handelt, und entscheide noch einmal.",
      password: "Das Passwort stimmt nicht.",
      password_required: "Gib dein Passwort ein, um das zu erlauben.",
      sign_in: "Deine Anmeldung ist eine Weile her. Melde dich noch einmal an, dann kannst du es erlauben.",
      spaces: "Wähle mindestens einen Space, der für Anwendungen offen ist.",
      limit: "Du hast so viele Anwendungen verbunden wie möglich. Trenne zuerst eine davon in deinem Profil.",
    } satisfies Record<ConnectEnding | ConnectProblem, string>,
  },
  signedOut: {
    title: "Du bist abgemeldet",
    text: "Deine Sitzung ist in allen Tabs dieses Browsers beendet.",
    signIn: "Wieder anmelden",
  },
  accountDeleted: {
    title: "Dein Account wird gelöscht",
    text: "Du bist auf allen Geräten abgemeldet. In wenigen Minuten sind deine Anmeldung, dein Profil und deine Mitgliedschaften entfernt. Was du geschrieben hast, bleibt in den Spaces stehen, als „Gelöschter Nutzer“; nur die Chats mit dir selbst werden gelöscht.",
  },
  loginFailed: {
    title: "Anmeldung nicht abgeschlossen",
    reasons: {
      expired: "Die Anmeldung hat zu lange gedauert oder wurde in einem anderen Tab neu begonnen.",
      denied: "Die Anmeldung wurde abgebrochen.",
      unavailable: "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.",
      deleted: "Dieser Account wird gelöscht. Danach kannst du dich mit derselben E-Mail-Adresse neu registrieren.",
      closed: "Mit dieser E-Mail-Adresse legt hier niemand einen Account an.",
      taken: "Diese Anmeldung ist schon mit einem anderen Account bei Nacho verbunden.",
      no_address:
        "Der Anbieter hat keine E-Mail-Adresse genannt, mit der Nacho dich anmelden kann. Erlaube ihm, sie weiterzugeben, oder melde dich anders an.",
      incomplete:
        "Die Anmeldung wurde nicht abgeschlossen. Landest du nach dem Anmelden wieder hier, nimmt dein Browser das Cookie dieser Seite nicht an.",
    } satisfies Record<LoginFailedReason, string>,
    retry: "Erneut anmelden",
    register: "Neu registrieren",
  },
  signIn: {
    title: "Anmelden",
    email: "E-Mail-Adresse",
    password: "Passwort",
    submit: "Anmelden",
    submitting: "Wird angemeldet …",
    forgot: "Passwort vergessen?",
    refused:
      "Die E-Mail-Adresse oder das Passwort stimmt nicht, oder der Account ist für ein paar Minuten gesperrt. Ist er gesperrt, kannst du dich trotzdem in einem Browser anmelden, in dem du dein Passwort schon benutzt hast, oder über „Passwort vergessen?“ ein neues setzen.",
    noAccount: "Noch keinen Account?",
    register: "Account anlegen",
    passwordSet: "Dein neues Passwort ist gespeichert. Melde dich damit an.",
    passwordRules: (min: number) => `Mindestens ${min} Zeichen, nicht deine E-Mail-Adresse und kein häufiges Passwort.`,
    passwordErrors: {
      too_short: (min: number) =>
        `Das Passwort braucht mindestens ${min} Zeichen. Leerzeichen am Anfang und Ende zählen nicht.`,
      too_long: "Das Passwort ist zu lang.",
      not_allowed: "Das Passwort darf nicht deine E-Mail-Adresse sein.",
      too_common: "Dieses Passwort steht auf Listen häufiger Passwörter. Bitte wähle ein anderes.",
      too_simple:
        "Dieses Passwort ist leicht zu erraten: ein wiederholtes Zeichen, eine Folge wie 1234567890 oder ein Name mit Ziffern.",
    },
    code: {
      title: "Einmalcode eingeben",
      help: "Gib den Code aus deiner Authenticator-App ein. Ohne die App geht auch einer deiner Wiederherstellungscodes.",
      label: "Einmalcode",
      submit: "Bestätigen",
      submitting: "Wird geprüft …",
      back: "« Zurück zur Anmeldung",
      wrong:
        "Der Code stimmt nicht, oder der Account ist für einige Minuten gesperrt. Ist er gesperrt, kannst du dich trotzdem in einem Browser anmelden, in dem du dein Passwort schon benutzt hast, oder nachdem du ein neues gesetzt hast.",
      usePasskey: "Stattdessen einen Passkey nutzen",
      recovery: {
        title: "Wiederherstellungscode eingeben",
        help: "Ohne deinen Passkey meldest du dich mit einem deiner Wiederherstellungscodes an.",
        label: "Wiederherstellungscode",
      },
    },
    passkey: {
      title: "Mit deinem Passkey bestätigen",
      help: "Dein Browser fragt dich nach Fingerabdruck, Gesicht, PIN oder deinem Sicherheitsschlüssel.",
      submit: "Passkey nutzen",
      submitting: "Wartet auf deinen Passkey …",
      useCode: "Stattdessen einen Einmalcode nutzen",
      useRecoveryCode: "Stattdessen einen Wiederherstellungscode nutzen",
      back: "« Zurück zur Anmeldung",
      wrong:
        "Der Passkey wurde nicht angenommen, oder der Account ist für einige Minuten gesperrt. Ist er gesperrt, kannst du dich trotzdem in einem Browser anmelden, in dem du dein Passwort schon benutzt hast, oder nachdem du ein neues gesetzt hast.",
      gone: "Dein Account hat hier keinen Passkey mehr. Geh zurück und melde dich neu an.",
      problems: {
        cancelled:
          "Der Browser hat keinen Passkey geschickt: Es wurde abgebrochen, hat zu lange gedauert, oder auf diesem Gerät liegt keiner.",
        failed: "Der Browser konnte den Passkey nicht nutzen.",
      },
    },
    registration: {
      title: "Account anlegen",
      help: "Wir schicken dir einen Link, mit dem du deine Adresse bestätigst und dein Passwort festlegst.",
      submit: "Link schicken",
      submitting: "Wird geschickt …",
      haveAccount: "Schon einen Account?",
      signIn: "Anmelden",
      closed: "Hier legt sich niemand selbst einen Account an: Wer diese Installation betreibt, legt ihn für dich an.",
      notAllowed: "Mit dieser E-Mail-Adresse legt sich hier niemand einen Account an.",
      captcha: "Prüfung, ob du ein Mensch bist",
      captchaPending: "Die Prüfung läuft …",
      captchaFailed: "Die Prüfung konnte nicht geladen werden. Bitte lade die Seite neu.",
    },
    checkEmail: {
      title: "Schau in dein Postfach",
      registered: (email: string) =>
        `Wir haben eine E-Mail an ${email} geschickt. Öffne den Link darin innerhalb von 30 Minuten, um dein Passwort festzulegen.`,
      reset: (email: string) =>
        `Gibt es zu ${email} einen Account, ist eine E-Mail mit einem Link für ein neues Passwort unterwegs. Er gilt 30 Minuten.`,
      spam: "Keine E-Mail bekommen? Schau auch im Spam-Ordner nach.",
      again: "Erneut senden",
      sentAgain: "Die E-Mail ist noch einmal unterwegs.",
      other: "Andere Adresse verwenden",
    },
    forgotPage: {
      title: "Passwort vergessen",
      help: "Gib die E-Mail-Adresse deines Accounts ein. Wir schicken dir einen Link für ein neues Passwort.",
      submit: "Link schicken",
      submitting: "Wird geschickt …",
      back: "Zurück zur Anmeldung",
    },
    newPassword: {
      createTitle: "Passwort festlegen",
      resetTitle: "Neues Passwort festlegen",
      label: "Neues Passwort",
      submit: "Passwort speichern",
      submitting: "Wird gespeichert …",
      resetNote: "Mit dem neuen Passwort endet jede Anmeldung deines Accounts, auch auf deinen anderen Geräten.",
      missing: "Dieser Link ist unvollständig. Öffne ihn noch einmal aus der E-Mail.",
      requestNew: "Neuen Link anfordern",
      registerAgain: "Noch einmal registrieren",
    },
    providers: {
      or: "Oder melde dich über einen Anbieter an:",
      continueWith: (name: string) => `Weiter mit ${name}`,
      linking: {
        account: (name: string, email: string) =>
          `Zu ${email} gibt es schon einen Account. Um ${name} damit zu verbinden, melde dich hier mit deinem Passwort an, und mit deinem Einmalcode oder Passkey, falls du so etwas nutzt. Falls nicht, verbindet ihn auch der Link, den wir an diese Adresse geschickt haben, wenn du ihn in diesem Browser öffnest.`,
        accountLinkOnly: (name: string, email: string) =>
          `Zu ${email} gibt es schon einen Account. Um ${name} damit zu verbinden, öffne in diesem Browser den Link, den wir an diese Adresse geschickt haben.`,
        confirm: (name: string, email: string) =>
          `Wir haben einen Link an ${email} geschickt. Öffne ihn in diesem Browser, um die Anmeldung mit ${name} abzuschließen.`,
      },
    },
    confirmIdentity: {
      title: "Anmeldung bestätigen",
      existing: (name: string) =>
        `Jemand hat sich über ${name} mit der Adresse dieses Accounts angemeldet. Bestätigst du das, öffnet diese Anmeldung bei ${name} den Account. Bestätige nur, wenn du das warst.`,
      created: (name: string, email: string) =>
        `Jemand hat sich über ${name} mit der Adresse ${email} angemeldet. Bestätigst du das, legt Nacho dafür einen Account an, den diese Anmeldung bei ${name} öffnet. Bestätige nur, wenn du das warst.`,
      provider: "Anbieter",
      identity: "Dort angemeldet als",
      account: "Account bei Nacho",
      newAccount: "Neuer Account bei Nacho",
      elsewhere: "Diese Anmeldung hat nicht in diesem Browser begonnen",
      signedInHere: "Hast du sie nicht selbst in einem anderen Browser begonnen, wähle „Das war ich nicht“.",
      signInFirst: (email: string) =>
        `Warst du das, melde dich hier zuerst am Account ${email} an, oder öffne den Link in dem Browser, in dem sie begonnen hat.`,
      noWayIn:
        "Warst du das, öffne den Link in dem Browser, in dem sie begonnen hat, oder melde dich noch einmal über den Anbieter an.",
      otherBrowser:
        "Warst du das, öffne den Link in dem Browser, in dem sie begonnen hat: Nur dort legt er den Account an. Oder melde dich hier noch einmal über den Anbieter an.",
      signedInAs: (email: string) =>
        `Dieser Browser ist an einem anderen Account angemeldet, ${email}. Eine Anmeldung hier tritt an dessen Stelle.`,
      submit: "Bestätigen",
      submitting: "Wird bestätigt …",
      reject: "Das war ich nicht",
      rejecting: "Wird abgelehnt …",
      rejected: "Der Link gilt nicht mehr, und er hat nichts verbunden.",
      linked: (name: string) => `${name} ist jetzt mit deinem Account verbunden. Melde dich damit an.`,
      linkedHere: (name: string) =>
        `${name} ist jetzt mit deinem Account verbunden. Ab jetzt kannst du dich damit anmelden.`,
      continueWith: (name: string) => `Weiter mit ${name}`,
      open: "Nacho öffnen",
      missing: "Dieser Link ist unvollständig. Öffne ihn noch einmal aus der E-Mail.",
      gone: "Dieser Link gilt nicht mehr: Er wurde schon benutzt oder abgelehnt, seine Zeit ist abgelaufen, oder die Anmeldung gehört inzwischen zu einem anderen Account. Willst du sie noch verbinden, melde dich noch einmal über deinen Anbieter an. Welche Anbieter verbunden sind, zeigen die Einstellungen deines Accounts.",
    },
    confirmEmail: {
      title: "Neue Adresse bestätigen",
      text: "Mit der Bestätigung wird diese Adresse die deines Accounts: für die Anmeldung und für E-Mails von Nacho.",
      submit: "Adresse bestätigen",
      submitting: "Wird bestätigt …",
      done: "Deine neue Adresse gilt ab jetzt. Deine bisherige Adresse hat einen Hinweis darauf bekommen.",
      open: "Nacho öffnen",
      missing: "Dieser Link ist unvollständig. Öffne ihn noch einmal aus der E-Mail.",
      gone: "Dieser Link gilt nicht mehr: Er wurde schon benutzt, seine Zeit ist abgelaufen, oder ein anderer Account nutzt die Adresse inzwischen. In den Einstellungen deines Accounts forderst du einen neuen an.",
    },
  },
  connection: {
    closed: "Keine Verbindung. Nacho versucht es erneut.",
  },
  errors: {
    call_ended: "Dieser Anruf ist beendet. Starte einen neuen, wenn ihr sprechen wollt.",
    call_full: "Dieser Anruf ist voll. Erst wenn jemand geht, kannst du dazukommen.",
    calls_off: "Diese Installation bietet gerade keine Anrufe an.",
    captcha_failed: "Die Prüfung, ob du ein Mensch bist, ist nicht durchgegangen. Bitte versuche es noch einmal.",
    challenge_failed:
      "Die Adresse hat die Challenge nicht beantwortet. Sie muss rechtzeitig mit dem Wert der Challenge antworten.",
    channel_has_guests: "Diesem Channel gehören Gäste an. Haupt-Channel wird er erst, wenn sie ihn verlassen haben.",
    channel_has_members:
      "Zu diesem Channel gehört noch ein aktives Mitglied. Er wird von seinen Mitgliedern verwaltet.",
    channel_name_taken: "Einen Channel mit diesem Namen gibt es schon.",
    channel_shared:
      "Das verträgt sich nicht mit dem Teilen: Ein mit einem anderen Space geteilter Channel wird weder archiviert noch Standard- oder Haupt-Channel, und in ihm dürfen alle schreiben.",
    group_handle_taken: "Eine Gruppe mit diesem Handle gibt es schon.",
    role_name_taken: "Eine Rolle mit diesem Namen gibt es schon.",
    emoji_name_taken: "Ein Emoji mit diesem Namen gibt es in diesem Space schon.",
    command_failed:
      "Das System hinter diesem Command hat keine brauchbare Antwort gegeben. Versuch es später noch einmal oder frag, wer den Command eingerichtet hat.",
    command_name_taken: "Einen Command mit diesem Namen gibt es schon.",
    conversation_archived: "Dieser Channel ist archiviert. Hier ändert sich nichts mehr.",
    action_closed:
      "Diese Buttons nehmen keine Wahl mehr an: Jemand hat schon gewählt, oder sie sind abgelaufen oder geschlossen.",
    domain_taken: "Diese Domain hat der Space schon.",
    default_channel: "Das geht nicht, solange der Channel ein Standard-Channel ist.",
    file_not_released: "Diese Datei ist noch nicht freigegeben.",
    forbidden: "Dafür fehlt dir das Recht. Vielleicht hat sich deine Rolle inzwischen geändert.",
    import_moved_on: "Dieser Import ist inzwischen weiter. Die Seite zeigt, wo er steht.",
    import_running: "In diesem Space läuft schon ein Import. Erst wenn er zu Ende ist, beginnt ein weiterer.",
    insufficient_scope: "Dem Token fehlt dafür die Berechtigung.",
    integrations_off: "Diese Installation ruft gerade keine Systeme von euch auf.",
    internal: "Auf dem Server ist ein Fehler aufgetreten.",
    invalid_credentials:
      "Die E-Mail-Adresse oder das Passwort stimmt nicht, oder der Account ist für ein paar Minuten gesperrt.",
    invalid_request: "Die Eingaben wurden nicht angenommen.",
    invitation_gone: "Diese Einladung gilt nicht mehr.",
    invitation_not_for_you: "Diese Einladung ist für eine andere E-Mail-Adresse.",
    last_owner: "Ein Space braucht mindestens einen Owner. Ernenne zuerst einen weiteren.",
    limit_reached: "Eine Grenze ist erreicht. Bitte versuche es später noch einmal.",
    link_invalid: "Dieser Link gilt nicht mehr: Er wurde schon benutzt, oder seine Zeit ist abgelaufen.",
    link_other_browser:
      "Diese Anmeldung hat in einem anderen Browser begonnen. Melde dich zuerst an dem Account an, um den es geht.",
    main_channel:
      "Dem Haupt-Channel gehören alle Mitglieder an, aber kein Gast. Niemand verlässt ihn, und Gäste kommen nicht hinzu.",
    member_deactivated: "Deine Mitgliedschaft in diesem Space ist deaktiviert.",
    membership_ended:
      "Deine Mitgliedschaft in diesem Space endete, nachdem diese Einladung erstellt wurde. Du brauchst eine neue.",
    member_of_other_space:
      "Die Person ist auch Mitglied des anderen Space und nimmt dort am geteilten Channel teil, nicht hier.",
    message_would_be_empty: "Eine Nachricht behält Text oder mindestens eine Datei. Lösche stattdessen die Nachricht.",
    name_required: "Bitte gib zuerst deinen Namen an.",
    not_found: "Das gibt es nicht oder nicht mehr.",
    origin_rejected: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.",
    posting_restricted: "In diesem Channel dürfen nur bestimmte Personen schreiben, und du gehörst nicht dazu.",
    precondition_failed: "Jemand hat das inzwischen geändert. Deine Eingaben sind nicht gespeichert.",
    precondition_required: "Der Stand zum Speichern fehlt. Bitte lade die Seite neu.",
    rate_limited: "Das war zu viel in kurzer Zeit. Bitte warte einen Moment und versuche es dann noch einmal.",
    reauthentication_required: "Melde dich bitte noch einmal an, um das zu ändern.",
    last_way_in: "Ohne diese Verbindung könntest du dich nicht mehr anmelden. Verbinde zuerst einen anderen Anbieter.",
    sign_in_expired: "Die Anmeldung hat zu lange gedauert. Bitte fang noch einmal an.",
    slug_taken: "Diese Adresse ist schon vergeben.",
    space_purge_started:
      "Der Space wird gerade endgültig entfernt und lässt sich nicht mehr wiederherstellen oder exportieren.",
    storage_occupied: "Der Speicher dieses Space ist voll, bis gelöschte Dateien endgültig entfernt sind.",
    temporarily_unavailable: "Der Server ist gerade stark ausgelastet. Bitte versuche es gleich noch einmal.",
    unauthenticated: "Du bist nicht mehr angemeldet.",
    unknown_command: "Diesen Command gibt es nicht. /help zeigt alle.",
    upload_incomplete: "Die Datei ist nicht vollständig angekommen.",
    webhook_revoked: "Dieser Webhook ist widerrufen. Lege einen neuen an.",
    workflow_bot_gone: "Der Bot dieses Workflows wurde entfernt. Der Workflow läuft nicht mehr.",
    workflow_draft: "Dieser Workflow ist ein Entwurf. Er läuft, sobald er veröffentlicht ist.",
    workflow_failing: "Dieser Workflow wurde abgeschaltet, weil seine Läufe immer wieder fehlschlugen.",
    workflow_newer_version:
      "Dieser Workflow stammt aus einer neueren Version von Nacho. Er läuft, sobald der Server aktualisiert ist.",
    workflow_no_access: "Der Bot dieses Workflows ist nicht mehr in diesem Channel.",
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
    settings: "Deine Rolle erlaubt dir nicht, die Einstellungen dieses Space zu ändern.",
    roles: "Deine Rolle erlaubt dir nicht, dich um die Rollen dieses Space zu kümmern.",
    invitations: "Deine Rolle erlaubt dir nicht, in diesen Space einzuladen.",
    channels: "Gäste sehen nur die Channels, denen sie angehören.",
    groups: "Gäste sehen die Gruppen eines Space nicht.",
    integrations: "Deine Rolle erlaubt dir nicht, die Bots dieses Space zu verwalten.",
    workflows: "Deine Rolle erlaubt dir nicht, die Workflows dieses Space zu verwalten.",
    auditLog: "Deine Rolle erlaubt dir nicht, das Audit-Protokoll dieses Space zu lesen.",
    sharedChannels: "Deine Rolle erlaubt dir nicht, Channels mit anderen Spaces zu teilen.",
    emoji: "Gäste verwenden die Emoji eines Space, verwalten sie aber nicht.",
    imports: "Einen Workspace aus Slack importieren nur Owner.",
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
    navigation: "Navigation",
    // Der Knopf zur Navigation mit dem, was in den Spaces wartet (waitingIn).
    navigationLabel: (waiting: readonly string[]) => ["Navigation öffnen", ...waiting].join(", "),
    // Ein Space in der Space-Leiste mit dem, was dort wartet (waitingIn).
    waiting: { unread, threads: threadsWithReplies, mentions, due: dueReminders } satisfies Record<
      Waiting["kind"],
      unknown
    >,
    spaceLabel: (name: string, waiting: readonly string[]) => [name, ...waiting].join(", "),
  },
  accountMenu: {
    signedInAs: "Angemeldet als",
    profile: "Profil",
    signOut: "Abmelden",
    signingOut: "Abmelden …",
    install: "App installieren",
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
    text: "Du bist noch in keinem Space. Lege einen an oder tritt einem bei, der dich einlädt oder deiner E-Mail-Adresse offensteht.",
    textWithoutCreating:
      "Du bist noch in keinem Space. Auf dieser Installation legen nur ihre Plattform-Admins Spaces an. Du kannst einem beitreten, der dich einlädt oder deiner E-Mail-Adresse offensteht.",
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
      removing:
        "Der Space wird gerade endgültig entfernt. Er lässt sich nicht mehr wiederherstellen und nicht mehr exportieren.",
      restore: "Wiederherstellen",
      restoring: "Wird wiederhergestellt …",
      export: "Vorher exportieren",
      restored: (name: string) => `${name} ist wiederhergestellt`,
      limitReached: (perAccount: number) =>
        `Zum Wiederherstellen fehlt ein freier Platz: Ein Account ist in höchstens ${perAccount} Spaces. Verlasse einen anderen Space und versuche es dann noch einmal.`,
    },
    menu: (name: string) => `${name}, Space-Menü`,
    nav: {
      colors: "Deine Farben in diesem Space",
      notifications: "Benachrichtigungen",
      members: "Mitglieder",
      groups: "Gruppen",
      emoji: "Emoji",
      invitations: "Einladungen",
      integrations: "Integrationen",
      workflows: "Workflows",
      sharedChannels: "Geteilte Channels",
      roles: "Rollen",
      auditLog: "Audit-Protokoll",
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
    newGroup: "Neue Channel-Gruppe",
    sectionFailed: "Der Bereich ließ sich nicht ändern",
    sectionActions: (name: string) => `Aktionen für ${name}`,
    groups: {
      name: "Name der Gruppe",
      emoji: "Emoji für den Namen wählen",
      create: "Anlegen",
      save: "Speichern",
      cancel: "Abbrechen",
      empty:
        "Ziehe Channels und Direktnachrichten hierher oder wähle „In Gruppe verschieben“ im Menü einer Unterhaltung.",
      allChannelsGrouped:
        "Alle deine Channels stehen in Gruppen. Ziehe einen hierher oder wähle „Aus Gruppe entfernen“ in seinem Menü.",
      allDirectsGrouped:
        "Alle deine Direktnachrichten stehen in Gruppen. Ziehe eine hierher oder wähle „Aus Gruppe entfernen“ in ihrem Menü.",
      actions: (name: string) => `Aktionen für die Gruppe ${name}`,
      add: (name: string) => `Unterhaltung zur Gruppe ${name} hinzufügen`,
      nothingToAdd: "Alle deine Unterhaltungen stehen schon in dieser Gruppe.",
      rename: "Umbenennen",
      moveUp: "Nach oben",
      moveDown: "Nach unten",
      delete: "Gruppe löschen",
      deleteConfirm: {
        title: (name: string) => `Gruppe ${name} löschen?`,
        text: "Ihre Channels stehen danach wieder unter „Channels“, ihre Direktnachrichten unter „Direktnachrichten“. Du bleibst in allen.",
        confirm: "Löschen",
      },
      failed: "Die Gruppe ließ sich nicht ändern",
      tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      loadFailed: "Deine Channel-Gruppen konnten nicht geladen werden.",
    },
  },
  markRead: {
    item: "Als gelesen markieren",
    allItem: "Alles als gelesen markieren",
    section: {
      title: (name: string) => `Alles in „${name}“ als gelesen markieren?`,
      text: "Alle Unterhaltungen darin gelten dann als gelesen, auch stumme, samt den Threads, denen du dort folgst. Rückgängig machen lässt sich das nicht.",
    },
    space: {
      title: (name: string) => `Alles in ${name} als gelesen markieren?`,
      text: "Alle Unterhaltungen gelten dann als gelesen, auch stumme, samt allen Threads, denen du folgst, und allen Erwähnungen. Rückgängig machen lässt sich das nicht.",
    },
    failed: "Das Markieren als gelesen hat nicht geklappt",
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
    guests,
    actionsFor: (name: string) => `Aktionen für ${name}`,
    archived: "Archiviert",
    inactive: "Nicht mehr alle sind im Space aktiv",
    archivedNotice: {
      title: "Dieser Channel ist archiviert",
      text: "Er lässt sich weiter lesen, nimmt aber keine Nachrichten mehr an.",
    },
    posting: {
      restricted: "In diesem Channel können nur bestimmte Personen schreiben",
      who: (names: readonly string[], more: boolean) =>
        `Wer schreiben kann: ${list.format(more ? [...names, "andere"] : names)}.`,
      reply: "In Threads kannst du antworten.",
      draft: "Was du geschrieben hast, ist noch da",
      copyDraft: "Text kopieren",
    },
    join: {
      title: (name: string) => `Du bist #${name} noch nicht beigetreten`,
      text: "Tritt bei, um den Verlauf zu lesen und mitzuschreiben.",
      submit: "Beitreten",
      submitting: "Wird beigetreten …",
      failed: "Der Beitritt hat nicht geklappt",
    },
    gone: "Diese Unterhaltung gibt es für dich nicht mehr.",
    // The person's chat with nobody but themselves: its name, what it is for, and its composer.
    own: {
      name: (name: string) => `${name} (du)`,
      title: "Dieser Chat gehört nur dir",
      text: "Halte hier Notizen und To-dos fest oder leg Links und Dateien ab, die du griffbereit haben willst. Außer dir liest hier niemand mit.",
      composer: "Etwas notieren",
    },
    sharedWith: (space: string) => `Geteilt mit ${space}`,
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
      webhooks: "Webhooks",
      workflows: "Workflows",
      leave: "Channel verlassen",
      leaveMain: "Dem Haupt-Channel gehören alle an. Niemand kann ihn verlassen.",
      delete: "Channel löschen",
      deleteDefault: "Ein Standard-Channel lässt sich nicht löschen. Nimm ihm zuerst diese Eigenschaft.",
      deleteMain: "Der Haupt-Channel lässt sich nicht löschen. Mach zuerst einen anderen zum Haupt-Channel.",
      moveToGroup: "In Gruppe verschieben",
      newGroup: "Neue Gruppe …",
      removeFromGroup: "Aus Gruppe entfernen",
      newGroupTitle: "Neue Gruppe",
      newGroupText: (name: string) =>
        `Der Channel #${name} kommt in die neue Gruppe. Niemand sonst sieht deine Gruppen.`,
      newGroupDirectText: (name: string) =>
        `Die Direktnachricht „${name}“ kommt in die neue Gruppe. Niemand sonst sieht deine Gruppen.`,
    },
    settings: {
      title: (name: string) => `#${name}`,
      description: "Angaben und Eigenschaften dieses Channels.",
      readOnly: "Du kannst an diesem Channel nichts ändern.",
      readOnlyArchived: "Dieser Channel ist archiviert. Zurückholen kann ihn, wer Channels verwalten darf.",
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
      posting: "Nur bestimmte Personen dürfen schreiben",
      postingHint: "Für Ankündigungen: Alle anderen lesen, reagieren und folgen Threads.",
      replies: "Alle dürfen in Threads antworten",
      repliesHint: "Sonst antworten dort nur, die auch schreiben dürfen.",
      lock: channelLock,
      saved: "Channel gespeichert",
      postingNotSaved:
        "Wer schreiben darf, wurde nicht gespeichert: Der Server wird gerade aktualisiert. Bitte versuche es gleich noch einmal.",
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
    posters: {
      title: "Wer schreiben darf",
      text: "Wer dem Channel angehört und Channels verwalten darf, darf es immer, dazu alle, die hier benannt sind. Das gilt sofort und bleibt gespeichert, solange alle schreiben dürfen.",
      textReadOnly: "Wer dem Channel angehört und Channels verwalten darf, und alle, die dafür benannt sind.",
      add: "Personen hinzufügen",
      remove: (name: string) => `${name} von denen entfernen, die schreiben dürfen`,
      removeFailed: "Der Name wurde nicht entfernt",
      adding: {
        title: "Wer darf noch schreiben?",
        none: "Dem Channel gehört sonst niemand an.",
        already: "Darf schon schreiben.",
        submit: (count: number) => (count === 0 ? "Hinzufügen" : `${members(count)} hinzufügen`),
        submitting: "Wird hinzugefügt …",
        failed: "Nicht alle wurden hinzugefügt",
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
        submit: (memberCount: number, groupCount: number) =>
          memberCount + groupCount === 0 ? "Hinzufügen" : `${chosen(memberCount, groupCount)} hinzufügen`,
        submitting: "Wird hinzugefügt …",
        added: (count: number) => `${members(count)} hinzugefügt`,
        failed: "Nicht alle wurden hinzugefügt",
        guestLocked: "Gäste fügt nur hinzu, wer Gäste verwalten darf.",
        guestsOnly: "Du bist nicht in diesem Channel und kannst daher nur Gäste hinzufügen.",
        guestMainLocked: "Der Haupt-Channel hat keine Gäste.",
        groups: "Gruppen",
        groupsHint:
          "Ihre aktiven Mitglieder kommen einmal dazu. Spätere Änderungen an der Gruppe ändern am Channel nichts.",
        noGroups: "In diesem Space gibt es keine Gruppen.",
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
    sharing: {
      title: "Mit einem anderen Space teilen",
      text: (count: number) =>
        `Wer in einem anderen Space Channels teilen darf, verbindet über einen Link einen von dessen Channels mit diesem. Der Link gilt einmal und ${days(count)} lang. Danach wird, was in einem der beiden Channels gesagt wird, in den anderen kopiert.`,
      create: "Einladungslink erstellen",
      renew: "Neuen Link erstellen",
      renewHint: "Ein neuer Link zieht den offenen zurück.",
      openInvitations: "Offene Einladung",
      openInvitation: "Offener Einladungslink",
      validUntil: (date: string) => `Gültig bis ${date}.`,
      revoke: "Zurückziehen",
      revoked: "Die Einladung ist zurückgezogen",
      revokeFailed: "Die Einladung wurde nicht zurückgezogen",
      confirmRevoke: {
        title: "Einladung zurückziehen?",
        text: "Der Link funktioniert dann nicht mehr. Niemand kann damit noch einen Channel seines Space verbinden.",
        confirm: "Zurückziehen",
      },
      titleShared: "Mit einem anderen Space geteilt",
      sharedWith: (space: string) => `Geteilt mit ${space}`,
      sharedSince: (date: string) => `Dieser Space hat den Channel am ${date} geteilt.`,
      acceptedSince: (date: string) =>
        `Dieser Space hat die Einladung am ${date} angenommen: Der Channel ist seine Kopie.`,
      end: "Teilen beenden",
      endHint:
        "Beenden kann es in beiden Spaces, wer Channels teilen darf. Jeder Space behält seinen Channel mit allem, was bis dahin gesagt wurde.",
      ended: (name: string) => `#${name} ist nicht mehr geteilt`,
      endFailed: "Das Teilen wurde nicht beendet",
      confirmEnd: {
        title: (name: string, space: string) => `Teilen von #${name} mit ${space} beenden?`,
        text: "Danach wird nichts mehr kopiert. Jeder Space behält seinen Channel mit allem, was bis dahin gesagt wurde; die Personen des anderen Space verlassen ihn, bleiben aber Autoren dessen, was sie geschrieben haben.",
        confirm: "Teilen beenden",
      },
    },
  },
  memberPicker: {
    search: "Personen suchen",
    searchPlaceholder: "Name",
    options: "Personen",
    searching: "Mitglieder werden gesucht …",
    noMatch: "Niemand passt zur Suche.",
    external: "Gehört zu einem anderen Space und kommt mit dessen geteilten Channels.",
  },
  direct: {
    title: "Neue Direktnachricht",
    description: (max: number) => `Wähle eine oder bis zu ${max} Personen aus diesem Space.`,
    none: "Außer dir ist niemand in diesem Space aktiv.",
    selected: (count: number, max: number) => `${count} von ${max} ausgewählt`,
    full: (max: number) => `Mehr als ${max} Personen passen nicht in eine Direktnachricht.`,
    unavailable: "Mindestens eine der gewählten Personen ist in diesem Space nicht mehr aktiv. Bitte wähle neu.",
    externalLocks: {
      external: "Mit einer Person eines anderen Space schreibst du nur zu zweit.",
      withExternal: "Du hast eine Person eines anderen Space gewählt: Mit ihr schreibst du nur zu zweit.",
    } satisfies Record<DirectChoiceLock, string>,
    submit: "Unterhaltung öffnen",
    submitting: "Wird geöffnet …",
  },
  history: {
    label: (name: string) => `Verlauf: ${name}`,
    empty: {
      title: "Noch keine Nachrichten",
      channel: (name: string) => `Schreib die erste Nachricht in #${name}.`,
      direct: (name: string) => `Schreib die erste Nachricht an ${name}.`,
      // Instead of the title, once retention has removed everything.
      expired: "Keine Nachrichten mehr",
    },
    start: "Hier beginnt die Unterhaltung.",
    // Instead of it, once retention has removed what stood there.
    expired: "Ältere Nachrichten wurden gelöscht.",
    // Below it, for a channel: when it was created and, while they are a member one sees, by whom.
    created: {
      by: (channel: string, date: string, name: string) => `#${channel} wurde am ${date} von ${name} angelegt.`,
      on: (channel: string, date: string) => `#${channel} wurde am ${date} angelegt.`,
      bot: (name: string) => `${name} (Bot)`,
    },
    loadingOlder: "Ältere Nachrichten werden geladen …",
    loadingNewer: "Neuere Nachrichten werden geladen …",
    loadFailed: "Der Verlauf konnte nicht weiter geladen werden.",
    threadMarksFailed: "Neue Antworten in Threads, denen du folgst, konnten nicht markiert werden.",
    newMessages: (count: number) =>
      plural.select(count) === "one" ? `${count} neue Nachricht` : `${count} neue Nachrichten`,
    // On the button that leads down to them; the number stands next to it.
    newMessagesShort: "Neue Nachrichten",
    jumpToLatest: "Zur neuesten Nachricht",
    unreadDivider: "Neu",
    announce: (author: string, text: string) => `${author}: ${text}`,
  },
  message: {
    edited: "(bearbeitet)",
    label: "Vom Webhook für diese Nachricht angegeben",
    // Neben dem Namen, wenn eine verbundene Anwendung die Nachricht für die Person geschrieben hat: „via Claude“.
    via: (application: string) => `via ${application}`,
    viaHint: (application: string) => `Über die verbundene Anwendung ${application} geschrieben oder bearbeitet`,
    deleted: "Nachricht gelöscht",
    actionsFor: (author: string) => `Aktionen für die Nachricht von ${author}`,
    copyLink: "Link kopieren",
    linkCopied: "Link kopiert",
    copyFailed: "Der Link wurde nicht kopiert",
    copyRefused: "Der Browser hat den Zugriff auf die Zwischenablage abgelehnt.",
    copyText: "Text kopieren",
    textCopied: "Text kopiert",
    copyTextFailed: "Der Text wurde nicht kopiert",
    markUnread: "Als ungelesen markieren",
    markUnreadFailed: "Die Nachricht wurde nicht als ungelesen markiert",
    edit: "Bearbeiten",
    editLabel: "Nachricht bearbeiten",
    editHint: "Enter speichert, Umschalt+Enter beginnt eine neue Zeile, Escape bricht ab.",
    editHintTouch: "Enter beginnt eine neue Zeile.",
    editFailed: "Die Nachricht wurde nicht geändert",
    delete: "Löschen …",
    deleteFailed: "Die Nachricht wurde nicht gelöscht",
    confirmDelete: {
      title: "Nachricht löschen?",
      own: "Der Text ist sofort für alle weg. Das lässt sich nicht zurücknehmen.",
      other: (author: string) =>
        `Du löschst eine Nachricht von ${author}. Der Text ist sofort für alle weg. Das lässt sich nicht zurücknehmen.`,
      confirm: "Löschen",
    },
    sending: "wird gesendet …",
    notSent: "Nicht gesendet.",
    addReaction: "Reaktion hinzufügen",
    retry: "Erneut versuchen",
    discard: "Verwerfen",
    newTab: "(öffnet in einem neuen Tab)",
    unknownChannel: "unbekannter Channel",
    hiddenChannel: "privater oder gelöschter Channel",
    group: {
      label: (handle: string) => `Gruppe @${handle}, Mitglieder anzeigen`,
      // Shown with a dot between them, which screen readers leave out.
      detail: (handle: string, count: number) => [`@${handle}`, members(count)],
      own: (name: string) => `${name} (du)`,
      loading: "Mitglieder werden geladen …",
      empty: "Die Gruppe hat keine Mitglieder.",
      more: "und weitere",
    },
  },
  // Forwarding a message (specification 3.32).
  forward: {
    action: "Weiterleiten …",
    title: "Nachricht weiterleiten",
    description: "Sie geht als Kopie an eine deiner Unterhaltungen oder an eine Person in diesem Space.",
    target: {
      label: "Wohin",
      placeholder: "Channel oder Person suchen",
      results: "Ziele",
      empty: "Nichts gefunden",
      searching: "Wird gesucht …",
      groups: {
        conversations: "Unterhaltungen",
        people: "Personen",
      },
      directFailed: "Die Direktnachricht wurde nicht geöffnet",
      chosen: "An",
      change: "Ändern",
      changeFrom: (name: string) => `Ziel ändern, zurzeit ${name}`,
    },
    comment: "Dein Kommentar (optional)",
    preview: "Weitergeleitet wird",
    warning: {
      channel: (name: string) =>
        `Die Nachricht stammt aus einer privaten Unterhaltung. Alle in #${name} können sie lesen, jetzt und später.`,
      direct: (name: string) =>
        `Die Nachricht stammt aus einer privaten Unterhaltung. Alle in der Unterhaltung mit ${name} können sie lesen, jetzt und später.`,
    },
    gone: "Diese Nachricht lässt sich nicht mehr weiterleiten.",
    notFound: "Die Nachricht oder das Ziel gibt es für dich nicht mehr.",
    send: "Weiterleiten",
    sending: "Wird weitergeleitet …",
    sent: (name: string) => `Weitergeleitet an ${name}`,
    onlyComment:
      "Nur dein Kommentar wurde gesendet: Der Server wird gerade aktualisiert. Leite die Nachricht gleich noch einmal weiter.",
    show: "Anzeigen",
    // Stands for a message without a comment where the copy has neither text nor files.
    message: "Weitergeleitete Nachricht",
    // The copy in the message that carries it.
    block: (author: string) => `Weitergeleitete Nachricht von ${author}`,
    originalDeleted: "Das Original wurde gelöscht",
    origin: {
      channel: (name: string) => `aus #${name}`,
      direct: (name: string) => `aus der Unterhaltung mit ${name}`,
      own: "aus deinem Chat mit dir selbst",
      // The person can read it there, but their list does not name the conversation yet.
      unnamed: "zum Original",
    },
    place: {
      channel: "aus einem anderen Channel",
      private: "aus einer privaten Unterhaltung",
      other_space: "aus einem anderen Space",
    },
    withheld: {
      scanning: "nicht dabei: war noch nicht geprüft",
      blocked: "nicht dabei: vom Virenscan gesperrt",
      lost: "nicht dabei: konnte nicht kopiert werden",
    },
  },
  linkPreviews: {
    list: "Vorschauen der Links",
    label: (name: string) => `Vorschau: ${name}`,
    remove: (name: string) => `Vorschau von ${name} entfernen`,
    removeShort: "Vorschau entfernen",
    removeFailed: "Die Vorschau wurde nicht entfernt",
    confirmRemove: {
      title: "Vorschau entfernen?",
      description:
        "Die Vorschau verschwindet für alle und kommt auch nach dem Bearbeiten nicht zurück. Der Link bleibt im Text.",
      confirm: "Entfernen",
    },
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
    occupied: (days: number) =>
      `Gelöschte Dateien belegen noch den Speicher dieses Space. Platz wird frei, sobald sie endgültig entfernt werden, ${days} Tage nach dem Löschen.`,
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
    // A file of a forwarded message whose content the server still copies.
    copying: "Wird kopiert …",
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
    actionsFor: (name: string) => `Aktionen für ${name}`,
    removeFile: "Datei entfernen",
    removeFailed: "Die Datei wurde nicht entfernt",
    confirmRemove: {
      title: "Datei entfernen?",
      own: (name: string) =>
        `„${name}“ verschwindet sofort für alle aus der Nachricht. Text, übrige Dateien, Antworten und Reaktionen bleiben. Das lässt sich nicht zurücknehmen.`,
      other: (name: string, author: string) =>
        `Du entfernst „${name}“ aus einer Nachricht von ${author}. Die Datei verschwindet sofort für alle; Text, übrige Dateien, Antworten und Reaktionen bleiben. Das lässt sich nicht zurücknehmen.`,
      confirm: "Entfernen",
    },
    confirmRemoveLast: {
      title: "Stattdessen die Nachricht löschen?",
      text: (name: string) =>
        `„${name}“ ist alles, was die Nachricht enthält, und eine Nachricht behält Text oder mindestens eine Datei. Um nur die Datei zu entfernen, speichere zuerst einen Text; sonst lösche die Nachricht. Das lässt sich nicht zurücknehmen.`,
      confirm: "Nachricht löschen",
    },
    editList: "Dateien der Nachricht",
  },
  clip: {
    record: { audio: "Audio aufnehmen", video: "Video aufnehmen" },
    unavailable: {
      call: "während eines Anrufs nicht möglich",
      recording: "es läuft schon eine Aufnahme",
      waiting: "häng zuerst die letzte Aufnahme an oder verwirf sie",
      full: "an die Nachricht passt keine weitere Datei",
    },
    holdsBack: "Senden kannst du, sobald die Aufnahme angehängt oder verworfen ist.",
    name: { audio: "Audioaufnahme", video: "Videoaufnahme" },
    asking: {
      audio: "Erlaube im Browser den Zugriff auf das Mikrofon.",
      video: "Erlaube im Browser den Zugriff auf Kamera und Mikrofon.",
    },
    cancel: "Abbrechen",
    recording: "Aufnahme läuft",
    preview: "Bild der Kamera",
    left: (clock: string) => `noch ${clock}`,
    leftSoon: (seconds: number) => (seconds >= 60 ? "Noch eine Minute" : `Noch ${seconds} Sekunden`),
    stop: "Aufnahme beenden",
    finishing: "Aufnahme wird vorbereitet …",
    ready: (clock: string) => `Die Aufnahme ist fertig, Länge ${clock}. Du kannst sie anhören, bevor du sie anhängst.`,
    attach: "Anhängen",
    again: "Neu aufnehmen",
    discard: "Verwerfen",
    ended: {
      limit: (minutes: number) => `Die Aufnahme ist beendet: Sie dauert höchstens ${minutes} Minuten.`,
      size: () => "Die Aufnahme ist beendet: Sie hat die größte Dateigröße erreicht.",
      hidden: () => "Die Aufnahme ist beendet, weil die Seite nicht mehr zu sehen war.",
      left: () => "Die Aufnahme ist beendet, weil das Eingabefeld nicht mehr zu sehen war.",
      call: () => "Die Aufnahme ist beendet, weil ein Anruf begonnen hat.",
      device: () => "Die Aufnahme ist beendet: Mikrofon oder Kamera sind nicht mehr da.",
    },
    failed: {
      denied: {
        audio: "Kein Zugriff auf das Mikrofon. Erlaube es dieser Seite in den Einstellungen des Browsers.",
        video: "Kein Zugriff auf Kamera und Mikrofon. Erlaube beides dieser Seite in den Einstellungen des Browsers.",
      },
      missing: { audio: "Es ist kein Mikrofon angeschlossen.", video: "Es fehlt eine Kamera oder ein Mikrofon." },
      busy: {
        audio: "Das Mikrofon lässt sich nicht einschalten. Vielleicht verwendet es gerade ein anderes Programm.",
        video:
          "Kamera oder Mikrofon lassen sich nicht einschalten. Vielleicht verwendet sie gerade ein anderes Programm.",
      },
      empty: { audio: "Es wurde nichts aufgenommen.", video: "Es wurde nichts aufgenommen." },
      unknown: { audio: "Die Aufnahme ist fehlgeschlagen.", video: "Die Aufnahme ist fehlgeschlagen." },
    },
    retry: "Erneut versuchen",
    dismiss: "Hinweis schließen",
  },
  player: {
    play: (name: string) => `${name} abspielen`,
    pause: (name: string) => `${name} anhalten`,
    seek: "Position",
    position: (position: string, duration: string) => `${position} von ${duration}`,
    speed: (rate: string) => `Geschwindigkeit: ${rate}-fach`,
    speedShort: (rate: string) => `${rate}×`,
    mute: "Ton ausschalten",
    unmute: "Ton einschalten",
    volume: "Lautstärke",
    volumeValue: (percent: number) => `${percent} %`,
    fullscreen: "Vollbild",
    failed: "Die Datei lässt sich hier nicht abspielen. Prüfe die Verbindung oder lade sie herunter.",
  },
  emoji: {
    title: "Emoji auswählen",
    search: "Emoji suchen",
    none: "Kein Emoji gefunden.",
    loading: "Emoji werden geladen …",
    // The picker's tabs where the emoji of the Space can be picked as well (3.28).
    tabs: {
      unicode: "Emoji",
      space: "Dieser Space",
    },
    space: {
      search: "Emoji dieses Space suchen",
      loading: "Emoji dieses Space werden geladen …",
      none: "Kein Emoji dieses Space gefunden.",
      empty: "Dieser Space hat noch keine eigenen Emoji.",
    },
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
    skinTone: {
      // The label of the button in the picker's header names the current setting.
      label: (tone: string) => `Hautfarbe: ${tone}`,
      title: "Hautfarbe der Emoji",
      tones: {
        none: "Neutral",
        light: "Hell",
        medium_light: "Mittelhell",
        medium: "Mittel",
        medium_dark: "Mitteldunkel",
        dark: "Dunkel",
      } satisfies Record<EmojiSkinTone, string>,
      failed: "Die Hautfarbe wurde nicht gespeichert",
      // What a long press or a right click on an emoji offers.
      variants: (label: string) => `Hautfarben für ${label}`,
      // Read out with an emoji that has skin tones; `keys` is the keyboard shortcut, null if it is not bound.
      hint: (keys: string | null) =>
        keys === null
          ? "Gibt es in mehreren Hautfarben: Ein Rechtsklick zeigt sie."
          : `Gibt es in mehreren Hautfarben: ${keys} oder ein Rechtsklick zeigt sie.`,
    },
  },
  messageButtons: {
    label: "Buttons der Nachricht",
    choose: (label: string) => `${label} wählen`,
    chose: (name: string, label: string) => `${name} hat „${label}“ gewählt`,
    choseGone: (name: string) => `${name} hat gewählt`,
    expired: "Diese Buttons sind abgelaufen, ohne dass jemand gewählt hat.",
    closed: "Diese Buttons sind nicht mehr offen.",
    onlyChoosers: (names: string[]) =>
      names.length === 1 ? `Nur ${list.format(names)} kann wählen.` : `Nur ${list.format(names)} können wählen.`,
    onlyNamed: "Nur die genannten Mitglieder können wählen.",
    chooseFailed: "Deine Wahl wurde nicht gespeichert",
    filled: (name: string) => `${name} hat das Formular ausgefüllt`,
    expiredForm: "Dieses Formular ist abgelaufen, bevor es jemand ausgefüllt hat.",
    closedForm: "Dieses Formular ist nicht mehr offen.",
    onlyFillers: (names: string[]) =>
      names.length === 1
        ? `Nur ${list.format(names)} kann es ausfüllen.`
        : `Nur ${list.format(names)} können es ausfüllen.`,
    onlyNamedFillers: "Nur die genannten Mitglieder können es ausfüllen.",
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
    unread: (count: number) => `${count} neu`,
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
    loadingNewer: "Neuere Antworten werden geladen …",
    jumpToLatest: "Zur neuesten Antwort",
    loadFailed: "Die Antworten konnten nicht weiter geladen werden.",
    none: "Noch keine Antworten.",
    composer: "Antwort im Thread",
    resize: "Breite der Thread-Spalte",
    // A reply that also goes to the conversation.
    also: {
      // The channel's name follows.
      sendToChannel: "Auch senden an",
      sendDirect: "Auch als Direktnachricht senden",
      goesToChannel: "Geht auch an den Channel",
      goesDirect: "Geht auch als Direktnachricht",
      sentToChannel: "Wurde auch an den Channel gesendet",
      sentDirect: "Wurde auch als Direktnachricht gesendet",
      // The text of the message it answers follows.
      replied: "Hat auf einen Thread geantwortet:",
      newer: "Neuere Antworten anzeigen",
    },
  },
  activity: {
    title: "Aktivität",
    description:
      "Was dich in den letzten 30 Tagen betraf: Erwähnungen, Schlüsselwörter, Antworten, Direktnachrichten und Reaktionen auf deine Nachrichten.",
    unreadTotal: unreadMentions,
    filter: "Aktivität filtern",
    tabs: { all: "Alle", mentions: "Erwähnungen", threads: "Threads", reactions: "Reaktionen" },
    onlyUnread: "Nur Ungelesenes",
    // Was jemand getan hat, hinter dem Namen.
    mentioned: "hat dich erwähnt",
    mentionedInThread: "hat dich in einem Thread erwähnt",
    saidKeyword: "hat eines deiner Schlüsselwörter geschrieben",
    saidKeywordInThread: "hat in einem Thread eines deiner Schlüsselwörter geschrieben",
    replied: "hat in einem Thread geantwortet, dem du folgst",
    wroteToYou: "hat dir geschrieben",
    wrote: "hat geschrieben",
    // Dazwischen stehen die Emoji.
    reacted: (count: number) => ({
      before: plural.select(count) === "one" ? "hat mit" : "haben mit",
      after: "reagiert",
    }),
    others: (count: number) => (plural.select(count) === "one" ? `${count} weitere Person` : `${count} weitere`),
    unread: "Ungelesen",
    new: "Neu",
    empty: {
      all: {
        title: "Hier ist noch nichts",
        text: "Hier stehen Erwähnungen, Nachrichten mit deinen Schlüsselwörtern, Antworten in Threads, denen du folgst, Direktnachrichten und Reaktionen auf deine Nachrichten.",
      },
      mentions: {
        title: "Niemand hat dich erwähnt",
        text: "Hier stehen Nachrichten, die dich mit @ erwähnen.",
      },
      threads: {
        title: "Keine Antworten",
        text: "Hier stehen neue Antworten in den Threads, denen du folgst.",
      },
      reactions: {
        title: "Keine Reaktionen",
        text: "Hier stehen deine Nachrichten, auf die andere reagiert haben.",
      },
    },
    nothingUnread: {
      title: "Nichts Ungelesenes",
      text: "Du hast alles gelesen, was hier steht.",
    },
  },
  // The view with all direct messages of a Space (specification 3.6).
  directs: {
    title: "Direktnachrichten",
    description: "Alle deine Direktnachrichten; die mit der neuesten Nachricht steht oben.",
    back: "Zurück zur Seitenleiste",
    search: "Direktnachrichten nach Namen durchsuchen",
    searchPlaceholder: "Name",
    onlyUnread: "Nur Ungelesenes",
    failed: "Deine Direktnachrichten konnten nicht geladen werden.",
    nothingUnread: {
      title: "Nichts Ungelesenes",
      text: "Du hast alle deine Direktnachrichten gelesen.",
    },
    noMatch: {
      title: "Niemand gefunden",
      text: "In deinen Direktnachrichten passt kein Name zur Suche.",
      textUnread: "In deinen ungelesenen Direktnachrichten passt kein Name zur Suche.",
    },
    // Was ein Eintrag sagt, in dem keine Nachricht steht.
    noMessages: "Keine Nachrichten",
    ownChat: "Für deine Notizen, Links und Dateien",
    line: {
      own: "Du:",
      by: (name: string) => `${name}:`,
      forwarded: "Weitergeleitet:",
    },
    // Für wen oder was die Seite keinen Namen kennt.
    unknownMember: "unbekannte Person",
    unknownGroup: "unbekannte Gruppe",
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
  call: {
    start: "Anruf starten",
    join: "Beitreten",
    joinCall: "Dem Anruf beitreten",
    // Die Leiste über dem Verlauf, solange ein Anruf läuft, in dem die Person nicht ist.
    running: "Anruf läuft",
    people: (count: number) => (plural.select(count) === "one" ? `${count} Person` : `${count} Personen`),
    // Der Eintrag im Verlauf: solange der Anruf läuft, und danach.
    started: "hat einen Anruf gestartet",
    entry: "Anruf",
    summary: (minutes: number, people: number) =>
      people === 0
        ? "Anruf, niemand ist beigetreten"
        : `Anruf, ${minutes === 0 ? "unter einer Minute" : plural.select(minutes) === "one" ? `${minutes} Minute` : `${minutes} Minuten`}, ${plural.select(people) === "one" ? `${people} Person` : `${people} Personen`}`,
    microphoneOn: "Mikrofon ausschalten",
    microphoneOff: "Mikrofon einschalten",
    cameraOn: "Kamera ausschalten",
    cameraOff: "Kamera einschalten",
    screenOn: "Bildschirm nicht mehr teilen",
    screenOff: "Bildschirm teilen",
    devices: "Geräte wählen",
    device: {
      audioinput: "Mikrofon",
      videoinput: "Kamera",
      audiooutput: "Lautsprecher",
    } satisfies Record<CallDevice, string>,
    defaultDevice: "Standard",
    leave: "Anruf verlassen",
    open: "Zum Anruf",
    audio: "Ton einschalten",
    joining: "Verbinde …",
    reconnecting: "Verbindung wird wiederhergestellt …",
    you: (name: string) => `${name} (du)`,
    muted: "Mikrofon aus",
    sharing: (name: string) => `${name} teilt den Bildschirm`,
    region: (name: string) => `Anruf in ${name}`,
    ringing: (name: string) => `Anruf mit ${name}`,
    ringingText: "Jemand ruft dich an.",
    dismiss: "Später",
    startFailed: "Der Anruf wurde nicht gestartet",
    joinFailed: "Du bist dem Anruf nicht beigetreten",
    problem: {
      microphone: "Das Mikrofon lässt sich nicht einschalten. Erlaube es im Browser.",
      camera: "Die Kamera lässt sich nicht einschalten. Erlaube sie im Browser.",
      screen: "Der Bildschirm lässt sich nicht teilen.",
      device:
        "Dieses Gerät lässt sich nicht verwenden. Vielleicht ist es nicht angeschlossen oder von einer anderen App belegt.",
    },
    screenTaken: (name: string) => `${name} teilt gerade den Bildschirm. Es teilt immer nur eine Person.`,
    end: {
      removed: "Du bist nicht mehr in diesem Anruf: Die Konversation gehört dir nicht mehr, oder du bist abgemeldet.",
      ended: "Der Anruf ist beendet.",
      lost: "Die Verbindung zum Anruf ist abgebrochen.",
    } satisfies Record<CallEnd, string>,
  },
  pins: {
    title: "Angeheftet",
    // Der Knopf im Kopf einer Konversation; ohne Zahl, wo ein Server der vorigen Version keine nennt.
    button: (count: number | null) =>
      count === null
        ? "Angeheftete Nachrichten"
        : plural.select(count) === "one"
          ? `${count} angeheftete Nachricht`
          : `${count} angeheftete Nachrichten`,
    close: "Angeheftete Nachrichten schließen",
    label: (name: string) => `Angeheftet in ${name}`,
    resize: "Breite der Spalte mit den angehefteten Nachrichten",
    pin: "Anheften",
    unpin: "Nicht mehr anheften",
    pinnedBy: (name: string) => `Angeheftet von ${name}`,
    pinnedAt: (name: string, when: string) => `Angeheftet von ${name} ${when}`,
    reply: "Antwort in einem Thread",
    empty: {
      title: "Noch nichts angeheftet",
      text: "Hefte eine Nachricht über ihr Menü an, dann liegt sie hier für alle in der Konversation bereit.",
    },
    pinFailed: "Die Nachricht wurde nicht angeheftet",
    unpinFailed: "Die Nachricht ist weiter angeheftet",
    limit: (max: number) => `Eine Konversation hat höchstens ${max} angeheftete Nachrichten. Löse zuerst eine davon.`,
  },
  drafts: {
    title: "Entwürfe und Geplantes",
    description: "Was du in diesem Space angefangen hast, und deine Nachrichten, die später rausgehen.",
    tabs: "Was noch nicht gesendet ist",
    tab: "Entwürfe",
    count: (draftCount: number, scheduled: string | null) =>
      [draftCount > 0 ? drafts(draftCount) : null, scheduled].filter(Boolean).join(", "),
    empty: {
      title: "Keine Entwürfe",
      text: "Was du anfängst und nicht sendest, wartet hier, auf allen deinen Geräten.",
    },
    waiting: "Entwurf",
    reply: "In einem Thread",
    unknownConversation: "Eine Konversation, die du nicht mehr siehst",
    archived: "Der Channel ist archiviert. Du kannst den Text kopieren oder den Entwurf löschen.",
    restricted:
      "In diesem Channel können nur bestimmte Personen schreiben. Du kannst den Text kopieren oder den Entwurf löschen.",
    onlyHere: "Nur auf diesem Gerät",
    full: (max: number) =>
      `Du hast ${max} Entwürfe in diesem Space, mehr werden nicht gespeichert. Weitere bleiben auf diesem Gerät, bis du welche sendest oder löschst.`,
    filesElsewhere: (count: number) => `${files(count)} auf einem anderen Gerät`,
    open: "Weiterschreiben",
    copy: "Text kopieren",
    delete: "Löschen",
    confirmDelete: {
      title: "Entwurf löschen?",
      // `files`: how many are attached to the draft on this device; `clip`: a recording waits there with it.
      text: (files: number, clip: boolean) => {
        const attached =
          plural.select(files) === "one"
            ? "die Datei, die hier angehängt ist"
            : `die ${files} Dateien, die hier angehängt sind`;
        const here = [...(files > 0 ? [attached] : []), ...(clip ? ["die Aufnahme, die hier wartet"] : [])].join(
          ", und ",
        );
        return `Der Text ist dann auf allen deinen Geräten weg${here === "" ? "" : `, und ${here}, auch`}. Das lässt sich nicht rückgängig machen.`;
      },
      confirm: "Löschen",
    },
    signOut: {
      title: "Abmelden, bevor deine Entwürfe gespeichert sind?",
      // Texts that only this device has, and drafts that were deleted only here.
      text: (texts: number, deletions: number) =>
        [
          texts === 0
            ? null
            : plural.select(texts) === "one"
              ? `${texts} Entwurf ist nur auf diesem Gerät und ließ sich nicht speichern. Mit dem Abmelden wird er gelöscht.`
              : `${texts} Entwürfe sind nur auf diesem Gerät und ließen sich nicht speichern. Mit dem Abmelden werden sie gelöscht.`,
          deletions === 0
            ? null
            : plural.select(deletions) === "one"
              ? `Du hast hier ${deletions} Entwurf gelöscht, und das ließ sich nicht speichern. Nach der nächsten Anmeldung kann er wieder da sein.`
              : `Du hast hier ${deletions} Entwürfe gelöscht, und das ließ sich nicht speichern. Nach der nächsten Anmeldung können sie wieder da sein.`,
        ]
          .filter(Boolean)
          .join(" "),
      confirm: "Abmelden",
    },
  },
  // The links below a conversation's header (specification 3.33).
  conversationLinks: {
    label: "Links",
    add: "Link hinzufügen",
    addDescription: "Der Link steht unter dem Kopf der Konversation, für alle darin.",
    title: "Titel",
    titlePlaceholder: "Handbuch",
    url: "Adresse",
    urlPlaceholder: "https://…",
    urlInvalid: "Nur gültige Adressen mit https:// oder http://, ohne Benutzername und Passwort.",
    tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
    chooseEmoji: "Emoji vor dem Titel wählen",
    changeEmoji: (emoji: string) => `Emoji ${emoji} ändern`,
    removeEmoji: "Emoji entfernen",
    submit: "Hinzufügen",
    submitting: "Wird hinzugefügt …",
    added: (title: string) => `„${title}“ steht jetzt unter dem Kopf der Konversation.`,
    limitReached: (max: number) => `Eine Konversation hat höchstens ${max} Links. Entferne zuerst einen davon.`,
    actionsFor: (title: string) => `Aktionen für ${title}`,
    edit: "Bearbeiten",
    editTitle: "Link bearbeiten",
    editDescription: "Die Änderung gilt für alle in der Konversation.",
    saved: "Der Link ist gespeichert.",
    gone: "Diesen Link gibt es nicht mehr. Jemand hat ihn entfernt.",
    moveLeft: "Nach links",
    moveRight: "Nach rechts",
    moveFailed: "Der Link wurde nicht verschoben",
    remove: "Entfernen",
    removeFailed: "Der Link wurde nicht entfernt",
    confirmRemove: {
      title: (title: string) => `„${title}“ entfernen?`,
      text: "Der Link verschwindet für alle in der Konversation. Die Seite selbst bleibt, wie sie ist.",
      confirm: "Entfernen",
    },
    failed: "Die Links wurden nicht geladen.",
  },
  // The column with a conversation's files (specification 3.33).
  conversationFiles: {
    title: "Dateien",
    // The button in a conversation's header and the entry in its menu.
    button: "Dateien",
    close: "Dateien schließen",
    label: (name: string) => `Dateien in ${name}`,
    resize: "Breite der Spalte mit den Dateien",
    kinds: {
      label: "Welche Dateien",
      all: "Alle",
      image: "Bilder",
      other: "Andere Dateien",
    },
    search: "Dateien nach Namen suchen",
    searchPlaceholder: "Name der Datei",
    showMessage: (name: string) => `Nachricht mit ${name} zeigen`,
    empty: {
      title: "Noch keine Dateien",
      text: "Was jemand in dieser Konversation mit einer Nachricht oder Antwort schickt, steht hier.",
    },
    noMatch: {
      title: "Keine Datei gefunden",
      text: "Versuche einen anderen Teil des Namens oder zeige alle Dateien.",
    },
  },
  scheduled: {
    title: "Geplant",
    count: (total: number, failed: number) =>
      failed > 0 ? `${scheduledMessages(total)}, davon ${failed} nicht gesendet` : scheduledMessages(total),
    empty: {
      title: "Nichts geplant",
      text: "Halte den Senden-Knopf gedrückt, um eine Nachricht für später zu planen.",
    },
    inConversation: (count: number) => `${scheduledMessages(count)} in dieser Konversation`,
    scheduledFor: (when: string) => `Geplant für ${when}`,
    dueAt: (when: string) => `Geplant war ${when}`,
    reply: "Antwort in einem Thread",
    replyAndChannel: "Antwort in einem Thread, auch an den Channel",
    replyAndDirect: "Antwort in einem Thread, auch als Direktnachricht",
    unknownConversation: "Eine Konversation, die du nicht mehr siehst",
    notSent: "Nicht gesendet",
    failures: {
      not_member: "Du warst in diesem Space nicht mehr aktiv.",
      no_access: "Du gehörtest der Konversation nicht mehr an.",
      archived: "Der Channel wurde archiviert.",
      posting_restricted: "Im Channel durften nur noch bestimmte Personen schreiben, und du warst nicht dabei.",
      mention_not_allowed: "Du durftest @channel und @here dort nicht mehr verwenden.",
      thread_gone: "Die Nachricht, auf die du antwortest, wurde gelöscht.",
      invalid:
        "Text oder Dateien haben die Prüfung beim Senden nicht mehr bestanden, etwa eine Datei, die der Virenscan blockiert hat.",
      error: "Der Server konnte sie nicht senden.",
    } satisfies Record<ScheduledFailure, string>,
    newTime: "Wähle eine neue Zeit, um sie doch noch zu senden.",
    files: "Dateien",
    edit: "Text bearbeiten",
    reschedule: "Zeit ändern",
    sendNow: "Jetzt senden",
    delete: "Löschen",
    editDialog: {
      title: "Geplante Nachricht bearbeiten",
      description: "Der neue Text geht zur geplanten Zeit raus; die Dateien bleiben, wie sie sind.",
      label: "Text",
      gone: "Diese Nachricht ist nicht mehr geplant: Sie wurde inzwischen gesendet oder gelöscht.",
      saved: "Text gespeichert",
    },
    rescheduleDialog: {
      title: "Zeit ändern",
      description: "Die Nachricht geht zur neuen Zeit raus.",
      submit: "Zeit speichern",
      saved: (when: string) => `Jetzt geplant für ${when}`,
    },
    sending: "Die Nachricht wird jetzt gesendet",
    sendNowFailed: "Die Nachricht wurde nicht gesendet",
    deleteFailed: "Die geplante Nachricht wurde nicht gelöscht",
    confirmDelete: {
      title: "Geplante Nachricht löschen?",
      text: "Ihr Text und ihre Dateien sind dann weg. Das lässt sich nicht zurücknehmen.",
      confirm: "Löschen",
    },
    deleted: "Geplante Nachricht gelöscht",
    failedNotice: "Eine geplante Nachricht wurde nicht gesendet",
    show: "Anzeigen",
    limit: (max: number) =>
      `Du hast in diesem Space schon ${max} geplante Nachrichten. Sende oder lösche zuerst welche.`,
    later: {
      label: "Später senden",
      inOneHour: "In einer Stunde",
      tomorrowAt: (time: string) => `Morgen um ${time}`,
      weekdayAt: (weekday: string, time: string) => `${weekday} um ${time}`,
      custom: "Eigene Zeit …",
      failed: "Die Nachricht wurde nicht geplant.",
      threadGone: "Die Nachricht, auf die du antwortest, gibt es nicht mehr.",
    },
    picker: {
      title: "Später senden",
      description: "Wähle, wann die Nachricht rausgeht.",
      date: "Datum",
      time: "Uhrzeit",
      zone: (zone: string) => `In deiner Zeitzone, ${zone}.`,
      submit: "Planen",
      submitting: "Wird geplant …",
      problems: (days: number) =>
        ({
          invalid: "Bitte gib Datum und Uhrzeit an.",
          too_soon: "Wähle eine Zeit mindestens eine Minute ab jetzt.",
          too_late: `Wähle eine Zeit höchstens ${days} Tage ab jetzt.`,
        }) satisfies Record<ScheduleProblem, string>,
      bounds: (days: number) => `Wähle eine Zeit zwischen einer Minute und ${days} Tagen ab jetzt.`,
    },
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
      hasLink: "Nur Nachrichten mit Link",
      inThreads: "Nur Antworten in Threads",
      reset: "Filter zurücksetzen",
    },
    sort: {
      label: "Reihenfolge",
      newest: "Neueste",
      relevance: "Relevanteste",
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
    mostRelevantOf: (count: number) => `Die relevantesten der neuesten ${count} Treffer`,
    open: "Zur Nachricht",
    inThread: "Antwort in einem Thread",
  },
  composer: {
    label: (name: string) => `Nachricht an ${name}`,
    channelLabel: (name: string) => `Nachricht an #${name}`,
    // The placeholder on a phone: the field is too narrow for the name.
    placeholderNarrow: "Nachricht schreiben",
    hint: "Enter sendet, Umschalt+Enter beginnt eine neue Zeile.",
    hintTouch: "Enter beginnt eine neue Zeile, „Senden“ sendet.",
    send: "Senden",
    sendHold: "Senden, gedrückt halten für später",
    // Read out for the button; `keys` is the shortcut in words, null without one.
    sendHoldHint: (keys: string | null) =>
      keys === null
        ? "Gedrückt halten, um später zu senden."
        : `Gedrückt halten oder ${keys} drücken, um später zu senden.`,
    remaining: (count: number) => `Noch ${count} Zeichen`,
    tooLong: (count: number) => `${count} Zeichen zu viel`,
    emoji: "Emoji einfügen",
    // The rich-text field (specification 3.7): its toolbar, what it announces, and the switch to the text field with
    // Markdown. The buttons are named like their shortcuts (`hotkeys.names`).
    format: {
      toolbar: "Formatierung",
      on: (name: string) => `${name} an`,
      off: (name: string) => `${name} aus`,
      linkLabel: "Adresse des Links",
      linkPlaceholder: "https://…",
      linkInvalid: "Nur Adressen mit https://, http:// oder mailto: werden zu Links.",
      linkApply: "Übernehmen",
      linkRemove: "Link entfernen",
      rich: "Formatierter Text",
      toMarkdown: "Zum Textfeld mit Markdown wechseln",
      toRich: "Zum formatierten Text wechseln",
      modeFailed: "Die Wahl des Eingabefelds wurde nicht gespeichert.",
      modeUnknown: "Deine Wahl des Eingabefelds ließ sich nicht laden. Es gilt formatierter Text.",
      richUnavailable: "Formatierter Text ließ sich nicht laden. Du schreibst im Textfeld mit Markdown.",
    },
    suggestions: {
      label: {
        member: "Mitglieder und Gruppen zum Erwähnen",
        channel: "Channels zum Verweisen",
        emoji: "Emoji",
        command: "Commands",
        choice: "Auswahl für den Command",
      } satisfies Record<Trigger["kind"], string>,
      heading: {
        member: "Mitglieder und Gruppen",
        channel: "Channels",
        emoji: "Emoji",
        command: "Commands",
        choice: "Auswahl",
      } satisfies Record<Trigger["kind"], string>,
      broadcast: {
        channel: "Alle in dieser Konversation",
        here: "Alle, die gerade da sind",
      },
      // Shown with a dot between them, which screen readers leave out.
      group: (name: string, count: number) => [`Gruppe ${name}`, members(count)],
      // A command of the Space: what it does, and the bot that answers.
      // Shown with a dot between them, which screen readers leave out.
      commandBot: (description: string, bot: string) =>
        description === "" ? [`Antwortet als ${bot}`] : [description, `antwortet als ${bot}`],
      // Next to an emoji of the Space in the list after `:`.
      spaceEmoji: "Dieser Space",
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
    paused: "Benachrichtigungen pausiert",
    own: {
      menu: (status: string) => `Dein Status in diesem Space: ${status}`,
      setAway: "Als abwesend anzeigen",
      setActive: "Als anwesend anzeigen",
      active: "Anwesend",
      activeHint: "Online, solange du hier etwas tust",
      away: "Abwesend",
      awayHint: "Bis du es zurücknimmst",
      failed: "Der Status wurde nicht geändert",
    },
  },
  // Der eigene Status aus Emoji, Text und Ende (3.13).
  customStatus: {
    label: (status: string, until: string | null) => `Status: ${status}${until === null ? "" : `. ${until}`}`,
    until: (at: string) => `Bis ${at}`,
    untilMidnight: "Bis Mitternacht",
    untilDay: (day: string) => `Bis einschließlich ${day}`,
    set: "Status setzen …",
    change: "Status ändern …",
    clear: "Status entfernen",
    clearFailed: "Der Status wurde nicht entfernt",
    title: "Status setzen",
    description: (space: string) => `Alle, die dich in ${space} sehen, sehen ihn neben deinem Namen.`,
    text: "Status",
    placeholder: "Was ist gerade los?",
    pickEmoji: "Emoji für den Status wählen",
    offers: "Zuletzt verwendet und vorgeschlagen",
    suggestions: {
      meeting: "In einer Besprechung",
      commuting: "Unterwegs",
      sick: "Krank",
      vacation: "Im Urlaub",
      remote: "Im Homeoffice",
    } satisfies Record<StatusSuggestionKind, string>,
    end: "Dauer",
    ends: {
      never: "Ohne Ende",
      halfHour: "30 Minuten",
      hour: "1 Stunde",
      fourHours: "4 Stunden",
      today: "Heute",
      week: "Diese Woche",
      custom: "Bis …",
    } satisfies Record<StatusEnd, string>,
    pause: "Benachrichtigungen pausieren, bis der Status endet",
    pauseHint: (days: number) =>
      `In allen deinen Spaces, höchstens ${days} Tage. Entfernst du den Status, endet die Pause.`,
    pauseNeedsEnd: "Geht nur mit einem Ende.",
    textProblems: (max: number) =>
      ({
        required: "Gib einen Text ein oder wähle ein Emoji.",
        too_long: `Der Text fasst höchstens ${max} Zeichen.`,
        invalid: "Der Text darf niemanden erwähnen und keine unsichtbaren Zeichen enthalten.",
        emoji: "Dieses Emoji gibt es hier nicht mehr. Wähle ein anderes.",
      }) satisfies Record<"required" | "too_long" | "invalid" | "emoji", string>,
    endProblems: (days: number) =>
      ({
        invalid: "Bitte gib Datum und Uhrzeit an.",
        past: "Wähle eine Zeit, die noch kommt.",
        too_late: `Wähle eine Zeit höchstens ${days} Tage ab jetzt.`,
        server: `Wähle eine Zeit in den nächsten ${days} Tagen.`,
      }) satisfies Record<EndProblem | "server", string>,
  },
  hotkeys: {
    title: "Tastenkürzel",
    description: "Kürzel lassen sich neu belegen, auch mit zwei Tasten nacheinander.",
    open: "Tastenkürzel",
    groups: {
      navigation: "Navigation",
      writing: "Schreiben",
      formatting: "Formatierung",
      emoji: "Emoji",
      calls: "Anrufe",
      help: "Hilfe",
    } satisfies Record<HotkeyGroup, string>,
    names: {
      "switcher.open": "Schnellwechsler öffnen",
      "conversation.previous": "Vorige Konversation",
      "conversation.next": "Nächste Konversation",
      "conversation.previousUnread": "Vorige ungelesene Konversation",
      "conversation.nextUnread": "Nächste ungelesene Konversation",
      "space.markRead": "Alles im Space als gelesen markieren",
      "threads.open": "Threads öffnen",
      "directs.open": "Direktnachrichten öffnen",
      "search.open": "Suche öffnen",
      "emoji.skinTones": "Hautfarben eines Emoji zeigen",
      "files.toggle": "Dateien der Konversation zeigen oder schließen",
      "pins.toggle": "Angeheftete Nachrichten zeigen oder schließen",
      "call.microphone": "Im Anruf das Mikrofon ein- oder ausschalten",
      "message.sendLater": "Nachricht später senden",
      "shortcuts.show": "Tastenkürzel anzeigen",
      "format.bold": "Fett",
      "format.italic": "Kursiv",
      "format.strikethrough": "Durchgestrichen",
      "format.code": "Code",
      "format.link": "Link",
      "format.numberedList": "Nummerierte Liste",
      "format.bulletList": "Aufzählung",
      "format.quote": "Zitat",
      "format.codeBlock": "Codeblock",
    } satisfies Record<HotkeyId, string>,
    editLast: {
      name: "Letzte eigene Nachricht bearbeiten",
      hint: "Gilt im leeren Eingabefeld. Diese Taste lässt sich nicht ändern.",
    },
    unbound: "Nicht belegt",
    custom: "Eigene Belegung",
    change: "Ändern",
    changeFor: (name: string) => `Kürzel für „${name}“ ändern`,
    reset: "Zurücksetzen",
    resetFor: (name: string) => `Kürzel für „${name}“ zurücksetzen`,
    cancel: "Abbrechen",
    recording:
      "Drücke die neue Tastenkombination oder zwei Tasten nacheinander, die zweite innerhalb einer Sekunde. Escape bricht ab, die Rücktaste entfernt das Kürzel.",
    // Steht zwischen den beiden Tasten einer Folge: „G dann T“.
    sequenceStep: "dann",
    conflict: (name: string) => `Schon belegt: ${name}`,
    needsModifier:
      "Ein Kürzel aus einer Taste braucht Strg oder die Befehlstaste, damit es beim Schreiben nicht auslöst. Alt genügt nur mit einer Taste, die nichts schreibt, etwa einem Pfeil.",
    operatesPage:
      "Jede Taste einer Folge muss ein Zeichen schreiben oder mit Strg, Alt oder der Befehlstaste gedrückt werden. Enter, Leertaste und Pfeile bedienen die Seite.",
    outsideText: "Wirkt nur, solange kein Textfeld den Fokus hat.",
    rejected: "Diese Tastenkombination lässt sich nicht verwenden.",
    sync: {
      label: "Meine Kürzel auf allen meinen Geräten verwenden",
      hint: "Deine Belegungen werden mit deinem Konto gespeichert, getrennt für macOS und alle anderen Systeme. Ohne diese Einstellung gelten sie nur an diesem Gerät.",
      confirmTitle: "Belegungen des Kontos übernehmen?",
      confirmText:
        "Dein Konto hat schon eigene Belegungen. Sie ersetzen die Belegungen, die du an diesem Gerät vorgenommen hast.",
      confirm: "Übernehmen",
      saving: "Wird mit deinem Konto gespeichert …",
      recording: "Bleibt so, solange ein Kürzel aufgenommen wird.",
      failed:
        "Die Kürzel ließen sich nicht mit deinem Konto speichern. Vielleicht wurden sie an einem anderen Gerät geändert; versuche es noch einmal.",
    },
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
    guest: "Gast",
  } satisfies Record<Role, string>,
  // Was eine Rolle erlauben kann (3.3), im Editor der Rollen; `note` sagt, was damit außerdem möglich wird.
  permissions: {
    groups: {
      space: "Space und Mitglieder",
      channels: "Channels",
      messages: "Nachrichten",
      groups: "Gruppen und Emoji",
      integrations: "Integrationen",
    } satisfies Record<PermissionGroup, string>,
    texts: {
      "space.manage": {
        label: "Space verwalten",
        hint: "Name, Icon und Einstellungen des Space ändern und sehen, wie viele Mitglieder er hat und wie viel Speicher er belegt.",
      },
      "members.manage": {
        label: "Mitglieder verwalten",
        hint: "Rollen vergeben, Mitglieder deaktivieren, wieder aktivieren und entfernen. Nie einen Owner und niemanden, dessen Rolle mehr erlaubt als die eigene.",
        note: "Wer das darf, kann alle übrigen Rechte der eigenen Rolle weitergeben.",
      },
      "members.invite": {
        label: "Mitglieder einladen",
        hint: "Personen per E-Mail oder mit einem Link einladen und die Einladungen des Space sehen, erneuern und zurückziehen.",
      },
      "guests.manage": {
        label: "Gäste verwalten",
        hint: "Gäste einladen, sie zu Channels hinzufügen und sehen, wann ihre Mitgliedschaft endet. Zusammen mit „Mitglieder verwalten“: ein Mitglied zum Gast machen und einen Gast zum Mitglied.",
      },
      "audit.read": {
        label: "Audit-Protokoll lesen",
        hint: "Sehen, wer in diesem Space was geändert hat und wann.",
      },
      "channels.create": {
        label: "Channels anlegen",
        hint: "Öffentliche und private Channels anlegen.",
      },
      "channels.manage": {
        label: "Channels verwalten",
        hint: "Channels umbenennen, archivieren und löschen, Standard-Channels und den Haupt-Channel festlegen, Personen hinzufügen und entfernen und dort schreiben, wo es nur bestimmte Personen dürfen. Private Channels nur als eines ihrer Mitglieder.",
      },
      "channels.share": {
        label: "Channels mit anderen Spaces teilen",
        hint: "Einen anderen Space in einen Channel einladen, eine solche Einladung annehmen und die Verbindung beenden.",
      },
      "channels.mention_all": {
        label: "@channel und @here verwenden",
        hint: "Einen ganzen Channel oder eine Gruppe mit mehr als 50 Mitgliedern erwähnen. In Direktnachrichten darf es jede Person.",
      },
      "messages.moderate": {
        label: "Nachrichten anderer löschen",
        hint: "Löschen, was andere geschrieben haben, und ihre Dateien entfernen, in den Konversationen, denen man angehört.",
      },
      "groups.create": {
        label: "Gruppen anlegen",
        hint: "Gruppen anlegen und die selbst angelegten ändern und löschen.",
      },
      "groups.manage": {
        label: "Gruppen anderer verwalten",
        hint: "Jede Gruppe des Space ändern und löschen und festlegen, wer ihr angehört.",
      },
      "emoji.add": {
        label: "Emoji hinzufügen",
        hint: "Dem Space Emoji hinzufügen. Wer ein Emoji hinzugefügt hat, entfernt es in jedem Fall wieder.",
      },
      "emoji.manage": {
        label: "Emoji anderer entfernen",
        hint: "Jedes Emoji des Space entfernen.",
      },
      "integrations.manage": {
        label: "Integrationen verwalten",
        hint: "Bots mit ihren Tokens und Webhooks, Commands, Event-Abonnements und Workflows anlegen, ändern und entfernen.",
        note: "Ein Bot liest und schreibt in jedem Channel, zu dem er hinzugefügt wird, auch in privaten. Wer das darf, kann einem fremden System Zugang zu dem geben, was dort gesagt wird.",
      },
    } satisfies Record<Permission, PermissionText> as Record<Permission, PermissionText>,
  },
  roleEditor: {
    title: "Rollen",
    description: "Wer in diesem Space was darf.",
    builtIn: {
      title: "Feste Rollen",
      text: "Diese vier hat jeder Space. Sie lassen sich weder umbenennen noch löschen.",
      hints: {
        owner: "Darf alles, auch was nur Owner dürfen.",
        admin: "Hat alle Rechte, außer das Audit-Protokoll zu lesen.",
        member: "Was jedes Mitglied darf. Einen Teil davon legst du hier fest.",
        guest: "Sieht nur die eigenen Konversationen und wer darin ist.",
      } satisfies Record<Role, string>,
    },
    own: {
      title: "Rollen dieses Space",
      text: (max: number) =>
        `Bis zu ${max} Rollen zusätzlich zu den festen. Jede Person hat genau eine Rolle, und was die nicht erlaubt, darf sie nicht, auch wenn alle Mitglieder es dürfen.`,
      empty: "Dieser Space hat noch keine eigenen Rollen.",
      readOnly: "Anlegen, ändern und löschen können sie nur Owner.",
    },
    people,
    nobody: "Niemand",
    create: "Neue Rolle",
    // Die Seite einer Rolle, auch die einer neuen.
    page: {
      description: "Was diese Rolle in diesem Space erlaubt.",
      descriptionNew: "Eine Rolle dieses Space mit eigenen Rechten.",
      pending: "Rolle wird geladen …",
      back: "Alle Rollen",
      gone: "Diese Rolle gibt es nicht mehr.",
      showMembers: (count: number) => `${people(count)} mit dieser Rolle anzeigen`,
      nobody: "Diese Rolle hat niemand.",
      give: "In der Mitgliederliste vergeben",
      about: "Über die Rolle",
      name: "Name",
      nameHint: "Alle im Space sehen ihn, zum Beispiel „Moderation“.",
      // `taken`: der Server meldet den Namen als vergeben (`role_name_taken`).
      nameErrors: (max: number): Record<FieldErrorCode | "taken", string> => ({
        required: "Bitte fülle dieses Feld aus.",
        too_short: "Bitte fülle dieses Feld aus.",
        too_long: `Höchstens ${max} Zeichen.`,
        invalid: "Dieser Name enthält unzulässige Zeichen.",
        reserved: "So heißt eine feste Rolle. Bitte wähle einen anderen Namen.",
        not_allowed: "Dieser Name ist nicht zulässig.",
        taken: "Eine Rolle mit diesem Namen gibt es schon.",
      }),
      descriptionLabel: "Beschreibung",
      tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      from: "Beginnen mit den Rechten von",
      fromHint: "Die neue Rolle ist eine Kopie: Was sich an der anderen später ändert, erreicht sie nicht.",
      permissions: "Rechte",
      permissionsText: "Was ausgeschaltet ist, darf niemand mit dieser Rolle, auch wenn alle Mitglieder es dürfen.",
      permissionsMember: "Was alle mit der Rolle Mitglied dürfen. Die Rollen dieses Space haben eigene Rechte.",
      permissionsGuest: "Was Gäste dürfen, außer in ihren eigenen Konversationen mitzumachen.",
      guestsLock: "Das gilt erst, wenn auch Mitglieder @channel und @here verwenden dürfen.",
      readOnly: "Die Rollen eines Space ändern nur Owner. Du siehst, was diese hier erlaubt.",
      fixed: {
        owner: "Owner haben alle Rechte. Das kann niemand ändern.",
        admin: "Was Admins dürfen, steht fest. Für weniger lege eine Rolle an, die mit ihren Rechten beginnt.",
      },
      switchLock: "Du kannst nur umschalten, was deine eigene Rolle erlaubt.",
      saved: (name: string) => `Die Rolle ${name} ist gespeichert`,
    },
    new: {
      title: "Neue Rolle",
      submit: "Rolle anlegen",
      submitting: "Wird angelegt …",
      created: (name: string) => `Die Rolle ${name} ist angelegt`,
      limitReached: (max: number) => `Dieser Space hat schon ${max} eigene Rollen. Lösche zuerst eine.`,
    },
    confirmTake: {
      title: (name: string) => `${name} Rechte entziehen?`,
      text: (count: number, permissions: readonly string[]) =>
        `Das betrifft ${people(count)}. Ab sofort nicht mehr erlaubt: ${list.format(permissions)}.`,
      confirm: "Entziehen und speichern",
    },
    delete: {
      action: "Rolle löschen",
      title: (name: string) => `Rolle ${name} löschen?`,
      text: (count: number) =>
        count === 0
          ? "Diese Rolle hat niemand. Zurückholen lässt sie sich nicht."
          : `Das betrifft ${people(count)}. Wer die Rolle hat, ist danach einfaches Mitglied und darf nur noch, was alle Mitglieder dürfen. Zurückholen lässt sich die Rolle nicht.`,
      confirm: "Rolle löschen",
      done: (name: string) => `Die Rolle ${name} ist gelöscht`,
      failed: "Die Rolle wurde nicht gelöscht",
    },
    saveFailed: "Die Rolle wurde nicht gespeichert",
    duplicate: "Duplizieren",
    ownersOnly: {
      title: "Nur Owner",
      text: "Nichts davon erlaubt eine Rolle. Wer es tun soll, muss Owner sein.",
      items: {
        deleteSpace: "Den Space löschen und wiederherstellen",
        exportSpace: "Den Space exportieren",
        importWorkspace: "Einen Workspace aus Slack importieren",
        retention: "Festlegen, wie lange Nachrichten aufbewahrt werden",
        cleanUpPrivateChannels: "Private Channels aufräumen, denen man nicht angehört",
        openToApplications: "Den Space für verbundene Anwendungen öffnen",
        appointOwners: "Owner ernennen und herabstufen",
        editRoles: "Rollen anlegen, ändern und löschen",
      } satisfies Record<OwnerOnly, string>,
    },
  },
  members: {
    title: "Mitglieder",
    description: "Wer zu diesem Space gehört und welche Rolle die Person hat.",
    descriptionGuest: "Wer mit dir in einer Konversation ist.",
    filter: {
      label: "Rolle",
      all: "Alle Rollen",
      builtIn: "Feste Rollen",
      own: "Rollen dieses Space",
    },
    noGuests: "In diesem Space gibt es keine Gäste.",
    nobody: "Diese Rolle hat niemand.",
    rolesFailed: "Die Rollen dieses Space konnten nicht geladen werden.",
    guestUntil: (date: string) => `Gast bis ${date}`,
    you: "Du",
    bot: "Bot",
    // Jemand eines anderen Space (3.27), mit dem Namen seines Space neben dem eigenen.
    external: {
      of: (space: string) => `Mitglied des Space ${space}`,
      unnamed: "Anderer Space",
    },
    // An einer Person aus einem importierten Workspace, die kein Mitglied des Space ist.
    imported: "Importiert",
    deletedAccount: "Gelöschter Nutzer",
    status: {
      active: "Aktiv",
      deactivated: "Deaktiviert",
      removed: "Entfernt",
    } satisfies Record<MemberStatus, string>,
    actionsFor: (name: string) => `Aktionen für ${name}`,
    role: "Rolle",
    // Warum sich eine Rolle im Menü der Mitgliederliste nicht vergeben lässt.
    roleLocks: {
      owners: "Owner ernennen nur Owner.",
      guests: "Wer Gast ist, ändert nur, wer Gäste verwalten darf.",
      beyond: "Erlaubt mehr als deine eigene Rolle.",
    } satisfies Record<RoleLock, string>,
    deactivate: "Deaktivieren",
    activate: "Wieder aktivieren",
    remove: "Aus dem Space entfernen",
    rename: "Dein Profil in diesem Space",
    leave: "Space verlassen",
    confirmRemove: {
      title: (name: string) => `${name} entfernen?`,
      text: "Die Person verliert sofort den Zugang zu diesem Space. Ihre Nachrichten bleiben erhalten.",
      privateChannels: deletesPrivateChannels,
      invitations: revokesInvitations,
      confirm: "Entfernen",
    },
    confirmLeave: {
      title: (space: string) => `${space} verlassen?`,
      text: "Du verlierst den Zugang zu diesem Space. Zurück kommst du nur mit einer neuen Einladung.",
      privateChannels: deletesPrivateChannels,
      confirm: "Verlassen",
    },
    confirmDeactivate: {
      title: (name: string) => `${name} deaktivieren?`,
      text: "Die Person verliert den Zugang zu diesem Space, bis jemand sie wieder aktiviert.",
      privateChannels: (count: number) =>
        plural.select(count) === "one"
          ? `${count} privater Channel hat danach keine aktive Person mehr.`
          : `${count} private Channels haben danach keine aktive Person mehr.`,
      confirm: "Deaktivieren",
    },
    confirmDemote: {
      title: (role: string) => `Eigene Rolle auf ${role} herabstufen?`,
      text: "Du gibst damit Rechte in diesem Space ab und kannst sie dir nicht selbst zurückgeben.",
      confirm: "Herabstufen",
    },
    confirmGuest: {
      title: (name: string) => `${name} zum Gast machen?`,
      text: "Die Person verlässt den Haupt-Channel und sieht danach nur noch die Konversationen, denen sie angehört, und wer darin ist. Ihre übrigen Channels und Direktnachrichten behält sie.",
      confirm: "Zum Gast machen",
    },
    roleChanged: (name: string, role: string) => `${name} ist jetzt ${role}`,
    deactivated: (name: string) => `${name} ist deaktiviert`,
    activated: (name: string) => `${name} ist wieder aktiv`,
    removed: "Das Mitglied ist entfernt",
    left: (space: string) => `Du hast ${space} verlassen`,
    renamed: "Dein Profil in diesem Space ist gespeichert",
    roleFailed: "Die Rolle wurde nicht geändert",
    statusFailed: "Der Status wurde nicht geändert",
    removeFailed: "Das Mitglied wurde nicht entfernt",
    leaveFailed: "Du hast den Space nicht verlassen",
    profile: {
      title: "Dein Profil in diesem Space",
      description: (space: string) =>
        `So erscheinst du in ${space}. Ohne eigenen Namen oder eigenes Bild hier gelten die aus deinem Profil.`,
      displayName: "Anzeigename",
      displayNameHint: "Weicht er ab, nennt deine Profilkarte daneben den Namen deines Kontos.",
      memberTitle: "Titel",
      memberTitleHint: "Was du hier machst, zum Beispiel „Design, Team Apollo“.",
      phone: "Telefon",
      phoneHint: "Wer hier deine E-Mail-Adresse sieht, sieht auch diese Nummer.",
      picture: "Bild",
      pictureHint:
        "Steht nur in diesem Space neben deinem Namen, statt deines Profilbilds. Nacho schneidet es quadratisch zu.",
      colors: {
        title: "Farben",
        text: "Nur du siehst sie, und nur in diesem Space. Text bleibt auf jeder Farbe lesbar.",
        nacho: "Nacho",
        presets: {
          plum: "Pflaume",
          forest: "Wald",
          ocean: "Ozean",
          ember: "Glut",
          sand: "Sand",
          lagoon: "Lagune",
          slate: "Schiefer",
          midnight: "Mitternacht",
          nightshade: "Nachtschatten",
        } satisfies Record<ThemePresetId, string>,
        custom: "Eigene Farben …",
        selected: "(ausgewählt)",
        failed: "Die Farben wurden nicht gespeichert.",
      },
      customColors: {
        title: "Eigene Farben",
        description: "Vier Farben für diesen Space. Nacho leitet alle anderen daraus ab.",
        readable:
          "Text bleibt auf jeder Farbe lesbar: Wo eine Farbe zu wenig Kontrast hätte, passt Nacho die Schrift an.",
        fields: {
          navigation: "Navigation",
          selected: "Auswahl",
          accent: "Akzent",
          background: "Hintergrund",
        } satisfies Record<keyof ThemeColors, string>,
        hints: {
          navigation: "Space-Leiste und Seitenleiste",
          selected: "Der aktuelle Eintrag in der Seitenleiste",
          accent: "Die Hauptaktion, Zähler und Hervorhebungen",
          background: "Verlauf, Seiten, Karten und Dialoge",
        } satisfies Record<keyof ThemeColors, string>,
        picker: (field: string) => `${field}: Farbe wählen`,
        invalid: (example: string) => `Ein Hex-Wert wie ${example}.`,
        preview: "Vorschau",
        previewSpace: "Space",
        previewChannel: "allgemein",
        previewOther: "zufällig",
        previewAuthor: "Ada",
        previewMessage: "Wie gefällt euch das?",
        previewAction: "Senden",
        shareCode: "Code zum Teilen",
        shareHint: "Die vier Farben in einer Zeile: Kopiere deinen Code, oder füge den von jemand anderem hier ein.",
        codeInvalid: (example: string) => `Ein Code aus vier Farben wie ${example}.`,
        copy: "Code kopieren",
        copied: "Code kopiert",
        copyFailed: "Der Code wurde nicht kopiert",
        cancel: "Abbrechen",
        save: "Speichern",
        saving: "Wird gespeichert …",
      },
    },
  },
  // Die Karte hinter einem Namen und einem Bild (Spezifikation 3.3).
  profileCard: {
    // Was der Knopf auf einem Namen oder einem Bild tut.
    open: (name: string) => `Profil von ${name} anzeigen`,
    label: (name: string) => `Profil von ${name}`,
    loading: "Das Profil wird geladen …",
    hidden: "Mehr siehst du über diese Person nicht.",
    former: "Nicht mehr in diesem Space",
    accountName: (name: string) => `Name des Kontos: ${name}`,
    localTime: "Ortszeit",
    localTimes: {
      same: (time: string) => `${time}, dieselbe Zeit wie bei dir`,
      ahead: (time: string, hours: number, minutes: number) => `${time}, dir ${clockDifference(hours, minutes)} voraus`,
      behind: (time: string, hours: number, minutes: number) =>
        `${time}, ${clockDifference(hours, minutes)} hinter dir`,
    },
    email: "E-Mail-Adresse",
    phone: "Telefon",
    memberSince: "Mitglied seit",
    message: "Nachricht",
    mention: "Erwähnen",
    edit: "Profil bearbeiten",
    manage: "Mitglied verwalten",
    copyEmail: "E-Mail-Adresse kopieren",
    emailCopied: "E-Mail-Adresse kopiert",
    emailCopyFailed: "Die E-Mail-Adresse wurde nicht kopiert",
  },
  customEmoji: {
    title: "Emoji",
    description: "Die eigenen Emoji dieses Space: Alle hier verwenden sie in Nachrichten und als Reaktion, mit :name:.",
    list: "Emoji dieses Space",
    empty: "Dieser Space hat noch keine eigenen Emoji.",
    add: {
      open: "Emoji hinzufügen",
      title: "Emoji hinzufügen",
      description: "Ein Bild und ein Name, unter dem es alle in diesem Space verwenden.",
      picture: "Bild",
      choose: "Bild auswählen",
      change: "Anderes Bild",
      preparing: "Wird gelesen …",
      previewAlt: "Vorschau des Emoji",
      pictureHint: ({ kilobytes, side, frames }: EmojiAnimationLimits) =>
        `PNG, JPEG, GIF oder WebP. Nacho verkleinert es auf höchstens ${side} × ${side} Pixel. Ein animiertes GIF bewegt sich weiter, wenn es höchstens ${side} × ${side} Pixel, ${frames} Einzelbilder und ${kilobytes} KB hat.`,
      animationExceeds: (limits: readonly AnimationLimit[], { kilobytes, side, frames }: EmojiAnimationLimits) =>
        `Dieses GIF kann sich als Emoji nicht bewegen. Es hat ${list.format(
          limits.map(
            (limit) =>
              ({
                bytes: `mehr als ${kilobytes} KB`,
                side: `eine Seite mit mehr als ${side} Pixeln`,
                frames: `mehr als ${frames} Einzelbilder`,
              })[limit],
          ),
        )}. Du kannst sein erstes Bild als stehendes Emoji hinzufügen.`,
      useStill: "Erstes Bild verwenden",
      stillNote: "Dieses Emoji steht still: Nur das erste Bild des GIF wird hinzugefügt.",
      imageErrors: {
        required: "Bitte wähle ein Bild aus.",
        unreadable: "Diese Datei lässt sich nicht als Bild lesen.",
        too_short: "Dieses Bild wird nicht angenommen.",
        too_long: "Dieses Bild ist zu groß.",
        invalid: "Dieses Bild wird nicht angenommen.",
        reserved: "Dieses Bild wird nicht angenommen.",
        not_allowed: "Dieses Bild wird nicht angenommen.",
      } satisfies Record<FieldErrorCode | "unreadable", string>,
      name: "Name",
      nameHint: (max: number) =>
        `Kleinbuchstaben, Ziffern, - und _, 2 bis ${max} Zeichen. In Nachrichten steht das Emoji als :name:.`,
      namePlaceholder: "z. B. party_parrot",
      nameErrors: (max: number) =>
        ({
          required: "Bitte gib einen Namen ein.",
          too_short: "Mindestens 2 Zeichen.",
          too_long: `Höchstens ${max} Zeichen.`,
          invalid: "Nur Kleinbuchstaben, Ziffern, - und _.",
          reserved: "Dieser Name ist reserviert.",
          not_allowed: "Dieser Name ist nicht erlaubt.",
          taken: "Ein Emoji mit diesem Namen gibt es in diesem Space schon.",
        }) satisfies Record<FieldErrorCode | "taken", string>,
      submit: "Hinzufügen",
      submitting: "Wird hinzugefügt …",
      added: (name: string) => `:${name}: wurde hinzugefügt`,
      limitReached: (max: number) => `Ein Space hat höchstens ${max} Emoji. Entferne zuerst ein anderes.`,
    },
    remove: {
      open: (name: string) => `:${name}: entfernen`,
      confirm: {
        title: (name: string) => `:${name}: entfernen?`,
        text: "Der Name ist danach wieder frei. Nachrichten und Reaktionen, die das Emoji schon verwenden, zeigen es weiterhin; neue können es nicht mehr verwenden.",
        confirm: "Emoji entfernen",
      },
      done: (name: string) => `:${name}: wurde entfernt`,
      failed: "Das Emoji wurde nicht entfernt",
    },
  },
  groups: {
    title: "Gruppen",
    description: "Eine Gruppe erwähnt mit einem Namen alle, die zu ihr gehören.",
    list: "Gruppen dieses Space",
    empty: "In diesem Space gibt es noch keine Gruppen.",
    failed: "Die Gruppen konnten nicht geladen werden.",
    count: members,
    actionsFor: (handle: string) => `Aktionen für @${handle}`,
    handle: "Handle",
    handleHint: "Damit erwähnt man die Gruppe, mit @ davor: Kleinbuchstaben, Ziffern und Bindestriche.",
    handlePlaceholder: "z. B. design-team",
    handleErrors: (max: number): Record<FieldErrorCode | "taken", string> => ({
      required: "Bitte gib ein Handle an.",
      too_short: "Das ist zu kurz.",
      too_long: `Höchstens ${max} Zeichen.`,
      invalid: "Nur Kleinbuchstaben, Ziffern und Bindestriche, und nicht nur Bindestriche.",
      reserved: "Dieses Handle ist reserviert. Bitte wähle ein anderes.",
      not_allowed: "Dieses Handle ist nicht erlaubt.",
      taken: "Eine Gruppe mit diesem Handle gibt es schon.",
    }),
    name: "Name",
    namePlaceholder: "z. B. Design-Team",
    descriptionLabel: "Beschreibung",
    descriptionHint: "Wofür die Gruppe steht. Das sehen alle im Space.",
    tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
    create: {
      open: "Gruppe anlegen",
      title: "Gruppe anlegen",
      description: "Mitglieder fügst du danach hinzu.",
      submit: "Gruppe anlegen",
      submitting: "Wird angelegt …",
      created: (handle: string) => `@${handle} ist angelegt`,
      limitReached: (max: number) => `Ein Space hat höchstens ${max} Gruppen. Lösche zuerst eine andere.`,
    },
    edit: {
      open: "Bearbeiten",
      title: (handle: string) => `@${handle} bearbeiten`,
      description: "Nachrichten erwähnen die Gruppe danach unter ihrem neuen Handle.",
      saved: "Gruppe gespeichert",
    },
    delete: {
      open: "Löschen",
      confirm: {
        title: (handle: string) => `@${handle} löschen?`,
        text: "Wen die Gruppe in alten Nachrichten erwähnt hat, bleibt erwähnt; dort steht sie danach nur noch als Text. Das lässt sich nicht zurücknehmen.",
        confirm: "Gruppe löschen",
      },
      done: (handle: string) => `@${handle} ist gelöscht`,
      failed: "Die Gruppe wurde nicht gelöscht",
    },
    members: {
      open: "Mitglieder",
      title: (handle: string) => `Mitglieder von @${handle}`,
      description: "Wer zu dieser Gruppe gehört. Deaktivierte Mitglieder bleiben in ihr, zählen aber nicht.",
      empty: "Die Gruppe hat noch keine Mitglieder.",
      add: "Hinzufügen",
      remove: (name: string) => `${name} aus der Gruppe entfernen`,
      removed: (name: string) => `${name} gehört der Gruppe nicht mehr an`,
      removeFailed: "Das Mitglied wurde nicht entfernt",
      confirmRemove: {
        title: (name: string, handle: string) => `${name} aus @${handle} entfernen?`,
        description:
          "Wer die Gruppe erwähnt, erreicht die Person dann nicht mehr. Bisherige Nachrichten bleiben, wie sie sind.",
        confirm: "Entfernen",
      },
      limitReached: (max: number) => `Eine Gruppe hat höchstens ${max} Mitglieder.`,
      adding: {
        title: "Mitglieder hinzufügen",
        none: "Alle aktiven Mitglieder des Space gehören der Gruppe schon an.",
        guestLocked: "Gäste gehören keiner Gruppe an.",
        submit: (count: number) => (count === 0 ? "Hinzufügen" : `${members(count)} hinzufügen`),
        submitting: "Wird hinzugefügt …",
        added: (count: number) => `${members(count)} hinzugefügt`,
        failed: "Nicht alle wurden hinzugefügt",
      },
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
      guestNotInvited:
        "Der Gast wurde nicht eingeladen: Der Server wird gerade aktualisiert. Versuche es gleich noch einmal.",
      guestNotTakenBack:
        "Die Einladung wurde als Einladung für ein Mitglied gespeichert und ließ sich nicht zurücknehmen. Widerrufe sie in der Liste.",
      guestsLost: {
        title: "Nichts wurde gesendet",
        text: "Du darfst keine Gäste mehr einladen. Das Formular lädt jetzt ein Mitglied ein: Prüfe es und sende es noch einmal.",
      },
      role: "Einladen als",
      roleHint: "Ein Gast sieht nur die Channels, die du für ihn auswählst, und wer ihnen angehört.",
      channels: "Channels",
      channelsHint: (max: number) => `Der Gast tritt ihnen bei, höchstens ${max}. Den Haupt-Channel sieht kein Gast.`,
      channelSearch: "Channels suchen",
      channelSearchPlaceholder: "Teil des Namens",
      channelOptions: "Channels für den Gast",
      channelsSelected: (count: number, max: number) => `${count} von ${max} ausgewählt`,
      channelsNone: "Es gibt keinen Channel, in den du einen Gast einladen kannst.",
      channelsNoMatch: "Kein Channel passt zur Suche.",
      channelsSearching: "Channels werden gesucht …",
      channelErrors: (max: number): Record<FieldErrorCode, string> => ({
        required: "Bitte wähle mindestens einen Channel.",
        too_short: "Bitte wähle mindestens einen Channel.",
        too_long: `Höchstens ${max} Channels.`,
        invalid: "Mindestens einer der Channels ist archiviert oder für dich nicht mehr sichtbar. Bitte wähle neu.",
        reserved: "Mindestens einer der Channels lässt sich nicht wählen. Bitte wähle neu.",
        not_allowed: "Den Haupt-Channel sieht kein Gast. Bitte wähle andere Channels.",
      }),
      until: "Gast bis",
      untilHint:
        "Bis einschließlich zu diesem Tag. Danach ist der Gast deaktiviert. Ohne Angabe bleibt er, bis ihn jemand deaktiviert.",
      untilInvalid: "Bitte wähle heute oder einen späteren Tag.",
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
      channels,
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
    invitations: "Einladungen",
    messages: "Nachrichten",
    switches: {
      invitationLinksEnabled: {
        label: "Einladungslinks erlauben",
        hint: "Abgeschaltet lassen sich Einladungslinks weder erzeugen noch annehmen.",
      },
      linkPreviews: {
        label: "Vorschauen für Links",
        hint: "Nacho ruft die Seite hinter den ersten drei Links einer Nachricht auf und zeigt Titel, Beschreibung und Bild darunter.",
      },
      membersMayConnectApps: {
        label: "Diesen Space für Anwendungen öffnen",
        hint: "Alle außer Gästen dürfen dann eine Anwendung verbinden. Wer sie anbietet, erhält, was sie liest: alles, was ihre Person hier sieht, auch private Channels und Direktnachrichten. Solange das aus ist, erreicht keine Anwendung diesen Space.",
      },
    },
    applications: {
      title: "Verbundene Anwendungen",
      text: "Eine Anwendung, etwa ein KI-Assistent, die hier als das Mitglied handelt, das sie verbunden hat.",
      ownersOnly: "Das ändern nur Owner.",
    },
    usage: {
      title: "Mitglieder und Gäste",
      members: "Aktive Mitglieder",
      guests: "Aktive Gäste",
    },
    storage: {
      title: "Speicher",
      description: (days: number) =>
        `Eine gelöschte Datei bleibt noch ${days} Tage im Speicher. Sobald die Dateien in Benutzung oder alle Dateien zusammen ihre Grenze erreichen, kann niemand mehr etwas hochladen.`,
      used: "In Benutzung",
      of: (size: string, limit: string) => `${size} von ${limit}`,
      kept: "Nach dem Löschen aufbewahrt",
      removedOn: (date: string) => `Wird am ${date} endgültig entfernt`,
      removedBetween: (first: string, last: string) => `Wird zwischen dem ${first} und dem ${last} endgültig entfernt`,
      occupied: "Alle Dateien zusammen, mit Vorschaubildern",
    },
    search: {
      title: "Suche",
      language: "Suchsprache",
      languageHint:
        "In dieser Sprache bringt die Suche Wörter auf ihren Stamm: „Bericht“ findet dann auch „Berichte“. Nach einem Wechsel dauert es einen Moment, bis sich ältere Nachrichten so finden lassen.",
      languages: { de: "Deutsch", en: "Englisch" } satisfies Record<SearchLanguage, string>,
    },
    saved: "Einstellungen gespeichert",
    emoji: {
      title: "Emoji",
      text: "Die eigenen Emoji dieses Space hinzufügen und entfernen. Wer das darf, bestimmt die Rolle.",
      open: "Emoji verwalten",
    },
    domains: {
      title: "Domains",
      text: "Wer eine bestätigte E-Mail-Adresse unter einer dieser Domains hat, kann diesem Space ohne Einladung als Mitglied beitreten. Nur Owner sehen und ändern das.",
      list: "Domains dieses Space",
      standing: {
        pending: "Nicht nachgewiesen",
        proven: "Nachgewiesen",
        missing: "Eintrag fehlt",
        lapsed: "Abgelaufen",
      },
      explain: {
        pending:
          "Trage das im DNS der Domain ein, um nachzuweisen, dass sie euch gehört, und prüfe sie dann. Bis dahin lässt die Domain niemanden herein.",
        proven: "Lass den Eintrag im DNS stehen: Nacho sucht ihn jeden Tag.",
        unchecked: (since: string) =>
          `Lass den Eintrag im DNS stehen. Nacho hat ihn zuletzt am ${since} gefunden und konnte ihn seitdem nicht prüfen. Die Domain lässt weiter Leute herein.`,
        missing: (since: string, lapses: string) =>
          `Der Eintrag fehlt seit dem ${since}. Ist er bis zum ${lapses} nicht zurück, lässt die Domain niemanden mehr herein.`,
        lapsed: (count: number) =>
          `Der Eintrag hat ${days(count)} lang gefehlt, deshalb lässt die Domain niemanden mehr herein. Wer beigetreten ist, bleibt Mitglied. Trage ihn wieder ein und prüfe die Domain dann.`,
      },
      record: {
        type: "Typ",
        name: "Name",
        value: "Wert",
        copyName: "Name kopieren",
        copyValue: "Wert kopieren",
        nameCopied: "Name kopiert",
        valueCopied: "Wert kopiert",
        copyFailed: "Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn selbst.",
      },
      check: "Prüfen",
      checking: "Wird geprüft …",
      checkDomain: (domain: string) => `${domain} prüfen`,
      checkFailed: "Die Domain wurde nicht geprüft",
      found: (domain: string) => `Der Eintrag von ${domain} ist da`,
      remarks: {
        missing:
          "Der Eintrag wurde nicht gefunden. Bis ein neuer Eintrag überall sichtbar ist, können Stunden vergehen.",
        no_answer: "Das DNS hat nicht geantwortet. Bitte versuche es später noch einmal.",
      },
      add: {
        open: "Domain hinzufügen",
        title: "Domain hinzufügen",
        description: (max: number) =>
          `Danach bekommst du einen Eintrag für ihr DNS, der nachweist, dass die Domain euch gehört. Ein Space hat höchstens ${max} Domains.`,
        domain: "Domain",
        domainHint: "Was in den Adressen hinter dem @ steht. Subdomains gehören nicht dazu.",
        domainPlaceholder: "example.com",
        problems: {
          required: "Bitte gib eine Domain ein.",
          too_short: "Das ist keine Domain.",
          too_long: "Diese Domain ist zu lang.",
          invalid: "Bitte gib eine Domain wie example.com ein.",
          reserved: "Diese Domain ist reserviert.",
          not_allowed: "Unter dieser Domain bekommt jeder eine Adresse, deshalb kann sie keinen Space öffnen.",
          taken: "Diese Domain hat der Space schon.",
        },
        limitReached: (max: number) => `Dieser Space hat schon ${max} Domains.`,
        submit: "Hinzufügen",
        submitting: "Wird hinzugefügt …",
      },
      remove: {
        open: "Entfernen",
        domain: (domain: string) => `${domain} entfernen`,
        failed: "Die Domain wurde nicht entfernt",
        done: (domain: string) => `${domain} ist entfernt`,
        confirm: {
          title: (domain: string) => `${domain} entfernen?`,
          text: "Über diese Domain kann dann niemand mehr beitreten. Wer beigetreten ist, bleibt Mitglied. Fügst du sie später wieder hinzu, weist du sie mit einem neuen Eintrag erneut nach.",
          confirm: "Domain entfernen",
        },
      },
    },
    roles: {
      title: "Rollen",
      text: "Was Mitglieder und Gäste in diesem Space dürfen, und Rollen mit eigenen Rechten.",
      open: "Rollen öffnen",
    },
    auditLog: {
      title: "Audit-Protokoll",
      text: "Wer Mitglieder, Rollen, Einladungen, Channels und Einstellungen geändert hat und wann. Das Protokoll zu lesen, steht nicht darin.",
      open: "Audit-Protokoll öffnen",
    },
    import: {
      title: "Import aus Slack",
      text: "Holt den Verlauf der öffentlichen Channels eines Workspace aus Slack in diesen Space, mit Personen, Zeiten und Threads. Danach findet ihn die Suche.",
      open: "Import öffnen",
    },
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
  audit: {
    title: "Audit-Protokoll",
    description: "Wer in diesem Space was geändert hat und wann.",
    refresh: "Aktualisieren",
    pending: "Das Protokoll wird geladen …",
    entries: "Einträge",
    count: (count: number, more: boolean) => (more ? `${entries(count)}, weitere folgen` : entries(count)),
    empty: {
      title: "Keine Einträge",
      text: "Das Protokoll ist noch leer.",
      filtered: "Kein Eintrag passt zu den Filtern. Ohne Filter gibt es vielleicht welche.",
    },
    filters: {
      title: "Protokoll einengen",
      action: "Aktion",
      anyAction: "Alle Aktionen",
      customActions: (count: number) => `${count} ausgewählte Aktionen`,
      groups: {
        space: "Space",
        members: "Mitglieder und Rollen",
        invitations: "Einladungen",
        channels: "Channels",
        groups: "Gruppen",
        content: "Nachrichten und Dateien",
        integrations: "Bots, Tokens, Webhooks, Commands und Abonnements",
        workflows: "Workflows",
        emoji: "Emoji",
        applications: "Verbundene Anwendungen",
        imports: "Importe",
        domains: "Domains",
      } satisfies Record<AuditGroup, string>,
      wholeGroup: {
        space: "Alles zum Space",
        members: "Alles zu Mitgliedern und Rollen",
        invitations: "Alles zu Einladungen",
        channels: "Alles zu Channels",
        groups: "Alles zu Gruppen",
        content: "Alles zu Nachrichten und Dateien",
        integrations: "Alles zu Bots, Tokens, Webhooks, Commands und Abonnements",
        workflows: "Alles zu Workflows",
        emoji: "Alles zu Emoji",
        applications: "Alles zu verbundenen Anwendungen",
        imports: "Alles zu Importen",
        domains: "Alles zu Domains",
      } satisfies Record<AuditGroup, string>,
      actions: {
        "space.created": "Space angelegt",
        "space.updated": "Einstellungen geändert",
        "space.retention_changed": "Aufbewahrung geändert",
        "space.deleted": "Space gelöscht",
        "space.restored": "Space wiederhergestellt",
        "space.exported": "Space exportiert",
        "member.joined": "Beigetreten",
        "member.role_changed": "Rolle geändert",
        "member.deactivated": "Deaktiviert",
        "member.reactivated": "Wieder aktiviert",
        "member.removed": "Aus dem Space entfernt",
        "member.left": "Space verlassen",
        "role.created": "Rolle angelegt",
        "role.updated": "Rolle bearbeitet",
        "role.deleted": "Rolle gelöscht",
        "invitation.created": "Eingeladen",
        "invitation.renewed": "Einladung erneut gesendet",
        "invitation.revoked": "Einladung zurückgezogen",
        "channel.created": "Channel angelegt",
        "channel.updated": "Channel geändert",
        "channel.retention_changed": "Aufbewahrung eines Channels geändert",
        "channel.deleted": "Channel gelöscht",
        "channel.member_added": "Zu einem Channel hinzugefügt",
        "channel.member_removed": "Aus einem Channel entfernt",
        "channel.poster_added": "Zu denen hinzugefügt, die schreiben dürfen",
        "channel.poster_removed": "Von denen entfernt, die schreiben dürfen",
        "channel.share_invited": "Space in einen Channel eingeladen",
        "channel.share_revoked": "Einladung in einen Channel zurückgezogen",
        "channel.shared": "Channel mit einem Space geteilt",
        "channel.unshared": "Teilen eines Channels beendet",
        "group.created": "Gruppe angelegt",
        "group.updated": "Gruppe geändert",
        "group.deleted": "Gruppe gelöscht",
        "group.member_added": "Zu einer Gruppe hinzugefügt",
        "group.member_removed": "Aus einer Gruppe entfernt",
        "message.deleted": "Nachricht gelöscht",
        "message.file_removed": "Datei aus einer Nachricht entfernt",
        "file.blocked": "Datei gesperrt",
        "bot.created": "Bot angelegt",
        "bot.updated": "Bot geändert",
        "bot.removed": "Bot entfernt",
        "token.created": "Token erstellt",
        "token.revoked": "Token widerrufen",
        "webhook.created": "Webhook angelegt",
        "webhook.reissued": "Webhook-Adresse ersetzt",
        "webhook.revoked": "Webhook widerrufen",
        "command.created": "Command angelegt",
        "command.updated": "Command geändert",
        "command.removed": "Command entfernt",
        "workflow.created": "Workflow angelegt",
        "workflow.updated": "Workflow geändert",
        "workflow.published": "Workflow veröffentlicht",
        "workflow.unpublished": "Veröffentlichung zurückgenommen",
        "workflow.disabled": "Workflow vom System abgeschaltet",
        "workflow.removed": "Workflow entfernt",
        "workflow.activated": "Workflow in einem Channel eingeschaltet",
        "workflow.deactivated": "Workflow in einem Channel ausgeschaltet",
        "workflow.reissued": "Neues Secret eines Workflows",
        "workflow.address_reissued": "Workflow-Adresse ersetzt",
        "emoji.created": "Emoji hinzugefügt",
        "emoji.removed": "Emoji entfernt",
        "connection.created": "Anwendung verbunden",
        "connection.ended": "Verbindung einer Anwendung beendet",
        "import.started": "Import begonnen",
        "import.finished": "Import beendet",
        "import.cancelled": "Import abgebrochen",
        "import.failed": "Import fehlgeschlagen",
        "domain.added": "Domain hinzugefügt",
        "domain.proven": "Domain nachgewiesen",
        "domain.lapsed": "Domain abgelaufen",
        "domain.removed": "Domain entfernt",
        "subscription.created": "Abonnement angelegt",
        "subscription.updated": "Abonnement geändert",
        "subscription.enabled": "Abonnement wieder eingeschaltet",
        "subscription.reissued": "Neues Secret für ein Abonnement",
        "subscription.removed": "Abonnement entfernt",
      } satisfies Record<AuditAction, string>,
      actor: {
        label: "Ausgeführt von",
        search: "Mitglied suchen",
        searchPlaceholder: "Name",
        any: "Allen",
        unknown: "Jemand anderem",
        more: "Es gibt weitere; das Suchfeld grenzt die Auswahl ein.",
        listFailed: "Die Mitglieder für „Ausgeführt von“ wurden nicht geladen",
        oneFailed: "Wer unter „Ausgeführt von“ gewählt ist, wurde nicht geladen",
      },
      since: "Von",
      until: "Bis",
      reset: "Filter zurücksetzen",
    },
    open: {
      channel: "Zum Channel",
      conversation: "Zur Unterhaltung",
      message: "Zur Nachricht",
    },
    // Wer gehandelt hat, wenn es niemand war; steht am Satzanfang.
    system: "Das System",
    // Steht nach „in“.
    directConversation: "einer Direktnachricht",
    fields: {
      name: "Name",
      icon: "Icon",
      iconImage: "Bild als Icon",
      "settings.searchLanguage": "Suchsprache",
      "settings.membersMayInvite": "Mitglieder dürfen einladen",
      "settings.invitationLinksEnabled": "Einladungslinks",
      "settings.membersMayCreateChannels": "Mitglieder dürfen Channels anlegen",
      "settings.membersMayMentionChannel": "@channel und @here für Mitglieder",
      "settings.membersMayManageGroups": "Mitglieder dürfen Gruppen verwalten",
      "settings.membersMayAddEmoji": "Mitglieder dürfen Emoji hinzufügen",
      "settings.membersMayConnectApps": "Offen für Anwendungen",
      "settings.membersMayManageBots": "Mitglieder dürfen Bots verwalten",
      picture: "Bild",
      "settings.linkPreviews": "Link-Vorschauen",
      handle: "Handle",
      topic: "Thema",
      description: "Beschreibung",
      permissions: "Rechte",
      private: "Sichtbarkeit",
      archived: "Archivierung",
      postingRestricted: "wer schreiben darf",
      repliesRestricted: "wer in Threads antworten darf",
      default: "Standard-Channel",
      main: "Haupt-Channel",
      usageHint: "Argumente",
      url: "Adresse",
      mentions: "Erwähnungen als IDs",
      emoji: "Emoji",
      timeZone: "Zeitzone",
      trigger: "Auslöser",
      steps: "Schritte",
      mentionChannel: "@channel und @here",
      eventTypes: "Events",
    },
    list: (items: readonly string[]) => list.format(items),
    // Ein Satz je Aktion, aus dem, was der Eintrag nennt (AuditParts).
    actions: {
      "space.created": ({ actor }) => `${actor} hat den Space angelegt`,
      "space.updated": ({ actor, changed }) =>
        changed === ""
          ? `${actor} hat die Einstellungen geändert`
          : `${actor} hat die Einstellungen geändert: ${changed}`,
      "space.retention_changed": ({ actor, of, period, periodBefore, appliesFrom }) =>
        `${actor} hat die Aufbewahrung ${of === "channels" ? "in Channels" : "von Direktnachrichten"} von ${kept(periodBefore)} auf ${kept(period)} geändert${fromDay(appliesFrom)}`,
      "space.deleted": ({ actor }) => `${actor} hat den Space gelöscht`,
      "space.restored": ({ actor }) => `${actor} hat den Space wiederhergestellt`,
      "space.exported": ({ actor }) => `${actor} hat den Space exportiert`,
      "member.joined": ({ target, kind, domain }) => {
        if (domain !== "") {
          return `${target} ist dem Space über die Domain ${domain} beigetreten`;
        }
        if (kind === "link") {
          return `${target} ist dem Space über einen Einladungslink beigetreten`;
        }
        return kind === "email"
          ? `${target} ist dem Space über eine Einladung per E-Mail beigetreten`
          : `${target} ist dem Space beigetreten`;
      },
      "member.role_changed": ({ actor, target, from, to }) =>
        `${actor} hat die Rolle von ${target} von „${from}“ auf „${to}“ geändert`,
      "member.deactivated": ({ actor, target }) => `${actor} hat ${target} deaktiviert`,
      "member.reactivated": ({ actor, target }) => `${actor} hat ${target} wieder aktiviert`,
      "member.removed": ({ actor, target, spaceRole }) =>
        `${actor} hat ${withRole(target, spaceRole)} aus dem Space entfernt`,
      "member.left": ({ target, spaceRole, reason }) =>
        reason === "account_deleted"
          ? `${withRole(target, spaceRole)} hat den Space verlassen, weil das Konto gelöscht wurde`
          : `${withRole(target, spaceRole)} hat den Space verlassen`,
      "role.created": ({ actor, spaceRole }) => `${actor} hat die Rolle „${spaceRole}“ angelegt`,
      "role.updated": ({ actor, spaceRole, changed, added, removed }) => {
        const sentence = `${actor} hat die Rolle „${spaceRole}“ geändert`;
        const permissions = [added === "" ? null : `neu: ${added}`, removed === "" ? null : `nicht mehr: ${removed}`]
          .filter((part) => part !== null)
          .join("; ");
        return `${sentence}${changed === "" ? "" : `: ${changed}`}${permissions === "" ? "" : ` (${permissions})`}`;
      },
      "role.deleted": ({ actor, spaceRole, holders }) =>
        holders === 0
          ? `${actor} hat die Rolle „${spaceRole}“ gelöscht`
          : `${actor} hat die Rolle „${spaceRole}“ gelöscht, die für ${members(holders)} galt`,
      "invitation.created": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} hat einen Einladungslink erzeugt`;
        }
        return invitee === null
          ? `${actor} hat jemanden per E-Mail eingeladen`
          : `${actor} hat ${invitee} per E-Mail eingeladen`;
      },
      "invitation.renewed": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} hat einen Einladungslink erneuert`;
        }
        return invitee === null
          ? `${actor} hat eine Einladung erneut gesendet`
          : `${actor} hat die Einladung an ${invitee} erneut gesendet`;
      },
      "invitation.revoked": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} hat einen Einladungslink zurückgezogen`;
        }
        return invitee === null
          ? `${actor} hat eine Einladung zurückgezogen`
          : `${actor} hat die Einladung an ${invitee} zurückgezogen`;
      },
      "channel.created": ({ actor, target, kind }) =>
        kind === "private"
          ? `${actor} hat den privaten Channel ${target} angelegt`
          : `${actor} hat den Channel ${target} angelegt`,
      "channel.updated": ({ actor, target, changed }) =>
        changed === "" ? `${actor} hat ${target} geändert` : `${actor} hat ${target} geändert: ${changed}`,
      "channel.retention_changed": ({ actor, target, own, period, periodBefore, appliesFrom }) =>
        own
          ? `${actor} hat die Aufbewahrung in ${target} von ${kept(periodBefore)} auf ${kept(period)} geändert${fromDay(appliesFrom)}`
          : `${actor} hat die Aufbewahrung in ${target} von ${kept(periodBefore)} auf die des Space geändert${fromDay(appliesFrom)}`,
      "channel.deleted": ({ actor, target, reason }) =>
        reason === "empty"
          ? `Der Channel ${target} wurde gelöscht, weil ihm kein Mitglied mehr angehörte`
          : reason === "orphaned"
            ? `${actor} hat den privaten Channel ${target} gelöscht, dem keine aktive Person mehr angehörte`
            : `${actor} hat den Channel ${target} gelöscht`,
      "channel.member_added": ({ actor, target, member, all, count }) =>
        all
          ? `${actor} hat ${members(count)} des Space zu ${target} hinzugefügt`
          : `${actor} hat ${member} zu ${target} hinzugefügt`,
      "channel.member_removed": ({ actor, target, member }) => `${actor} hat ${member} aus ${target} entfernt`,
      "channel.poster_added": ({ actor, target, member }) =>
        `${actor} hat ${member} zu denen hinzugefügt, die in ${target} schreiben dürfen`,
      "channel.poster_removed": ({ actor, target, member }) =>
        `${actor} hat ${member} von denen entfernt, die in ${target} schreiben dürfen`,
      "channel.share_invited": ({ actor, target }) => `${actor} hat einen anderen Space in ${target} eingeladen`,
      "channel.share_revoked": ({ actor, target }) =>
        `${actor} hat die Einladung eines anderen Space in ${target} zurückgezogen`,
      // Im Space, der den Channel geteilt hat, verbindet ihn das System, sobald der andere Space angenommen hat.
      "channel.shared": ({ actor, system, target, space }) =>
        system
          ? `${target} ist jetzt mit ${toSpace(space)} geteilt`
          : `${actor} hat ${target} mit ${toSpace(space)} geteilt`,
      "channel.unshared": ({ actor, target, space, by }) =>
        by === "there"
          ? `${theSpace(space)} hat das Teilen von ${target} beendet`
          : `${actor} hat das Teilen von ${target} mit ${toSpace(space)} beendet`,
      "group.created": ({ actor, target }) => `${actor} hat die Gruppe ${target} angelegt`,
      "group.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} hat die Gruppe ${target} geändert`
          : `${actor} hat die Gruppe ${target} geändert: ${changed}`,
      "group.deleted": ({ actor, target }) => `${actor} hat die Gruppe ${target} gelöscht`,
      "group.member_added": ({ actor, target, member }) => `${actor} hat ${member} zur Gruppe ${target} hinzugefügt`,
      "group.member_removed": ({ actor, target, member }) => `${actor} hat ${member} aus der Gruppe ${target} entfernt`,
      "message.deleted": ({ actor, author, conversation }) =>
        `${actor} hat eine Nachricht von ${author} in ${conversation} gelöscht`,
      "message.file_removed": ({ actor, author, conversation, fileName }) =>
        `${actor} hat die Datei ${fileName} aus einer Nachricht von ${author} in ${conversation} entfernt`,
      "file.blocked": ({ target, signature }) =>
        signature === ""
          ? `Die Virenprüfung hat die Datei ${target} gesperrt`
          : `Die Virenprüfung hat die Datei ${target} gesperrt: ${signature}`,
      "bot.created": ({ actor, target }) => `${actor} hat den Bot ${target} angelegt`,
      "bot.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} hat den Bot ${target} geändert`
          : `${actor} hat den Bot ${target} geändert: ${changed}`,
      "bot.removed": ({ actor, target }) => `${actor} hat den Bot ${target} entfernt`,
      "token.created": ({ actor, target, bot }) => `${actor} hat das Token „${target}“ für ${bot} erstellt`,
      "token.revoked": ({ actor, target, bot }) => `${actor} hat das Token „${target}“ von ${bot} widerrufen`,
      "webhook.created": ({ actor, target, bot }) =>
        `${actor} hat in ${target} einen Webhook angelegt, der als ${bot} schreibt`,
      "webhook.reissued": ({ actor, target, bot }) =>
        `${actor} hat die Adresse des Webhooks von ${bot} in ${target} ersetzt`,
      "webhook.revoked": ({ actor, target, bot }) => `${actor} hat den Webhook von ${bot} in ${target} widerrufen`,
      "command.created": ({ actor, target, command }) =>
        `${actor} hat den Command /${command} angelegt, der als ${target} antwortet`,
      "command.updated": ({ actor, command, changed }) =>
        changed === ""
          ? `${actor} hat den Command /${command} geändert`
          : `${actor} hat den Command /${command} geändert: ${changed}`,
      "command.removed": ({ actor, command }) => `${actor} hat den Command /${command} entfernt`,
      "workflow.created": ({ actor, target, bot, source, workflow }) =>
        source === "file"
          ? `${actor} hat den Workflow ${target} aus einer Datei angelegt, der als ${bot} handelt`
          : source === "copy"
            ? `${actor} hat den Workflow ${target} als Kopie von ${workflow} angelegt, der als ${bot} handelt`
            : source === "template"
              ? `${actor} hat den Workflow ${target} aus einer Vorlage angelegt, der als ${bot} handelt`
              : `${actor} hat den Workflow ${target} angelegt, der als ${bot} handelt`,
      "workflow.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} hat den Workflow ${target} geändert`
          : `${actor} hat den Workflow ${target} geändert: ${changed}`,
      "workflow.published": ({ actor, target, hosts }) =>
        hosts === ""
          ? `${actor} hat den Workflow ${target} veröffentlicht`
          : `${actor} hat den Workflow ${target} veröffentlicht, der ${hosts} aufruft`,
      "workflow.unpublished": ({ actor, target }) =>
        `${actor} hat die Veröffentlichung des Workflows ${target} zurückgenommen`,
      "workflow.disabled": ({ target }) =>
        `Der Workflow ${target} wurde abgeschaltet, weil seine Läufe immer wieder fehlschlugen`,
      "workflow.removed": ({ actor, target }) => `${actor} hat den Workflow ${target} entfernt`,
      "workflow.activated": ({ actor, target, workflow, address }) =>
        address
          ? `${actor} hat den Workflow ${workflow} in ${target} eingeschaltet, mit einer Adresse für Aufrufe`
          : `${actor} hat den Workflow ${workflow} in ${target} eingeschaltet`,
      "workflow.deactivated": ({ actor, target, workflow }) =>
        `${actor} hat den Workflow ${workflow} in ${target} ausgeschaltet`,
      "workflow.reissued": ({ actor, target }) => `${actor} hat ein neues Secret für den Workflow ${target} erstellt`,
      "workflow.address_reissued": ({ actor, target, workflow }) =>
        `${actor} hat dem Workflow ${workflow} in ${target} eine neue Adresse gegeben`,
      "subscription.created": ({ actor, target }) => `${actor} hat ein Event-Abonnement für ${target} angelegt`,
      "subscription.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} hat ein Event-Abonnement von ${target} geändert`
          : `${actor} hat ein Event-Abonnement von ${target} geändert: ${changed}`,
      "subscription.enabled": ({ actor, target }) =>
        `${actor} hat ein Event-Abonnement von ${target} wieder eingeschaltet`,
      "subscription.reissued": ({ actor, target }) =>
        `${actor} hat einem Event-Abonnement von ${target} ein neues Secret gegeben`,
      "subscription.removed": ({ actor, target }) => `${actor} hat ein Event-Abonnement von ${target} entfernt`,
      "emoji.created": ({ actor, emoji }) => `${actor} hat das Emoji :${emoji}: hinzugefügt`,
      "emoji.removed": ({ actor, emoji }) => `${actor} hat das Emoji :${emoji}: entfernt`,
      "connection.created": ({ member, application, host, write }) =>
        `${member} hat die Anwendung ${withHost(application, host)} verbunden, ${write ? "zum Lesen und Schreiben" : "nur zum Lesen"}`,
      "connection.ended": ({ member, application, host, reason }) => {
        const ended = `Die Anwendung ${withHost(application, host)} ist nicht mehr als ${member} verbunden`;
        const why = connectionEnd(reason);
        return why === null ? ended : `${ended}: ${why}`;
      },
      "import.started": ({ actor, channels: count }) =>
        `${actor} hat den Import von ${channels(count)} aus Slack begonnen`,
      "import.finished": ({ channels: count, messages, keptForever }) =>
        `Der Import aus Slack ist fertig: ${channels(count)} mit ${manyMessages(messages)}${keptForever ? ", unbegrenzt aufbewahrt, bis ein Owner eine andere Frist setzt" : ""}`,
      "import.cancelled": ({ actor }) => `${actor} hat den Import aus Slack abgebrochen`,
      "import.failed": ({ reason }): string =>
        reason === "expired"
          ? "Der Import aus Slack ist fehlgeschlagen: Er war nicht rechtzeitig fertig"
          : "Der Import aus Slack ist fehlgeschlagen",
      "domain.added": ({ actor, domain }) => `${actor} hat die Domain ${domain} hinzugefügt`,
      "domain.proven": ({ actor, domain }) => `${actor} hat die Domain ${domain} nachgewiesen`,
      "domain.lapsed": ({ domain }) => `Die Domain ${domain} ist abgelaufen, weil ihr Eintrag im DNS gefehlt hat`,
      "domain.removed": ({ actor, domain }) => `${actor} hat die Domain ${domain} entfernt`,
    } satisfies Record<AuditAction, (parts: AuditParts) => string>,
    // Eine Aktion, die dieser Client noch nicht kennt, erscheint mit ihrem Code.
    unknown: (actor: string, code: string) => `${actor}: ${code}`,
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
    commands: {
      title: "Commands",
      text: (max: number) =>
        `Eigene Slash-Commands rufen ein System eures Teams auf und antworten als Bot: nur für die Person, die sie ausführt, oder mit einer Nachricht in der Unterhaltung. Ein Space hat höchstens ${max} eigene Commands.`,
      add: "Command anlegen",
      empty: "Dieser Space hat noch keine eigenen Commands.",
      list: "Eigene Commands dieses Space",
      integrationsOff:
        "Diese Installation führt gerade keine eigenen Commands aus. Du kannst sie trotzdem anlegen und ändern; sie laufen, sobald der Betrieb sie wieder einschaltet.",
      answersAs: (bot: string) => `Antwortet als ${bot}`,
      createdBy: (name: string, date: string) => `Angelegt von ${name} am ${date}`,
      mentions: "Erwähnungen als IDs",
      state: { active: "Aktiv", paused: "Läuft nicht" },
      paused: {
        builtin_name: "Ein eingebauter Command trägt jetzt diesen Namen. Benenne diesen um, damit er wieder läuft.",
        bot_removed: "Sein Bot wurde entfernt. Lege den Command mit einem anderen Bot neu an.",
        integrations_off: "Läuft nicht, solange die Installation eigene Commands ausgeschaltet hat.",
        unknown: "Läuft gerade nicht.",
      } satisfies Record<CommandPause | "unknown", string>,
      form: {
        name: "Name",
        nameHint: (max: number) =>
          `Kleinbuchstaben, Ziffern, - und _, höchstens ${max} Zeichen. Nicht der Name eines eingebauten Commands.`,
        usageHint: "Argumente",
        usageHintHint: "Was hinter dem Namen steht, zum Beispiel [Dienst]. Das Eingabefeld zeigt es an.",
        description: "Beschreibung",
        descriptionHint: "Was der Command tut. Das Eingabefeld zeigt es an.",
        url: "Adresse",
        urlHint: "Nacho schickt jeden Aufruf per POST an diese Adresse, signiert mit dem Secret des Commands.",
        mentions: "Erwähnungen als IDs",
        mentionsHint:
          "Das System bekommt erwähnte Mitglieder und Channels als IDs. Ohne diese Einstellung bekommt es den Text so, wie er getippt wurde.",
        bot: "Bot",
        newBot: "Neuer Bot",
        botHint:
          "Als dieser Bot antwortet der Command. Er tritt keiner Unterhaltung bei und lässt sich später nicht wechseln.",
        botName: "Name des neuen Bots",
        preview: "Im Eingabefeld",
        nameReserved: "So heißt ein eingebauter Command.",
        urlNotAllowed: "Diese Adresse darf die Installation nicht aufrufen.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        create: "Anlegen",
        creating: "Wird angelegt …",
        save: "Speichern",
        saving: "Wird gespeichert …",
        limitReached: (max: number, bots: number) =>
          `Ein Space hat höchstens ${max} eigene Commands und ${bots} Bots. Entferne zuerst einen.`,
      },
      create: {
        title: "Command anlegen",
        description: "Danach bekommst du einmal das Secret, mit dem das System hinter dem Command die Aufrufe prüft.",
      },
      edit: {
        title: (name: string) => `/${name} bearbeiten`,
        description: "Name, Argumente, Beschreibung, Adresse und Erwähnungen. Bot und Secret bleiben.",
        button: "Bearbeiten",
        saved: "Command gespeichert",
      },
      remove: {
        button: "Entfernen",
        title: (name: string) => `/${name} entfernen?`,
        text: "Niemand kann ihn mehr ausführen, und spätere Antworten seines Systems kommen nicht mehr an. Sein Bot und was er geschrieben hat bleiben.",
        confirm: "Entfernen",
        removed: (name: string) => `/${name} entfernt`,
        failed: "Der Command wurde nicht entfernt",
      },
      created: {
        title: (name: string) => `Das Secret von /${name}`,
        warning:
          "Hinterlege das Secret jetzt im System hinter dem Command. Später lässt es sich nicht mehr anzeigen; ohne es hilft nur, den Command neu anzulegen.",
        signature:
          "Jeder Aufruf trägt die Header X-Nacho-Timestamp und X-Nacho-Signature: v1= und HMAC-SHA256 mit diesem Secret über „v1:“, den Zeitstempel, „:“ und den Body, hexadezimal. Weise Aufrufe ab, deren Zeitstempel mehr als fünf Minuten abweicht.",
        label: "Secret",
        copy: "Kopieren",
        copied: "Secret kopiert",
        copyFailed: "Kopieren war nicht möglich. Markiere das Secret und kopiere es von Hand.",
        done: "Fertig",
      },
    },
    subscriptions: {
      title: "Event-Abonnements",
      text: (max: number) =>
        `Nacho meldet dem Bot mit einem signierten POST an eine Adresse von euch, was in seinen Unterhaltungen passiert. Höchstens ${max} je Bot.`,
      add: "Abonnement anlegen",
      empty: "Noch kein Abonnement. Ohne eines erfährt der Bot nur, was ein Skript selbst abfragt.",
      integrationsOff:
        "Diese Installation ruft gerade keine Systeme auf. Die Abonnements bleiben; ihre Aufrufe gehen wieder raus, sobald der Betrieb ausgehende Integrationen einschaltet.",
      createdBy: (name: string, date: string) => `Angelegt von ${name} am ${date}`,
      states: {
        active: "Aktiv",
        paused: "Pausiert",
        disabled: "Abgeschaltet",
        off: "Aus",
        unknown: "Nicht aktiv",
      } satisfies Record<SubscriptionState | "unknown", string>,
      notes: {
        failing: (date: string, hours: number) =>
          `Aufrufe schlagen seit ${date} fehl. Gibt ein Aufruf nach ${hours} Stunden auf, ohne dass einer ankam, wird das Abonnement abgeschaltet.`,
        paused: (time: string, waiting: number) =>
          `Mehr als ${waiting.toLocaleString("de")} Aufrufe warteten: Bis ${time} kommt nichts Neues dazu. Danach erhält die Adresse ein Resync.`,
        disabled: (date: string, hours: number) =>
          `Am ${date} abgeschaltet, weil ${hours} Stunden lang kein Aufruf ankam. Schalte es wieder ein, sobald die Adresse antwortet.`,
        off: "Die Installation hat ausgehende Integrationen ausgeschaltet.",
      },
      types: {
        "message.created": "Nachricht geschrieben",
        "message.changed": "Nachricht geändert",
        "message.deleted": "Nachricht gelöscht",
        "reaction.added": "Reaktion hinzugefügt",
        "reaction.removed": "Reaktion entfernt",
        "bot.added": "Bot hinzugefügt",
        "bot.removed": "Bot entfernt",
        "member.joined": "Mitglied beigetreten",
        "member.left": "Mitglied gegangen",
        "bot.mentioned": "Bot erwähnt",
      } satisfies Record<EventType, string>,
      enable: "Wieder einschalten",
      enabled: "Abonnement wieder eingeschaltet",
      enableFailed: "Das Abonnement wurde nicht eingeschaltet",
      test: {
        button: "Test-Event senden",
        delivered: "Das Test-Event ist angekommen",
        notDelivered: "Das Test-Event ist nicht angekommen. Die letzten Aufrufe zeigen, warum.",
        failed: "Das Test-Event wurde nicht gesendet",
      },
      form: {
        url: "Adresse",
        urlHint: (seconds: number) =>
          `Nacho schickt jeden Aufruf mit POST an diese Adresse, signiert mit dem Secret. Sie muss zuerst die Challenge beantworten, innerhalb von ${seconds} Sekunden.`,
        urlNotAllowed: "Die Installation darf diese Adresse nicht aufrufen.",
        types: "Events",
        typesHint:
          "Was der Bot erfährt, nur aus den Unterhaltungen, zu denen er gehört. Was er selbst tut, erfährt er nicht.",
        typesRequired: "Wähle mindestens ein Event.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        create: "Anlegen",
        save: "Speichern",
        checking: "Prüfe die Adresse …",
        limitReached: (max: number) => `Ein Bot hat höchstens ${max} Abonnements. Entferne zuerst eines.`,
      },
      create: {
        title: (bot: string) => `Event-Abonnement für ${bot}`,
        description:
          "Nacho prüft die Adresse mit einer Challenge. Danach bekommst du einmal das Secret, mit dem sie die Aufrufe prüft.",
      },
      edit: {
        title: (bot: string) => `Event-Abonnement von ${bot} bearbeiten`,
        description: "Adresse und Events. Eine neue Adresse beantwortet zuerst die Challenge; das Secret bleibt.",
        button: "Bearbeiten",
        saved: "Abonnement gespeichert",
      },
      remove: {
        button: "Entfernen",
        title: "Abonnement entfernen?",
        text: "Wartende Aufrufe gehen nicht mehr raus, und die Liste der letzten Aufrufe geht mit.",
        confirm: "Entfernen",
        removed: "Abonnement entfernt",
        failed: "Das Abonnement wurde nicht entfernt",
      },
      reissue: {
        button: "Neues Secret",
        title: "Neues Secret erzeugen?",
        text: "Ab sofort signiert Nacho jeden Aufruf mit dem neuen Secret, auch die wartenden. Hinterlege es gleich an der Adresse.",
        confirm: "Neues Secret",
        failed: "Es wurde kein neues Secret erzeugt",
        dialogTitle: "Das neue Secret",
        dialogDescription: "Es wird nur jetzt angezeigt.",
      },
      created: {
        title: "Das Secret des Abonnements",
        reissuedTitle: "Das neue Secret",
        warning:
          "Hinterlege das Secret jetzt an der Adresse. Später lässt es sich nicht mehr anzeigen; dann hilft nur ein neues.",
        reissuedWarning: "Hinterlege das neue Secret jetzt an der Adresse. Das alte gilt nicht mehr.",
        signature:
          "Jeder Aufruf trägt die Header X-Nacho-Timestamp, X-Nacho-Delivery-Id, X-Nacho-Event und X-Nacho-Signature: v1= und HMAC-SHA256 mit diesem Secret über „v1:“, den Zeitstempel, „:“ und den Body, hexadezimal. Weise Aufrufe ab, deren Zeitstempel mehr als fünf Minuten abweicht, und verwirf eine Delivery-ID, die schon kam.",
        label: "Secret",
        copy: "Kopieren",
        copied: "Secret kopiert",
        copyFailed: "Kopieren war nicht möglich. Markiere das Secret und kopiere es von Hand.",
        done: "Fertig",
      },
      deliveries: {
        show: "Letzte Aufrufe",
        refresh: "Neu laden",
        hide: "Aufrufe ausblenden",
        title: "Letzte Aufrufe",
        text: (max: number, days: number) => `Die letzten ${max} Aufrufe der letzten ${days} Tage, ohne ihren Inhalt.`,
        empty: "Keine Aufrufe in dieser Zeit.",
        types: {
          "message.created": "Nachricht geschrieben",
          "message.changed": "Nachricht geändert",
          "message.deleted": "Nachricht gelöscht",
          "reaction.added": "Reaktion hinzugefügt",
          "reaction.removed": "Reaktion entfernt",
          "bot.added": "Bot hinzugefügt",
          "bot.removed": "Bot entfernt",
          "member.joined": "Mitglied beigetreten",
          "member.left": "Mitglied gegangen",
          "bot.mentioned": "Bot erwähnt",
          challenge: "Challenge",
          resync: "Resync",
          test: "Test-Event",
        },
        states: {
          pending: "Wartet",
          delivered: "Angekommen",
          failed: "Fehlgeschlagen",
          dropped: "Nicht gesendet",
          unknown: "Unbekannt",
        } satisfies Record<DeliveryOutcome, string>,
        errors: {
          refused: "Adresse abgelehnt",
          timeout: "Keine Antwort rechtzeitig",
          status: "Fehlerstatus",
          too_large: "Antwort zu groß",
          error: "Nicht erreichbar",
          unknown: "Fehlgeschlagen",
        } satisfies Record<DeliveryError | "unknown", string>,
        status: (status: number) => `Status ${status}`,
        duration: (ms: number) => `${ms} ms`,
        attempts: (count: number) => `${count} Versuche`,
      },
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
      text: "Seine Tokens gelten sofort nicht mehr, und er verlässt alle Channels und Gruppen; ein privater Channel, in dem nur noch er ist, wird gelöscht. Was er geschrieben hat, bleibt.",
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
        "spaces:read": "Den Space lesen: Name, Icon, Einstellungen und seine Emoji",
        "members:read": "Die Mitgliederliste, den Status der Mitglieder und die Gruppen lesen",
        "conversations:read": "Die Unterhaltungen sehen, zu denen er gehört, wer darin ist und ihre Links",
        "conversations:write":
          "Channels und die Links von Unterhaltungen anlegen und ändern, Mitglieder und Gruppen hinzufügen, verlassen, Direktnachrichten öffnen",
        "messages:read":
          "Nachrichten, Threads und Angeheftetes lesen und durchsuchen, Ereignisse über die Echtzeit-Verbindung empfangen",
        "messages:write": "Nachrichten schreiben, bearbeiten und löschen, Tippen anzeigen",
        "reactions:write": "Reagieren",
        "pins:write": "Nachrichten anheften und lösen",
        "files:read": "Dateien herunterladen und die einer Unterhaltung auflisten",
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
  webhooks: {
    title: (name: string) => `Webhooks in #${name}`,
    description: "Adressen, an die ein Dienst mit einem einzigen HTTP-Aufruf als Bot in diesen Channel schreibt.",
    empty: "Dieser Channel hat noch keine Webhooks.",
    list: "Webhooks dieses Channels",
    create: "Webhook anlegen",
    archived: "Dieser Channel ist archiviert: Er nimmt keine neuen Webhooks an, und seine Webhooks schreiben nichts.",
    noCreate: "Einen Webhook legt hier an, wer andere zu diesem Channel hinzufügen darf.",
    noPost: "Nur wer in diesem Channel schreiben darf, legt hier Webhooks an oder gibt einem eine neue Adresse.",
    createdBy: (name: string, date: string) => `Angelegt von ${name} am ${date}`,
    reissued: (date: string) => `Adresse ersetzt am ${date}`,
    revokedOn: (date: string) => `Widerrufen am ${date}`,
    state: { active: "Aktiv", inactive: "Inaktiv", revoked: "Widerrufen" },
    inactive: {
      botRemoved:
        "Sein Bot wurde aus dem Space entfernt: Der Webhook schreibt nichts mehr. Widerrufe ihn, dann ist sein Platz frei.",
      botAway: "Der Bot ist nicht mehr in diesem Channel. Füge ihn wieder hinzu, dann schreibt der Webhook wieder.",
    },
    mentionChannel: "@channel und @here",
    reissue: "Neue Adresse",
    revoke: "Widerrufen",
    revoked: "Webhook widerrufen",
    revokeFailed: "Der Webhook wurde nicht widerrufen",
    reissueFailed: "Die Adresse wurde nicht ersetzt",
    confirmReissue: {
      title: (bot: string) => `Neue Adresse für den Webhook von ${bot}?`,
      text: "Die bisherige Adresse funktioniert sofort nicht mehr. Die neue wird einmal angezeigt.",
      confirm: "Adresse ersetzen",
    },
    confirmRevoke: {
      title: (bot: string) => `Webhook von ${bot} widerrufen?`,
      text: "Seine Adresse funktioniert sofort und endgültig nicht mehr. Der Bot und was er geschrieben hat bleiben.",
      confirm: "Widerrufen",
    },
    form: {
      bot: "Schreibt als",
      newBot: "Neuer Bot",
      name: "Name des Bots",
      nameHint: "Steht neben jeder Nachricht des Webhooks. Der Bot erscheint danach auch unter Integrationen.",
      chooseHint: "Der Bot kommt mit dem Webhook in diesen Channel.",
      mentionChannel: "Darf @channel und @here verwenden",
      mentionChannelHint: "Nachrichten über den Webhook dürfen dann alle im Channel auf einmal ansprechen.",
      submit: "Webhook anlegen",
      submitting: "Wird angelegt …",
      back: "Zurück",
      limitReached: (webhooks: number, bots: number) =>
        `Eine Grenze ist erreicht: Ein Channel hat höchstens ${webhooks} Webhooks, ein Space höchstens ${bots} Bots.`,
    },
    created: {
      title: "Die Adresse des Webhooks",
      warning:
        "Kopiere die Adresse jetzt. Später lässt sie sich nicht mehr anzeigen. Wer sie kennt, schreibt als der Bot in diesen Channel.",
      label: "Adresse",
      copy: "Kopieren",
      copied: "Adresse kopiert",
      copyFailed: "Kopieren war nicht möglich. Markiere die Adresse und kopiere sie von Hand.",
      example: "Beispiel",
      exampleText: "Hallo aus einem Webhook",
      exampleHint: "text ist Pflicht; username und iconEmoji sind freiwillig und stehen neben dem Bot.",
      copyExample: "Beispiel kopieren",
      exampleCopied: "Beispiel kopiert",
      done: "Fertig",
    },
  },
  weekdays: {
    monday: "Montag",
    tuesday: "Dienstag",
    wednesday: "Mittwoch",
    thursday: "Donnerstag",
    friday: "Freitag",
    saturday: "Samstag",
    sunday: "Sonntag",
  },
  workflows: {
    title: "Workflows",
    description: "Schritte, die in den Channels, in denen sie eingeschaltet sind, von selbst ablaufen.",
    text: (max: number) =>
      `Ein Workflow handelt als Bot. Wer Bots verwalten darf, baut ihn; wer in einem Channel ist, startet die dort eingeschalteten. Ein Space hat höchstens ${max} Workflows.`,
    create: "Neuer Workflow",
    empty: "Dieser Space hat noch keine Workflows.",
    list: "Workflows dieses Space",
    trigger: {
      manual: "Von Hand",
      message_posted: "Nachricht mit Stichwort",
      reaction_added: "Reaktion",
      member_joined: "Jemand kommt dazu",
      webhook: "Von einem Webhook",
      schedule: "Nach Zeitplan",
    },
    triggerUnknown: "Anderer Auslöser",
    // Was ihn startet, wie die Liste eines Channels es jedem darin sagt.
    triggerDetail: {
      message_posted: (keywords: string) => `Wenn eine Nachricht eines dieser Stichwörter enthält: ${keywords}`,
      reaction_added: (emoji: string) => `Wenn jemand mit ${emoji} reagiert`,
      member_joined: "Wenn jemand in den Channel kommt",
      webhook: "Wenn ein anderes System seine Adresse aufruft",
      schedule: "Zu festen Zeiten",
    },
    // Wann ein Zeitplan läuft: das nächste Mal in der Zeitzone der Person, die es liest.
    nextRun: (when: string) => `Nächster Lauf: ${when}`,
    readsMessages: "Liest die Nachrichten dieses Channels.",
    channelCount: (count: number) =>
      count === 0
        ? "In keinem Channel eingeschaltet"
        : plural.select(count) === "one"
          ? `In ${count} Channel eingeschaltet`
          : `In ${count} Channels eingeschaltet`,
    badge: { draft: "Entwurf", published: "Veröffentlicht", inactive: "Läuft nicht" },
    reason: {
      draft: "Ein Entwurf. Er läuft, sobald er veröffentlicht ist.",
      failing:
        "Abgeschaltet, weil seine Läufe immer wieder fehlschlugen. Veröffentliche ihn erneut, dann ist er wieder eingeschaltet.",
      bot_gone: "Sein Bot wurde aus dem Space entfernt. Der Workflow läuft nirgends mehr; entferne ihn.",
      no_access: "Sein Bot ist nicht mehr in diesem Channel. Füge den Bot wieder hinzu, dann läuft er wieder.",
      archived: "Der Channel ist archiviert.",
      newer_version:
        "Braucht eine neuere Version von Nacho: Er enthält einen Auslöser oder einen Schritt, den diese Version nicht kennt. Er bleibt, wie er ist, bis der Server aktualisiert ist.",
      integrations_off:
        "Er sendet Web-Requests, und diese Installation hat ausgehende Integrationen abgeschaltet. Er läuft erst wieder, wenn sie eingeschaltet sind.",
      unknown: "Er läuft gerade nicht.",
    },
    form: {
      title: "Neuer Workflow",
      description:
        "Ein Workflow handelt als Bot. Danach richtest du ihn im Editor ein; er läuft nirgends, bis du ihn veröffentlichst und in einem Channel einschaltest.",
      name: "Name",
      nameHint: "Nachrichten des Workflows tragen seinen Namen neben dem des Bots.",
      bot: "Handelt als",
      newBot: "Neuer Bot",
      botHint: "Der Bot lässt sich später nicht ändern. Ein neuer Bot erscheint danach auch unter Integrationen.",
      botName: "Name des neuen Bots",
      tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      submit: "Anlegen und öffnen",
      submitting: "Wird angelegt …",
      limitReached: (workflows: number, bots: number) =>
        `Eine Grenze ist erreicht: Ein Space hat höchstens ${workflows} Workflows und ${bots} Bots.`,
      way: "Beginnen mit",
      ways: { empty: "Leer", template: "Einer Vorlage", file: "Einer Datei" },
      templates: "Vorlagen",
      templatesPending: "Vorlagen werden geladen …",
      chooseTemplate: "Wähle eine Vorlage.",
      file: "Datei",
      fileHint: (kilobytes: number) =>
        `Ein Workflow, den ein Space von Nacho exportiert hat, höchstens ${kilobytes} KB. Er wird ein Entwurf; nichts läuft, bevor du ihn veröffentlichst.`,
      fileReading: "Die Datei wird gelesen …",
      pickFile: "Datei wählen",
      pickAnother: "Andere Datei wählen",
      chooseFile: "Wähle eine Datei.",
      fileProblem: {
        too_large: (kilobytes: number) => `Die Datei ist zu groß: höchstens ${kilobytes} KB.`,
        not_json: "Die Datei ist kein Workflow: Sie ist kein JSON.",
        format: "Die Datei ist kein Workflow von Nacho.",
        later_version: "Die Datei stammt aus einer neueren Version von Nacho, die diese Installation noch nicht liest.",
        version: "Die Datei nennt keine Version, die Nacho kennt.",
        unreadable: "Die Datei ließ sich nicht lesen.",
      },
      refused: {
        file: "Die Datei ist kein Workflow, den diese Installation lesen kann.",
        tooLong: (kilobytes: number) =>
          `Die Datei ist zu groß: höchstens ${kilobytes} KB, und der Workflow darin muss sich im Editor speichern lassen.`,
        format: "Die Datei ist kein Workflow von Nacho.",
        version: "Die Datei stammt aus einer neueren Version von Nacho, die diese Installation noch nicht liest.",
        step: (type: string) => `Diese Installation kennt keinen Schritt der Art „${type}“.`,
        trigger: (kind: string) => `Diese Installation kennt keinen Auslöser der Art „${kind}“.`,
        field: (field: string) => `Die Datei enthält etwas, das diese Installation nicht annimmt (bei ${field}).`,
        template: "Diese Vorlage gibt es hier nicht mehr. Wähle eine andere.",
        copy: "Diesen Workflow gibt es nicht mehr.",
        place: {
          step: (position: number) => `Schritt ${position}`,
          branch: (position: number) => `Zweig ${position}`,
          otherwise: "Sonst",
          separator: ", ",
        },
        draft: (field: string) => `Der Workflow enthält etwas, das diese Installation nicht annimmt (bei ${field}).`,
        draftTooLong: "Der Workflow ist zu groß, um ihn im Editor zu speichern.",
      },
      preview: "Was die Datei tut",
      starts: (trigger: string) => `Startet: ${trigger}`,
      previewSteps: "Schritte",
      noSteps: "Noch keine Schritte.",
      tooManySteps: (max: number) =>
        `Die Datei hat mehr Schritte, als ein Workflow haben darf (höchstens ${max}); hier stehen die ersten. Diese Installation nimmt sie nicht an.`,
      unknownStep: (type: string) =>
        type === "" ? "Ein Schritt, den Nacho nicht kennt" : `Ein Schritt der Art „${type}“`,
      calls: (hosts: string) => `Ruft auf: ${hosts}`,
      callsWarning:
        "Ein Workflow von jemand anderem kann, was er liest, an dessen System schicken. Prüfe die Adressen, bevor du ihn veröffentlichst.",
      sendsMessageText: "Schickt dabei den Text von Nachrichten mit.",
    },
    duplicate: {
      title: "Workflow duplizieren",
      description:
        "Die Kopie ist ein Entwurf mit denselben Schritten, ohne die Channels, in denen das Original eingeschaltet ist, und mit einem eigenen Geheimnis.",
      name: (name: string) => `${name} (Kopie)`,
      submit: "Duplizieren und öffnen",
      noMentionChannel:
        "Das Original darf alle ansprechen. Die Kopie darf es nicht, denn nur wer @channel selbst verwenden darf, erlaubt es; Schritte mit @channel, @here oder großen Gruppen schlagen in ihr fehl.",
    },
    origin: {
      file: "Aus einer Datei angelegt",
      copy: "Eine Kopie",
      template: "Aus einer Vorlage angelegt",
    },
    gaps: {
      intro: "Wähle aus, was markiert ist, bevor du den Workflow veröffentlichst.",
      publishTitle: "Trotzdem veröffentlichen?",
      publishText: (count: number) =>
        count === 1
          ? "Oben steht noch eine Stelle, die anders ist als im Original. Prüfe sie, bevor der Workflow läuft."
          : `Oben stehen noch ${count} Stellen, die anders sind als im Original. Prüfe sie, bevor der Workflow läuft.`,
      list: "Was noch eine Wahl braucht",
      channel: (step: string, name: string | null) =>
        name === null ? `${step}: Wähle einen Channel.` : `${step}: Wähle einen Channel (im Original: #${name}).`,
      member: (step: string, name: string | null) =>
        name === null ? `${step}: Wähle eine Person.` : `${step}: Wähle eine Person (im Original: ${name}).`,
      address: (step: string) => `${step}: Gib die Adresse ein.`,
      text: (step: string, name: string | null) =>
        name === null
          ? `${step}: Der Text erwähnt jemanden, den es in diesem Space nicht gibt.`
          : `${step}: Der Text erwähnte ${name}, der Name steht jetzt als Text da.`,
    },
    menu: {
      label: (name: string) => `Mehr zu ${name}`,
      duplicate: "Duplizieren",
      export: "Exportieren",
      exportFailed: "Der Workflow wurde nicht exportiert",
      saveFirst: "Nimmt, was gespeichert ist: Speichere zuerst.",
    },
    editor: {
      title: "Workflow",
      description: "Einrichten, veröffentlichen und in Channels einschalten.",
      about: {
        title: "Allgemein",
        name: "Name",
        emoji: "Emoji",
        emojiHint: "Genau ein Emoji. Steht in Nachrichten und Menüs vor dem Namen.",
        description: "Beschreibung",
        descriptionHint: "Was der Workflow tut. Das Menü am Eingabefeld zeigt sie.",
        timeZone: "Zeitzone",
        timeZoneHint: "Zeiten in seinen Nachrichten stehen in dieser Zeitzone.",
        bot: "Handelt als",
        botHint: "Der Bot wurde beim Anlegen des Workflows festgelegt.",
        mentionChannel: "Darf alle ansprechen",
        mentionChannelHint: "Seine Nachrichten dürfen dann @channel und @here verwenden und große Gruppen erwähnen.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        emojiInvalid: "Bitte genau ein Emoji eingeben.",
      },
      trigger: {
        title: "Auslöser",
        label: "Was ihn startet",
        hint: {
          manual: "Wer in einem Channel ist, in dem er eingeschaltet ist, startet ihn am Eingabefeld mit dem Blitz.",
          message_posted:
            "Startet, wenn jemand in einem Channel, in dem er eingeschaltet ist, eine Nachricht mit einem der Stichwörter schreibt. Groß- und Kleinschreibung zählen nicht, und ein Stichwort zählt auch mitten in einem Wort. Nachrichten von Bots und Bearbeitungen starten nichts.",
          reaction_added:
            "Startet, wenn jemand in einem Channel, in dem er eingeschaltet ist, mit dem Emoji auf eine Nachricht reagiert: einmal je Person, Nachricht und Emoji, solange der Lauf aufbewahrt wird, in jedem Hautton. Reaktionen von Bots starten nichts.",
          member_joined:
            "Startet, wenn jemand in einen Channel kommt, in dem er eingeschaltet ist, auf jedem Weg: von selbst, hinzugefügt, mit einer Gruppe oder beim Beitritt zum Space. Ein Bot, der dazukommt, startet nichts.",
          webhook:
            "Startet, wenn ein anderes System die Adresse aufruft, die er beim Einschalten in einem Channel bekommt, etwa ein Build-Server oder ein Formular. Der Aufruf übergibt die Variablen unten; Mitglieder und Channels prüft erst der Lauf.",
          schedule:
            "Startet zur gewählten Zeit in jedem Channel, in dem er eingeschaltet ist, mit einem Lauf je Channel. Was ausfällt, weil der Server nicht läuft, wird einmal nachgeholt, sobald er wieder läuft.",
        },
        locked: "Der Auslöser ändert sich nur, solange der Workflow ein Entwurf ist.",
        readsMessages:
          "Er liest die Nachrichten der Channels, in denen er eingeschaltet ist; die Liste der Workflows eines Channels sagt das.",
        keywords: "Stichwörter",
        keywordsHint: (max: number, length: number) =>
          `Bis zu ${max} Wörter oder Wendungen mit höchstens ${length} Zeichen.`,
        keyword: (position: number) => `Stichwort ${position}`,
        addKeyword: "Stichwort hinzufügen",
        removeKeyword: (position: number) => `Stichwort ${position} entfernen`,
        noKeywords: "Noch keine Stichwörter.",
        keywordsRequired: "Füge mindestens ein Stichwort hinzu.",
        keywordsFull: (max: number) => `Höchstens ${max} Stichwörter.`,
        keywordTooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        includeReplies: "Antworten in Threads zählen auch",
        includeRepliesHint: "Sonst zählen nur Nachrichten im Channel selbst.",
        emoji: "Emoji",
        emojiHint: "Jeder Hautton dieses Emojis zählt.",
        chooseEmoji: "Emoji wählen",
        changeEmoji: "Emoji ändern",
        noEmoji: "Noch kein Emoji gewählt.",
        emojiInvalid: "Bitte genau ein Emoji wählen.",
        variables: "Variablen",
        variablesHint: (max: number, length: number) =>
          `Was ein Aufruf übergibt, als Objekt mit Texten als Werten. Bis zu ${max} Variablen; ein Schlüssel hat höchstens ${length} Zeichen: Kleinbuchstaben, Ziffern und Unterstriche, vorne ein Buchstabe. In den Schritten heißt eine Variable trigger.data.<Schlüssel>.`,
        variable: (position: number) => `Variable ${position}`,
        key: "Schlüssel",
        keyOf: (position: number) => `Schlüssel der Variable ${position}`,
        type: "Typ",
        typeOf: (position: number) => `Typ der Variable ${position}`,
        required: "Pflicht",
        requiredOf: (position: number) => `Variable ${position} ist Pflicht`,
        types: {
          text: "Text",
          member: "Mitglied (per ID)",
          member_email: "Mitglied (per E-Mail-Adresse)",
          channel: "Channel",
        } satisfies Record<WorkflowTriggerVariableType, string>,
        addVariable: "Variable hinzufügen",
        removeVariable: (position: number) => `Variable ${position} entfernen`,
        noVariables: "Noch keine Variablen. Ein Aufruf ohne startet den Workflow trotzdem.",
        variablesFull: (max: number) => `Höchstens ${max} Variablen.`,
        keyTooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        keyInvalid:
          "Nur Kleinbuchstaben, Ziffern und Unterstriche, vorne ein Buchstabe, und jeder Schlüssel nur einmal.",
        repeat: "Wiederholung",
        repeats: { once: "Einmal", daily: "Jeden Tag", weekly: "Jede Woche", monthly: "Jeden Monat" },
        time: "Uhrzeit",
        timeRequired: "Bitte eine Uhrzeit wählen.",
        timeInvalid: "Bitte eine Uhrzeit wie 09:00 wählen.",
        // Die Zeitzone aus „Über“, neben der Uhrzeit, mit einem Verweis dorthin.
        timeZone: (zone: string) => `Zeitzone: ${zone}`,
        changeTimeZone: "Ändern",
        date: "Datum",
        dateRequired: "Bitte ein Datum wählen.",
        datePassed: "Dieser Zeitpunkt ist vorbei. Bitte einen in der Zukunft wählen.",
        dateInvalid: "Bitte ein Datum wählen, das es im Kalender gibt.",
        weekdays: "Wochentage",
        weekdaysRequired: "Bitte mindestens einen Wochentag wählen.",
        dayOfMonth: "Tag des Monats",
        dayOfMonthRequired: "Bitte einen Tag wählen.",
        day: (day: number) => `${day}.`,
        lastDay: "Letzter Tag",
        dayOfMonthHint: "Tag 29, 30 oder 31 läuft in kürzeren Monaten an deren letztem Tag.",
        clocksHint:
          "Eine Zeit, die die Uhrumstellung überspringt, läuft zur ersten Minute danach; eine, die es zweimal gibt, läuft einmal, beim ersten Mal.",
        nextRun: (when: string, zone: string) => `Nächster Lauf: ${when} (deine Zeit, ${zone})`,
        ran: (when: string) => `Seine Zeit war ${when}. Er läuft nicht noch einmal.`,
        draft: "Er läuft nach diesem Zeitplan, sobald er veröffentlicht ist.",
        stopped:
          "Der Zeitplan hat nach wiederholten Fehlern aufgehört. Mach den Workflow zum Entwurf und veröffentliche ihn wieder, dann plant er den nächsten Lauf.",
        unsaved: "Der nächste Lauf wird beim Speichern neu berechnet.",
      },
      steps: {
        title: "Schritte",
        text: (max: number) => `Sie laufen nacheinander in dieser Reihenfolge ab. Höchstens ${max} Schritte.`,
        list: "Schritte",
        empty: "Noch keine Schritte. Füge den ersten hinzu.",
        emptyList: "Hier noch keine Schritte.",
        add: "Schritt hinzufügen",
        type: {
          send_message: "Nachricht senden",
          send_buttons: "Nachricht mit Buttons senden",
          form: "Antworten in einem Formular sammeln",
          delay: "Warten",
          condition: "Nur weiter, wenn",
          add_reaction: "Auf die Nachricht reagieren",
          add_to_channel: "Zu einem Channel hinzufügen",
          web_request: "Web-Request senden",
          branch: "Verzweigen",
        },
        notAllowed: {
          needs_message: "Nur für einen Auslöser mit Nachricht",
          too_deep: "Ein Zweig in einem Zweig enthält keine weitere Verzweigung",
        },
        requestsFull: (max: number) => `Ein Workflow sendet höchstens ${max} Web-Requests.`,
        number: (position: number) => `Schritt ${position}`,
        actions: (position: number) => `Aktionen für Schritt ${position}`,
        moveUp: "Nach oben",
        moveDown: "Nach unten",
        moveTo: "Verschieben nach …",
        moveTargets: {
          branch: (name: string, step: number | null) =>
            step === null ? `Zweig „${name}“` : `Zweig „${name}“ von Schritt ${step}`,
          otherwise: (step: number | null) => (step === null ? "Sonst" : `Sonst von Schritt ${step}`),
          around: (step: number) => `Aus dem Zweig heraus, hinter Schritt ${step}`,
        },
        remove: "Entfernen",
        removeConfirm: {
          title: (position: number) => `Schritt ${position} entfernen?`,
          text: "Er ist weg, sobald du speicherst.",
          branchText: (count: number) =>
            count === 0
              ? "Er enthält keine Schritte. Er ist weg, sobald du speicherst."
              : count === 1
                ? "Der eine Schritt darin geht mit. Beide sind weg, sobald du speicherst."
                : `Die ${count} Schritte darin gehen mit. Sie sind weg, sobald du speicherst.`,
          confirm: "Entfernen",
        },
        problem: "Unvollständig oder fehlerhaft. Öffne ihn, um zu sehen, was fehlt.",
        misplaced: (variables: readonly string[]) =>
          `Nutzt, was an dieser Stelle nicht verfügbar ist: ${list.format(variables)}.`,
        tooDeep: "Ein Zweig in einem Zweig enthält keine weitere Verzweigung. Verschiebe diesen Schritt heraus.",
        limitReached: (max: number) => `Ein Workflow hat höchstens ${max} Schritte.`,
        inBranch: (name: string) => `Schritte von „${name}“`,
        inOtherwise: "Schritte von Sonst",
      },
      branch: {
        label: "Zweige",
        hint: (max: number) =>
          `Der erste Zweig, dessen Bedingungen alle zutreffen, führt seine Schritte aus; trifft keiner zu, läuft Sonst. Danach geht der Lauf hinter diesem Schritt weiter. Höchstens ${max} Zweige.`,
        heading: (position: number, name: string) => (name === "" ? `Zweig ${position}` : name),
        defaultName: (position: number) => `Zweig ${position}`,
        name: (position: number) => `Name von Zweig ${position}`,
        nameRequired: "Gib dem Zweig einen Namen.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        conditions: "Wenn all das zutrifft",
        conditionsHint: (max: number) =>
          `Der Zweig läuft nur, wenn alle zutreffen; sonst kommt der nächste Zweig an die Reihe. Höchstens ${max}. Texte werden ohne Rücksicht auf Groß- und Kleinschreibung verglichen.`,
        conditionList: (name: string) => `Bedingungen von „${name}“`,
        conditionsFull: (max: number) => `Ein Zweig hat höchstens ${max} Bedingungen.`,
        actions: (position: number) => `Aktionen für Zweig ${position}`,
        moveUp: "Nach oben",
        moveDown: "Nach unten",
        remove: "Zweig entfernen",
        removeConfirm: {
          title: (name: string) => `Den Zweig „${name}“ entfernen?`,
          text: (count: number) =>
            count === 0
              ? "Er enthält keine Schritte. Er ist weg, sobald du speicherst."
              : count === 1
                ? "Der eine Schritt darin geht mit. Beide sind weg, sobald du speicherst."
                : `Die ${count} Schritte darin gehen mit. Sie sind weg, sobald du speicherst.`,
          confirm: "Entfernen",
        },
        add: "Zweig hinzufügen",
        full: (max: number) => `Ein Schritt hat höchstens ${max} Zweige.`,
        tooFew: (min: number) => `Eine Verzweigung braucht mindestens ${min} Zweige.`,
        otherwise: "Sonst",
        otherwiseHint: "Läuft, wenn kein Zweig zutrifft. Darf leer bleiben.",
        summary: {
          comparison: (variable: string, operator: string, value: string | null) =>
            value === null ? `${variable} ${operator}` : `${variable} ${operator} ${value}`,
          text: (value: string) => `„${value}“`,
          channel: (name: string) => `#${name}`,
          someChannel: "ein Channel",
          someMember: "ein Mitglied",
          someVariable: "eine Variable",
          all: (comparisons: readonly string[]) => `Wenn: ${list.format(comparisons)}`,
          none: "Noch keine Bedingung",
        },
      },
      sendMessage: {
        to: "Senden an",
        chooseDestination: "Wählen, wohin sie geht",
        runChannel: "Den Channel, in dem der Lauf startet",
        thread: "In den Thread der Nachricht",
        channel: "Einen anderen Channel",
        member: "Ein Mitglied, als Direktnachricht",
        variable: (label: string) => `${label}, als Direktnachricht`,
        channelVariable: (label: string) => `${label}, als Channel`,
        channelLabel: "Channel",
        chooseChannel: "Channel wählen",
        hiddenChannel: "Ein Channel, den du nicht siehst",
        memberLabel: "Mitglied",
        noMembers: "Niemand sonst ist im Space.",
        text: "Nachricht",
        textHint:
          "Markdown wie in Nachrichten. {{name}} steht für eine Variable, \\{{ schreibt zwei geschweifte Klammern als Text. @channel und @here sprechen alle an, wenn der Workflow darf.",
        insert: "Variable einfügen",
        variables: "Verfügbare Variablen",
        types: { member: "Mitglied", channel: "Channel", time: "Zeit", text: "Text" },
        textInvalid: "Ein Platzhalter nennt keine Variable, die an diesem Schritt verfügbar ist.",
        channelInvalid:
          "Diesen Channel gibt es nicht mehr, er ist archiviert, oder du darfst den Bot nicht hinzufügen.",
        memberInvalid: "Dieses Mitglied ist nicht mehr aktiv.",
        variableInvalid: "Diese Variable enthält weder ein Mitglied noch einen Channel.",
        threadInvalid: "Dieser Auslöser hat keine Nachricht, in deren Thread eine Antwort gehen könnte.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      },
      sendButtons: {
        key: "Schlüssel",
        keyHint: (button: string, member: string) =>
          `Benennt die Variablen des Schritts für die Schritte danach: ${button} und ${member}.`,
        keyInvalid:
          "Kleinbuchstaben, Ziffern und Unterstriche, beginnend mit einem Buchstaben; jeder Schlüssel nur einmal im Workflow.",
        buttons: "Buttons",
        buttonsHint: (max: number) => `Höchstens ${max}, in dieser Reihenfolge. Die erste Wahl entscheidet.`,
        buttonsList: "Buttons des Schritts",
        buttonLabel: (position: number) => `Beschriftung von Button ${position}`,
        buttonStyle: (position: number) => `Aussehen von Button ${position}`,
        buttonActions: (position: number) => `Aktionen für Button ${position}`,
        styles: { plain: "Schlicht", primary: "Hervorgehoben", danger: "Warnend" },
        add: "Button hinzufügen",
        moveUp: "Nach oben",
        moveDown: "Nach unten",
        remove: "Entfernen",
        full: (max: number) => `Ein Schritt hat höchstens ${max} Buttons.`,
        buttonsRequired: "Mindestens ein Button.",
        labelInvalid: "Jede Beschriftung nur einmal.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        choosers: "Wer wählen darf",
        chooserKinds: {
          everyone: "Alle in der Unterhaltung",
          starter: "Wer den Lauf gestartet hat",
          members: "Bestimmte Mitglieder",
        },
        chooserDirect: "In einer Direktnachricht wählt die Person, an die sie geht.",
        chooserReset: "Diese Person wählen lassen",
        chooserMembers: "Mitglieder",
        chooserVariables: "Mitglieder aus Variablen",
        noVariables: "An diesem Schritt ist keine Variable mit einem Mitglied verfügbar.",
        choosersCount: (count: number, max: number) => `${count} von ${max} gewählt`,
        choosersFull: (max: number) => `Höchstens ${max} Mitglieder und Variablen zusammen.`,
        choosersRequired: "Wähle mindestens ein Mitglied oder eine Variable.",
        choosersInvalid: "Ein Mitglied ist nicht mehr aktiv, oder eine Variable enthält kein Mitglied.",
        starterInvalid: "Bei diesem Auslöser startet keine Person den Lauf.",
        expiry: "Offen für",
        expiryHint: "Danach sind die Buttons abgelaufen, und der Lauf endet als abgelaufen.",
        expiryInvalid: "Zwischen einer Stunde und 30 Tagen.",
        hours: (hours: number) =>
          hours % 24 !== 0
            ? plural.select(hours) === "one"
              ? `${hours} Stunde`
              : `${hours} Stunden`
            : plural.select(hours / 24) === "one"
              ? `${hours / 24} Tag`
              : `${hours / 24} Tage`,
      },
      formStep: {
        keyHint: (answer: string, member: string) =>
          `Benennt die Variablen des Schritts für die Schritte danach: ${answer} für eine Antwort, ${member} für die Person, die es ausgefüllt hat.`,
        start:
          "Als erster Schritt öffnet sich das Formular, wenn jemand den Workflow startet; es wird nicht als Nachricht gesendet. Steht es an einer anderen Stelle, sendet es eine Nachricht mit einem Button, der es öffnet.",
        title: "Titel",
        titleHint: "Steht über dem Formular und in seiner Nachricht.",
        intro: "Einleitung",
        introHint: "Steht unter dem Titel.",
        optional: "optional",
        fields: "Felder",
        fieldsHint: (max: number) => `Höchstens ${max}, in dieser Reihenfolge.`,
        fieldsList: "Felder des Formulars",
        fieldsRequired: "Mindestens ein Feld.",
        field: (position: number) => `Feld ${position}`,
        fieldLabel: "Beschriftung",
        fieldKey: "Schlüssel",
        fieldKeyHint: (variable: string) => `Die Antwort steht in ${variable}.`,
        fieldKeyInvalid:
          "Kleinbuchstaben, Ziffern und Unterstriche, beginnend mit einem Buchstaben; jeder Schlüssel nur einmal im Formular und nicht „member“.",
        fieldType: "Art",
        fieldHint: "Hinweis",
        fieldRequired: "Muss ausgefüllt werden",
        fieldActions: (position: number) => `Aktionen für Feld ${position}`,
        types: {
          text: "Text",
          long_text: "Langer Text",
          select: "Auswahl",
          checkbox: "Kontrollkästchen",
          date: "Datum",
          member: "Mitglied",
          channel: "Channel",
        },
        options: "Optionen",
        optionsHint: (min: number, max: number) => `${min} bis ${max}, jede nur einmal.`,
        option: (field: number, position: number) => `Option ${position} von Feld ${field}`,
        removeOption: (field: number, position: number) => `Option ${position} von Feld ${field} entfernen`,
        addOption: "Option hinzufügen",
        optionsTooShort: (min: number) => `Mindestens ${min} Optionen.`,
        optionsFull: (max: number) => `Höchstens ${max} Optionen.`,
        optionInvalid: "Jede Option nur einmal.",
        add: "Feld hinzufügen",
        moveUp: "Nach oben",
        moveDown: "Nach unten",
        remove: "Entfernen",
        full: (max: number) => `Ein Formular hat höchstens ${max} Felder.`,
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
        buttonLabel: "Beschriftung des Buttons",
        buttonLabelHint: (fallback: string) =>
          `Der Button in der Nachricht öffnet das Formular. Ohne Beschriftung: „${fallback}“.`,
        fillers: "Wer es ausfüllen darf",
        fillersDirect: "In einer Direktnachricht füllt es die Person aus, an die sie geht.",
        fillersReset: "Diese Person ausfüllen lassen",
        expiryHint: "Danach nimmt das Formular nichts mehr an, und der Lauf endet als abgelaufen.",
      },
      delay: {
        label: "Warten für",
        amount: "Anzahl",
        unit: "Einheit",
        chooseUnit: "Einheit wählen",
        units: { minutes: "Minuten", hours: "Stunden", days: "Tage" },
        hint: (max: number) =>
          `Von einer Minute bis zu ${max} Tagen. Dann geht der Lauf mit dem nächsten Schritt weiter, der in dem Moment prüft, was er braucht.`,
        invalid: (max: number) => `Zwischen einer Minute und ${max} Tagen.`,
      },
      condition: {
        label: "Bedingungen",
        hint: (max: number) =>
          `Alle müssen zutreffen, sonst endet der Lauf hier. Höchstens ${max}. Texte werden ohne Rücksicht auf Groß- und Kleinschreibung verglichen.`,
        list: "Bedingungen des Schritts",
        empty: "Noch keine Bedingung.",
        add: "Bedingung hinzufügen",
        full: (max: number) => `Ein Schritt hat höchstens ${max} Bedingungen.`,
        required: "Füge mindestens eine Bedingung hinzu.",
        variable: (position: number) => `Variable von Bedingung ${position}`,
        operator: (position: number) => `Vergleich von Bedingung ${position}`,
        value: (position: number) => `Wert von Bedingung ${position}`,
        channel: (position: number) => `Channel von Bedingung ${position}`,
        member: (position: number) => `Mitglied von Bedingung ${position}`,
        remove: (position: number) => `Bedingung ${position} entfernen`,
        chooseVariable: "Variable wählen",
        chooseChannel: "Channel wählen",
        operators: {
          equals: "ist gleich",
          not_equals: "ist nicht gleich",
          contains: "enthält",
          not_contains: "enthält nicht",
          starts_with: "beginnt mit",
          ends_with: "endet mit",
          is_empty: "ist leer",
          is_not_empty: "ist nicht leer",
          is: "ist",
          is_not: "ist nicht",
        },
        variableInvalid: "Diese Variable gibt es an diesem Schritt nicht, oder sie lässt sich nicht vergleichen.",
        operatorInvalid: "Dieser Vergleich passt nicht zur Variable.",
        memberInvalid: "Dieses Mitglied ist nicht mehr aktiv.",
        channelInvalid: "Diesen Channel gibt es nicht mehr, oder du siehst ihn nicht.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      },
      reaction: {
        emoji: "Emoji",
        hint: "Damit reagiert der Bot auf die Nachricht, die den Lauf gestartet hat.",
        noEmoji: "Noch kein Emoji gewählt.",
        chooseEmoji: "Emoji wählen",
        changeEmoji: "Emoji ändern",
        emojiInvalid: "Bitte wähle genau ein Emoji.",
        needsMessage:
          "Nur ein Auslöser mit Nachricht hat eine Nachricht, auf die reagiert werden kann: eine Nachricht mit Stichwort oder eine Reaktion.",
      },
      addToChannel: {
        who: "Wen",
        chooseWho: "Wählen, wen",
        member: "Ein Mitglied",
        memberLabel: "Mitglied",
        memberInvalid: "Dieses Mitglied ist nicht mehr aktiv, ist ein Gast oder ist der Bot selbst.",
        variableInvalid: "Diese Variable enthält kein Mitglied.",
        where: "In",
        whereHint: "Den anderen Channel betritt der Bot, wenn der Workflow veröffentlicht wird.",
        chooseWhere: "Channel wählen",
        runChannel: "Den Channel, in dem der Lauf startet",
        channel: "Einen anderen Channel",
        channelLabel: "Channel",
        chooseChannel: "Channel wählen",
      },
      summary: {
        runChannel: "Nachricht in den Channel des Laufs",
        thread: "Antwort im Thread der Nachricht",
        channel: (name: string) => `Nachricht an #${name}`,
        someChannel: "Nachricht an einen anderen Channel",
        member: (name: string) => `Direktnachricht an ${name}`,
        someMember: "Direktnachricht",
        variable: (label: string) => `Direktnachricht an ${label}`,
        channelVariable: (label: string) => `Nachricht an ${label}`,
        nowhere: "Nachricht senden",
      },
      summaryButtons: {
        runChannel: "Buttons in den Channel des Laufs",
        thread: "Buttons im Thread der Nachricht",
        channel: (name: string) => `Buttons an #${name}`,
        someChannel: "Buttons an einen anderen Channel",
        member: (name: string) => `Buttons als Direktnachricht an ${name}`,
        someMember: "Buttons als Direktnachricht",
        variable: (label: string) => `Buttons als Direktnachricht an ${label}`,
        channelVariable: (label: string) => `Buttons an ${label}`,
        nowhere: "Nachricht mit Buttons senden",
      },
      summaryForm: {
        runChannel: "Formular in den Channel des Laufs",
        thread: "Formular im Thread der Nachricht",
        channel: (name: string) => `Formular an #${name}`,
        someChannel: "Formular an einen anderen Channel",
        member: (name: string) => `Formular als Direktnachricht an ${name}`,
        someMember: "Formular als Direktnachricht",
        variable: (label: string) => `Formular als Direktnachricht an ${label}`,
        channelVariable: (label: string) => `Formular an ${label}`,
        nowhere: "Antworten in einem Formular sammeln",
      },
      summaryFormStart: (title: string) => `Formular beim Start: ${title}`,
      summaryFormStartUntitled: "Formular beim Start",
      summaryOther: {
        delay: (amount: number, unit: "minutes" | "hours" | "days") =>
          unit === "minutes"
            ? amount === 1
              ? "1 Minute warten"
              : `${amount} Minuten warten`
            : unit === "hours"
              ? amount === 1
                ? "1 Stunde warten"
                : `${amount} Stunden warten`
              : amount === 1
                ? "1 Tag warten"
                : `${amount} Tage warten`,
        delayUnset: "Warten",
        condition: (count: number) =>
          count === 0
            ? "Nur weiter, wenn"
            : count === 1
              ? "Nur weiter, wenn eine Bedingung zutrifft"
              : `Nur weiter, wenn ${count} Bedingungen zutreffen`,
        branch: (count: number) =>
          count === 1 ? `Verzweigen: ${count} Zweig und Sonst` : `Verzweigen: ${count} Zweige und Sonst`,
        reaction: (emoji: string) => `Mit ${emoji} reagieren`,
        reactionUnset: "Auf die Nachricht reagieren",
        add: (member: string, channel: string) => `${channel} hinzufügen: ${member}`,
        someMember: "ein Mitglied",
        runChannel: "Zum Channel des Laufs",
        channel: (name: string) => `Zu #${name}`,
        someChannel: "Zu einem anderen Channel",
      },
      stepVariables: {
        button: (key: string) => `den in „${key}“ gewählten Button`,
        member: (key: string) => `die Person, die in „${key}“ gewählt hat`,
        answer: (key: string, label: string) => `die Antwort „${label}“ aus „${key}“`,
        filler: (key: string) => `die Person, die „${key}“ ausgefüllt hat`,
        output: (key: string, name: string) => `die Antwort „${name}“ von „${key}“`,
      },
      stepVariableNames: {
        button: (key: string) => `Gewählter Button (${key})`,
        member: (key: string) => `Wer gewählt hat (${key})`,
        answer: (key: string, label: string) => `${label} (${key})`,
        filler: (key: string) => `Wer es ausgefüllt hat (${key})`,
        output: (key: string, name: string) => `Antwort „${name}“ (${key})`,
      },
      webRequestSummary: {
        to: (host: string) => `Web-Request an ${host}`,
        nowhere: "Web-Request senden",
      },
      webRequest: {
        url: "Adresse",
        urlHint: (seconds: number) =>
          `Nacho sendet einen signierten POST mit JSON und wartet höchstens ${seconds} Sekunden auf die Antwort. Jeder Status von 200 bis 299 zählt.`,
        urlInvalid: "Bitte eine Adresse mit http:// oder https:// angeben, ohne Zugangsdaten und ohne #.",
        urlNotAllowed: "Diese Adresse darf Nacho nicht aufrufen, etwa weil sie im internen Netz liegt.",
        data: "Daten",
        dataHint:
          "Gehen unter data mit, jeder Wert als Text. {{name}} steht für eine Variable: ein Mitglied und ein Channel als ID, eine Zeit in UTC.",
        dataEmpty: "Keine Daten. Der Aufruf nennt trotzdem Workflow, Lauf, Schritt, Space und Channel.",
        dataKey: (position: number) => `Schlüssel ${position}`,
        dataText: (position: number) => `Wert ${position}`,
        dataKeyInvalid: "Buchstaben, Ziffern, _ und -, beginnend mit einem Buchstaben, und jeder Schlüssel nur einmal.",
        dataTextInvalid: "Ein Platzhalter nennt keine Variable, die an diesem Schritt verfügbar ist.",
        addData: "Feld hinzufügen",
        removeData: (position: number) => `Feld ${position} entfernen`,
        dataFull: (max: number) => `Höchstens ${max} Felder.`,
        outputs: "Ausgaben",
        outputsHint:
          "Schlüssel, die Nacho aus einer Antwort als JSON-Objekt liest. Ein Text, eine Zahl oder ein Wahrheitswert wird zur Text-Variable der folgenden Schritte; fehlt der Schlüssel, bleibt sie leer.",
        outputsEmpty: "Keine Ausgaben.",
        output: (position: number) => `Ausgabe ${position}`,
        outputInvalid: "Kleinbuchstaben, Ziffern und _, beginnend mit einem Buchstaben, und jeder Name nur einmal.",
        addOutput: "Ausgabe hinzufügen",
        removeOutput: (position: number) => `Ausgabe ${position} entfernen`,
        outputsFull: (max: number) => `Höchstens ${max} Ausgaben.`,
        key: "Schlüssel des Schritts",
        keyHint: (example: string) => `Benennt die Variablen seiner Ausgaben, etwa ${example}.`,
        keyInvalid: "Kleinbuchstaben, Ziffern und _, beginnend mit einem Buchstaben, und in jedem Workflow nur einmal.",
        tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      },
      secret: {
        title: "Secret",
        text: "Jeder Web-Request des Workflows ist mit seinem Secret signiert. Ein neues ersetzt das alte sofort.",
        none: "Er bekommt ein Secret, sobald du den ersten Web-Request speicherst.",
        button: "Neues Secret",
        confirmTitle: "Ein neues Secret erstellen?",
        confirmText:
          "Ab sofort signiert Nacho jeden Web-Request mit dem neuen Secret. Hinterlege es gleich bei den Systemen, die der Workflow aufruft.",
        confirm: "Neues Secret",
        failed: "Es wurde kein neues Secret erstellt",
        dialogTitle: "Das Secret des Workflows",
        dialogDescription: "Es wird nur jetzt angezeigt.",
        createdTitle: "Das Secret des Workflows",
        reissuedTitle: "Das neue Secret",
        warning:
          "Hinterlege das Secret jetzt bei den Systemen, die der Workflow aufruft. Es lässt sich später nicht mehr anzeigen; dann hilft nur ein neues.",
        reissuedWarning:
          "Hinterlege das neue Secret jetzt bei den Systemen, die der Workflow aufruft. Das alte gilt nicht mehr.",
        signature:
          "Jeder Aufruf trägt die Header X-Nacho-Timestamp, X-Nacho-Request-Id und X-Nacho-Signature: v1= und HMAC-SHA256 mit diesem Secret über „v1:“, den Zeitstempel, „:“ und den Body, hexadezimal. Lehne Aufrufe ab, deren Zeitstempel mehr als fünf Minuten abweicht. Ein Versuch, der wiederkommt, trägt denselben Lauf und Schritt im Body: Führe ihn nur einmal aus und antworte wie beim ersten Mal. Richte dich dabei nach dem Body, den die Signatur abdeckt, nicht nach dem Header X-Nacho-Request-Id.",
        label: "Secret",
        copy: "Kopieren",
        copied: "Secret kopiert",
        copyFailed: "Kopieren war nicht möglich. Markiere das Secret und kopiere es von Hand.",
        done: "Fertig",
      },
      variables: {
        "trigger.member": "die Person, die den Lauf gestartet hat",
        "trigger.channel": "den Channel des Laufs",
        "trigger.time": "den Start des Laufs",
        "workflow.name": "den Namen des Workflows",
        "trigger.message.author": "die Person, die die Nachricht geschrieben hat",
        "trigger.message.text": "den Text der Nachricht",
        "trigger.message.link": "den Link zur Nachricht",
        "trigger.emoji": "das Emoji",
      },
      // Eine Variable, die ein Aufruf übergibt (`trigger.data.<key>`), in den Zusammenfassungen und im Editor.
      dataVariable: (key: string) => `„${key}“ aus dem Aufruf`,
      dataVariableName: (key: string) => `„${key}“ aus dem Aufruf`,
      // Wer `trigger.member` bei jedem Auslöser ist.
      triggerMember: {
        message_posted: "die Person, die die Nachricht geschrieben hat",
        reaction_added: "die Person, die reagiert hat",
        member_joined: "die Person, die dazugekommen ist",
      },
      triggerTime: {
        schedule: "die geplante Zeit des Laufs",
      },
      variableNames: {
        "trigger.member": "Wer den Lauf gestartet hat",
        "trigger.channel": "Channel des Laufs",
        "trigger.time": "Start des Laufs",
        "workflow.name": "Name des Workflows",
        "trigger.message.author": "Wer die Nachricht geschrieben hat",
        "trigger.message.text": "Text der Nachricht",
        "trigger.message.link": "Link zur Nachricht",
        "trigger.emoji": "Emoji der Reaktion",
      },
      triggerMemberNames: {
        message_posted: "Wer die Nachricht geschrieben hat",
        reaction_added: "Wer reagiert hat",
        member_joined: "Wer dazugekommen ist",
      },
      // Was `trigger.time` bei einem Auslöser ist, wo es nicht der Start des Laufs ist.
      triggerTimeNames: {
        schedule: "Geplante Zeit des Laufs",
      },
      save: "Speichern",
      saving: "Wird gespeichert …",
      saved: "Workflow gespeichert",
      unsaved: "Ungespeicherte Änderungen",
      unsavedPublish: "Ungespeicherte Änderungen. Speichere sie, bevor du veröffentlichst.",
      invalid: "Nicht gespeichert: Korrigiere, was oben markiert ist.",
      state: "Status",
      publish: "Veröffentlichen",
      unpublish: "Zum Entwurf machen",
      published: "Workflow veröffentlicht",
      unpublished: "Der Workflow ist wieder ein Entwurf",
      notEditable:
        "Er lässt sich hier nicht bearbeiten, weil diese Version nicht alles kennt, was er enthält. Wurde der Server gerade aktualisiert, lade die Seite neu.",
      publishInvalid: "Nicht veröffentlicht: Vervollständige, was unten markiert ist.",
      postingRestricted:
        "Dieser Workflow schreibt in einen Channel, in dem nur bestimmte Personen schreiben dürfen, und du gehörst nicht dazu.",
      publishFailed: "Nicht veröffentlicht",
      unpublishFailed: "Der Workflow wurde nicht zum Entwurf gemacht",
      remove: {
        title: "Workflow entfernen",
        text: "Schaltet ihn in allen Channels aus und bricht seine Läufe ab, die noch nicht beendet sind. Sein Bot und was er geschrieben hat bleiben.",
        button: "Workflow entfernen",
        confirmTitle: (name: string) => `${name} entfernen?`,
        confirmText: (channels: number) =>
          channels === 0
            ? "Seine Läufe, die noch nicht beendet sind, werden abgebrochen. Sein Bot und was er geschrieben hat bleiben."
            : plural.select(channels) === "one"
              ? `Er wird in ${channels} Channel ausgeschaltet, und seine Läufe, die noch nicht beendet sind, werden abgebrochen. Sein Bot und was er geschrieben hat bleiben.`
              : `Er wird in ${channels} Channels ausgeschaltet, und seine Läufe, die noch nicht beendet sind, werden abgebrochen. Sein Bot und was er geschrieben hat bleiben.`,
        confirm: "Entfernen",
        removed: (name: string) => `${name} entfernt`,
        failed: "Der Workflow wurde nicht entfernt",
      },
    },
    channels: {
      title: "Channels",
      text: (max: number) => `Wo er läuft. Beim Einschalten kommt sein Bot in den Channel. Höchstens ${max} Channels.`,
      list: "Channels dieses Workflows",
      empty: "Noch in keinem Channel eingeschaltet.",
      hidden: (count: number) =>
        plural.select(count) === "one"
          ? `Außerdem in ${count} privaten Channel eingeschaltet, dem du nicht angehörst.`
          : `Außerdem in ${count} privaten Channels eingeschaltet, denen du nicht angehörst.`,
      activatedBy: (name: string, date: string) => `Eingeschaltet von ${name} am ${date}`,
      unknownChannel: "Ein Channel",
      channel: "Channel",
      choose: "Channel wählen",
      none: "Du gehörst keinem weiteren Channel an, der einen Workflow aufnimmt.",
      activate: "Einschalten",
      deactivate: "Ausschalten",
      activated: (name: string) => `In #${name} eingeschaltet`,
      deactivated: "Ausgeschaltet",
      activateFailed: "Nicht eingeschaltet",
      deactivateFailed: "Nicht ausgeschaltet",
      limitReached: (perWorkflow: number, perChannel: number) =>
        `Eine Grenze ist erreicht: Ein Workflow ist in höchstens ${perWorkflow} Channels eingeschaltet, ein Channel hat höchstens ${perChannel} Workflows.`,
      full: (max: number) => `Er ist in ${max} Channels eingeschaltet, mehr gehen nicht.`,
      confirm: {
        title: (channel: string) => `In #${channel} einschalten?`,
        text: (bot: string) =>
          `Sein Bot ${bot} kommt in den Channel, falls er noch nicht dort ist. Er bleibt dort, wenn der Workflow ausgeschaltet wird.`,
        calls: (hosts: readonly string[]) => `Seine Läufe senden Daten an ${list.format(hosts)}.`,
        messageText: "Dabei geht der Text von Nachrichten mit.",
        confirm: "Einschalten",
      },
      noAddress:
        "Ohne Adresse: Er wurde mit einem anderen Auslöser eingeschaltet, oder der Auslöser hat sich seitdem geändert.",
      readdress: "Neue Adresse",
      readdressLabel: (channel: string) => `Neue Adresse für ${channel}`,
      readdressFailed: "Keine neue Adresse",
      readdressConfirm: {
        title: (channel: string) => `Neue Adresse für #${channel}?`,
        text: "Die bisherige Adresse hört sofort auf zu gehen. Wer sie verwendet, braucht die neue.",
        textFirst: "Wer die Adresse kennt, startet den Workflow in diesem Channel.",
        confirm: "Neue Adresse",
      },
    },
    // Die Adresse eines Workflows mit dem Auslöser `webhook`, einmal gezeigt nach dem Einschalten und nach "Neue Adresse".
    address: {
      title: (channel: string) => `Die Adresse für #${channel}`,
      warning:
        "Kopiere die Adresse jetzt. Später lässt sie sich nicht mehr anzeigen. Wer sie kennt, startet den Workflow in diesem Channel.",
      label: "Adresse",
      copy: "Kopieren",
      copied: "Adresse kopiert",
      copyFailed: "Kopieren war nicht möglich. Markiere die Adresse und kopiere sie von Hand.",
      example: "Beispiel",
      exampleHint:
        "Ein POST mit einem JSON-Objekt, dessen Werte Texte sind. Für Mitglieder und Channels gehören ihre IDs hinein, beim Typ E-Mail-Adresse die Adresse eines Mitglieds. Das Beispiel nimmt dich und diesen Channel, es läuft also so, wie es ist. Der Kopf Idempotency-Key verhindert, dass eine Wiederholung einen zweiten Lauf startet.",
      // Der Wert des Beispiels für eine Variable vom Typ Text; Mitglieder und Channels sind echte.
      sampleText: "Hallo",
      copyExample: "Beispiel kopieren",
      exampleCopied: "Beispiel kopiert",
      done: "Fertig",
      leave: {
        title: "Adresse noch nicht kopiert",
        text: "Die Adresse lässt sich später nicht mehr anzeigen. Verlässt du diese Seite, ist sie weg, und nur eine neue Adresse hilft.",
        confirm: "Verlassen",
        cancel: "Bleiben",
      },
    },
    runs: {
      title: "Läufe",
      text: "Der Verlauf, der neueste zuerst. Er zeigt, was jeder Schritt ergeben hat, nie was gesendet wurde; ein Lauf verschwindet 30 Tage nach seinem Ende.",
      list: "Läufe dieses Workflows",
      filter: "Status",
      all: "Alle",
      refresh: "Aktualisieren",
      empty: "Noch keine Läufe.",
      emptyFiltered: "Keine Läufe in diesem Status.",
      capped: (count: number) =>
        count === 1
          ? "In den letzten 24 Stunden ist 1 Lauf nicht gestartet, weil zu viele noch nicht beendet waren."
          : `In den letzten 24 Stunden sind ${count} Läufe nicht gestartet, weil zu viele noch nicht beendet waren.`,
      state: {
        queued: "Wartet auf Start",
        running: "Läuft",
        waiting: "Wartet",
        succeeded: "Erfolgreich",
        failed: "Fehlgeschlagen",
        cancelled: "Abgebrochen",
        expired: "Abgelaufen",
        stopped: "Angehalten",
      },
      waiting: "Wartet auf eine Antwort",
      filledBy: (name: string) => `Ausgefüllt von ${name}`,
      waitingUntil: (time: string) => `Wartet bis ${time}`,
      stopped: "Angehalten an einer Bedingung, die nicht zutraf",
      stoppedAt: (step: string) => `Angehalten bei ${step}: Seine Bedingung traf nicht zu`,
      waitingLink: "Zur Nachricht",
      hiddenChannel: "Ein privater Channel",
      unknownChannel: "Ein Channel",
      startedBy: (name: string) => `Gestartet von ${name}`,
      startedByNobody: "Von selbst gestartet",
      startedByHidden: "Gestartet in einem Channel, dem du nicht angehörst",
      details: (time: string) => `Lauf vom ${time}`,
      steps: "Schritte des Laufs",
      noSteps: "Noch ist kein Schritt gelaufen.",
      stepRemoved: "Ein Schritt, den der Workflow nicht mehr hat",
      step: (position: number, within: string | null) =>
        within === null ? `Schritt ${position}` : `Schritt ${position} ${within}`,
      stepTitle: (position: number, within: string | null) =>
        within === null ? `Schritt ${position}` : `Schritt ${position} ${within}`,
      within: {
        branch: (name: string) => `in „${name}“`,
        numbered: (position: number) => `in Zweig ${position}`,
        otherwise: "in Sonst",
        // A list inside a branch inside a branch, with the one around it: in „Eilig“ in „Genehmigt“.
        around: (within: string, outer: string) => `${within} ${outer}`,
      },
      took: (name: string) => `Hat „${name}“ genommen`,
      tookNumbered: (position: number) => `Hat Zweig ${position} genommen`,
      tookOtherwise: "Hat Sonst genommen",
      outcome: { succeeded: "Erledigt", failed: "Fehlgeschlagen", expired: "Abgelaufen", stopped: "Traf nicht zu" },
      failure: {
        bot_gone: "Der Bot des Workflows war kein Mitglied des Space mehr.",
        no_access: "Der Bot gehörte der Unterhaltung nicht an, oder es gab sie nicht mehr.",
        archived: "Der Channel war archiviert.",
        posting_restricted: "Im Channel dürfen nur bestimmte Personen schreiben, und der Bot ist dort nicht benannt.",
        mention_not_allowed: "Der Text spricht alle oder eine große Gruppe an, und das darf der Workflow nicht.",
        recipient_gone:
          "Das Mitglied, für das die Direktnachricht war oder das hinzugefügt werden sollte, war nicht mehr aktiv.",
        thread_gone: "Die Nachricht, in deren Thread die Antwort gehen sollte, gab es nicht mehr.",
        message_gone: "Die Nachricht, auf die reagiert werden sollte, war gelöscht.",
        invalid:
          "Der Schritt ließ sich so nicht ausführen, etwa weil sein Text mit den eingesetzten Variablen leer war.",
        limit_exceeded:
          "Eine Grenze war überschritten: Der Text war mit den eingesetzten Variablen länger als eine Nachricht, oder der Workflow hat mehr Schritte, Web-Requests oder verschachtelte Zweige, als ein Lauf haben darf.",
        invalid_input:
          "Ein Mitglied oder ein Channel aus dem Aufruf führte ins Leere: Es gibt ihn hier nicht, er ist nicht aktiv oder fehlte.",
        request_failed:
          "Der Web-Request kam nicht an oder wurde abgelehnt: kein Status von 200 bis 299, auch nach erneuten Versuchen, eine Adresse, die Nacho nicht aufrufen darf, oder ein Secret, das sich nicht mehr öffnen lässt.",
        error: "Der Server konnte den Schritt nicht ausführen.",
      },
      call: (status: string, duration: string) => `Antwort ${status} nach ${duration}`,
      noAnswer: (duration: string) => `Keine Antwort nach ${duration}`,
      failedAt: (step: string, reason: string) => `${step} ist fehlgeschlagen: ${reason}`,
      failedStep: (reason: string) => `Ein Schritt ist fehlgeschlagen: ${reason}`,
      cancel: "Abbrechen",
      cancelConfirm: {
        title: "Diesen Lauf abbrechen?",
        text: "Er beginnt keinen weiteren Schritt. Was er schon getan hat, bleibt, und ein Schritt, der gerade läuft, kann noch senden, reagieren oder jemanden hinzufügen.",
        confirm: "Lauf abbrechen",
        cancel: "Weiterlaufen lassen",
      },
      cancelled: "Lauf abgebrochen",
      alreadyEnded: "Der Lauf war schon beendet. Er zeigt jetzt, wie er ausgegangen ist.",
      cancelFailed: "Der Lauf wurde nicht abgebrochen",
    },
    channelDialog: {
      title: (name: string) => `Workflows in #${name}`,
      description: "Was in diesem Channel läuft. Was von Hand startet, startest du am Eingabefeld mit dem Blitz.",
      list: "Workflows dieses Channels",
      empty: "In diesem Channel ist kein Workflow eingeschaltet.",
      startable: "Startet am Eingabefeld",
      startableByPosters: "Starten am Eingabefeld alle, die hier schreiben dürfen",
      notStartable: "Lässt sich gerade nicht starten",
      calls: (hosts: readonly string[]) => `Sendet Daten an ${list.format(hosts)}`,
      messageText: "Sendet dabei den Text von Nachrichten",
      edit: "Bearbeiten",
      editLabel: (name: string) => `${name} bearbeiten`,
      deactivate: "Ausschalten",
      deactivateLabel: (name: string) => `${name} ausschalten`,
      activateLabel: "Workflow einschalten",
      choose: "Workflow wählen",
      activate: "Einschalten",
      noneLeft: "Jeder veröffentlichte Workflow dieses Space ist hier schon eingeschaltet.",
      archived: "Dieser Channel ist archiviert: Er nimmt keinen neuen Workflow auf.",
      noPost: "Nur wer in diesem Channel schreiben darf, schaltet hier Workflows ein.",
    },
    start: {
      label: "Workflow starten",
      menu: "Workflows dieses Channels",
      started: (name: string) => `${name} gestartet`,
    },
    answers: {
      title: "Formular",
      description: "Fülle das Formular aus.",
      optional: "optional",
      chooseOption: "Bitte wählen",
      noMembers: "Niemand sonst ist im Space.",
      chooseChannel: "Channel wählen",
      start: "Starten",
      starting: "Wird gestartet …",
      send: "Senden",
      sending: "Wird gesendet …",
      sent: "Formular gesendet",
      loading: "Das Formular wird geladen …",
      closed:
        "Dieses Formular nimmt nichts mehr an: Jemand hat es schon gesendet, oder es ist abgelaufen oder geschlossen.",
      changed: "Das Formular passt nicht mehr zu deinen Antworten. Schließe es und öffne es erneut.",
      tooLong: (max: number) => `Höchstens ${max} Zeichen.`,
      optionInvalid: "Wähle eine der Optionen.",
      dateInvalid: "Ein Datum wie 2026-12-24.",
      memberInvalid: "Dieses Mitglied kannst du hier nicht wählen.",
      channelInvalid: "Diesen Channel kannst du hier nicht wählen.",
      checkboxRequired: "Muss angekreuzt sein.",
      unknownType: "Diese Art von Feld kennt diese Version nicht. Lade die Seite neu.",
    },
  },
  sharedChannels: {
    title: "Geteilte Channels",
    description:
      "Die Channels, die dieser Space mit anderen Spaces teilt, und die offenen Einladungen anderer Spaces in seine Channels.",
    channels: {
      title: "Geteilte Channels",
      text: "Private Channels, denen du nicht angehörst, stehen nicht darin.",
      empty: "Dieser Space teilt keinen Channel.",
      with: (space: string) => `Geteilt mit ${space}`,
      since: (date: string) => `seit ${date}`,
      origin: "Von diesem Space geteilt",
      copy: "Einladung angenommen",
      members,
      end: "Teilen beenden",
    },
    invitations: {
      title: "Offene Einladungen",
      text: (count: number) =>
        `Links für eine Verwendung, ${days(count)} gültig. Einen neuen erstellst du in den Einstellungen eines Channels.`,
      empty: "Keine Einladung ist offen.",
      validUntil: (date: string) => `Gültig bis ${date}`,
      revoke: "Zurückziehen",
    },
  },
  imports: {
    title: "Import aus Slack",
    description: "Den Verlauf eurer öffentlichen Channels aus Slack in diesen Space holen.",
    start: {
      title: "Import beginnen",
      text: "Nacho liest den Export, den Slack selbst erstellt; eine Verbindung zu Slack gibt es nicht. Bevor etwas in diesem Space entsteht, siehst du, was im Export steht, und wählst aus.",
      steps: "So kommst du an den Export",
      slack:
        "Klicke in Slack in der Seitenleiste auf „Administrator:in“, dann auf „Workspace-Einstellungen“, „Sicherheit“ und „Daten importieren und exportieren“. Das kann nur, wer den Workspace verwaltet.",
      range:
        "Wähle auf dem Tab „Export“ den Datumsbereich und klicke auf „Export starten“. Slack schreibt dir eine E-Mail, sobald der Export fertig ist.",
      download:
        "Lade die ZIP-Datei über den Link in dieser E-Mail herunter und wähle sie hier aus, so wie sie ist: Du musst sie nicht entpacken.",
      scope:
        "Importiert werden öffentliche Channels mit Nachrichten, Threads, Reaktionen und angehefteten Nachrichten. Private Channels und Direktnachrichten bleiben in Slack, und von Dateien bleibt nur der Name. Niemand wird benachrichtigt.",
      file: "Export",
      choose: "ZIP-Datei auswählen",
      hint: (size: string, perDay: number, keptDays: number) =>
        `Höchstens ${size}. Nacho löscht die Datei, sobald der Import zu Ende ist, spätestens nach ${afterDays(keptDays)}. Ein Space beginnt höchstens ${perDay} Importe am Tag.`,
      problem: (problem: ArchiveProblem, size: string) =>
        ({
          not_zip: "Das ist keine ZIP-Datei.",
          empty: "Diese Datei ist leer.",
          too_large: `Diese Datei ist größer als ${size}.`,
        })[problem],
    },
    upload: {
      title: "Der Export wird hochgeladen",
      text: "Lass diesen Tab offen, bis die Datei angekommen ist. Du kannst inzwischen woanders in Nacho weitermachen.",
      progress: (percent: number) => `${percent} % hochgeladen`,
      confirming: "Die Datei ist angekommen und wird übergeben …",
      failed: (reason: string) => `Der Upload ist abgebrochen: ${reason}`,
      retry: "Noch einmal hochladen",
      elsewhere: {
        title: "Dieser Import wartet auf seine Datei",
        text: (name: string) =>
          `${name} hat ihn begonnen. Die Datei wird in einem anderen Tab hochgeladen, oder der Upload ist abgebrochen. Brich den Import dann ab und beginne neu.`,
      },
    },
    working: {
      checking: {
        title: "Nacho sieht sich den Export an",
        text: "In diesem Space ändert sich dabei nichts. Du kannst die Seite verlassen; danach wählst du hier die Channels aus.",
      },
      importing: {
        title: "Der Import läuft",
        text: "Die Channels erscheinen zusammen, sobald alle fertig sind; bis dahin sieht sie niemand. Du kannst die Seite verlassen und bekommst eine E-Mail, wenn der Import zu Ende ist.",
      },
      cancelling: {
        title: "Der Import wird zurückgenommen",
        text: "Nacho entfernt, was schon geschrieben war. Danach ist der Space wie zuvor.",
      },
      progress: (percent: number) => `${percent} %`,
    },
    preview: {
      title: "Das steht im Export",
      text: "Noch ist nichts importiert. Wähle die Channels aus und ändere Namen, wenn du möchtest.",
      kept: {
        title: "Importierte Channels behalten ihre Nachrichten",
        text: "Dieser Space hat eine Frist, nach der er Nachrichten in Channels löscht. Für die Channels, die du importierst, gilt sie nicht: Jeder bewahrt seine Nachrichten unbegrenzt auf, bis ein Owner in den Einstellungen des Channels unter „Aufbewahrung“ eine andere Frist setzt.",
      },
      channels: {
        title: "Channels",
        text: "Jeder ausgewählte Channel entsteht neu und öffentlich, zuerst nur mit dir als Mitglied. Gibt es seinen Namen hier schon, bekommt er die Endung „-slack“.",
        filter: "Channels filtern",
        all: "Alle auswählen",
        none: "Keinen auswählen",
        chosen: (count: number, total: number) => `${number.format(count)} von ${number.format(total)} ausgewählt`,
        choose: (name: string) => `#${name} importieren`,
        name: (name: string) => `Name von #${name} in diesem Space`,
        messages: manyMessages,
        empty: "ohne Nachrichten",
        archived: "archiviert",
        noMatch: "Kein Channel passt zum Filter.",
        problems: (count: number) =>
          plural.select(count) === "one"
            ? `Der Name von ${count} Channel geht so nicht.`
            : `Die Namen von ${count} Channels gehen so nicht.`,
        showAll: "Alle Channels zeigen",
        problem: {
          required: "Bitte gib einen Namen an.",
          too_long: "Dieser Name ist zu lang.",
          invalid: "Erlaubt sind Kleinbuchstaben, Ziffern und Bindestriche.",
          taken: "Einen Channel mit diesem Namen gibt es schon.",
        } satisfies Record<ImportNameProblem, string>,
      },
      people: {
        title: "Personen",
        text: "Wer die Adresse eines aktiven Mitglieds hat, ist dieses Mitglied. Alle anderen stehen mit ihrem Namen und dem Zusatz „Importiert“ an ihren Nachrichten, ohne Konto und ohne Rechte. Tritt später jemand mit dieser bestätigten Adresse bei, gehören die Nachrichten dieser Person.",
        messages: manyMessages,
        noEmail: "ohne Adresse",
        bot: "Bot oder App",
        is: (name: string) => `ist ${name}`,
        empty: "Im Export hat niemand etwas geschrieben.",
      },
      start: (count: number) =>
        plural.select(count) === "one"
          ? `${number.format(count)} Channel importieren`
          : `${number.format(count)} Channels importieren`,
      starting: "Der Import beginnt …",
      none: "Wähle mindestens einen Channel aus.",
      tooMany: (max: number) => `Ein Space hat höchstens ${number.format(max)} Channels. Wähle weniger aus.`,
      limitReached: (max: number) =>
        `So viele Channels passen nicht mehr in diesen Space: Er hat höchstens ${number.format(max)}. Wähle weniger aus.`,
      leave: {
        title: "Seite verlassen?",
        text: "Deine Auswahl geht dabei verloren. Der Import wartet hier auf dich.",
        confirm: "Verlassen",
        cancel: "Bleiben",
      },
    },
    contents: {
      channels: "Channels",
      messages: "Nachrichten",
      members: "Mitglieder",
      standIns: "Importierte Personen",
      leftOut: "Was nicht mitkommt",
      kinds: {
        files: (count: number) =>
          plural.select(count) === "one"
            ? `${number.format(count)} Datei; ihre Nachricht nennt sie mit Name und Größe`
            : `${number.format(count)} Dateien; ihre Nachrichten nennen sie mit Name und Größe`,
        workspaceEmoji: (count: number) =>
          plural.select(count) === "one"
            ? `${number.format(count)} Reaktion mit einem eigenen Emoji des Workspace`
            : `${number.format(count)} Reaktionen mit eigenen Emoji des Workspace`,
        privateConversations: (count: number) =>
          plural.select(count) === "one"
            ? `${number.format(count)} privater Channel oder Direktnachricht`
            : `${number.format(count)} private Channels und Direktnachrichten`,
        leftOut: (count: number) =>
          plural.select(count) === "one"
            ? `${number.format(count)} Meldung von Slack selbst, etwa über einen Beitritt`
            : `${number.format(count)} Meldungen von Slack selbst, etwa über Beitritte`,
        unreadable: (count: number) =>
          plural.select(count) === "one"
            ? `${number.format(count)} Eintrag, den Nacho nicht lesen konnte`
            : `${number.format(count)} Einträge, die Nacho nicht lesen konnte`,
      } satisfies Record<LeftOut, (count: number) => string>,
    },
    cancel: {
      button: "Import abbrechen",
      failed: "Der Import wurde nicht abgebrochen",
      confirm: "Import abbrechen",
      keep: "Weiter importieren",
      title: "Import abbrechen?",
      waiting: "Die hochgeladene Datei wird gelöscht. In diesem Space hat sich noch nichts geändert.",
      importing: "Alles, was schon geschrieben ist, wird wieder entfernt, und die hochgeladene Datei wird gelöscht.",
    },
    report: {
      title: "Letzter Import",
      done: "Der Import ist fertig",
      doneText: (date: string) =>
        `Beendet am ${date}. Die Channels sind öffentlich: Wer mitlesen und darin suchen möchte, tritt ihnen bei.`,
      cancelled: "Der Import wurde abgebrochen",
      cancelledText: (date: string) => `Abgebrochen am ${date}. In diesem Space ist nichts davon geblieben.`,
      failed: "Der Import ist fehlgeschlagen",
      failure: {
        no_export: "Diese Datei ist kein Export eines Workspace aus Slack.",
        too_large: "In dieser Datei steckt mehr, als Nacho liest.",
        infected: "In dieser Datei steckt bekannte Schadsoftware.",
        expired: "Der Import war nicht rechtzeitig fertig, und die Datei ist gelöscht.",
        error: "Der Server konnte den Import nicht zu Ende bringen.",
      } satisfies Record<SpaceImportFailure, string>,
      nothingLeft: "In diesem Space ist nichts davon geblieben. Du kannst neu beginnen.",
      channels: "Importierte Channels",
    },
    history: {
      title: "Frühere Importe",
      startedBy: (name: string, date: string) => `Begonnen von ${name} am ${date}`,
      summary: (channelCount: number, messageCount: number) =>
        `${channels(channelCount)}, ${manyMessages(messageCount)}`,
      status: {
        uploading: "Wartet auf die Datei",
        checking: "Wird gelesen",
        ready: "Wartet auf die Auswahl",
        importing: "Läuft",
        cancelling: "Wird zurückgenommen",
        done: "Fertig",
        cancelled: "Abgebrochen",
        failed: "Fehlgeschlagen",
      } satisfies Record<SpaceImportStatus, string>,
    },
    showMore: "Mehr zeigen",
  },
  channelInvitation: {
    title: (space: string) => `${space} teilt einen Channel`,
    text: (channel: string) =>
      `Der Space lädt einen deiner Spaces in #${channel} ein. Nimmst du an, bekommt dein Space einen eigenen privaten Channel, und was in einem der beiden gesagt wird, wird in den anderen kopiert.`,
    expires: (date: string) => `Die Einladung gilt bis ${date}.`,
    form: "Einladung annehmen",
    space: "Dein Space",
    spaceChoose: "Space wählen",
    spaceHint: "Annehmen können nur Spaces, in denen du Channels teilen darfst.",
    noSpace:
      "Du darfst in keinem deiner Spaces Channels teilen. Schick den Link an jemanden, der es darf, etwa einen Owner deines Space.",
    name: "Name in deinem Space",
    people: "Wer außer dir beitritt",
    peopleHint: (max: number) =>
      `Aktive Personen des Space, höchstens ${max}. Wer auch Mitglied des einladenden Space ist, nimmt dort teil.`,
    peopleNone: "Außer dir ist niemand in diesem Space aktiv.",
    locks: {
      guest: "Gäste treten keinem geteilten Channel bei.",
      bot: "Bots treten keinem geteilten Channel bei.",
    },
    selected: (count: number, max: number) => `${count} von ${max} ausgewählt`,
    full: (max: number) => `Höchstens ${max} Personen treten auf einmal bei. Weitere fügst du danach hinzu.`,
    submit: "Annehmen",
    submitting: "Wird angenommen …",
    accepted: (name: string) => `#${name} ist jetzt geteilt`,
    skipped: (names: readonly string[]) =>
      names.length === 1
        ? `${list.format(names)} nimmt über den anderen Space teil und wurde nicht hinzugefügt.`
        : `${list.format(names)} nehmen über den anderen Space teil und wurden nicht hinzugefügt.`,
    skippedSelf: "Du nimmst selbst über den anderen Space teil und gehörst dem neuen Channel deshalb nicht an.",
    nobodyJoins:
      "Alle Ausgewählten, du eingeschlossen, nehmen schon über den anderen Space teil. Wähle jemanden aus diesem Space, der dem Channel beitritt.",
    problems: {
      gone: {
        title: "Diese Einladung gilt nicht mehr",
        text: "Sie ist abgelaufen, wurde zurückgezogen oder schon verwendet, oder den Channel gibt es so nicht mehr. Bitte den anderen Space um einen neuen Link.",
      },
      notFound: {
        title: "Einladung nicht gefunden",
        text: "Der Link ist unvollständig oder falsch. Kopiere ihn noch einmal aus der Nachricht, mit der er kam.",
      },
    },
  },
  invitation: {
    title: (space: string) => `Einladung zu ${space}`,
    text: "Du wurdest eingeladen, diesem Space beizutreten.",
    textGuest:
      "Du wurdest als Gast eingeladen: Du siehst nur die Channels, in die man dich einlädt, und wer ihnen angehört.",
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
        text: "Deine Mitgliedschaft in diesem Space wurde deaktiviert. Wende dich an jemanden, der dort die Mitglieder verwaltet.",
      },
      ended: {
        title: "Du brauchst eine neue Einladung",
        text: "Deine Mitgliedschaft in diesem Space endete, nachdem diese Einladung erstellt wurde. Bitte jemanden aus dem Space um eine neue.",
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
      member: {
        title: "Bild in diesem Space entfernen?",
        description: "Hier steht dann wieder dein Profilbild neben deinem Namen, ohne eines deine Initialen.",
      },
      confirm: "Bild entfernen",
    },
  },
  accountInvitations: {
    title: "Offene Einladungen",
    description: "Einladungen an deine E-Mail-Adresse und Spaces, denen du damit beitreten kannst.",
    empty: "Zurzeit gibt es keine Einladung für dich.",
    throughDomain: "Offen für deine E-Mail-Adresse",
    notOffered: "Dieser Space steht deiner E-Mail-Adresse nicht mehr offen.",
    invitedBy: (name: string) => `Eingeladen von ${name}`,
    asGuest: "Als Gast",
    expires: (date: string) => `Gültig bis ${date}`,
    accept: "Beitreten",
    acceptSpace: (space: string) => `${space} beitreten`,
  },
  keywords: {
    title: "Benachrichtigungen",
    description:
      "Worüber du in diesem Space benachrichtigt wirst. Wie viel du aus einer Konversation hörst, stellst du in ihr ein.",
    section: "Schlüsselwörter",
    sectionText:
      "Du wirst benachrichtigt, wenn jemand eines davon in einer deiner Konversationen schreibt, auch wo du sonst nur von Erwähnungen hörst, aber nicht in stummen. In den Nachrichten sind sie hervorgehoben. Nur du siehst sie.",
    label: "Deine Schlüsselwörter",
    placeholder: "Rechnung\nRelease Notes",
    hint: (perMember: number, maxWords: number) =>
      `Eines pro Zeile, höchstens ${perMember}: ein Wort oder bis zu ${maxWords} Wörter hintereinander. Es zählen nur ganze Wörter, groß oder klein geschrieben: „Release“ passt nicht zu „Releases“. Code, Adressen von Links und Erwähnungen zählen nicht.`,
    tooMany: (perMember: number) => `Höchstens ${perMember} Schlüsselwörter sind möglich.`,
    problems: (entry: string, rules: { minLength: number; maxLength: number; maxWords: number }) =>
      ({
        too_short: `„${entry}“ ist zu kurz: mindestens ${rules.minLength} Buchstaben oder Ziffern.`,
        too_long: `„${entry}“ ist zu lang: höchstens ${rules.maxLength} Zeichen.`,
        no_word: `„${entry}“ enthält kein Wort.`,
        too_many_words: `„${entry}“ hat mehr als ${rules.maxWords} Wörter; ein Bindestrich trennt Wörter.`,
        refused: `„${entry}“ ist nicht möglich.`,
      }) satisfies Record<KeywordProblem, string>,
    saved: "Die Schlüsselwörter sind gespeichert",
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
        mentions:
          "Wenn dich jemand erwähnt oder eines deiner Schlüsselwörter schreibt, und bei Antworten in Threads, denen du folgst.",
        muted: "Keine Benachrichtigung, auch nicht bei Erwähnungen und Schlüsselwörtern. Ungelesenes zählt nicht mit.",
      } satisfies Record<NotificationLevel, string>,
      failed: "Die Benachrichtigungen wurden nicht geändert",
      muted: "Stumm",
    },
    profile: {
      title: "Benachrichtigungen",
      text: "Auf welchen Wegen Nacho dich erreicht. Worüber, legst du an jeder Konversation fest, und Schlüsselwörter im Menü jedes Space unter „Benachrichtigungen“.",
      browser: "Im Browser",
      browserHint: "Eine Benachrichtigung, solange Nacho in einem Tab offen ist und du gerade nicht hinsiehst.",
      push: "Web Push",
      pushHint: "Auch wenn kein Tab offen ist, in jedem Browser, in dem du Benachrichtigungen erlaubt hast.",
      email: "E-Mail",
      emailHint:
        "Wenn etwas 15 Minuten ungelesen bleibt und du nicht bei Nacho bist. Die E-Mail nennt, wo etwas wartet, nicht was geschrieben wurde.",
      sound: "Ton abspielen",
      soundHint:
        "Bei einer Benachrichtigung im Browser, in einem Tab, den du benutzt hast, und in der Desktop-App. Benachrichtigungen per Web Push klingen, wie du es in deinem System eingestellt hast.",
    },
    // Die Pause im Kontomenü (3.14).
    quiet: {
      pause: "Benachrichtigungen pausieren",
      choices: (morning: string) =>
        ({
          thirty_minutes: "Für 30 Minuten",
          one_hour: "Für 1 Stunde",
          two_hours: "Für 2 Stunden",
          tomorrow: `Bis morgen, ${morning}`,
          monday: `Bis Montag, ${morning}`,
        }) satisfies Record<PauseChoice, string>,
      custom: "Bis …",
      zone: (zone: string) => `Morgens in ${zone}`,
      pausedUntil: (until: string) => `Benachrichtigungen pausiert bis ${until}`,
      outsideUntil: (until: string) => `Außerhalb deiner Arbeitszeit bis ${until}`,
      resume: "Fortsetzen",
      notifyAnyway: "Trotzdem benachrichtigen",
      paused: (until: string) => `Benachrichtigungen sind pausiert bis ${until}`,
      resumed: "Du wirst wieder benachrichtigt",
      failed: "Die Pause wurde nicht geändert",
      dialog: {
        title: "Benachrichtigungen pausieren",
        description:
          "Wähle, ab wann du wieder benachrichtigt wirst. Bis dahin meldet sich nichts; die Zähler laufen weiter.",
        submit: "Pausieren",
        submitting: "Wird pausiert …",
        problems: (days: number) =>
          ({
            invalid: "Bitte gib Datum und Uhrzeit an.",
            past: "Wähle eine Zeit, die noch kommt.",
            too_late: `Wähle eine Zeit höchstens ${days} Tage ab jetzt.`,
            server: `Wähle eine Zeit in den nächsten ${days} Tagen.`,
          }) satisfies Record<EndProblem | "server", string>,
      },
    },
    // Die Arbeitszeit im Profil (3.14).
    hours: {
      title: "Arbeitszeit",
      text: "Wann Nacho dich stören darf, in allen deinen Spaces und auf allen deinen Geräten. Die anderen sehen, dass deine Benachrichtigungen pausiert sind, nicht bis wann.",
      enabled: "Nur in meiner Arbeitszeit benachrichtigen",
      enabledHint:
        "Außerhalb davon gibt es keine Benachrichtigung, keinen Push, keine E-Mail und kein Klingeln. Die Zähler laufen weiter, und eine E-Mail über das, was noch ungelesen ist, kommt, sobald sie beginnt.",
      weekdays: "Tage",
      weekdaysRequired: "Bitte mindestens einen Tag wählen.",
      from: "Von",
      to: "Bis",
      timeRequired: "Bitte gib eine Uhrzeit an.",
      span: { next_day: "Am nächsten Tag", whole_day: "Der ganze Tag, bis zur selben Zeit am nächsten" },
      timeZone: "Zeitzone",
      timeZoneHint: "Nach ihr richten sich die Arbeitszeit und die Pausen „bis morgen“ und „bis Montag“.",
      timeZoneFollows: "Folgt deinem Browser, bis du hier eine wählst. Arbeitszeit und Pausen richten sich nach ihr.",
      automatic: (zone: string) => `Automatisch: ${zone}`,
      differs: (zone: string) => `Dieser Browser ist in einer anderen Zeitzone, ${zone}.`,
      takeBrowserZone: (zone: string) => `${zone} verwenden`,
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
      // Nur in Safari auf iPhone und iPad: Benachrichtigungen gibt es dort nur für die App auf dem Home-Bildschirm.
      homeScreen: {
        title: "Auf iPhone und iPad",
        text: (app: string) =>
          `Benachrichtigungen kommen hier nur in der App auf dem Home-Bildschirm an. Tippe in Safari auf „Teilen“ und dann auf „Zum Home-Bildschirm“, öffne ${app} von dort und erlaube die Benachrichtigungen in der App.`,
      },
    },
    // In der Desktop-App: Sie zeigt Benachrichtigungen selbst, solange sie läuft, auch mit geschlossenem Fenster.
    desktop: {
      title: "Diese App",
      text: "Die App zeigt Benachrichtigungen, solange sie läuft, auch wenn ihr Fenster geschlossen ist.",
      access:
        "Ob die App Benachrichtigungen zeigen darf, stellst du in den Einstellungen deines Systems ein. Ob Nacho dazu einen Ton spielt, wählst du oben mit „Ton abspielen“.",
      // Wenn der Text einer Benachrichtigung gerade nicht zu bekommen ist.
      unknownTitle: "Nacho",
      unknownBody: "Es gibt Neues für dich.",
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
    card: {
      title: "Profilkarte",
      localTime: "Anderen meine Ortszeit zeigen",
      localTimeHint: "Sie ergibt sich aus deiner Zeitzone. Ist das aus, erfährt niemand deine Zeitzone.",
    },
    picture: "Bild",
    pictureHint: "Steht in allen Spaces neben deinem Namen. Nacho schneidet es quadratisch zu.",
    appearance: {
      title: "Darstellung",
      text: "Hell oder dunkel, auf allen deinen Geräten. Ein Space mit eigenen Farben zeigt seine.",
      schemes: {
        system: "System",
        light: "Hell",
        dark: "Dunkel",
      } satisfies Record<ColorScheme, string>,
      failed: "Die Darstellung wurde nicht gespeichert.",
      animatedEmoji: {
        label: "Animierte Emoji abspielen",
        hint: "Animierte Emoji deiner Spaces bewegen sich, auf allen deinen Geräten. Wünscht ein Gerät weniger Bewegung, stehen sie dort in jedem Fall still.",
        unknown: "Diese Einstellung konnte nicht geladen werden. Emoji stehen still.",
        failed: "Ob animierte Emoji abgespielt werden, wurde nicht gespeichert.",
      },
    },
    security: {
      title: "Anmeldung und Sicherheit",
      text: "Deine E-Mail-Adresse, dein Passwort und die Einmalcodes und Passkeys, die deine Anmeldung zusätzlich schützen.",
      email: "E-Mail-Adresse",
      loading: "Wird geladen …",
      password: "Passwort",
      passwordChanged: (date: string) => `Zuletzt geändert am ${date}.`,
      noPassword: "Kein Passwort: Du meldest dich über einen Anbieter an.",
      oneTimeCodes: "Einmalcodes",
      codesOff: "Aus: Die Anmeldung fragt nur nach deinem Passwort.",
      codesOffWithPasskeys: "Aus: Nach dem Passwort fragt die Anmeldung nach einem Passkey.",
      codesOn: (date: string) => `An seit ${date}.`,
      currentPassword: "Aktuelles Passwort",
      wrongPassword: "Das Passwort stimmt nicht, oder der Account ist für ein paar Minuten gesperrt.",
      changeEmail: {
        button: "Adresse ändern",
        title: "E-Mail-Adresse ändern",
        text: "Wir schicken einen Link an die neue Adresse. Sobald du ihn öffnest, gilt sie für die Anmeldung und für E-Mails von Nacho.",
        label: "Neue E-Mail-Adresse",
        submit: "Link schicken",
        submitting: "Wird geschickt …",
        sent: (email: string) =>
          `Wenn kein anderer Account ${email} nutzt, ist ein Link dorthin unterwegs. Er gilt 30 Minuten; bis dahin bleibt deine bisherige Adresse.`,
        same: "Das ist schon deine Adresse.",
        notAllowed: "Mit dieser Adresse meldet sich hier niemand an.",
      },
      changePassword: {
        button: "Passwort ändern",
        title: "Passwort ändern",
        text: "Mit dem neuen Passwort enden deine Anmeldungen auf anderen Geräten; diese bleibt.",
        textWithApplications:
          "Mit dem neuen Passwort enden deine Anmeldungen auf anderen Geräten, und verbundene Anwendungen verlieren ihren Zugriff; diese Anmeldung bleibt.",
        label: "Neues Passwort",
        submit: "Passwort speichern",
        submitting: "Wird gespeichert …",
        done: "Dein neues Passwort ist gespeichert.",
      },
      setup: {
        button: "Einrichten",
        title: "Einmalcodes einrichten",
        text: "Eine Authenticator-App erzeugt alle 30 Sekunden einen Code, nach dem die Anmeldung nach deinem Passwort fragt.",
        textWithPasskeys:
          "Eine Authenticator-App erzeugt alle 30 Sekunden einen Code, den du bei der Anmeldung auch statt eines Passkeys nutzen kannst. Du bekommst auch neue Wiederherstellungscodes; die alten gelten danach nicht mehr.",
        scan: "Scanne den QR-Code mit deiner Authenticator-App, oder gib den Schlüssel von Hand ein.",
        qr: "QR-Code für die Authenticator-App",
        qrFailed: "Der QR-Code ließ sich nicht laden. Gib den Schlüssel von Hand ein.",
        secret: "Schlüssel",
        code: "Code aus der App",
        submit: "Einschalten",
        submitting: "Wird eingeschaltet …",
        expired: "Das Einrichten hat zu lange gedauert. Fang mit einem neuen Schlüssel noch einmal an.",
        restart: "Neu beginnen",
        failed: "Das Einrichten ließ sich nicht beginnen.",
        wrongCode: "Der Code passt nicht. Gib den aktuellen aus der App ein.",
      },
      recovery: {
        title: "Deine Wiederherstellungscodes",
        text: "Ohne deine Authenticator-App oder deinen Passkey meldest du dich mit einem dieser Codes an, jeden nur einmal. Bewahre sie an einem sicheren Ort auf: Nacho zeigt sie nur jetzt.",
        list: "Wiederherstellungscodes",
        left: (count: number) => (count === 1 ? "Noch 1 Code übrig." : `Noch ${count} Codes übrig.`),
        copy: "Kopieren",
        copied: "Die Codes sind kopiert.",
        copyFailed: "Kopieren ging nicht. Markiere die Codes und kopiere sie von Hand.",
        download: "Herunterladen",
        fileName: "nacho-wiederherstellungscodes.txt",
        done: "Fertig",
        renew: "Neue Codes",
        renewTitle: "Neue Wiederherstellungscodes",
        renewText: "Die neuen Codes ersetzen die alten; die alten gelten danach nicht mehr.",
        renewSubmit: "Neue Codes erzeugen",
        renewing: "Wird erzeugt …",
      },
      passkeys: {
        title: "Passkeys",
        none: "Keiner. Mit einem Passkey meldest du dich nach deinem Passwort mit Fingerabdruck, Gesicht, PIN oder Sicherheitsschlüssel an.",
        some: (count: number): string =>
          count === 1
            ? "Bei der Anmeldung nutzt du ihn nach deinem Passwort."
            : "Bei der Anmeldung nutzt du einen davon nach deinem Passwort.",
        addInBrowser: "Hinzufügen geht im Browser, nicht in der App.",
        unsupported: "Dieser Browser kann hier keine Passkeys nutzen.",
        addedOn: (date: string) => `Hinzugefügt am ${date}`,
        add: {
          button: "Passkey hinzufügen",
          title: "Passkey hinzufügen",
          text: "Dein Browser fragt dich gleich nach Fingerabdruck, Gesicht, PIN oder Sicherheitsschlüssel. Danach meldest du dich nach deinem Passwort auch mit diesem Passkey an.",
          textFirst:
            "Dein Browser fragt dich gleich nach Fingerabdruck, Gesicht, PIN oder Sicherheitsschlüssel. Danach meldest du dich mit deinem Passwort und diesem Passkey an.",
          name: "Name",
          nameHint: "Damit du ihn später wiedererkennst, zum Beispiel das Gerät, auf dem er liegt.",
          nameTooLong: (max: number) => `Der Name darf höchstens ${max} Zeichen haben.`,
          submit: "Weiter",
          submitting: "Wartet auf deinen Passkey …",
          done: (name: string) => `Der Passkey „${name}“ ist hinzugefügt.`,
          limit: (max: number) => `Ein Account hat höchstens ${max} Passkeys. Entferne zuerst einen.`,
          notOffered: "Passkeys sind hier gerade nicht verfügbar.",
          problems: {
            cancelled: "Der Browser hat keinen Passkey erstellt: Es wurde abgebrochen oder hat zu lange gedauert.",
            exists: "Auf diesem Gerät oder Sicherheitsschlüssel liegt schon ein Passkey für deinen Account.",
            failed:
              "Der Passkey ließ sich nicht hinzufügen. Versuch es noch einmal, oder nimm ein anderes Gerät oder einen anderen Sicherheitsschlüssel.",
            expired: "Das Hinzufügen hat zu lange gedauert. Bitte versuch es noch einmal.",
          },
        },
        remove: {
          button: "Entfernen",
          label: (name: string) => `Passkey „${name}“ entfernen`,
          title: (name: string) => `Passkey „${name}“ entfernen`,
          text: "Danach meldest du dich nicht mehr damit an. Auf deinem Gerät bleibt er, bis du ihn dort löschst.",
          textLast:
            "Danach fragt die Anmeldung nur noch nach deinem Passwort, und deine Wiederherstellungscodes gelten nicht mehr. Auf deinem Gerät bleibt der Passkey, bis du ihn dort löschst.",
          submit: "Entfernen",
          submitting: "Wird entfernt …",
          done: (name: string) => `Der Passkey „${name}“ ist entfernt.`,
        },
      },
      providers: {
        linkedSince: (date: string) => `Verbunden seit ${date}.`,
        notLinked: "Nicht verbunden.",
        linkInBrowser: "Nicht verbunden. Verbinden geht im Browser, nicht in der App.",
        linked: (name: string) => `${name} ist jetzt mit deinem Account verbunden.`,
        link: {
          button: "Verbinden",
          title: (name: string) => `${name} verbinden`,
          text: (name: string) =>
            `Danach meldest du dich auch mit ${name} an. Du gehst gleich zu ${name} und kommst danach hierher zurück.`,
          submit: (name: string) => `Weiter zu ${name}`,
          submitting: "Einen Moment …",
        },
        unlink: {
          button: "Trennen",
          title: (name: string) => `${name} trennen`,
          text: (name: string) =>
            `Danach meldest du dich nicht mehr mit ${name} an; deine anderen Anmeldungen darüber enden.`,
          textWithApplications: (name: string) =>
            `Danach meldest du dich nicht mehr mit ${name} an; deine anderen Anmeldungen darüber enden, ebenso der Zugriff der Anwendungen, die du in einer solchen verbunden hast.`,
          submit: "Trennen",
          submitting: "Wird getrennt …",
          done: (name: string) => `${name} ist getrennt.`,
        },
      },
      off: {
        button: "Ausschalten",
        title: "Einmalcodes ausschalten",
        text: "Danach fragt die Anmeldung nur noch nach deinem Passwort, und deine Wiederherstellungscodes gelten nicht mehr.",
        textWithPasskeys:
          "Nach dem Passwort fragt die Anmeldung dann nach einem Passkey. Deine Wiederherstellungscodes bleiben, wie sie sind.",
        submit: "Ausschalten",
        submitting: "Wird ausgeschaltet …",
        done: "Die Einmalcodes sind ausgeschaltet.",
      },
    },
    applications: {
      title: "Verbundene Anwendungen",
      text: "Anwendungen, die hier als du handeln, etwa ein KI-Assistent, in den Spaces, die du dafür gewählt hast.",
      endpoint: "Adresse für Anwendungen",
      endpointHint:
        "Trage sie in der Anwendung ein. Die öffnet dann Nacho in deinem Browser, und dort entscheidest du, was sie darf.",
      copy: "Kopieren",
      copied: "Adresse kopiert",
      copyFailed: "Kopieren war nicht möglich. Kopiere die markierte Adresse von Hand.",
      loading: "Wird geladen …",
      empty: "Du hast keine Anwendung verbunden.",
      from: (host: string) => `Von ${host}`,
      // Für eine Anwendung ohne eigene Angaben im Netz, die in den Werten der Installation steht.
      named: "Vom Betreiber dieser Installation benannt",
      reads: "Darf lesen",
      writes: "Darf lesen und schreiben",
      spaces: "Spaces, in denen sie erlaubt ist",
      noSpaces: "Sie erreicht keinen deiner Spaces.",
      closed: "(zurzeit für Anwendungen geschlossen)",
      guest: "(für Anwendungen geschlossen, weil du dort Gast bist)",
      connectedSince: (date: string) => `Verbunden seit ${date}`,
      // Die letzte Nutzung ist nur auf die Stunde genau bekannt.
      lastUsed: (hour: string) => `zuletzt genutzt gegen ${hour}`,
      neverUsed: "noch nicht genutzt",
      expires: (date: string) => `endet am ${date}, wenn sie nicht genutzt wird`,
      // Nach 90 Tagen endet eine Verbindung auf jeden Fall, auch wenn sie genutzt wird.
      ends: (date: string) => `endet am ${date}`,
      disconnect: {
        button: "Trennen",
        label: (name: string) => `${name} trennen`,
        title: (name: string) => `${name} trennen?`,
        text: "Ab sofort erhält sie nichts mehr von Nacho. Was sie gelesen hat, bleibt bei dem, der sie anbietet.",
        done: (name: string) => `${name} ist getrennt`,
        failed: "Die Anwendung wurde nicht getrennt",
      },
    },
    export: {
      title: "Deine Daten",
      text: "Eine JSON-Datei mit deinem Profil, deinen Anmeldungen und allem, was du in deinen Spaces geschrieben hast. Passwörter und andere Geheimnisse stehen nicht darin.",
      button: "Daten herunterladen",
    },
    deletion: {
      title: "Account löschen",
      text: "Entfernt deine Anmeldung, dein Profil und deine Mitgliedschaft in allen Spaces. Das lässt sich nicht rückgängig machen.",
      button: "Account löschen …",
      dialog: {
        title: "Account löschen?",
        text: "Du wirst sofort auf allen Geräten abgemeldet. Deine Nachrichten und Dateien bleiben in den Spaces stehen; statt deines Namens steht dort „Gelöschter Nutzer“. Die Chats mit dir selbst werden mit allem darin gelöscht.",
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
