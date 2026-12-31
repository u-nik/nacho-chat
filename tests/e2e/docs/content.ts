// What the people in the screenshots are called and write, in the language of the documentation.
export type Language = "en" | "de";

export const PEOPLE = {
  anna: "Anna Berger",
  ben: "Ben Okafor",
  clara: "Clara Weiss",
  deniz: "Deniz Yılmaz",
  emma: "Emma Lund",
} as const;

export type PersonKey = keyof typeof PEOPLE;

export interface Content {
  space: string;
  partnerSpace: string;
  channels: {
    website: { name: string; topic: string; description: string };
    design: { name: string; topic: string; description: string };
    support: { name: string; topic: string; description: string };
    social: { name: string; topic: string; description: string };
    leads: { name: string; topic: string; description: string };
    news: { name: string; topic: string; description: string };
    archived: { name: string; topic: string; description: string };
  };
  groups: { design: { handle: string; name: string }; support: { handle: string; name: string } };
  roles: { moderator: { name: string; description: string }; office: { name: string; description: string } };
  sidebarGroup: string;
  main: string[];
  website: {
    morning: string;
    plan: string;
    review: string;
    reviewReplies: [string, string, string];
    fix: (group: string) => string;
    picture: string;
    pictureName: string;
    pictureTitle: string;
    pictureText: string;
    links: { title: string; emoji: string }[];
    thanks: (clara: string) => string;
    formatted: string;
  };
  design: string[];
  designFiles: { text: string; picture: string; others: [string, string] };
  support: string[];
  /** Announcements in a channel in which only certain people may post, and what somebody asks about the last one. */
  news: [string, string];
  newsReply: string;
  /** What Clara marks as urgent and asks everybody to acknowledge. */
  urgent: string;
  direct: string[];
  /** What Ben and Deniz write to each other and Anna. */
  group: [string, string];
  /** What Anna writes about the picture she forwards, and about the question from a direct message. */
  forward: { picture: string; question: string };
  search: string;
  /** What Anna wants to be notified about; the first is in `support`. */
  keywords: string[];
  scheduled: [string, string];
  /** What Ben sends to the leads as a message that deletes itself. */
  selfDeleting: string;
  /** What Anna has begun to write: to Ben, and in a thread among the designers. */
  drafts: { direct: string; thread: string };
  composer: { bold: string; rest: string };
  /** A text with a heading, a table (its cells row by row, the first three in the header) and a formula. */
  structure: { heading: string; cells: string[]; formula: string };
  clip: string;
  /** What a message of Deniz said, the first text first. */
  edited: [string, string, string];
  offerName: string;
  emojiName: string;
  buildBot: string;
  buildMessage: string;
  buildDescription: string;
  command: { name: string; usage: string; description: string };
  leave: {
    name: string;
    bot: string;
    description: string;
    title: string;
    from: string;
    to: string;
    note: string;
    noteHint: string;
    deputy: string;
    ask: string;
    approve: string;
    decline: string;
    approved: string;
    declined: string;
    approvedBranch: string;
    fill: { note: string };
  };
  standup: { name: string; text: string };
  /** The suggestion Deniz takes as a status until the end of the day, and the one the form shows. */
  status: { deniz: string; form: string };
  /** What Anna and Deniz have on their profile cards. The numbers are ones that reach nobody. */
  card: { anna: { title: string; phone: string }; deniz: { title: string; phone: string } };
  /** The application Anna has connected, and what it writes for her. */
  assistant: { name: string; text: string };
  /** The Slack workspace Anna is about to import: how much each channel holds, and from which days. */
  workspace: { name: string; messages: number; from: string; to: string; files?: number; archived?: boolean }[];
}

