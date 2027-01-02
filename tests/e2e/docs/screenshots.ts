import { expect, type Locator, type Page } from "@playwright/test";
import {
  addToChannel,
  type Conversation,
  call,
  channelRow,
  createChannel,
  expectConversation,
  history,
  openChannelInfo,
  openChannelMenu,
  openChannelSettings,
  openDirect,
  openMessageMenu,
  postMessages,
} from "../support/chat.ts";
import { attachClip, clipPanel, player } from "../support/clips.ts";
import { holdSend } from "../support/interaction.ts";
import { addFavorite } from "../support/sidebar.ts";
import { openStatusForm, statusIn, statusOffer } from "../support/status.ts";
import { askForAccess } from "./application.ts";
import { PEOPLE } from "./content.ts";
import { colorsPicture, websitePicture } from "./drawings.ts";
import { picture, type Stage } from "./shot.ts";

// One picture per entry; its name is the file the pages of apps/docs show. Pictures only read or open what the setup
// made, or clean up after themselves: they run at the same time and in any order.
async function openView(page: Page, { demo }: Stage, view: string, ready: string): Promise<void> {
  await page.goto(`/s/${demo.space.slug}/${view}`);
  await expect(page.getByTestId(ready)).toBeVisible();
  await expectConnected(page);
}

/** Against the development server the first connection takes a moment longer. */
async function expectConnected(page: Page): Promise<void> {
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open", { timeout: 15_000 });
}

async function openChannel(page: Page, { demo }: Stage, channel: Conversation, name = channel.name): Promise<void> {
  await page.goto(`/s/${demo.space.slug}/c/${channel.id}`);
  await expectConnected(page);
  await expectConversation(page, name);
}

function messageOf(page: Page, text: string): Locator {
  return history(page).locator('[data-testid="message"]', { hasText: text });
}

/** Types into the composer and leaves the text there; no other picture finds it as a draft (shot.ts). */
async function type(page: Page, text: string): Promise<Locator> {
  const input = page.getByTestId("composer-input");
  await input.click();
  await page.keyboard.type(text);
  return input;
}

// For a long section or dialog: high enough to show all of it.
const TALL = { width: 1200, height: 1300 };

// Getting started

picture("start/sign-in", async ({ as }) => {
  const page = await as(null);
  await page.goto("/sign-in");
  await expect(page.getByTestId("sign-in-form")).toBeVisible();
  return { page, parts: [page.getByTestId("sign-in-form"), page.getByTestId("provider-buttons")], padding: 56 };
});

picture("start/create-space", async ({ page, content }) => {
  await page.goto("/");
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.getByTestId("space-name-input").fill(content.space);
  return { parts: [page.getByTestId("create-space-dialog")] };
});

picture("start/interface", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  // The numbers of the page "The interface".
  await page.evaluate(() => {
    const at = (testId: string) => document.querySelector(`[data-testid="${testId}"]`)?.getBoundingClientRect();
    const [rail, side, header, list, composer, account] = [
      "space-rail",
      "space-sidebar",
      "conversation-header",
      "message-history",
      "composer-box",
      "account-menu",
    ].map(at);
    const places = [
      rail && [rail.left + rail.width / 2, 250],
      side && [side.right - 16, 341],
      header && [header.left + header.width * 0.62, header.top + header.height / 2],
      list && [list.right - 40, list.top + 120],
      composer && [composer.left + composer.width * 0.62, composer.top + 20],
      account && [account.left + account.width / 2, account.top - 24],
    ];
    places.forEach((place, index) => {
      const mark = document.createElement("div");
      mark.textContent = String(index + 1);
      Object.assign(mark.style, {
        position: "fixed",
        left: `${(place?.[0] ?? 0) - 14}px`,
        top: `${(place?.[1] ?? 0) - 14}px`,
        width: "28px",
        height: "28px",
        lineHeight: "28px",
        textAlign: "center",
        background: "#ffd23f",
        color: "#14081f",
        font: "700 16px/28px system-ui, sans-serif",
        zIndex: "9999",
      });
      document.body.append(mark);
    });
  });
  return undefined;
});

picture("start/quick-switcher", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await page.getByTestId("switcher-open").click();
  await expect(page.getByTestId("quick-switcher")).toBeVisible();
  await page.getByTestId("switcher-input").fill("de");
  await expect(page.getByTestId("switcher-item").first()).toBeVisible();
  return { parts: [page.getByTestId("quick-switcher")] };
});

picture("start/phone", async (stage) => {
  const page = await stage.as("anna", { width: 390, height: 780 });
  await page.goto(`/s/${stage.demo.space.slug}/c/${stage.demo.channels.website.id}`);
  await expect(history(page)).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  return { page };
});

// Messages

picture("messages/composer", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.social);
  await page.getByTestId("composer-input").click();
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type(content.composer.bold);
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type(content.composer.rest);
  return { parts: [page.getByTestId("composer-box")] };
});

picture("messages/actions", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const message = messageOf(page, content.website.picture);
  await message.scrollIntoViewIfNeeded();
  await openMessageMenu(page, message);
  return { parts: [message, page.getByTestId("message-menu-content")] };
});

