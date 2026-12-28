import type { AuditGroup } from "@/constants/audit";
import type { HotkeyGroup, HotkeyId } from "@/constants/hotkeys";
import type { PermissionGroup } from "@/constants/roles";
import type { AuditParts } from "@/lib/audit";
import type { CommandPause } from "@/lib/custom-commands";
import type { DeliveryError, DeliveryOutcome, EventType, SubscriptionState } from "@/lib/event-subscriptions";
import type { AuditAction, Permission, WorkflowTriggerVariableType } from "@/types";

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
const members = (count: number) => (plural.select(count) === "one" ? `${count} Mitglied` : `${count} Mitglieder`);
// Wer weg ist, mit der Rolle des Space, die für die Person galt; `role` ist leer bei einer Rolle, die jeder Space hat.
const withRole = (name: string, role: string) => (role === "" ? name : `${name} mit der Rolle „${role}“`);
const channels = (count: number) => (plural.select(count) === "one" ? `${count} Channel` : `${count} Channels`);
// Nachrichten in Mengen, wie ein Import sie bringt.
const manyMessages = (count: number) =>
  plural.select(count) === "one" ? `${number.format(count)} Nachricht` : `${number.format(count)} Nachrichten`;
const entries = (count: number) => (plural.select(count) === "one" ? `${count} Eintrag` : `${count} Einträge`);

const list = new Intl.ListFormat("de", { style: "long", type: "conjunction" });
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

export const de = {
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
};

export type Messages = typeof de;