const en: Content = {
  space: "Aurora Studio",
  partnerSpace: "Harbor Print",
  channels: {
    website: {
      name: "website-relaunch",
      topic: "Launch on March 3 – plan in the pins",
      description: "Everything about the new website, from the first draft to the launch.",
    },
    design: { name: "design", topic: "Drafts, feedback, inspiration", description: "Show early, show often." },
    support: { name: "support", topic: "Questions from customers", description: "Whoever is free takes the next one." },
    social: { name: "lunch", topic: "Who eats where?", description: "" },
    leads: { name: "leads", topic: "", description: "Planning among the leads." },
    news: { name: "studio-news", topic: "What everybody should know", description: "Announcements from the office." },
    archived: { name: "summer-party", topic: "", description: "Planning of last summer's party." },
  },
  groups: {
    design: { handle: "design-team", name: "Design team" },
    support: { handle: "on-call", name: "On call" },
  },
  roles: {
    moderator: { name: "Moderator", description: "Keeps the channels tidy." },
    office: { name: "Front desk", description: "Invites new people and looks after the guests." },
  },
  sidebarGroup: "Projects",
  main: [
    "Welcome to our Space! 👋 Everything that concerns all of us goes here.",
    "Good morning, everybody. The office is closed on Friday, see you on Monday.",
  ],
  website: {
    morning: "Good morning! The new landing page is up on the test server, please have a look. 🎉",
    plan: "Launch plan:\n1. Texts are final by Wednesday\n2. Test on phones on Thursday\n3. Launch on Monday at 9:00",
    review:
      "I went through it. Two things before we launch:\n- the header is cut off on small phones\n- the link to the imprint is missing",
    reviewReplies: [
      "Which phone did you test on?",
      "An older one, 360 pixels wide. From 390 on it looks right.",
      "Got it, that is the menu. I'll fix it today.",
    ],
    fix: (group) =>
      `The header is my part. ${group}, does somebody have five minutes for a second look this afternoon?`,
    picture: "This is how it looks now:",
    pictureName: "landing-page.png",
    pictureTitle: "Good design takes time. Ours, not yours.",
    pictureText: "Aurora Studio designs websites that load fast and read well.",
    links: [
      { title: "Style guide", emoji: "🎨" },
      { title: "Schedule", emoji: "📅" },
      { title: "Test server", emoji: "" },
    ],
    thanks: (clara) => `Thank you! ${clara} please tell me when it's done, then I'll write to the customer.`,
    formatted:
      "The menu had a fixed width:\n```\n.menu {\n  max-width: 100%;\n}\n```\nWith `max-width` it fits **every** phone.",
  },
  design: [
    "New colors for the spring campaign, what do you think?",
    "I like the second one. More contrast would help on the buttons.",
  ],
  designFiles: {
    text: "Here is everything for the campaign so far.",
    picture: "spring-colors.png",
    others: ["campaign-plan.pdf", "logos.zip"],
  },
  support: [
    "A customer asks whether the invoice can go to a second address.",
    "Yes, under *Billing*, *Recipients*. I'll answer them.",
  ],
  news: [
    "The new chairs arrive on Tuesday. Please clear the space around your desk on Monday evening.",
    "From April on, the studio opens at 8:00. The alarm switches itself off from then on.",
  ],
  newsReply: "Does that go for the workshop as well?",
  urgent: "The electricity is off on Friday from 6 p.m. Please shut down your computer before you leave.",
  direct: [
    "Do you have a moment for the offer to Harbor Print?",
    "Sure, right after the meeting. I'll call you.",
    "Great, the draft is in the folder.",
  ],
  group: ["Who brings the samples to the trade fair?", "I do, they are packed already."],
  forward: {
    picture: "For our portfolio. Which part should we show first?",
    question: "Who can help with the pictures?",
  },
  search: "header",
  keywords: ["invoice", "landing page", "Harbor Print"],
  scheduled: [
    "Reminder: the texts for the website are due today.",
    "Good morning! The new website goes live at 9:00. Please test the forms once.",
  ],
  selfDeleting: "The code for the front door is 2580 until Friday.",
  drafts: {
    direct: "Could you join the call with Harbor Print on Thursday? They want to know how the",
    thread: "The second one. The yellow is easier to read on a phone, and",
  },
  composer: { bold: "Done:", rest: " the header now fits every phone, from 360 pixels up. :nacho:" },
  structure: {
    heading: "What the spring campaign costs",
    cells: ["Item", "Number", "Price", "Posters", "400", "$1.20", "Flyers", "2,000", "$0.15"],
    formula: "\\sum_{i=1}^{2} n_i \\cdot p_i = 780",
  },
  clip: "What we agreed with Harbor Print, in a few words:",
  edited: [
    "Workshop with Harbor Print: **Tuesday** at 10:00, big meeting room. Please bring your drafts.",
    "Workshop with Harbor Print: **Wednesday** at 10:00, big meeting room. Please bring your drafts.",
    "Workshop with Harbor Print: **Wednesday** at 10:00, online.",
  ],
  offerName: "offer.pdf",
  emojiName: "nacho",
  buildBot: "Build server",
  buildMessage: "Build 128 of **website** has passed and is on the test server.",
  buildDescription: "Reports finished builds",
  command: { name: "invoice", usage: "[number]", description: "Shows the state of an invoice" },
  leave: {
    name: "Request leave",
    bot: "Office",
    description: "Asks for the dates and hands the request to the leads.",
    title: "Request leave",
    from: "First day",
    to: "Last day",
    note: "Note",
    noteHint: "What the others should know",
    deputy: "Who stands in for you",
    ask: "{{steps.request.member}} would like to take leave from {{steps.request.from}} to {{steps.request.to}}. {{steps.request.deputy}} stands in.",
    approve: "Approve",
    decline: "Decline",
    approved: "Your leave from {{steps.request.from}} to {{steps.request.to}} is approved. Enjoy!",
    declined: "Your leave from {{steps.request.from}} does not work out. {{steps.decision.member}} will get in touch.",
    approvedBranch: "Approved",
    fill: { note: "I can be reached for the launch." },
  },
  standup: { name: "Standup", text: "Good morning! What are you working on today, and what is in your way?" },
  status: { deniz: "Working remotely", form: "In a meeting" },
  card: {
    anna: { title: "Project lead", phone: "+1 202 555 0119" },
    deniz: { title: "Design, website team", phone: "+1 202 555 0142" },
  },
  assistant: {
    name: "Assistant",
    text: "Lunch on Thursday as agreed: 12:30 at the Italian place around the corner, a table for five.",
  },
  workspace: [
    { name: "general", messages: 1284, from: "2017-02-06", to: "2026-11-27", files: 38 },
    { name: "design", messages: 963, from: "2017-02-06", to: "2026-11-26", files: 214 },
    { name: "customers", messages: 2170, from: "2018-05-14", to: "2026-11-27", files: 57 },
    { name: "office-move", messages: 146, from: "2019-09-02", to: "2020-01-17", files: 9, archived: true },
  ],
};