picture("messages/edit-history", async (stage) => {
  // Deniz writes to themselves, where no other picture shows the message.
  const page = await stage.as("deniz");
  const { space, members } = stage.demo;
  const [first, ...later] = stage.content.edited;
  await openView(page, stage, "channels", "channels");
  const own = await openDirect(page, space, [members.deniz]);
  const [message] = await postMessages(page, own, [first]);
  const path = `/api/v1/spaces/${own.spaceId}/conversations/${own.id}/messages/${message?.id}`;
  for (const body of later) {
    await call(page, "PATCH", path, { body });
  }
  // As if some time had passed between the texts.
  await page.route(/\/versions$/, async (route) => {
    const response = await route.fetch();
    const versions = (await response.json()) as { items: { appliedAt: string }[] };
    for (const [index, version] of versions.items.entries()) {
      version.appliedAt = new Date(Date.parse(version.appliedAt) - index * 37 * 60_000).toISOString();
    }
    await route.fulfill({ response, json: versions });
  });
  await openChannel(page, stage, own, `${PEOPLE.deniz} (${stage.language === "de" ? "du" : "you"})`);
  await messageOf(page, "Workshop").last().getByTestId("message-edited").click();
  await expect(page.getByTestId("version")).toHaveCount(3);
  return { page, parts: [page.getByTestId("versions-dialog")] };
});

picture("messages/formatted", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.design);
  const message = history(page)
    .getByTestId("message")
    .filter({ has: page.getByTestId("code-block") });
  await message.scrollIntoViewIfNeeded();
  return { parts: [message], padding: 0 };
});

/**
 * Shows the page with a setting switched on that the Space of the pictures has off, as every new one, so that its button
 * is not in the composer of every other picture.
 */
async function showSetting(page: Page, setting: "formulas" | "selfDeletingMessages"): Promise<void> {
  await page.route(/\/api\/v1\/bootstrap(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const start = (await response.json()) as { spaces: { items: { settings: Record<string, boolean> }[] } };
    for (const { settings } of start.spaces.items) {
      settings[setting] = true;
    }
    await route.fulfill({ response, json: start });
  });
}

/** Writes a heading, a table with its numbers at the right, and opens the dialog for a formula below it. */
async function writeStructure(stage: Stage): Promise<Locator> {
  const { page, demo, content } = stage;
  const { heading, cells, formula } = content.structure;
  await showSetting(page, "formulas");
  await openChannel(page, stage, demo.channels.social);
  await page.getByTestId("composer-input").click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+Digit2");
  await page.keyboard.type(heading);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyG");
  for (const [index, cell] of cells.entries()) {
    await page.keyboard.type(cell);
    if (index === 1 || index === 2) {
      await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyG");
      await page.getByTestId("format-table-align-right").click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
    }
    await page.keyboard.press("Tab");
  }
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyM");
  const dialog = page.getByTestId("format-formula-dialog");
  await dialog.getByTestId("format-formula-input").fill(formula);
  await dialog.getByTestId("format-formula-place").selectOption({ index: 1 });
  await expect(dialog.locator('[data-formula="drawn"]')).toBeVisible();
  return dialog;
}

picture("messages/structure", async (stage) => {
  const { page } = stage;
  const dialog = await writeStructure(stage);
  await dialog.getByTestId("format-formula-apply").click();
  await expect(page.getByTestId("composer-input").locator('[data-formula="drawn"]')).toBeVisible();
  return { parts: [page.getByTestId("composer-box")] };
});

picture("messages/formula", async (stage) => {
  const dialog = await writeStructure(stage);
  return { parts: [dialog, stage.page.getByTestId("composer-toolbar")] };
});

picture("messages/thread", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const message = messageOf(page, content.website.review.split("\n")[0] ?? "");
  await message.getByTestId("thread-summary").click();
  await expect(page.getByTestId("thread")).toBeVisible();
  await expect(page.getByTestId("thread-replies")).toContainText(content.website.reviewReplies[2]);
  // The box that sends a reply to the channel as well shows while somebody writes.
  await page.getByTestId("thread").getByTestId("composer-input").click();
  await expect(page.getByTestId("composer-also")).toBeVisible();
  return undefined;
});

picture("messages/threads", async (stage) => {
  const page = await stage.as("clara");
  await openView(page, stage, "threads", "threads");
  await expect(page.getByTestId("thread-list")).toBeVisible();
  return { page };
});

picture("messages/mentions", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.social);
  await type(page, "@de");
  await expect(page.getByTestId("suggestion").first()).toBeVisible();
  return { parts: [page.getByTestId("composer-box"), page.getByTestId("suggestions")] };
});

picture("messages/reactions", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const message = messageOf(page, content.website.thanks("").slice(-20));
  await message.getByTestId("reaction-add").click();
  await expect(page.getByTestId("emoji-picker")).toBeVisible();
  await expect(page.getByTestId("emoji-option").first()).toBeVisible();
  return { parts: [message, page.getByTestId("emoji-picker")] };
});

