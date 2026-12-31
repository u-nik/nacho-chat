import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Browser, expect, type Page, test as setup } from "@playwright/test";
import {
  acceptInvitation,
  createInvitationLink,
  createSpace,
  inviteGuestByEmail,
  openView,
  type SpaceSeed,
  signUp,
} from "../support/app.ts";
import {
  addToChannel,
  archiveChannel,
  type Conversation,
  call,
  changeChannel,
  conversationLink,
  createChannel,
  history,
  joinChannel,
  type Message,
  mainChannel,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  postReplies,
} from "../support/chat.ts";
import { attach, type Upload } from "../support/files.ts";
import { addToGroup, createGroup } from "../support/groups.ts";
import type { Person } from "../support/person.ts";
import { changeAccount, setOwnCard } from "../support/profile.ts";
import { openStatusForm, saveStatus, statusOffer } from "../support/status.ts";
import { type WorkspaceMessage, workspaceExport } from "../support/workspace.ts";
import { connect, sendThrough } from "./application.ts";
import { CONTENT, type Content, type Language, PEOPLE, type PersonKey } from "./content.ts";
import { sessionFile, writeDemo } from "./state.ts";
import { hourBehindZone } from "./time.ts";

// Fills a Space with the people, channels and messages the pictures show (content.ts). Everything is created anew on
// every run; earlier runs leave their Spaces behind in the local cluster.
const HOURS = 60 * 60 * 1000;
const LOGO = new URL("../../../apps/docs/public/favicon.svg", import.meta.url);

function message(conversation: Conversation, id: string): string {
  return `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${id}`;
}

async function react(page: Page, conversation: Conversation, to: Message, emoji: string): Promise<void> {
  await call(page, "PUT", `${message(conversation, to.id)}/reactions/${encodeURIComponent(emoji)}`);
}