const de: Content = {
  space: "Aurora Studio",
  partnerSpace: "Hafendruck",
  channels: {
    website: {
      name: "website-relaunch",
      topic: "Start am 3. März – Plan unter Angeheftet",
      description: "Alles zur neuen Website, vom ersten Entwurf bis zum Start.",
    },
    design: { name: "design", topic: "Entwürfe, Feedback, Ideen", description: "Früh zeigen, oft zeigen." },
    support: { name: "support", topic: "Fragen von Kunden", description: "Wer Zeit hat, nimmt die nächste." },
    social: { name: "mittagessen", topic: "Wer isst wo?", description: "" },
    leads: { name: "leitung", topic: "", description: "Planung in der Leitung." },
    news: { name: "studio-news", topic: "Was alle wissen sollten", description: "Ankündigungen aus dem Büro." },
    archived: { name: "sommerfest", topic: "", description: "Planung des letzten Sommerfests." },
  },
  groups: {
    design: { handle: "design-team", name: "Design-Team" },
    support: { handle: "bereitschaft", name: "Bereitschaft" },
  },
  roles: {
    moderator: { name: "Moderation", description: "Hält die Channels in Ordnung." },
    office: { name: "Empfang", description: "Lädt neue Personen ein und kümmert sich um die Gäste." },
  },
  sidebarGroup: "Projekte",
  main: [
    "Willkommen in unserem Space! 👋 Hierher gehört alles, was uns alle betrifft.",
    "Guten Morgen zusammen. Am Freitag ist das Büro geschlossen, wir sehen uns am Montag.",
  ],
  website: {
    morning: "Guten Morgen! Die neue Startseite liegt auf dem Testserver, schaut bitte einmal drüber. 🎉",
    plan: "Plan für den Start:\n1. Texte bis Mittwoch fertig\n2. Test auf Telefonen am Donnerstag\n3. Start am Montag um 9:00 Uhr",
    review:
      "Ich bin sie durchgegangen. Zwei Dinge vor dem Start:\n- der Kopf ist auf kleinen Telefonen abgeschnitten\n- der Link zum Impressum fehlt",
    reviewReplies: [
      "Mit welchem Telefon hast du getestet?",
      "Ein älteres, 360 Pixel breit. Ab 390 sieht es richtig aus.",
      "Verstanden, das ist das Menü. Ich behebe es heute.",
    ],
    fix: (group) =>
      `Der Kopf ist meine Baustelle. ${group}, hat heute Nachmittag jemand fünf Minuten für einen zweiten Blick?`,
    picture: "So sieht es jetzt aus:",
    pictureName: "startseite.png",
    pictureTitle: "Gutes Design braucht Zeit. Unsere, nicht deine.",
    pictureText: "Aurora Studio gestaltet Websites, die schnell laden und sich gut lesen.",
    links: [
      { title: "Styleguide", emoji: "🎨" },
      { title: "Zeitplan", emoji: "📅" },
      { title: "Testserver", emoji: "" },
    ],
    thanks: (clara) => `Danke! ${clara} sag mir bitte Bescheid, wenn es fertig ist, dann schreibe ich dem Kunden.`,
    formatted:
      "Das Menü hatte eine feste Breite:\n```\n.menu {\n  max-width: 100%;\n}\n```\nMit `max-width` passt es auf **jedes** Telefon.",
  },
  design: [
    "Neue Farben für die Frühjahrskampagne, was meint ihr?",
    "Mir gefällt die zweite. Bei den Buttons hilft mehr Kontrast.",
  ],
  designFiles: {
    text: "Hier ist alles, was es zur Kampagne bisher gibt.",
    picture: "fruehjahrsfarben.png",
    others: ["kampagnenplan.pdf", "logos.zip"],
  },
  support: [
    "Eine Kundin fragt, ob die Rechnung an eine zweite Adresse gehen kann.",
    "Ja, unter *Abrechnung*, *Empfänger*. Ich antworte ihr.",
  ],
  news: [
    "Die neuen Stühle kommen am Dienstag. Räumt bitte am Montagabend den Platz um euren Tisch frei.",
    "Ab April öffnet das Studio um 8:00 Uhr. Die Alarmanlage schaltet sich dann von selbst aus.",
  ],
  newsReply: "Gilt das auch für die Werkstatt?",
  urgent: "Am Freitag ist ab 18 Uhr der Strom abgestellt. Fahrt bitte euren Rechner herunter, bevor ihr geht.",
  direct: [
    "Hast du einen Moment für das Angebot an Hafendruck?",
    "Klar, gleich nach der Besprechung. Ich rufe dich an.",
    "Super, der Entwurf liegt im Ordner.",
  ],
  group: ["Wer bringt die Muster mit zur Messe?", "Ich, sie sind schon eingepackt."],
  forward: { picture: "Für unser Portfolio. Was zeigen wir zuerst?", question: "Wer kann bei den Bildern helfen?" },
  search: "Kopf",
  keywords: ["Rechnung", "Landingpage", "Hafendruck"],
  scheduled: [
    "Zur Erinnerung: Heute sind die Texte für die Website fällig.",
    "Guten Morgen! Um 9:00 Uhr geht die neue Website online. Bitte testet einmal die Formulare.",
  ],
  selfDeleting: "Der Code für die Haustür ist bis Freitag 2580.",
  drafts: {
    direct: "Kannst du am Donnerstag beim Gespräch mit Hafendruck dabei sein? Sie möchten wissen, wie die",
    thread: "Die zweite. Das Gelb liest sich auf dem Telefon besser, und",
  },
  composer: { bold: "Erledigt:", rest: " Der Kopf passt jetzt auf jedes Telefon, ab 360 Pixeln Breite. :nacho:" },
  structure: {
    heading: "Was die Frühjahrskampagne kostet",
    cells: ["Posten", "Anzahl", "Preis", "Plakate", "400", "1,20 €", "Handzettel", "2.000", "0,15 €"],
    formula: "\\sum_{i=1}^{2} n_i \\cdot p_i = 780",
  },
  clip: "Was wir mit Hafendruck vereinbart haben, in wenigen Worten:",
  edited: [
    "Workshop mit Hafendruck: **Dienstag** um 10 Uhr im großen Besprechungsraum. Bringt bitte eure Entwürfe mit.",
    "Workshop mit Hafendruck: **Mittwoch** um 10 Uhr im großen Besprechungsraum. Bringt bitte eure Entwürfe mit.",
    "Workshop mit Hafendruck: **Mittwoch** um 10 Uhr, online.",
  ],
  offerName: "angebot.pdf",
  emojiName: "nacho",
  buildBot: "Build-Server",
  buildMessage: "Build 128 von **website** ist durchgelaufen und liegt auf dem Testserver.",
  buildDescription: "Meldet fertige Builds",
  command: { name: "rechnung", usage: "[Nummer]", description: "Zeigt den Stand einer Rechnung" },
  leave: {
    name: "Urlaub beantragen",
    bot: "Büro",
    description: "Fragt nach den Tagen und gibt den Antrag an die Leitung.",
    title: "Urlaub beantragen",
    from: "Erster Tag",
    to: "Letzter Tag",
    note: "Notiz",
    noteHint: "Was die anderen wissen sollten",
    deputy: "Wer dich vertritt",
    ask: "{{steps.request.member}} möchte vom {{steps.request.from}} bis zum {{steps.request.to}} Urlaub nehmen. Vertretung: {{steps.request.deputy}}.",
    approve: "Genehmigen",
    decline: "Ablehnen",
    approved: "Dein Urlaub vom {{steps.request.from}} bis zum {{steps.request.to}} ist genehmigt. Schöne Tage!",
    declined:
      "Dein Urlaub ab {{steps.request.from}} klappt leider nicht. {{steps.decision.member}} meldet sich bei dir.",
    approvedBranch: "Genehmigt",
    fill: { note: "Für den Start bin ich erreichbar." },
  },
  standup: { name: "Standup", text: "Guten Morgen! Woran arbeitet ihr heute, und was steht euch im Weg?" },
  status: { deniz: "Im Homeoffice", form: "In einer Besprechung" },
  card: {
    anna: { title: "Projektleitung", phone: "+49 30 23125 119" },
    deniz: { title: "Design, Team Website", phone: "+49 30 23125 142" },
  },
  assistant: {
    name: "Assistent",
    text: "Mittagessen am Donnerstag wie besprochen: 12:30 Uhr beim Italiener um die Ecke, Tisch für fünf.",
  },
  workspace: [
    { name: "allgemein", messages: 1284, from: "2017-02-06", to: "2026-11-27", files: 38 },
    { name: "design", messages: 963, from: "2017-02-06", to: "2026-11-26", files: 214 },
    { name: "kunden", messages: 2170, from: "2018-05-14", to: "2026-11-27", files: 57 },
    { name: "büroumzug", messages: 146, from: "2019-09-02", to: "2020-01-17", files: 9, archived: true },
  ],
};

export const CONTENT: Record<Language, Content> = { en, de };