picture("messages/priority", async (stage) => {
  const page = await stage.as("deniz");
  await openChannel(page, stage, stage.demo.channels.news);
  const message = messageOf(page, stage.content.urgent);
  await expect(message.getByTestId("acknowledge")).toBeVisible();
  await expect(message.getByTestId("acknowledgement-count")).toBeVisible();
  return { page, parts: [message], padding: 0 };
});

picture("messages/priority-menu", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.social);
  await type(page, content.urgent);
  await page.getByTestId("composer-priority").click();
  await page.locator('[data-testid="composer-priority-level"][data-level="urgent"]').click();
  await expect(page.getByTestId("composer-marks")).toBeVisible();
  return { parts: [page.getByTestId("composer-box"), page.getByTestId("composer-priority-content")] };
});

picture("messages/acknowledgements", async (stage) => {
  const page = await stage.as("clara");
  await openChannel(page, stage, stage.demo.channels.news);
  await messageOf(page, stage.content.urgent).getByTestId("acknowledgement-count").click();
  await expect(page.getByTestId("acknowledgement-member")).toHaveCount(1);
  return { page, parts: [page.getByTestId("acknowledgements-dialog")] };
});

picture("messages/activity", async (stage) => {
  const page = await stage.as("clara");
  await openView(page, stage, "activity", "activity");
  await expect(page.getByTestId("activity-entry").first()).toBeVisible();
  return { page };
});

picture("messages/files", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.social);
  await page.getByTestId("composer-file-input").setInputFiles([
    { name: content.offerName, mimeType: "application/pdf", buffer: Buffer.alloc(248_000, "%PDF-1.4\n") },
    { name: "logo.zip", mimeType: "application/zip", buffer: Buffer.alloc(1_350_000, "PK") },
  ]);
  await expect(page.getByTestId("pending-attachment")).toHaveCount(2);
  await expect(page.getByTestId("composer-send")).toBeEnabled({ timeout: 20_000 });
  return { parts: [page.getByTestId("pending-attachments"), page.getByTestId("composer-box")] };
});

picture("messages/clip", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.social);
  await page.getByTestId("composer-record-audio").click();
  await expect(clipPanel(page).getByTestId("clip-elapsed")).toHaveText("0:07", { timeout: 15_000 });
  return { parts: [clipPanel(page), page.getByTestId("composer-box"), page.getByTestId("composer-clip-hint")] };
});

picture("messages/player", async (stage) => {
  // Ben talks to himself, where no other picture shows the message.
  const page = await stage.as("ben");
  const { space, members } = stage.demo;
  await openView(page, stage, "channels", "channels");
  const own = await openDirect(page, space, [members.ben]);
  await openChannel(page, stage, own, `${PEOPLE.ben} (${stage.language === "de" ? "du" : "you"})`);
  await attachClip(page, "audio", "0:12");
  await type(page, stage.content.clip);
  await expect(page.getByTestId("composer-send")).toBeEnabled({ timeout: 20_000 });
  await page.keyboard.press("Enter");
  const message = messageOf(page, stage.content.clip).last();
  const position = player(message).getByRole("slider").first();
  await expect(position).toBeEnabled({ timeout: 20_000 });
  await position.press("ArrowRight");
  await position.blur();
  return { page, parts: [message], padding: 0 };
});

picture("messages/search", async (stage) => {
  const { page, content } = stage;
  await openView(page, stage, "search", "search");
  await page.getByTestId("search-input").fill(content.search);
  await page.getByTestId("search-submit").click();
  await expect(page.getByTestId("search-hit").first()).toBeVisible({ timeout: 15_000 });
  return undefined;
});

picture("messages/pins", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await page.getByTestId("conversation-pins").click();
  await expect(page.getByTestId("pin-list")).toBeVisible();
  return undefined;
});

picture("messages/links", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await expect(page.getByTestId("link-entry")).toHaveCount(stage.content.website.links.length);
  const entry = page.getByTestId("link-entry").nth(1);
  await entry.hover();
  await entry.getByTestId("link-menu").click();
  await expect(page.getByTestId("link-menu-content")).toBeVisible();
  return {
    parts: [page.getByTestId("conversation-header"), page.getByTestId("links"), page.getByTestId("link-menu-content")],
  };
});

picture("messages/all-files", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.design);
  await page.getByTestId("conversation-files").click();
  // Three on one message, and the picture that was forwarded here.
  await expect(page.getByTestId("file-row")).toHaveCount(4);
  return undefined;
});

picture("messages/remind", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const message = messageOf(page, content.website.thanks("").slice(-20));
  await openMessageMenu(page, message);
  await page.getByTestId("message-remind").click();
  await expect(page.getByTestId("message-remind-content")).toBeVisible();
  return {
    parts: [message, page.getByTestId("message-menu-content"), page.getByTestId("message-remind-content")],
  };
});

picture("messages/saved", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "saved", "saved");
  await expect(page.getByTestId("saved-list")).toBeVisible();
  return undefined;
});