/** A picture of a website, drawn by the browser, as a designer would share it. */
async function websitePicture(browser: Browser, content: Content): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 675 } });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><style>
    body { margin: 0; font: 22px/1.5 system-ui, sans-serif; color: #18323a;
      background: linear-gradient(160deg, #d9f3ec, #fdf3d7 60%, #ffd9c7); height: 100vh; }
    nav { display: flex; justify-content: space-between; padding: 36px 64px; font-weight: 600; }
    nav span { opacity: .7; margin-left: 36px; font-weight: 400; }
    h1 { font-size: 76px; line-height: 1.1; margin: 90px 64px 24px; max-width: 15ch; letter-spacing: -0.02em; }
    p { margin: 0 64px; max-width: 36ch; font-size: 26px; }
  </style><nav><div>◭ ${content.space}</div><div><span>Portfolio</span><span>Team</span><span>Blog</span></div></nav>
  <h1>${content.website.pictureTitle}</h1><p>${content.website.pictureText}</p>`);
  const picture = await page.screenshot();
  await context.close();
  return picture;
}

/** The colors of a campaign side by side, as a file among others. */
async function colorsPicture(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 800, height: 450 } });
  const page = await context.newPage();
  await page.setContent(
    `<style>body { margin: 0; height: 100vh; display: flex } i { flex: 1 }</style>${[
      "#f7b267",
      "#f4845f",
      "#7cb518",
      "#2a9d8f",
      "#264653",
    ]
      .map((color) => `<i style="background: ${color}"></i>`)
      .join("")}`,
  );
  const picture = await page.screenshot();
  await context.close();
  return picture;
}

async function logoPicture(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 128, height: 128 } });
  const page = await context.newPage();
  await page.setContent(
    `<style>body { margin: 0 } svg { display: block; width: 128px; height: 128px }</style>${readFileSync(LOGO, "utf8")}`,
  );
  const picture = await page.screenshot({ omitBackground: true });
  await context.close();
  return picture;
}

/** The export of the workspace the team comes from: two of its people are in the Space, two have left long ago. */
function workspaceOf(content: Content, persons: Record<PersonKey, Person>): Upload {
  const authors = ["anna", "ben", "farid", "anna", "greta", "ben", "anna"];
  return workspaceExport(
    "Aurora Slack export.zip",
    [
      { key: "anna", name: PEOPLE.anna, email: persons.anna.email },
      { key: "ben", name: PEOPLE.ben, email: persons.ben.email },
      { key: "farid", name: "Farid Haddad", email: "farid@aurora.example" },
      { key: "greta", name: "Greta Holm", email: "greta@aurora.example" },
    ],
    content.workspace.map(({ name, messages, from, to, files = 0, archived = false }) => {
      const start = Date.parse(`${from}T09:00:00Z`);
      const step = (Date.parse(`${to}T09:00:00Z`) - start) / (messages - 1);
      return {
        name,
        archived,
        messages: Array.from({ length: messages }, (_, index): WorkspaceMessage => {
          const at = new Date(Math.round((start + index * step) / 1000) * 1000).toISOString();
          const file = index < files ? { files: [{ name: `${index}.pdf`, size: 48_000 }] } : {};
          return { by: authors[index % authors.length] as string, at, text: content.main[1] as string, ...file };
        }),
      };
    }),
  );
}

async function createLeaveWorkflow(
  page: Page,
  spaceId: string,
  channel: Conversation,
  leads: Conversation,
  content: Content,
): Promise<string> {
  const { leave } = content;
  const workflows = `/api/v1/spaces/${spaceId}/workflows`;
  const requester = { kind: "variable", variable: "steps.request.member" };
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: leave.name,
    emoji: "🌴",
    description: leave.description,
    timeZone: "Europe/Berlin",
    bot: { name: leave.bot },
    trigger: { kind: "manual" },
    steps: [
      {
        id: randomUUID(),
        type: "form",
        key: "request",
        title: leave.title,
        intro: "",
        fields: [
          { key: "from", label: leave.from, type: "date", required: true },
          { key: "to", label: leave.to, type: "date", required: true },
          { key: "deputy", label: leave.deputy, type: "member", required: true },
          { key: "note", label: leave.note, type: "long_text", hint: leave.noteHint },
        ],
      },
      {
        id: randomUUID(),
        type: "send_buttons",
        key: "decision",
        to: { kind: "channel", conversationId: leads.id },
        text: leave.ask,
        buttons: [
          { label: leave.approve, style: "primary" },
          { label: leave.decline, style: "danger" },
        ],
        choosers: { kind: "everyone" },
      },
      {
        id: randomUUID(),
        type: "branch",
        branches: [
          {
            name: leave.approvedBranch,
            conditions: [{ variable: "steps.decision.button", operator: "equals", value: leave.approve }],
            steps: [{ id: randomUUID(), type: "send_message", to: requester, text: leave.approved }],
          },
          {
            name: leave.decline,
            conditions: [{ variable: "steps.decision.button", operator: "equals", value: leave.decline }],
            steps: [{ id: randomUUID(), type: "send_message", to: requester, text: leave.declined }],
          },
        ],
        otherwise: [],
      },
    ],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${channel.id}`);
  return workflow.id;
}

async function createStandupWorkflow(
  page: Page,
  spaceId: string,
  channel: Conversation,
  content: Content,
  timeZone: string,
): Promise<string> {
  const workflows = `/api/v1/spaces/${spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: content.standup.name,
    emoji: "☕",
    timeZone,
    bot: { name: "Standup" },
    trigger: {
      kind: "schedule",
      repeat: "weekly",
      time: "09:00",
      weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday"],
    },
    steps: [{ id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: content.standup.text }],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${channel.id}`);
  return workflow.id;
}

/** Sends a message through an incoming webhook, as a build server does. */
async function reportBuild(page: Page, channel: Conversation, content: Content): Promise<void> {
  const created = await call<{ url: string }>(
    page,
    "POST",
    `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/webhooks`,
    { bot: { name: content.buildBot, description: content.buildDescription } },
  );
  const response = await page.request.post(created.url, {
    data: { text: content.buildMessage, iconEmoji: "🚀" },
  });
  expect(response.ok(), `the webhook responds with ${response.status()}`).toBe(true);
}

/** The version a change of the settings names. */
async function spaceVersion(page: Page, spaceId: string): Promise<string> {
  const response = await page.request.get(`/api/v1/spaces/${spaceId}`);
  return response.headers().etag ?? "";
}

