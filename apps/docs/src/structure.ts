import { LOCALES, type Locale } from "./lib/site.ts";

// The order of the documentation: the sidebar, llms.txt and the check of the content (scripts/check-content.ts) all
// read it from here. A page is a file of this name below src/content/docs/<language>/.
interface Section {
  label: Record<Locale, string>;
  pages: string[];
}

export const SECTIONS: Section[] = [
  {
    label: { en: "Getting started", de: "Erste Schritte" },
    pages: ["start/overview", "start/account", "start/spaces", "start/interface", "start/apps"],
  },
  {
    label: { en: "Messages", de: "Nachrichten" },
    pages: [
      "messages/write",
      "messages/threads",
      "messages/mentions",
      "messages/reactions",
      "messages/priority",
      "messages/activity",
      "messages/files",
      "messages/clips",
      "messages/search",
      "messages/pins",
      "messages/links",
      "messages/saved",
      "messages/forward",
      "messages/schedule",
      "messages/self-deleting",
      "messages/slash-commands",
      "messages/calls",
    ],
  },
  {
    label: { en: "Channels and direct messages", de: "Channels und Direktnachrichten" },
    pages: [
      "channels/channels",
      "channels/manage",
      "channels/direct-messages",
      "channels/sidebar",
      "channels/shared-channels",
    ],
  },
  {
    label: { en: "Your account", de: "Dein Account" },
    pages: [
      "account/profile",
      "account/profile-card",
      "account/status",
      "account/notifications",
      "account/security",
      "account/data",
    ],
  },
  {
    label: { en: "Manage a space", de: "Einen Space verwalten" },
    pages: [
      "space/members-and-roles",
      "space/invitations",
      "space/domains",
      "space/guests",
      "space/groups",
      "space/settings",
      "space/retention",
      "space/emoji",
      "space/audit-log",
      "space/import",
      "space/export-and-deletion",
    ],
  },
  {
    label: { en: "Automation and integrations", de: "Automatisierung und Integrationen" },
    pages: [
      "integrations/overview",
      "integrations/workflows",
      "integrations/workflow-reference",
      "integrations/ai-assistants",
      "integrations/bots",
      "integrations/webhooks",
      "integrations/custom-commands",
      "integrations/event-subscriptions",
    ],
  },
  {
    label: { en: "Installation", de: "Installation" },
    pages: [
      "installation/overview",
      "installation/docker-compose",
      "installation/kubernetes",
      "installation/settings",
      "installation/calls",
      "installation/production",
      "installation/backup",
      "installation/maintenance",
    ],
  },
  {
    label: { en: "Reference", de: "Nachschlagen" },
    pages: [
      "reference/permissions",
      "reference/limits",
      "reference/shortcuts",
      "reference/troubleshooting",
      "reference/glossary",
    ],
  },
];

// Every page in reading order, the start page first.
export const PAGES = ["index", ...SECTIONS.flatMap(({ pages }) => pages)];

export function sidebar() {
  return SECTIONS.map(({ label, pages }) => ({
    label: label.en,
    translations: Object.fromEntries(LOCALES.map((locale) => [locale, label[locale]])),
    items: pages.map((slug) => ({ slug })),
  }));
}