picture("messages/forward", async (stage) => {
  const page = await stage.as("anna", TALL);
  const { demo, content } = stage;
  await openChannel(page, stage, demo.direct, PEOPLE.clara);
  await openMessageMenu(page, messageOf(page, content.direct[0] as string));
  await page.getByTestId("message-forward").click();
  const dialog = page.getByTestId("forward-dialog");
  await dialog.getByTestId("forward-search").fill(demo.channels.design.name);
  await dialog.locator(`[data-testid="forward-target"][data-name="${demo.channels.design.name}"]`).click();
  await dialog.getByTestId("forward-comment").click();
  await page.keyboard.type(content.forward.question);
  await expect(dialog.getByTestId("forward-warning")).toBeVisible();
  return { page, parts: [dialog] };
});

picture("messages/forwarded", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openChannel(page, stage, stage.demo.channels.design);
  const message = messageOf(page, stage.content.forward.picture);
  await message.scrollIntoViewIfNeeded();
  await expect(message.getByTestId("attachment-image")).toBeVisible({ timeout: 30_000 });
  return { page, parts: [message], padding: 0 };
});

picture("messages/schedule", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.social);
  await type(page, content.scheduled[0]);
  const menu = await holdSend(page, page.getByTestId("composer"));
  return { parts: [page.getByTestId("composer-box"), menu] };
});

picture("messages/drafts", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "drafts", "drafts");
  await expect(page.getByTestId("drafts-list")).toHaveAttribute("data-count", "2");
  return undefined;
});

picture("messages/scheduled", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "drafts?tab=scheduled", "scheduled");
  await expect(page.getByTestId("scheduled-list")).toBeVisible();
  return undefined;
});

picture("messages/self-deleting", async (stage) => {
  const { page, demo } = stage;
  await showSetting(page, "selfDeletingMessages");
  await openChannel(page, stage, demo.channels.social);
  await page.getByTestId("composer-self-deleting").click();
  const menu = page.getByTestId("composer-self-deleting-content");
  await expect(menu).toBeVisible();
  return { parts: [page.getByTestId("composer-box"), menu] };
});

picture("messages/self-deleting-covered", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.leads);
  const message = history(page)
    .getByTestId("message")
    .filter({ has: page.getByTestId("self-deleting") });
  await expect(message.getByTestId("self-deleting")).toHaveAttribute("data-state", "covered");
  return { parts: [message], padding: 4 };
});

picture("messages/slash-commands", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.social);
  await type(page, "/");
  await expect(page.getByTestId("suggestion").first()).toBeVisible();
  return { parts: [page.getByTestId("composer-box"), page.getByTestId("suggestions")] };
});

picture("messages/call", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.support);
  const others = await Promise.all([stage.as("clara"), stage.as("deniz")]);
  await page.getByTestId("call-start").click();
  const live = { timeout: 30_000 };
  await expect(page.getByTestId("call-stage")).toHaveAttribute("data-status", "live", live);
  for (const other of others) {
    await openChannel(other, stage, demo.channels.support);
    await other.getByTestId("call-join").click();
    await expect(other.getByTestId("call-stage")).toHaveAttribute("data-status", "live", live);
  }
  await expect(page.getByTestId("call-tile")).toHaveCount(3, live);
  await others[1]?.getByTestId("call-microphone").click();
  await page.waitForTimeout(1500);
  return undefined;
});

/** Shows a picture as the screen of the person of the page. */
async function shareDrawn(page: Page, drawn: Buffer): Promise<void> {
  await page.evaluate(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const paint = () => canvas.getContext("2d")?.drawImage(image, 0, 0);
    setInterval(paint, 100);
    navigator.mediaDevices.getDisplayMedia = async () => canvas.captureStream(10);
  }, drawn.toString("base64"));
  await page.getByTestId("call-screen").click();
}

picture("messages/call-screens", async (stage) => {
  const [page, ben, clara] = await Promise.all([stage.as("deniz"), stage.as("ben"), stage.as("clara")]);
  const browser = page.context().browser();
  if (browser === null) {
    throw new Error("the pages belong to no browser");
  }
  const drawn = await Promise.all([websitePicture(browser, stage.content), colorsPicture(browser)]);
  // A channel of their own: the call stands in no history and no sidebar of another picture.
  await openView(clara, stage, "channels", "channels");
  const { space, members } = stage.demo;
  const channel = await createChannel(clara, space, `call-${Date.now()}`, { private: true });
  await Promise.all([members.ben, members.deniz].map((member) => addToChannel(clara, channel, member)));
  const live = { timeout: 30_000 };
  for (const [index, person] of [clara, ben, page].entries()) {
    await openChannel(person, stage, channel);
    await person.getByTestId(index === 0 ? "call-start" : "call-join").click();
    await expect(person.getByTestId("call-stage")).toHaveAttribute("data-status", "live", live);
  }
  const screens = page.getByTestId("call-screen-share");
  for (const [index, person] of [clara, ben].entries()) {
    await shareDrawn(person, drawn[index] as Buffer);
    await expect(screens).toHaveCount(index + 1, live);
  }
  // The first picture of a screen arrives small, and sharp a moment later.
  await page.waitForTimeout(6000);
  return { page, parts: [page.getByTestId("call-stage")], padding: 0 };
});

// Channels and direct messages