setup("a Space full of life", async ({ browser, baseURL, locale, timezoneId, viewport, colorScheme }, testInfo) => {
  const language = testInfo.project.metadata.language as Language;
  const content = CONTENT[language];
  const run = Date.now().toString(36);
  const space: SpaceSeed = { name: content.space, slug: `aurora-studio-${language}-${run}` };
  const partner: SpaceSeed = { name: content.partnerSpace, slug: `harbor-print-${language}-${run}` };

  const people = Object.keys(PEOPLE) as PersonKey[];
  const persons = Object.fromEntries(
    people.map((key) => [
      key,
      { email: `${key}@${language}-${run}.example`, name: PEOPLE[key], password: randomUUID() } satisfies Person,
    ]),
  ) as Record<PersonKey, Person>;
  const pages = Object.fromEntries(
    await Promise.all(
      people.map(async (key) => {
        const context = await browser.newContext({
          ...(baseURL === undefined ? {} : { baseURL }),
          ...(locale === undefined ? {} : { locale }),
          ...(timezoneId === undefined ? {} : { timezoneId }),
          viewport,
          colorScheme,
        });
        const page = await context.newPage();
        await signUp(page, persons[key]);
        // The link in the email leads to the cluster's own address; go on where the pictures are taken.
        await page.goto("/");
        await expect(page.getByTestId("start")).toBeVisible();
        return [key, page] as const;
      }),
    ),
  ) as Record<PersonKey, Page>;
  const { anna, ben, clara, deniz, emma } = pages;
  const path = (link: string) => new URL(link).pathname;

  await createSpace(anna, partner);
  await createSpace(anna, space);
  const main = await mainChannel(anna, space);
  const spaceId = main.spaceId;
  await openView(anna, "invitations");
  const link = await createInvitationLink(anna);
  await Promise.all([ben, clara, deniz].map((page) => acceptInvitation(page, path(link), space)));

  const team = [ben, clara, deniz];
  const open: Record<string, Conversation> = {};
  for (const key of ["website", "design", "support", "social", "archived"] as const) {
    const { name, topic, description } = content.channels[key];
    const channel = await createChannel(anna, space, name, { topic, description });
    open[key] = channel;
    await Promise.all(team.map((page) => joinChannel(page, space, channel)));
  }
  const { website, design, support, social, archived } = open as Record<
    "website" | "design" | "support" | "social" | "archived",
    Conversation
  >;
  const { name, topic, description } = content.channels.leads;
  const leads = await createChannel(anna, space, name, { topic, description, private: true });
  const members = {
    anna: await ownMemberId(anna, space),
    ben: await ownMemberId(ben, space),
    clara: await ownMemberId(clara, space),
    deniz: await ownMemberId(deniz, space),
    emma: "",
  };
  await addToChannel(anna, leads, members.ben);
  // Without Anna, whose sidebar is in most pictures: Clara lets only herself and the admins post.
  const announced = content.channels.news;
  const news = await createChannel(clara, space, announced.name, {
    topic: announced.topic,
    description: announced.description,
    private: true,
  });
  await addToChannel(clara, news, members.ben);
  await addToChannel(clara, news, members.deniz);
  await call(clara, "PUT", `/api/v1/spaces/${spaceId}/conversations/${news.id}/members/${members.clara}/posting`);
  await changeChannel(clara, news, { postingRestricted: true });

  // Emma is a guest from the customer in one channel.
  await openView(anna, "invitations");
  const guestLink = await inviteGuestByEmail(anna, persons.emma.email, [website.name]);
  await acceptInvitation(emma, path(guestLink), space);
  members.emma = await ownMemberId(emma, space);
  await call(anna, "PATCH", `/api/v1/spaces/${spaceId}/members/${members.ben}`, { role: "admin" });
  // Two roles of the Space, each a copy of what members may with something added.
  const { roles } = content;
  const ordinary = ["channels.create", "channels.mention_all", "emoji.add"];
  const moderator = await call<{ id: string }>(anna, "POST", `/api/v1/spaces/${spaceId}/roles`, {
    ...roles.moderator,
    permissions: [...ordinary, "messages.moderate"],
  });
  const office = await call<{ id: string }>(anna, "POST", `/api/v1/spaces/${spaceId}/roles`, {
    ...roles.office,
    permissions: [...ordinary, "members.invite", "guests.manage"],
  });
  await call(anna, "PATCH", `/api/v1/spaces/${spaceId}/members/${members.deniz}`, { roleId: moderator.id });
  await call(anna, "PATCH", `/api/v1/spaces/${spaceId}/members/${members.clara}`, { roleId: office.id });

  const designTeam = await createGroup(anna, spaceId, content.groups.design.handle, content.groups.design.name);
  const onCall = await createGroup(anna, spaceId, content.groups.support.handle, content.groups.support.name);
  await addToGroup(anna, designTeam, members.clara);
  await addToGroup(anna, designTeam, members.deniz);
  await addToGroup(anna, onCall, members.ben);

  const [welcome, closed] = await postMessages(anna, main, content.main);
  await react(ben, main, welcome as Message, "👋");
  await react(clara, main, welcome as Message, "👋");
  await react(deniz, main, closed as Message, "👍");

  const [morning, plan] = await postMessages(anna, website, [content.website.morning, content.website.plan]);
  await call(anna, "PUT", `/api/v1/spaces/${spaceId}/conversations/${website.id}/pins/${plan?.id}`);
  for (const link of content.website.links) {
    await call(anna, "POST", `/api/v1/spaces/${spaceId}/conversations/${website.id}/links`, {
      ...link,
      url: `https://example.com/${encodeURIComponent(link.title)}`,
    });
  }
  await react(clara, website, morning as Message, "🎉");
  await react(deniz, website, morning as Message, "🎉");
  await react(ben, website, morning as Message, "👀");
  const [review] = await postMessages(ben, website, [content.website.review]);
  const [which, older, got] = content.website.reviewReplies;
  await postReplies(clara, website, review as Message, [which]);
  await postReplies(ben, website, review as Message, [older]);
  await postReplies(clara, website, review as Message, [got]);
  await postMessages(clara, website, [content.website.fix(`<@&${designTeam.id}>`)]);
  await reportBuild(anna, website, content);

  await openConversation(deniz, website.name);
  await attach(deniz, [
    {
      name: content.website.pictureName,
      mimeType: "image/png",
      buffer: await websitePicture(browser, content),
    },
  ]);
  await deniz.getByTestId("composer-input").fill(content.website.picture);
  await deniz.getByTestId("composer-send").click();
  const shared = history(deniz)
    .getByTestId("message")
    .filter({ has: deniz.getByTestId("attachment-image") });
  await expect(shared).toBeVisible({ timeout: 30_000 });
  const sharedPicture = (await shared.getAttribute("data-message-id")) as string;
  const [thanks] = await postMessages(anna, website, [content.website.thanks(`<@${members.clara}>`)]);
  await react(clara, website, thanks as Message, "👍");

  const [colors] = await postMessages(clara, design, [content.design[0] as string]);
  await postMessages(deniz, design, [content.design[1] as string]);
  await react(anna, design, colors as Message, "😍");
  await postMessages(clara, design, [content.website.formatted]);
  // The picture is copied once it has been checked.
  await expect(async () => {
    const { attachments } = await call<{ attachments: { status: string }[] }>(
      anna,
      "GET",
      message(website, sharedPicture),
    );
    expect(attachments[0]?.status).toBe("released");
  }).toPass({ timeout: 30_000 });
  await call(anna, "POST", `/api/v1/spaces/${spaceId}/conversations/${design.id}/messages`, {
    clientId: randomUUID(),
    body: content.forward.picture,
    forward: { messageId: sharedPicture },
  });
  const { designFiles } = content;
  await openConversation(clara, design.name);
  await attach(clara, [
    { name: designFiles.picture, mimeType: "image/png", buffer: await colorsPicture(browser) },
    { name: designFiles.others[0], mimeType: "application/pdf", buffer: Buffer.alloc(248_000, "%PDF-1.4\n") },
    { name: designFiles.others[1], mimeType: "application/zip", buffer: Buffer.alloc(1_350_000, "PK") },
  ]);
  await clara.getByTestId("composer-input").fill(designFiles.text);
  await expect(clara.getByTestId("composer-send")).toBeEnabled({ timeout: 30_000 });
  await clara.getByTestId("composer-send").click();
  const withFiles = history(clara).getByTestId("message").filter({ hasText: designFiles.text });
  await expect(withFiles.getByTestId("attachment-image")).toBeVisible({ timeout: 30_000 });
  const [question] = await postMessages(ben, support, [content.support[0] as string]);
  await postReplies(clara, support, question as Message, [content.support[1] as string]);

  // Ben has taken note, Deniz has not yet.
  const urgent = await call<Message>(clara, "POST", `/api/v1/spaces/${spaceId}/conversations/${news.id}/messages`, {
    clientId: randomUUID(),
    body: content.urgent,
    priority: "urgent",
    acknowledgementRequested: true,
  });
  await call(ben, "PUT", `${message(news, urgent.id)}/acknowledgement`);
  const [chairs, hours] = await postMessages(clara, news, content.news);
  await react(deniz, news, chairs as Message, "🪑");
  await react(ben, news, hours as Message, "👍");
  await postReplies(deniz, news, hours as Message, [content.newsReply]);

  // What Anna keeps for later: one message with a reminder that has come by the time the picture is taken, one with a
  // reminder of tomorrow and one without.
  const save = (message: Message | undefined, remindAt?: Date) =>
    call(anna, "PUT", `/api/v1/spaces/${spaceId}/saved-messages/${message?.id}`, {
      ...(remindAt === undefined ? {} : { remindAt: remindAt.toISOString() }),
    });
  await save(colors);
  await save(plan, new Date(Math.ceil(Date.now() / HOURS) * HOURS + 22 * HOURS));
  await save(question, new Date(Date.now() + 65_000));

  const direct = await openDirect(anna, space, [members.clara]);
  await postMessages(anna, direct, [content.direct[0] as string]);
  const [reply] = await postMessages(clara, direct, [content.direct[1] as string]);
  // Clara has seen Anna's first message and not yet the last one.
  await call(clara, "PUT", `/api/v1/spaces/${spaceId}/conversations/${direct.id}/read-state`, {
    lastReadSeq: (reply as Message).seq,
    inView: true,
  });
  await postMessages(anna, direct, [content.direct[2] as string]);
  const benDirect = await openDirect(ben, space, [members.anna]);
  await postMessages(ben, benDirect, ["👍"]);
  const group = await openDirect(anna, space, [members.ben, members.deniz]);
  await postMessages(ben, group, [content.group[0]]);
  const [answer] = await postMessages(deniz, group, [content.group[1]]);
  await call(anna, "PUT", `/api/v1/spaces/${spaceId}/conversations/${group.id}/read-state`, {
    lastReadSeq: (answer as Message).seq,
  });

  // A message that deletes itself. The Space allows it only for as long as it takes to send it: the composer in the
  // pictures is the one of a new Space.
  const allowSelfDeleting = async (allowed: boolean) =>
    call(
      anna,
      "PATCH",
      `/api/v1/spaces/${spaceId}`,
      { settings: { selfDeletingMessages: allowed } },
      await spaceVersion(anna, spaceId),
    );
  await allowSelfDeleting(true);
  const covered = await call<Message>(ben, "POST", `/api/v1/spaces/${spaceId}/conversations/${leads.id}/messages`, {
    clientId: randomUUID(),
    body: content.selfDeleting,
    selfDeleting: { readableSeconds: 600 },
  });
  await call(anna, "PUT", `/api/v1/spaces/${spaceId}/conversations/${leads.id}/read-state`, {
    lastReadSeq: covered.seq,
  });
  await allowSelfDeleting(false);

  await archiveChannel(anna, archived);

  // In places no picture opens: their composers would show them.
  const begun = [
    { place: `${benDirect.id}/draft`, text: content.drafts.direct, ageMs: 0.7 * HOURS },
    { place: `${design.id}/messages/${(colors as Message).id}/draft`, text: content.drafts.thread, ageMs: 3 * HOURS },
  ];
  for (const { place, text, ageMs } of begun) {
    await call(anna, "PUT", `/api/v1/spaces/${spaceId}/conversations/${place}`, {
      text,
      mentions: [],
      fileCount: 0,
      ageMs,
    });
  }

  for (const [index, body] of content.scheduled.entries()) {
    // The browser lives where it is ten o'clock (time.ts): nine o'clock tomorrow, and again some days later.
    const sendAt = new Date(Math.ceil(Date.now() / HOURS) * HOURS + (22 + index * 72) * HOURS);
    await call(anna, "POST", `/api/v1/spaces/${spaceId}/conversations/${website.id}/scheduled-messages`, {
      clientId: randomUUID(),
      body,
      sendAt: sendAt.toISOString(),
    });
  }

  await call(anna, "POST", `/api/v1/spaces/${spaceId}/custom-commands`, {
    name: content.command.name,
    usageHint: content.command.usage,
    description: content.command.description,
    url: "https://tools.example.com/nacho/invoices",
    bot: { name: content.leave.bot === "Office" ? "Billing" : "Buchhaltung" },
  });
  const leaveWorkflow = await createLeaveWorkflow(anna, spaceId, main, leads, content);
  const standupWorkflow = await createStandupWorkflow(anna, spaceId, design, content, timezoneId ?? "UTC");

  await call(deniz, "POST", `/api/v1/spaces/${spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: leaveWorkflow,
    clientId: randomUUID(),
    answers: { from: "2027-04-12", to: "2027-04-16", deputy: members.clara, note: content.leave.fill.note },
  });

  // Anna opens the Space to applications, lets one act as her, and it writes for her.
  await call(
    anna,
    "PATCH",
    `/api/v1/spaces/${spaceId}`,
    { settings: { membersMayConnectApps: true } },
    await spaceVersion(anna, spaceId),
  );
  await sendThrough(await connect(anna), social, content.assistant.text);

  // Deniz has a status until the end of the day.
  const status = await openStatusForm(deniz);
  await statusOffer(status, content.status.deniz).click();
  await saveStatus(deniz, status, content.status.deniz);

  // The profile cards: Deniz lives where it is an hour earlier.
  await setOwnCard(anna, spaceId, members.anna, content.card.anna);
  await setOwnCard(deniz, spaceId, members.deniz, content.card.deniz);
  await changeAccount(deniz, { timeZone: hourBehindZone() });

  // An emoji of the Space, drawn from Nacho's own picture.
  await openView(anna, "emoji");
  await anna.getByTestId("emoji-add").click();
  await anna.getByTestId("add-emoji-file").setInputFiles({
    name: `${content.emojiName}.png`,
    mimeType: "image/png",
    buffer: await logoPicture(browser),
  });
  await expect(anna.getByTestId("add-emoji-preview")).toBeVisible();
  await anna.getByTestId("add-emoji-submit").click();
  await expect(anna.locator(`[data-testid="emoji-row"][data-name="${content.emojiName}"]`)).toBeVisible();

  // The export of a workspace, read and waiting for Anna to choose.
  await openView(anna, "settings");
  await anna.getByTestId("space-import-link").click();
  await anna.getByTestId("import-file-input").setInputFiles(workspaceOf(content, persons));
  await expect(anna.getByTestId("import-preview")).toBeVisible({ timeout: 60_000 });

  // A group of Anna's own in the sidebar for the two project channels.
  await anna.reload();
  await expect(conversationLink(anna, website.name)).toBeVisible();
  await anna.getByTestId("create-channel-group").click();
  const form = anna.getByTestId("channel-group-create");
  await form.getByTestId("channel-group-name-input").fill(content.sidebarGroup);
  await form.getByTestId("channel-group-submit").click();
  await expect(form).toHaveCount(0);
  for (const channel of [design, website]) {
    const section = anna.locator(`[data-testid="channel-group"][data-name="${content.sidebarGroup}"]`);
    await section.getByTestId("channel-group-add").click();
    await anna.locator(`[data-testid="channel-group-add-item"][data-name="${channel.name}"]`).click();
    await expect(section.locator(`[data-testid="conversation-link"][data-name="${channel.name}"]`)).toBeVisible();
    await anna.keyboard.press("Escape");
  }

  // Every picture with the sidebar shows the same counter: the reminder has come before the first one is taken.
  await expect(anna.getByTestId("nav-saved")).toHaveAttribute("data-due", "1", { timeout: 120_000 });

  await Promise.all(
    people.map(async (key) => {
      await pages[key].context().storageState({ path: sessionFile(language, key) });
      await pages[key].context().close();
    }),
  );
  writeDemo(language, {
    space,
    spaceId,
    partner,
    members,
    channels: { main, website, design, support, social, leads, news },
    direct,
    review: review as Message,
    moderatorRole: moderator.id,
    leaveWorkflow,
    standupWorkflow,
  });
});
