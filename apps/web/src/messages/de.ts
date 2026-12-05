import type { FieldErrorCode, KnownErrorCode } from "@/lib/api/errors";
import type { LoginFailedReason } from "@/lib/auth";
import type { ConnectionStatus } from "@/lib/realtime/store";
import type { LocaleSetting, MemberStatus, Role } from "@/types";

const plural = new Intl.PluralRules("de");
const days = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tage`);
// Nach „nach“ steht der Dativ.
const afterDays = (count: number) => (plural.select(count) === "one" ? `${count} Tag` : `${count} Tagen`);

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
  },
  notifications: {
    region: "Benachrichtigungen",
  },
  signedOut: {
    title: "Du bist abgemeldet",
    text: "Deine Sitzung ist in allen Tabs dieses Browsers beendet.",
    signIn: "Wieder anmelden",
  },
  loginFailed: {
    title: "Anmeldung nicht abgeschlossen",
    reasons: {
      expired: "Die Anmeldung hat zu lange gedauert oder wurde in einem anderen Tab neu begonnen.",
      denied: "Die Anmeldung wurde abgebrochen.",
      unverified: "Deine E-Mail-Adresse ist noch nicht bestätigt. Bitte öffne den Link in der E-Mail von Nacho.",
      unavailable: "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.",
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
    forbidden: "Dafür fehlt dir das Recht.",
    internal: "Auf dem Server ist ein Fehler aufgetreten.",
    invalid_request: "Die Eingaben wurden nicht angenommen.",
    invitation_gone: "Diese Einladung gilt nicht mehr.",
    invitation_not_for_you: "Diese Einladung ist für eine andere E-Mail-Adresse.",
    last_owner: "Ein Space braucht mindestens einen Owner. Ernenne zuerst einen weiteren.",
    limit_reached: "Eine Grenze ist erreicht. Bitte versuche es später noch einmal.",
    member_deactivated: "Deine Mitgliedschaft in diesem Space ist deaktiviert.",
    not_found: "Das gibt es nicht oder nicht mehr.",
    origin_rejected: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.",
    precondition_failed: "Jemand hat das inzwischen geändert. Deine Eingaben sind nicht gespeichert.",
    precondition_required: "Der Stand zum Speichern fehlt. Bitte lade die Seite neu.",
    slug_taken: "Diese Adresse ist schon vergeben.",
    unauthenticated: "Du bist nicht mehr angemeldet.",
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
    spacesFailed: "Deine Spaces konnten nicht geladen werden.",
    areaFailed: "Dieser Bereich konnte nicht angezeigt werden.",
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
    title: (name: string) => `Willkommen, ${name}`,
    text: "Du bist noch in keinem Space. Lege einen an oder nimm eine Einladung an.",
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
    iconInvalid: "Bitte genau ein Emoji.",
    pickIcon: (emoji: string) => `Icon ${emoji} wählen`,
    submit: "Space anlegen",
    submitting: "Wird angelegt …",
    limitReached: (perAccount: number, perDay: number) =>
      `Mehr Spaces gehen gerade nicht: höchstens ${perAccount} je Account und ${perDay} neue am Tag.`,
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
      restored: (name: string) => `${name} ist wiederhergestellt`,
    },
    nav: {
      manage: "Verwaltung",
      members: "Mitglieder",
      invitations: "Einladungen",
      settings: "Einstellungen",
    },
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
      `Für heute ist die Grenze von ${perDay} Einladungen in diesem Space erreicht. Morgen geht es weiter.`,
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
    rights: "Rechte der Mitglieder",
    switches: {
      membersMayInvite: {
        label: "Mitglieder dürfen einladen",
        hint: "Sonst laden nur Owner und Admins ein.",
      },
      membersMayCreateChannels: {
        label: "Mitglieder dürfen Channels anlegen",
        hint: "Sonst legen nur Owner und Admins Channels an.",
      },
      membersMayMentionChannel: {
        label: "Mitglieder dürfen @channel und @here verwenden",
        hint: "Sonst benachrichtigen nur Owner und Admins einen ganzen Channel.",
      },
      invitationLinksEnabled: {
        label: "Einladungslinks erlauben",
        hint: "Abgeschaltet lassen sich Einladungslinks weder erzeugen noch annehmen.",
      },
    },
    saved: "Einstellungen gespeichert",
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
  accountInvitations: {
    title: "Offene Einladungen",
    description: "Einladungen an deine E-Mail-Adresse.",
    empty: "Zurzeit gibt es keine Einladung für dich.",
    invitedBy: (name: string) => `Eingeladen von ${name}`,
    expires: (date: string) => `Gültig bis ${date}`,
    accept: "Beitreten",
    acceptSpace: (space: string) => `${space} beitreten`,
  },
  profile: {
    title: "Profil",
    description: "Dein Name und deine Sprache gelten in allen Spaces.",
    name: "Name",
    locale: "Sprache",
    locales: {
      auto: "Wie im Browser",
      de: "Deutsch",
      en: "English",
    } satisfies Record<LocaleSetting, string>,
    saved: "Profil gespeichert",
    security: {
      title: "Anmeldung und Sicherheit",
      text: "E-Mail-Adresse, Passwort und Zwei-Faktor-Anmeldung verwaltest du auf den Kontoseiten der Anmeldung.",
      email: "E-Mail-Adresse",
      link: "Kontoseiten öffnen",
      newTab: "(öffnet in einem neuen Tab)",
    },
  },
};

export type Messages = typeof de;