picture("channels/browse", async (stage) => {
  const { page, content } = stage;
  await openView(page, stage, "channels", "channels");
  await expect(channelRow(page, content.channels.design.name)).toBeVisible();
  return undefined;
});

picture("channels/create", async (stage) => {
  const { page, demo, language } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("create-channel").click();
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await page.getByTestId("channel-name-input").fill(language === "de" ? "messe-2027" : "trade-fair-2027");
  return { parts: [page.getByTestId("create-channel-dialog")] };
});

picture("channels/menu", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.design);
  await openChannelMenu(page);
  return { parts: [page.getByTestId("conversation-header"), page.getByTestId("conversation-menu-content")] };
});

picture("channels/info", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.design);
  await openChannelInfo(page);
  return { parts: [page.getByTestId("channel-dialog")] };
});

picture("channels/settings", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.design);
  await openChannelSettings(page);
  return { parts: [page.getByTestId("channel-dialog")] };
});

picture("channels/posting", async (stage) => {
  const page = await stage.as("clara", TALL);
  await openChannel(page, stage, stage.demo.channels.news);
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-poster-row")).toHaveCount(2);
  // Right below the tabs stands the switch for the threads: from there on, the whole list of names fits.
  await page.getByTestId("channel-setting-replies").evaluate((control) => {
    const body = control.closest('[data-slot="dialog-body"]');
    const tabs = body?.querySelector('[data-slot="dialog-top"]');
    const row = control.closest("li");
    if (body && tabs && row) {
      body.scrollTop += row.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
    }
  });
  return { page, parts: [page.getByTestId("channel-dialog")] };
});

picture("channels/posting-line", async (stage) => {
  const page = await stage.as("deniz");
  await openChannel(page, stage, stage.demo.channels.news);
  await expect(page.getByTestId("posting-notice")).toHaveAttribute("data-settled", "true");
  return { page, parts: [page.getByTestId("conversation-header"), page.getByTestId("posting-notice")], padding: 0 };
});

picture("channels/share", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openChannel(page, stage, stage.demo.channels.design);
  await openChannelSettings(page);
  const sharing = page.getByTestId("channel-sharing");
  await sharing.scrollIntoViewIfNeeded();
  return { page, parts: [sharing] };
});

picture("channels/direct", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("new-direct").click();
  const dialog = page.getByTestId("new-direct-dialog");
  await expect(dialog).toBeVisible();
  for (const person of [PEOPLE.clara, PEOPLE.deniz]) {
    await dialog.locator(`[data-testid="member-option"][data-name="${person}"]`).click();
  }
  return { parts: [dialog] };
});

picture("channels/direct-list", async (stage) => {
  const { page, demo } = stage;
  await page.goto(`/s/${demo.space.slug}/c/${demo.direct.id}?directs=all`);
  // Ben, Clara and Anna herself; the presence comes a moment after the entries.
  const online = page.getByTestId("directs-list").locator('[data-testid="presence"][data-status="online"]');
  await expect(online).toHaveCount(3);
  await expect(history(page)).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await expectConnected(page);
  return undefined;
});

picture("channels/seen", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.direct, PEOPLE.clara);
  const messages = content.direct.map((text) => messageOf(page, text));
  await expect(messages[0]?.getByTestId("message-seen-mark") as Locator).toHaveAttribute("data-kind", "seen");
  await expect(messages[2]?.getByTestId("message-seen-mark") as Locator).toHaveAttribute("data-kind", "sent");
  return { parts: messages, padding: 8 };
});

picture("channels/sidebar", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const group = page.locator(`[data-testid="channel-group"][data-name="${content.sidebarGroup}"]`);
  await group.hover();
  await group.getByTestId("channel-group-menu").click();
  await expect(page.getByTestId("channel-group-menu-content")).toBeVisible();
  return { parts: [page.getByTestId("space-sidebar")], padding: 0 };
});

picture("channels/favorites", async (stage) => {
  const { demo } = stage;
  // Ben's favorites stay: no other picture shows his sidebar.
  const page = await stage.as("ben");
  await addFavorite(page, demo.channels.design);
  await addFavorite(page, await openDirect(page, demo.space, [demo.members.anna]));
  await openChannel(page, stage, demo.channels.design);
  await expect(page.getByTestId("favorite-list").getByTestId("conversation-link")).toHaveCount(2);
  await expect(page.getByTestId("conversation-favorite")).toHaveAttribute("aria-pressed", "true");
  return { page };
});

picture("channels/mark-read", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("space-menu").click();
  // Only asked: marking would empty the counters of the other pictures.
  await page.getByTestId("space-mark-read").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  return { parts: [dialog] };
});

// The account

picture("account/profile", async ({ page }) => {
  await page.goto("/account");
  await expect(page.getByTestId("profile")).toBeVisible();
  return undefined;
});

picture("account/shown", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.goto("/account");
  const section = page.getByTestId("profile-shown");
  await expect(section).toBeVisible();
  // Into the middle: at the edge of the page, the picture would show the edge as well.
  await section.evaluate((node) => node.scrollIntoView({ block: "center" }));
  return { page, parts: [section] };
});

