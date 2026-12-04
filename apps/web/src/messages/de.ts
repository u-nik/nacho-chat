import type { KnownErrorCode } from "@/lib/api/errors";
import type { LoginFailedReason } from "@/lib/auth";
import type { ConnectionStatus } from "@/lib/realtime/store";

export const de = {
  home: {
    title: "Willkommen bei Nacho",
    signedInAs: (email: string) => `Du bist angemeldet als ${email}.`,
    nothingYet: "Spaces und Channels kommen als Nächstes. Bis dahin gibt es hier noch nichts zu tun.",
    signOut: "Abmelden",
    signingOut: "Abmelden …",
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
    internal: "Auf dem Server ist ein Fehler aufgetreten.",
    invalid_request: "Die Anfrage war nicht gültig.",
    not_found: "Das gibt es nicht oder nicht mehr.",
    origin_rejected: "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.",
    unauthenticated: "Du bist nicht mehr angemeldet.",
    network: "Der Server ist nicht erreichbar. Bitte prüfe deine Verbindung.",
    timeout: "Der Server hat zu lange nicht geantwortet.",
    unknown: "Etwas ist schiefgegangen.",
  } satisfies Record<KnownErrorCode, string>,
  errorView: {
    retry: "Erneut versuchen",
    reference: (requestId: string) => `Referenz: ${requestId}`,
  },
  notFound: {
    title: "Seite nicht gefunden",
    text: "Unter dieser Adresse gibt es nichts.",
    home: "Zur Startseite",
  },
  loading: "Wird geladen …",
};

export type Messages = typeof de;