picture("account/menu", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-menu-content")).toBeVisible();
  return { parts: [page.getByTestId("account-menu"), page.getByTestId("account-menu-content")] };
});

picture("account/appearance", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.goto("/account");
  const section = page.getByTestId("profile-appearance");
  await expect(section).toBeVisible();
  // Until the account has named the setting, the switch is dimmed.
  await expect(page.getByTestId("animated-emoji")).not.toHaveAttribute("aria-disabled");
  // Into the middle: at the edge of the page, the picture would show the edge as well.
  await section.evaluate((node) => node.scrollIntoView({ block: "center" }));
  return { page, parts: [section] };
});

picture("account/colors", async (stage) => {
  const page = await stage.as("clara", TALL);
  await openChannel(page, stage, stage.demo.channels.main);
  await page.getByTestId("space-menu").click();
  await page.getByTestId("space-colors-link").click();
  const colors = page.getByTestId("space-colors");
  await expect(colors).toBeVisible();
  await colors.scrollIntoViewIfNeeded();
  return { page, parts: [colors] };
});

picture("account/notifications", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.goto("/account");
  const section = page.getByTestId("profile-notifications");
  await expect(section).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  return { page, parts: [section] };
});

picture("account/pause", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await page.getByTestId("account-menu").click();
  await page.getByTestId("quiet-pause").click();
  await expect(page.getByTestId("quiet-choices")).toBeVisible();
  const parts = ["account-menu", "account-menu-content", "quiet-choices"].map((testId) => page.getByTestId(testId));
  return { parts };
});

picture("account/working-hours", async ({ as }) => {
  const page = await as("clara", TALL);
  // The pictures are taken in whichever zone has working hours right now; the profile shows one people know.
  await page.addInitScript(() => {
    const options = Intl.DateTimeFormat.prototype.resolvedOptions;
    const own = options.call(new Intl.DateTimeFormat()).timeZone;
    Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions() {
      const given = options.call(this);
      return given.timeZone === own ? { ...given, timeZone: "Europe/Berlin" } : given;
    };
  });
  await page.goto("/account");
  const section = page.getByTestId("profile-hours");
  await expect(section).toBeVisible();
  await expect(section.getByTestId("profile-time-zone").locator("option:checked")).toContainText("Europe/Berlin");
  // Switched on in the form only, and never saved.
  await section.getByTestId("profile-hours-enabled").click();
  await expect(section.getByTestId("profile-hours-weekdays")).toBeVisible();
  // In the middle: at the edge of the window, the picture would end with the section.
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  return { page, parts: [section] };
});

picture("account/status", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.design);
  // Filled in the form only, and never saved.
  const form = await openStatusForm(page);
  await statusOffer(form, content.status.form).click();
  return { parts: [page.getByTestId("custom-status-dialog")] };
});

picture("account/status-shown", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.design);
  const message = messageOf(page, content.design[1] as string);
  await statusIn(message).hover();
  const details = page.getByTestId("custom-status-details");
  await expect(details).toContainText(content.status.deniz);
  return { parts: [message, details] };
});

picture("account/profile-card", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.design);
  const message = messageOf(page, content.design[1] as string);
  await message.getByTestId("message-author").click();
  const card = page.getByTestId("profile-card");
  await expect(card.getByTestId("profile-phone")).toContainText(content.card.deniz.phone);
  await expect(card.getByTestId("presence")).toBeVisible();
  return { parts: [message, card] };
});

picture("account/profile-in-space", async (stage) => {
  const { page } = stage;
  await page.setViewportSize(TALL);
  await openView(page, stage, "members?profile=details", "display-name-dialog");
  await expect(page.getByTestId("member-phone-input")).toBeVisible();
  // Without the picture and the colors above, which other pages show. The form itself has no box (`contents`).
  const form = page.getByTestId("display-name-dialog").locator("form");
  return { parts: [form.locator("fieldset"), form.locator('[data-slot="dialog-footer"]')] };
});

picture("account/notification-level", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.website);
  await page.getByTestId("notification-level").click();
  await expect(page.getByTestId("notification-level-content")).toBeVisible();
  return { parts: [page.getByTestId("conversation-header"), page.getByTestId("notification-level-content")] };
});

picture("account/keywords", async (stage) => {
  const { page, content } = stage;
  await openView(page, stage, "notifications", "notifications");
  // Typed and not saved: saved ones would be marked in the other pictures.
  await page.getByTestId("keywords-input").fill(content.keywords.join("\n"));
  return { parts: [page.getByTestId("keywords")] };
});

picture("account/keyword-match", async (stage) => {
  const { page, demo, content } = stage;
  // Only for this page, for the same reason.
  await page.route("**/members/me/keywords", (route) =>
    route.fulfill({ json: { keywords: content.keywords, etag: '"picture"' } }),
  );
  await openChannel(page, stage, demo.channels.support);
  const message = messageOf(page, content.support[0] as string);
  await expect(message.getByTestId("keyword-match")).toHaveText(content.keywords[0] as string);
  return { parts: [message] };
});

picture("account/security", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.goto("/account");
  const section = page.getByTestId("account-security");
  await expect(section).toBeVisible();
  await expect(page.getByTestId("security-pending")).toHaveCount(0);
  // In the middle: at the edge of the window, the picture would end with the section.
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  return { page, parts: [section] };
});

picture("account/shortcuts", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-shortcuts").click();
  await expect(page.getByTestId("shortcuts-dialog")).toBeVisible();
  return { parts: [page.getByTestId("shortcuts-dialog")] };
});

// Managing a Space

picture("space/menu", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("space-menu").click();
  await expect(page.getByTestId("space-menu-content")).toBeVisible();
  return { parts: [page.getByTestId("space-menu"), page.getByTestId("space-menu-content")], padding: 16 };
});

picture("space/members", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "members", "members");
  await expect(page.getByTestId("member-row").first()).toBeVisible();
  return undefined;
});

picture("space/roles", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "roles", "roles");
  await expect(page.getByTestId("role-row").last()).toBeVisible();
  return undefined;
});

picture("space/role", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openView(page, stage, `roles/${stage.demo.moderatorRole}`, "role");
  await expect(page.getByTestId("role-form")).toBeVisible();
  return { page };
});

picture("space/invitations", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "invitations", "invitations");
  await page.getByTestId("invite-email").fill("finn@example.com");
  return undefined;
});

picture("space/guest", async (stage) => {
  const page = await stage.as("anna", TALL);
  const { content } = stage;
  await openView(page, stage, "invitations", "invitations");
  await page.getByTestId("invite-email").fill("gina@example.com");
  await page.getByTestId("invite-role").selectOption("guest");
  const option = page.locator(`[data-testid="guest-channel-option"][data-name="${content.channels.website.name}"]`);
  await option.click();
  await expect(option).toBeChecked();
  return { page, parts: [page.getByTestId("email-invitation-form")] };
});

picture("space/groups", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "groups", "groups");
  await expect(page.getByTestId("group-row").first()).toBeVisible();
  return undefined;
});

picture("space/settings", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "settings", "settings");
  await expect(page.getByTestId("space-settings-form")).toBeVisible();
  return undefined;
});

picture("space/retention", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openView(page, stage, "settings", "settings");
  const section = page.getByTestId("space-retention");
  // Chosen and not saved: a period would show in every other picture of a conversation.
  await page.getByTestId("retention-channels").selectOption("365");
  await expect(page.getByTestId("retention-unsaved")).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  return { page, parts: [section] };
});

picture("space/domains", async (stage) => {
  const page = await stage.as("anna", TALL);
  // Nobody can prove a domain of the pictures: the answer holds one that is proven, and one that is not yet.
  const domain = { state: "pending", provenAt: null, lastSeenAt: null, missingSince: null, lapsesAt: null };
  const now = new Date().toISOString();
  await page.route("**/api/v1/spaces/*/domains", (route) =>
    route.fulfill({
      json: {
        items: [
          { ...domain, name: "aurora.example", value: "kQ7tN2vXhBz4mWc9RjLfYs6PdEa1GuTo8iKeMn3xVwQ", state: "proven" },
          { ...domain, name: "team.aurora.example", value: "Zr5yHd8LpJq2XnVb7TgKmCw4SfAe9UoRi1MxNk6cQtE" },
        ].map(({ name, value, ...rest }, index) => ({
          ...rest,
          ...(rest.state === "proven" ? { provenAt: now, lastSeenAt: now } : {}),
          id: `00000000-0000-4000-8000-00000000000${index}`,
          domain: name,
          record: { type: "TXT", name: `_nacho-verification.${name}`, value },
          createdAt: now,
        })),
      },
    }),
  );
  await openView(page, stage, "settings", "settings");
  const section = page.getByTestId("space-domains");
  await expect(section.getByTestId("domain-row")).toHaveCount(2);
  await section.scrollIntoViewIfNeeded();
  return { page, parts: [section] };
});

picture("space/emoji", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "emoji", "emoji");
  await expect(page.getByTestId("emoji-row").first()).toBeVisible();
  return undefined;
});

picture("space/audit-log", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "audit-log", "audit-log");
  await expect(page.getByTestId("audit-entry").first()).toBeVisible();
  return undefined;
});

picture("space/import", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openView(page, stage, "imports", "import-preview");
  const channels = page.getByTestId("import-channel");
  await expect(channels.first()).toBeVisible();
  await expect(page.getByTestId("import-person").first()).toBeVisible();
  // The name of the file stands right above the numbers.
  return { page, parts: [page.getByTestId("import-contents"), channels.last()], padding: 48 };
});

// Automation and integrations

picture("integrations/overview", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "integrations", "integrations");
  await expect(page.getByTestId("bot-card").first()).toBeVisible();
  return undefined;
});

// The application of the tests runs on this computer and is known to the installation; one people connect comes from its
// provider, who says who it is.
const PROVIDER = "assistant.example.com";

picture("integrations/assistant-ask", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.route("**/api/v1/account/application-request*", async (route) => {
    const response = await route.fetch();
    const asked = (await response.json()) as { application: object };
    const application = { ...asked.application, host: PROVIDER };
    const json = { ...asked, application, returnHost: PROVIDER, returnsToDevice: false, confirmation: "none" };
    await route.fulfill({ response, json });
  });
  await page.goto((await askForAccess(page)).path);
  const form = page.getByTestId("connect-application-form");
  await expect(form).toBeVisible();
  return { page, parts: [page.getByRole("heading", { level: 1 }), form], padding: 40 };
});

picture("integrations/assistant-connected", async ({ as }) => {
  const page = await as("anna", TALL);
  await page.route("**/api/v1/account/connected-applications", async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as { items: object[] };
    await route.fulfill({
      response,
      json: { ...list, items: list.items.map((item) => ({ ...item, host: PROVIDER })) },
    });
  });
  await page.goto("/account");
  const section = page.getByTestId("connected-applications");
  await expect(section.getByTestId("connected-application")).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  return { page, parts: [section] };
});

picture("integrations/assistant-via", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.social);
  const message = messageOf(page, content.assistant.text.slice(0, 20));
  await expect(message.getByTestId("message-via")).toBeVisible();
  return { parts: [message], padding: 4 };
});

picture("space/applications", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openView(page, stage, "settings", "settings");
  const section = page.locator("section", { has: page.getByTestId("setting-membersMayConnectApps") }).last();
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  return { page, parts: [section] };
});

picture("integrations/workflow-start", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("composer-workflows").click();
  await expect(page.getByTestId("composer-workflow").first()).toBeVisible();
  return { parts: [page.getByTestId("composer-box"), page.getByTestId("composer-workflows-content")] };
});

picture("integrations/workflow-form", async (stage) => {
  const page = await stage.as("deniz", TALL);
  const { demo, content } = stage;
  await openChannel(page, stage, demo.channels.main);
  await page.getByTestId("composer-workflows").click();
  await page.locator(`[data-testid="composer-workflow"][data-name="${content.leave.name}"]`).click();
  const dialog = page.getByTestId("start-form-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("form-answer-from-input").fill("2027-04-12");
  await dialog.getByTestId("form-answer-to-input").fill("2027-04-16");
  await dialog.getByTestId("form-answer-note-input").fill(content.leave.fill.note);
  return { page, parts: [dialog] };
});

picture("integrations/workflow-list", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "workflows", "workflows");
  await expect(page.getByTestId("workflow-row").first()).toBeVisible();
  return undefined;
});

picture("integrations/workflow-editor", async (stage) => {
  const page = await stage.as("anna", TALL);
  const { demo } = stage;
  await page.goto(`/s/${demo.space.slug}/workflows/${demo.leaveWorkflow}`);
  const steps = page.getByTestId("workflow-steps");
  await expect(steps).toBeVisible();
  await steps.getByTestId("workflow-step-toggle").nth(1).click();
  await steps.scrollIntoViewIfNeeded();
  return { page, parts: [steps] };
});

picture("integrations/bot-token", async (stage) => {
  const { page } = stage;
  await openView(page, stage, "integrations", "integrations");
  const card = page.getByTestId("bot-card").first();
  await expect(card).toBeVisible();
  await card.getByTestId("token-create").click();
  await expect(page.getByTestId("token-dialog")).toBeVisible();
  return { parts: [page.getByTestId("token-dialog")] };
});

picture("integrations/workflow-request", async (stage) => {
  const { page, demo } = stage;
  await openChannel(page, stage, demo.channels.leads);
  const message = history(page)
    .getByTestId("message")
    .filter({ has: page.getByTestId("message-buttons") });
  await expect(message).toBeVisible({ timeout: 15_000 });
  return { parts: [message], padding: 8 };
});

picture("integrations/webhook", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  const message = messageOf(page, content.buildMessage.slice(0, 9));
  await message.scrollIntoViewIfNeeded();
  return { parts: [message], padding: 4 };
});

picture("integrations/webhook-create", async (stage) => {
  const { page, demo, content } = stage;
  await openChannel(page, stage, demo.channels.website);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-webhooks").click();
  const dialog = page.getByTestId("channel-dialog");
  await dialog.getByTestId("webhook-create").click();
  await dialog.getByTestId("webhook-name-input").fill(content.buildBot);
  return { parts: [dialog] };
});

picture("integrations/command", async (stage) => {
  const page = await stage.as("anna", TALL);
  const { content } = stage;
  await openView(page, stage, "integrations", "integrations");
  await page.getByTestId("command-create").click();
  const form = page.getByTestId("command-form");
  await form.getByTestId("command-name-input").fill(content.command.name);
  await form.getByTestId("command-usage-input").fill(content.command.usage);
  await form.getByTestId("command-description-input").fill(content.command.description);
  await form.getByTestId("command-url-input").fill("https://tools.example.com/nacho/invoices");
  return { page, parts: [form] };
});

picture("integrations/subscription", async (stage) => {
  const page = await stage.as("anna", TALL);
  await openView(page, stage, "integrations", "integrations");
  await page.getByTestId("bot-card").first().getByTestId("subscription-create").click();
  const form = page.getByTestId("subscription-form");
  await form.getByTestId("subscription-url-input").fill("https://tools.example.com/nacho/events");
  return { page, parts: [form] };
});
