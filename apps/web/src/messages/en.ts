import type { Messages } from "./de";

const plural = new Intl.PluralRules("en");
const number = new Intl.NumberFormat("en");
const days = (count: number) => (plural.select(count) === "one" ? `${count} day` : `${count} days`);
const members = (count: number) => (plural.select(count) === "one" ? `${count} member` : `${count} members`);
// Whoever is gone, with the role of the Space they had; `role` is empty for one of the roles every Space has.
const withRole = (name: string, role: string) => (role === "" ? name : `${name} with the role ${role}`);
const channels = (count: number) => (plural.select(count) === "one" ? `${count} channel` : `${count} channels`);
const manyMessages = (count: number) =>
  plural.select(count) === "one" ? `${number.format(count)} message` : `${number.format(count)} messages`;
const entries = (count: number) => (plural.select(count) === "one" ? `${count} entry` : `${count} entries`);
const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" });
// For how long messages are kept, and from when on that applies; empty if at once.
const kept = (count: number | null) => (count === null ? "forever" : days(count));
const fromDay = (date: string) => (date === "" ? "" : `, from ${date} on`);
// The other space of a shared channel in the audit log; an entry without its name names none.
const withSpace = (space: string) => (space === "" ? "another space" : `the space ${space}`);
const theSpace = (space: string) => (space === "" ? "The other space" : `The space ${space}`);

// An application in the audit log, with the host it comes from; one the installation names has none.
const withHost = (application: string, host: string) => (host === "" ? application : `${application} (${host})`);

// Why a connected application ended (apps/server/internal/audit); null for a reason this build does not know.
function connectionEnd(reason: string): string | null {
  switch (reason) {
    case "disconnected":
      return "the member disconnected it";
    case "revoked":
      return "it gave its access back";
    case "reused":
      return "one of its codes or tokens was used twice";
    case "security":
      return "the sign-in of the account changed";
    case "account_deleted":
      return "the account was deleted";
    case "expired":
      return "its time ran out";
    default:
      return null;
  }
}

export const en: Messages = {
  hotkeys: {
    title: "Keyboard shortcuts",
    description: "Shortcuts can be reassigned, also to two keys one after the other.",
    open: "Keyboard shortcuts",
    groups: {
      navigation: "Navigation",
      writing: "Writing",
      formatting: "Formatting",
      emoji: "Emoji",
      calls: "Calls",
      help: "Help",
    },
    names: {
      "switcher.open": "Open the quick switcher",
      "conversation.previous": "Previous conversation",
      "conversation.next": "Next conversation",
      "conversation.previousUnread": "Previous unread conversation",
      "conversation.nextUnread": "Next unread conversation",
      "space.markRead": "Mark everything in the space as read",
      "threads.open": "Open threads",
      "directs.open": "Open direct messages",
      "search.open": "Open search",
      "emoji.skinTones": "Show the skin tones of an emoji",
      "files.toggle": "Show or close the files of the conversation",
      "pins.toggle": "Show or close pinned messages",
      "call.microphone": "Turn the microphone on or off in a call",
      "message.sendLater": "Send a message later",
      "shortcuts.show": "Show keyboard shortcuts",
      "format.bold": "Bold",
      "format.italic": "Italic",
      "format.strikethrough": "Strikethrough",
      "format.code": "Code",
      "format.link": "Link",
      "format.numberedList": "Numbered list",
      "format.bulletList": "Bulleted list",
      "format.quote": "Quote",
      "format.codeBlock": "Code block",
    },
    editLast: {
      name: "Edit your last message",
      hint: "Works in the empty composer. This key cannot be changed.",
    },
    unbound: "Not assigned",
    custom: "Your assignment",
    change: "Change",
    changeFor: (name) => `Change the shortcut for “${name}”`,
    reset: "Reset",
    resetFor: (name) => `Reset the shortcut for “${name}”`,
    cancel: "Cancel",
    recording:
      "Press the new key combination or two keys one after the other, the second within a second. Escape cancels, Backspace removes the shortcut.",
    sequenceStep: "then",
    conflict: (name) => `Already in use: ${name}`,
    needsModifier:
      "A shortcut of one key needs Ctrl or the command key, so that it does not fire while you type. Alt is enough only with a key that types nothing, such as an arrow.",
    operatesPage:
      "Each key of a sequence must type a character or be pressed with Ctrl, Alt or the command key. Enter, Space and the arrows operate the page.",
    outsideText: "Works only while no text field has focus.",
    rejected: "This key combination cannot be used.",
    sync: {
      label: "Use my shortcuts on all my devices",
      hint: "Your assignments are kept with your account, separately for macOS and all other systems. Without this setting they apply only on this device.",
      confirmTitle: "Use your account's assignments?",
      confirmText: "Your account already keeps assignments of its own. They replace the ones you made on this device.",
      confirm: "Use them",
      saving: "Saving with your account …",
      recording: "Stays as it is while a shortcut is being recorded.",
      failed:
        "Your shortcuts could not be saved with your account. They may have been changed on another device; try again.",
    },
  },
  permissions: {
    groups: {
      space: "Space and members",
      channels: "Channels",
      messages: "Messages",
      groups: "Groups and emoji",
      integrations: "Integrations",
    },
    texts: {
      "space.manage": {
        label: "Manage the space",
        hint: "Change name, icon and settings of the space, and see how many members it has and how much storage it uses.",
      },
      "members.manage": {
        label: "Manage members",
        hint: "Give roles, and deactivate, reactivate and remove members. Never an owner, and nobody whose role allows more than one’s own.",
        note: "Whoever has this can pass on every other permission of their own role.",
      },
      "members.invite": {
        label: "Invite members",
        hint: "Invite people by email or with a link, and see, renew and revoke the invitations of the space.",
      },
      "guests.manage": {
        label: "Manage guests",
        hint: "Invite guests, add them to channels and see when their membership ends. Together with “Manage members”: make a member a guest and a guest a member.",
      },
      "audit.read": {
        label: "Read the audit log",
        hint: "See who changed what in this space, and when.",
      },
      "channels.create": {
        label: "Create channels",
        hint: "Create public and private channels.",
      },
      "channels.manage": {
        label: "Manage channels",
        hint: "Rename, archive and delete channels, set default channels and the main channel, add and remove people, and post where only certain people may. Private channels only as one of their members.",
      },
      "channels.share": {
        label: "Share channels with other spaces",
        hint: "Invite another space into a channel, accept such an invitation and end the connection.",
      },
      "channels.mention_all": {
        label: "Use @channel and @here",
        hint: "Mention a whole channel or a group of more than 50 members. In direct messages everybody may.",
      },
      "messages.moderate": {
        label: "Delete messages of others",
        hint: "Delete what others wrote and remove their files, in the conversations one belongs to.",
      },
      "groups.create": {
        label: "Create groups",
        hint: "Create groups, and change and delete the ones one created.",
      },
      "groups.manage": {
        label: "Manage groups of others",
        hint: "Change and delete every group of the space, and decide who belongs to it.",
      },
      "emoji.add": {
        label: "Add emoji",
        hint: "Add emoji to the space. Whoever added an emoji can always remove it again.",
      },
      "emoji.manage": {
        label: "Remove emoji of others",
        hint: "Remove every emoji of the space.",
      },
      "integrations.manage": {
        label: "Manage integrations",
        hint: "Create, change and remove bots with their tokens and webhooks, slash commands, event subscriptions and workflows.",
        note: "A bot reads and writes in every channel it is added to, private ones included. Whoever has this can give an outside system access to what is said there.",
      },
    },
  },
  audit: {
    title: "Audit log",
    description: "Who changed what in this space, and when.",
    refresh: "Refresh",
    pending: "Loading the log …",
    entries: "Entries",
    count: (count, more) => (more ? `${entries(count)}, more to come` : entries(count)),
    empty: {
      title: "No entries",
      text: "The log is still empty.",
      filtered: "No entry matches the filters. There may be some without them.",
    },
    filters: {
      title: "Narrow the log",
      action: "Action",
      anyAction: "All actions",
      customActions: (count) => `${count} selected actions`,
      groups: {
        space: "Space",
        members: "Members and roles",
        invitations: "Invitations",
        channels: "Channels",
        groups: "User groups",
        content: "Messages and files",
        integrations: "Bots, tokens, webhooks, commands and subscriptions",
        workflows: "Workflows",
        emoji: "Emoji",
        applications: "Connected applications",
        imports: "Imports",
        domains: "Domains",
      },
      wholeGroup: {
        space: "Everything about the space",
        members: "Everything about members and roles",
        invitations: "Everything about invitations",
        channels: "Everything about channels",
        groups: "Everything about user groups",
        content: "Everything about messages and files",
        integrations: "Everything about bots, tokens, webhooks, commands and subscriptions",
        workflows: "Everything about workflows",
        emoji: "Everything about emoji",
        applications: "Everything about connected applications",
        imports: "Everything about imports",
        domains: "Everything about domains",
      },
      actions: {
        "space.created": "Space created",
        "space.updated": "Settings changed",
        "space.retention_changed": "Retention changed",
        "space.deleted": "Space deleted",
        "space.restored": "Space restored",
        "space.exported": "Space exported",
        "member.joined": "Joined",
        "member.role_changed": "Role changed",
        "member.deactivated": "Deactivated",
        "member.reactivated": "Reactivated",
        "member.removed": "Removed from the space",
        "member.left": "Left the space",
        "role.created": "Role created",
        "role.updated": "Role edited",
        "role.deleted": "Role deleted",
        "invitation.created": "Invited",
        "invitation.renewed": "Invitation sent again",
        "invitation.revoked": "Invitation revoked",
        "channel.created": "Channel created",
        "channel.updated": "Channel changed",
        "channel.retention_changed": "Retention of a channel changed",
        "channel.deleted": "Channel deleted",
        "channel.member_added": "Added to a channel",
        "channel.member_removed": "Removed from a channel",
        "channel.poster_added": "Added to those who may post",
        "channel.poster_removed": "Removed from those who may post",
        "channel.share_invited": "Space invited into a channel",
        "channel.share_revoked": "Invitation into a channel revoked",
        "channel.shared": "Channel shared with a space",
        "channel.unshared": "Sharing of a channel ended",
        "group.created": "Group created",
        "group.updated": "Group changed",
        "group.deleted": "Group deleted",
        "group.member_added": "Added to a group",
        "group.member_removed": "Removed from a group",
        "message.deleted": "Message deleted",
        "message.file_removed": "File removed from a message",
        "file.blocked": "File blocked",
        "bot.created": "Bot created",
        "bot.updated": "Bot changed",
        "bot.removed": "Bot removed",
        "token.created": "Token created",
        "token.revoked": "Token revoked",
        "webhook.created": "Webhook created",
        "webhook.reissued": "Webhook address replaced",
        "webhook.revoked": "Webhook revoked",
        "command.created": "Command created",
        "command.updated": "Command changed",
        "command.removed": "Command removed",
        "workflow.created": "Workflow created",
        "workflow.updated": "Workflow changed",
        "workflow.published": "Workflow published",
        "workflow.unpublished": "Workflow unpublished",
        "workflow.disabled": "Workflow switched off by the system",
        "workflow.removed": "Workflow removed",
        "workflow.activated": "Workflow switched on in a channel",
        "workflow.deactivated": "Workflow switched off in a channel",
        "workflow.reissued": "New secret of a workflow",
        "workflow.address_reissued": "Workflow address replaced",
        "import.started": "Import started",
        "import.finished": "Import finished",
        "import.cancelled": "Import cancelled",
        "import.failed": "Import failed",
        "subscription.created": "Subscription added",
        "subscription.updated": "Subscription changed",
        "subscription.enabled": "Subscription switched on again",
        "subscription.reissued": "New secret for a subscription",
        "subscription.removed": "Subscription removed",
        "emoji.created": "Emoji added",
        "emoji.removed": "Emoji removed",
        "connection.created": "Application connected",
        "connection.ended": "Connection of an application ended",
        "domain.added": "Domain added",
        "domain.proven": "Domain proven",
        "domain.lapsed": "Domain lapsed",
        "domain.removed": "Domain removed",
      },
      actor: {
        label: "Done by",
        search: "Search members",
        searchPlaceholder: "Name",
        any: "Anybody",
        unknown: "Somebody else",
        more: "There are more; the search field narrows the choice.",
        listFailed: "The members for “Done by” were not loaded",
        oneFailed: "Who is chosen under “Done by” was not loaded",
      },
      since: "From",
      until: "To",
      reset: "Reset filters",
    },
    open: {
      channel: "Go to channel",
      conversation: "Go to conversation",
      message: "Go to message",
    },
    system: "The system",
    directConversation: "a direct message",
    fields: {
      name: "name",
      icon: "icon",
      iconImage: "image as icon",
      "settings.searchLanguage": "search language",
      "settings.membersMayInvite": "members may invite",
      "settings.invitationLinksEnabled": "invitation links",
      "settings.membersMayCreateChannels": "members may create channels",
      "settings.membersMayMentionChannel": "@channel and @here for members",
      "settings.membersMayManageGroups": "members may manage groups",
      "settings.membersMayAddEmoji": "members may add emoji",
      "settings.membersMayConnectApps": "open to applications",
      "settings.membersMayManageBots": "members may manage bots",
      picture: "picture",
      "settings.linkPreviews": "link previews",
      handle: "handle",
      topic: "topic",
      description: "description",
      permissions: "permissions",
      private: "visibility",
      archived: "archiving",
      postingRestricted: "who may post",
      repliesRestricted: "who may reply in threads",
      default: "default channel",
      main: "main channel",
      usageHint: "arguments",
      url: "address",
      mentions: "mentions as IDs",
      emoji: "emoji",
      timeZone: "time zone",
      trigger: "trigger",
      steps: "steps",
      mentionChannel: "@channel and @here",
      eventTypes: "events",
    },
    list: (items) => list.format(items),
    actions: {
      "space.created": ({ actor }) => `${actor} created the space`,
      "space.updated": ({ actor, changed }) =>
        changed === "" ? `${actor} changed the settings` : `${actor} changed the settings: ${changed}`,
      "space.retention_changed": ({ actor, of, period, periodBefore, appliesFrom }) =>
        `${actor} changed the retention of ${of === "channels" ? "channels" : "direct messages"} from ${kept(periodBefore)} to ${kept(period)}${fromDay(appliesFrom)}`,
      "space.deleted": ({ actor }) => `${actor} deleted the space`,
      "space.restored": ({ actor }) => `${actor} restored the space`,
      "space.exported": ({ actor }) => `${actor} exported the space`,
      "member.joined": ({ target, kind, domain }) => {
        if (domain !== "") {
          return `${target} joined the space through the domain ${domain}`;
        }
        if (kind === "link") {
          return `${target} joined the space through an invitation link`;
        }
        return kind === "email"
          ? `${target} joined the space through an invitation by email`
          : `${target} joined the space`;
      },
      "member.role_changed": ({ actor, target, from, to }) => `${actor} changed ${target}’s role from ${from} to ${to}`,
      "member.deactivated": ({ actor, target }) => `${actor} deactivated ${target}`,
      "member.reactivated": ({ actor, target }) => `${actor} reactivated ${target}`,
      "member.removed": ({ actor, target, spaceRole }) =>
        `${actor} removed ${withRole(target, spaceRole)} from the space`,
      "member.left": ({ target, spaceRole, reason }) =>
        reason === "account_deleted"
          ? `${withRole(target, spaceRole)} left the space because the account was deleted`
          : `${withRole(target, spaceRole)} left the space`,
      "role.created": ({ actor, spaceRole }) => `${actor} created the role ${spaceRole}`,
      "role.updated": ({ actor, spaceRole, changed, added, removed }) => {
        const sentence = `${actor} changed the role ${spaceRole}`;
        const permissions = [added === "" ? null : `new: ${added}`, removed === "" ? null : `no longer: ${removed}`]
          .filter((part) => part !== null)
          .join("; ");
        return `${sentence}${changed === "" ? "" : `: ${changed}`}${permissions === "" ? "" : ` (${permissions})`}`;
      },
      "role.deleted": ({ actor, spaceRole, holders }) =>
        holders === 0
          ? `${actor} deleted the role ${spaceRole}`
          : `${actor} deleted the role ${spaceRole}, which ${members(holders)} had`,
      "invitation.created": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} created an invitation link`;
        }
        return invitee === null ? `${actor} invited somebody by email` : `${actor} invited ${invitee} by email`;
      },
      "invitation.renewed": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} renewed an invitation link`;
        }
        return invitee === null
          ? `${actor} sent an invitation again`
          : `${actor} sent the invitation to ${invitee} again`;
      },
      "invitation.revoked": ({ actor, kind, invitee }) => {
        if (kind === "link") {
          return `${actor} revoked an invitation link`;
        }
        return invitee === null ? `${actor} revoked an invitation` : `${actor} revoked the invitation to ${invitee}`;
      },
      "channel.created": ({ actor, target, kind }) =>
        kind === "private"
          ? `${actor} created the private channel ${target}`
          : `${actor} created the channel ${target}`,
      "channel.updated": ({ actor, target, changed }) =>
        changed === "" ? `${actor} changed ${target}` : `${actor} changed ${target}: ${changed}`,
      "channel.retention_changed": ({ actor, target, own, period, periodBefore, appliesFrom }) =>
        own
          ? `${actor} changed the retention of ${target} from ${kept(periodBefore)} to ${kept(period)}${fromDay(appliesFrom)}`
          : `${actor} changed the retention of ${target} from ${kept(periodBefore)} to that of the space${fromDay(appliesFrom)}`,
      "channel.deleted": ({ actor, target, reason }) =>
        reason === "empty"
          ? `The channel ${target} was deleted because no member was left`
          : reason === "orphaned"
            ? `${actor} deleted the private channel ${target}, which had no active person left`
            : `${actor} deleted the channel ${target}`,
      "channel.member_added": ({ actor, target, member, all, count }) =>
        all ? `${actor} added ${members(count)} of the space to ${target}` : `${actor} added ${member} to ${target}`,
      "channel.member_removed": ({ actor, target, member }) => `${actor} removed ${member} from ${target}`,
      "channel.poster_added": ({ actor, target, member }) =>
        `${actor} added ${member} to those who may post in ${target}`,
      "channel.poster_removed": ({ actor, target, member }) =>
        `${actor} removed ${member} from those who may post in ${target}`,
      "channel.share_invited": ({ actor, target }) => `${actor} invited another space into ${target}`,
      "channel.share_revoked": ({ actor, target }) => `${actor} revoked the invitation of another space into ${target}`,
      // In the space that shared the channel, the system connects it once the other space has accepted.
      "channel.shared": ({ actor, system, target, space }) =>
        system
          ? `${target} is now shared with ${withSpace(space)}`
          : `${actor} shared ${target} with ${withSpace(space)}`,
      "channel.unshared": ({ actor, target, space, by }) =>
        by === "there"
          ? `${theSpace(space)} ended sharing ${target}`
          : `${actor} ended sharing ${target} with ${withSpace(space)}`,
      "group.created": ({ actor, target }) => `${actor} created the group ${target}`,
      "group.updated": ({ actor, target, changed }) =>
        changed === "" ? `${actor} changed the group ${target}` : `${actor} changed the group ${target}: ${changed}`,
      "group.deleted": ({ actor, target }) => `${actor} deleted the group ${target}`,
      "group.member_added": ({ actor, target, member }) => `${actor} added ${member} to the group ${target}`,
      "group.member_removed": ({ actor, target, member }) => `${actor} removed ${member} from the group ${target}`,
      "message.deleted": ({ actor, author, conversation }) =>
        `${actor} deleted a message by ${author} in ${conversation}`,
      "message.file_removed": ({ actor, author, conversation, fileName }) =>
        `${actor} removed the file ${fileName} from a message by ${author} in ${conversation}`,
      "file.blocked": ({ target, signature }) =>
        signature === ""
          ? `The virus scan blocked the file ${target}`
          : `The virus scan blocked the file ${target}: ${signature}`,
      "bot.created": ({ actor, target }) => `${actor} created the bot ${target}`,
      "bot.updated": ({ actor, target, changed }) =>
        changed === "" ? `${actor} changed the bot ${target}` : `${actor} changed the bot ${target}: ${changed}`,
      "bot.removed": ({ actor, target }) => `${actor} removed the bot ${target}`,
      "token.created": ({ actor, target, bot }) => `${actor} created the token “${target}” for ${bot}`,
      "token.revoked": ({ actor, target, bot }) => `${actor} revoked the token “${target}” of ${bot}`,
      "webhook.created": ({ actor, target, bot }) => `${actor} created a webhook in ${target} that posts as ${bot}`,
      "webhook.reissued": ({ actor, target, bot }) =>
        `${actor} replaced the address of the webhook of ${bot} in ${target}`,
      "webhook.revoked": ({ actor, target, bot }) => `${actor} revoked the webhook of ${bot} in ${target}`,
      "command.created": ({ actor, target, command }) =>
        `${actor} created the command /${command}, which answers as ${target}`,
      "command.updated": ({ actor, command, changed }) =>
        changed === ""
          ? `${actor} changed the command /${command}`
          : `${actor} changed the command /${command}: ${changed}`,
      "command.removed": ({ actor, command }) => `${actor} removed the command /${command}`,
      "workflow.created": ({ actor, target, bot, source, workflow }) =>
        source === "file"
          ? `${actor} created the workflow ${target} from a file, which acts as ${bot}`
          : source === "copy"
            ? `${actor} created the workflow ${target} as a copy of ${workflow}, which acts as ${bot}`
            : source === "template"
              ? `${actor} created the workflow ${target} from a template, which acts as ${bot}`
              : `${actor} created the workflow ${target}, which acts as ${bot}`,
      "workflow.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} changed the workflow ${target}`
          : `${actor} changed the workflow ${target}: ${changed}`,
      "workflow.published": ({ actor, target, hosts }) =>
        hosts === ""
          ? `${actor} published the workflow ${target}`
          : `${actor} published the workflow ${target}, which calls ${hosts}`,
      "workflow.unpublished": ({ actor, target }) => `${actor} unpublished the workflow ${target}`,
      "workflow.disabled": ({ target }) => `The workflow ${target} was switched off because its runs kept failing`,
      "workflow.removed": ({ actor, target }) => `${actor} removed the workflow ${target}`,
      "workflow.activated": ({ actor, target, workflow, address }) =>
        address
          ? `${actor} switched the workflow ${workflow} on in ${target}, with an address for calls`
          : `${actor} switched the workflow ${workflow} on in ${target}`,
      "workflow.deactivated": ({ actor, target, workflow }) =>
        `${actor} switched the workflow ${workflow} off in ${target}`,
      "workflow.reissued": ({ actor, target }) => `${actor} created a new secret for the workflow ${target}`,
      "workflow.address_reissued": ({ actor, target, workflow }) =>
        `${actor} gave the workflow ${workflow} a new address in ${target}`,
      "subscription.created": ({ actor, target }) => `${actor} added an event subscription for ${target}`,
      "subscription.updated": ({ actor, target, changed }) =>
        changed === ""
          ? `${actor} changed an event subscription of ${target}`
          : `${actor} changed an event subscription of ${target}: ${changed}`,
      "subscription.enabled": ({ actor, target }) => `${actor} switched an event subscription of ${target} on again`,
      "subscription.reissued": ({ actor, target }) => `${actor} gave an event subscription of ${target} a new secret`,
      "subscription.removed": ({ actor, target }) => `${actor} removed an event subscription of ${target}`,
      "emoji.created": ({ actor, emoji }) => `${actor} added the emoji :${emoji}:`,
      "emoji.removed": ({ actor, emoji }) => `${actor} removed the emoji :${emoji}:`,
      "connection.created": ({ member, application, host, write }) =>
        `${member} connected the application ${withHost(application, host)}, ${write ? "to read and write" : "to read only"}`,
      "connection.ended": ({ member, application, host, reason }) => {
        const ended = `The application ${withHost(application, host)} is no longer connected as ${member}`;
        const why = connectionEnd(reason);
        return why === null ? ended : `${ended}: ${why}`;
      },
      "import.started": ({ actor, channels: count }) => `${actor} started to import ${channels(count)} from Slack`,
      "import.finished": ({ channels: count, messages, keptForever }) =>
        `The import from Slack is finished: ${channels(count)} with ${manyMessages(messages)}${keptForever ? ", kept forever until an owner sets another period" : ""}`,
      "import.cancelled": ({ actor }) => `${actor} cancelled the import from Slack`,
      "import.failed": ({ reason }) =>
        reason === "expired"
          ? "The import from Slack failed: it was not finished in time"
          : "The import from Slack failed",
      "domain.added": ({ actor, domain }) => `${actor} added the domain ${domain}`,
      "domain.proven": ({ actor, domain }) => `${actor} proved the domain ${domain}`,
      "domain.lapsed": ({ domain }) => `The domain ${domain} lapsed because its record was missing from the DNS`,
      "domain.removed": ({ actor, domain }) => `${actor} removed the domain ${domain}`,
    },
    unknown: (actor, code) => `${actor}: ${code}`,
  },
  integrations: {
    title: "Integrations",
    description: "Bots that scripts and services act as through the API in this space.",
    spaceId: "Space ID",
    spaceIdHint: "The paths of the API start with /api/v1/spaces/ and this ID.",
    botId: "Bot ID",
    bots: {
      title: "Bots",
      text: (max) =>
        `A bot is a member without an account, with the role Member. It sees only the conversations somebody adds it to. A space has at most ${max} bots.`,
      create: "Create bot",
      empty: "This space has no bots yet.",
    },
    commands: {
      title: "Commands",
      text: (max) =>
        `Slash commands of your own call a system of your team and answer as a bot: only for the person who runs them, or with a message in the conversation. A space has at most ${max} commands of its own.`,
      add: "Create command",
      empty: "This space has no commands of its own yet.",
      list: "Commands of this space",
      integrationsOff:
        "This installation runs no commands of your own at the moment. You can still create and change them; they run as soon as the operators switch them on again.",
      answersAs: (bot) => `Answers as ${bot}`,
      createdBy: (name, date) => `Created by ${name} on ${date}`,
      mentions: "Mentions as IDs",
      state: { active: "Active", paused: "Not running" },
      paused: {
        builtin_name: "A built-in command has this name now. Rename this one so that it runs again.",
        bot_removed: "Its bot was removed. Create the command again with another bot.",
        integrations_off: "Does not run while the installation has switched commands of your own off.",
        unknown: "Does not run at the moment.",
      },
      form: {
        name: "Name",
        nameHint: (max) =>
          `Lower-case letters, digits, - and _, at most ${max} characters. Not the name of a built-in command.`,
        usageHint: "Arguments",
        usageHintHint: "What follows the name, for example [service]. The composer shows it.",
        description: "Description",
        descriptionHint: "What the command does. The composer shows it.",
        url: "Address",
        urlHint: "Nacho sends every call to this address with POST, signed with the command's secret.",
        mentions: "Mentions as IDs",
        mentionsHint:
          "The system receives mentioned members and channels as IDs. Without this setting, it receives the text as it was typed.",
        bot: "Bot",
        newBot: "New bot",
        botHint: "The command answers as this bot. It joins no conversation and cannot be changed later.",
        botName: "Name of the new bot",
        preview: "In the composer",
        nameReserved: "A built-in command has this name.",
        urlNotAllowed: "The installation may not call this address.",
        tooLong: (max) => `At most ${max} characters.`,
        create: "Create",
        creating: "Creating …",
        save: "Save",
        saving: "Saving …",
        limitReached: (max, bots) =>
          `A space has at most ${max} commands of its own and ${bots} bots. Remove one first.`,
      },
      create: {
        title: "Create command",
        description: "Afterwards you get the secret once, with which the system behind the command checks the calls.",
      },
      edit: {
        title: (name) => `Edit /${name}`,
        description: "Name, arguments, description, address and mentions. The bot and the secret stay.",
        button: "Edit",
        saved: "Command saved",
      },
      remove: {
        button: "Remove",
        title: (name) => `Remove /${name}?`,
        text: "Nobody can run it any more, and later answers of its system no longer arrive. Its bot and what it wrote stay.",
        confirm: "Remove",
        removed: (name) => `/${name} removed`,
        failed: "The command was not removed",
      },
      created: {
        title: (name) => `The secret of /${name}`,
        warning:
          "Store the secret in the system behind the command now. It cannot be shown again later; without it, only creating the command again helps.",
        signature:
          "Every call carries the headers X-Nacho-Timestamp and X-Nacho-Signature: v1= and HMAC-SHA256 with this secret over “v1:”, the timestamp, “:” and the body, in hexadecimal. Reject calls whose timestamp is more than five minutes off.",
        label: "Secret",
        copy: "Copy",
        copied: "Secret copied",
        copyFailed: "Copying was not possible. Select the secret and copy it by hand.",
        done: "Done",
      },
    },
    subscriptions: {
      title: "Event subscriptions",
      text: (max) =>
        `Nacho tells the bot what happens in its conversations, with a signed POST to an address of yours. At most ${max} per bot.`,
      add: "Add subscription",
      empty: "No subscription yet. Without one, the bot learns only what a script asks for.",
      integrationsOff:
        "This installation calls no systems at the moment. The subscriptions stay; their calls go out again as soon as the operators switch outbound integrations on.",
      createdBy: (name, date) => `Created by ${name} on ${date}`,
      states: {
        active: "Active",
        paused: "Paused",
        disabled: "Switched off",
        off: "Off",
        unknown: "Not active",
      },
      notes: {
        failing: (date, hours) =>
          `Calls have failed since ${date}. If a call gives up after ${hours} hours and none arrived meanwhile, the subscription is switched off.`,
        paused: (time, waiting) =>
          `More than ${waiting.toLocaleString("en")} calls were waiting: nothing new is added until ${time}. Then the address gets a resync.`,
        disabled: (date, hours) =>
          `Switched off on ${date} because no call arrived for ${hours} hours. Switch it on again once the address answers.`,
        off: "The installation has switched outbound integrations off.",
      },
      types: {
        "message.created": "Message written",
        "message.changed": "Message changed",
        "message.deleted": "Message deleted",
        "reaction.added": "Reaction added",
        "reaction.removed": "Reaction removed",
        "bot.added": "Bot added",
        "bot.removed": "Bot removed",
        "member.joined": "Member joined",
        "member.left": "Member left",
        "bot.mentioned": "Bot mentioned",
      },
      enable: "Switch on again",
      enabled: "Subscription switched on again",
      enableFailed: "The subscription was not switched on",
      test: {
        button: "Send a test event",
        delivered: "The test event arrived",
        notDelivered: "The test event did not arrive. The last calls show why.",
        failed: "The test event was not sent",
      },
      form: {
        url: "Address",
        urlHint: (seconds) =>
          `Nacho sends every call to this address with POST, signed with the secret. It must answer the challenge first, within ${seconds} seconds.`,
        urlNotAllowed: "The installation may not call this address.",
        types: "Events",
        typesHint:
          "What the bot learns, only from the conversations it belongs to. It does not learn what it does itself.",
        typesRequired: "Choose at least one event.",
        tooLong: (max) => `At most ${max} characters.`,
        create: "Add",
        save: "Save",
        checking: "Checking the address …",
        limitReached: (max) => `A bot has at most ${max} subscriptions. Remove one first.`,
      },
      create: {
        title: (bot) => `Event subscription for ${bot}`,
        description:
          "Nacho checks the address with a challenge. Afterwards you get the secret once, with which it checks the calls.",
      },
      edit: {
        title: (bot) => `Edit an event subscription of ${bot}`,
        description: "Address and events. A new address answers the challenge first; the secret stays.",
        button: "Edit",
        saved: "Subscription saved",
      },
      remove: {
        button: "Remove",
        title: "Remove this subscription?",
        text: "Calls that wait no longer go out, and the list of its last calls goes with it.",
        confirm: "Remove",
        removed: "Subscription removed",
        failed: "The subscription was not removed",
      },
      reissue: {
        button: "New secret",
        title: "Create a new secret?",
        text: "From now on, Nacho signs every call with the new secret, also those that wait. Store it at the address right away.",
        confirm: "New secret",
        failed: "No new secret was created",
        dialogTitle: "The new secret",
        dialogDescription: "It is shown only now.",
      },
      created: {
        title: "The secret of the subscription",
        reissuedTitle: "The new secret",
        warning: "Store the secret at the address now. It cannot be shown again later; then only a new one helps.",
        reissuedWarning: "Store the new secret at the address now. The old one no longer counts.",
        signature:
          "Every call carries the headers X-Nacho-Timestamp, X-Nacho-Delivery-Id, X-Nacho-Event and X-Nacho-Signature: v1= and HMAC-SHA256 with this secret over “v1:”, the timestamp, “:” and the body, in hexadecimal. Reject calls whose timestamp is more than five minutes off, and drop a delivery ID that came before.",
        label: "Secret",
        copy: "Copy",
        copied: "Secret copied",
        copyFailed: "Copying was not possible. Select the secret and copy it by hand.",
        done: "Done",
      },
      deliveries: {
        show: "Last calls",
        refresh: "Reload",
        hide: "Hide calls",
        title: "Last calls",
        text: (max, days) => `The last ${max} calls of the last ${days} days, without their content.`,
        empty: "No calls in this time.",
        types: {
          "message.created": "Message written",
          "message.changed": "Message changed",
          "message.deleted": "Message deleted",
          "reaction.added": "Reaction added",
          "reaction.removed": "Reaction removed",
          "bot.added": "Bot added",
          "bot.removed": "Bot removed",
          "member.joined": "Member joined",
          "member.left": "Member left",
          "bot.mentioned": "Bot mentioned",
          challenge: "Challenge",
          resync: "Resync",
          test: "Test event",
        },
        states: {
          pending: "Waiting",
          delivered: "Delivered",
          failed: "Failed",
          dropped: "Not sent",
          unknown: "Unknown",
        },
        errors: {
          refused: "Address refused",
          timeout: "No answer in time",
          status: "Error status",
          too_large: "Answer too large",
          error: "Not reachable",
          unknown: "Failed",
        },
        status: (status) => `Status ${status}`,
        duration: (ms) => `${ms} ms`,
        attempts: (count) => `${count} attempts`,
      },
    },
    form: {
      name: "Name",
      description: "Description",
      descriptionHint: "What the bot is for. Everybody who manages it sees it.",
      tooLong: (max) => `At most ${max} characters.`,
      create: "Create",
      creating: "Creating …",
      save: "Save",
      saving: "Saving …",
    },
    create: {
      title: "Create bot",
      description: "Then add it to the channels it is to act in, and give it a token.",
      created: (name) => `Bot ${name} created`,
      limitReached: (max) => `A space has at most ${max} bots. Remove one first.`,
    },
    edit: {
      title: (name) => `Edit ${name}`,
      description: "Name, description and picture of the bot.",
      button: "Edit",
      saved: "Bot saved",
      picture: "Picture",
      pictureHint: "Appears next to everything the bot writes. Nacho crops it to a square.",
    },
    remove: {
      button: "Remove",
      title: (name) => `Remove ${name}?`,
      text: "Its tokens stop working at once, and it leaves every channel and group; a private channel only it still belongs to is deleted. What it wrote stays.",
      confirm: "Remove",
      removed: (name) => `${name} removed`,
      failed: "The bot was not removed",
    },
    tokens: {
      title: "Tokens",
      empty: "No token yet. Without one, no script can act as this bot.",
      create: "Create token",
      scopes: "Permissions",
      created: (date) => `Created on ${date}`,
      expires: (date) => `Expires on ${date}`,
      expired: (date) => `Expired on ${date}`,
      noExpiry: "Does not expire",
      lastUsed: (date) => `Last used on ${date}`,
      neverUsed: "Never used",
      failed: "The tokens could not be loaded.",
      revoke: "Revoke",
      revoked: "Token revoked",
      revokeFailed: "The token was not revoked",
      confirmRevoke: {
        title: (name) => `Revoke the token “${name}”?`,
        text: "Whoever uses it is turned away at once, also on an open real-time connection.",
        confirm: "Revoke",
      },
    },
    token: {
      title: (bot) => `Token for ${bot}`,
      description: "A script sends the token in the header “Authorization: Bearer …” and then acts as this bot.",
      name: "Name",
      nameHint: "What the token is for, so that it is clear which one to revoke.",
      scopes: "Permissions",
      scopesHint: "The token may only do what is ticked here, and only in the conversations of the bot.",
      scopesRequired: "Choose at least one permission.",
      lifetime: "Valid for",
      lifetimes: { never: "No expiry", days: (count) => days(count) },
      submit: "Create token",
      submitting: "Creating …",
      limitReached: (max) => `A bot has at most ${max} valid tokens. Revoke one first.`,
      scope: {
        "spaces:read": "Read the space: name, icon, settings and its emoji",
        "members:read": "Read the member list, the status of members and the groups",
        "conversations:read": "See the conversations it belongs to, who is in them and their links",
        "conversations:write":
          "Create and change channels and the links of conversations, add members and groups, leave, open direct messages",
        "messages:read": "Read and search messages, threads and pins, receive events over the real-time connection",
        "messages:write": "Write, edit and delete messages, show typing",
        "reactions:write": "React",
        "pins:write": "Pin and unpin messages",
        "files:read": "Download files and list those of a conversation",
        "files:write": "Upload and delete files",
      },
      created: {
        title: "Your new token",
        warning: "Copy the token now. It cannot be shown again later.",
        label: "Token",
        copy: "Copy",
        copied: "Token copied",
        copyFailed: "Copying was not possible. Select the token and copy it by hand.",
        done: "Done",
      },
    },
  },
  workflows: {
    title: "Workflows",
    description: "Steps that run on their own in the channels they are switched on in.",
    text: (max) =>
      `A workflow acts as a bot. Whoever may manage bots builds it; everybody in a channel starts those switched on there. A space has at most ${max} workflows.`,
    create: "New workflow",
    empty: "This space has no workflows yet.",
    list: "Workflows of this space",
    trigger: {
      manual: "By hand",
      message_posted: "A message with a keyword",
      reaction_added: "A reaction",
      member_joined: "Somebody joins",
      webhook: "From a webhook",
      schedule: "On a schedule",
    },
    triggerUnknown: "Another trigger",
    triggerDetail: {
      message_posted: (keywords) => `When a message contains one of these keywords: ${keywords}`,
      reaction_added: (emoji) => `When somebody reacts with ${emoji}`,
      member_joined: "When somebody joins the channel",
      webhook: "When another system calls its address",
      schedule: "At set times",
    },
    nextRun: (when) => `Next run: ${when}`,
    readsMessages: "Reads the messages of this channel.",
    channelCount: (count) =>
      count === 0
        ? "Not switched on in any channel"
        : plural.select(count) === "one"
          ? `Switched on in ${count} channel`
          : `Switched on in ${count} channels`,
    badge: { draft: "Draft", published: "Published", inactive: "Not running" },
    reason: {
      draft: "A draft. It runs once it is published.",
      failing: "Switched off because its runs kept failing. Publish it again to switch it back on.",
      bot_gone: "Its bot was removed from the space. The workflow runs nowhere any more; remove it.",
      no_access: "Its bot is no longer in this channel. Add the bot again, and it runs again.",
      archived: "The channel is archived.",
      newer_version:
        "Needs a newer version of Nacho: it holds a trigger or a step this version does not know. It stays as it is until the server is updated.",
      integrations_off:
        "It sends web requests, and this installation has switched outbound integrations off. It runs again once they are on.",
      unknown: "It does not run at the moment.",
    },
    form: {
      title: "New workflow",
      description:
        "A workflow acts as a bot. Afterwards you set it up in the editor; it runs nowhere until you publish it and switch it on in a channel.",
      name: "Name",
      nameHint: "Messages of the workflow carry its name next to the bot's.",
      bot: "Acts as",
      newBot: "New bot",
      botHint: "The bot cannot be changed later. A new bot then also appears under Integrations.",
      botName: "Name of the new bot",
      tooLong: (max) => `At most ${max} characters.`,
      submit: "Create and open",
      submitting: "Creating …",
      limitReached: (workflows, bots) =>
        `A limit has been reached: a space has at most ${workflows} workflows and ${bots} bots.`,
      way: "Start from",
      ways: { empty: "Nothing", template: "A template", file: "A file" },
      templates: "Templates",
      templatesPending: "Loading templates …",
      chooseTemplate: "Choose a template.",
      file: "File",
      fileHint: (kilobytes) =>
        `A workflow a space of Nacho exported, at most ${kilobytes} KB. It becomes a draft; nothing runs before you publish it.`,
      fileReading: "Reading the file …",
      pickFile: "Choose file",
      pickAnother: "Choose another file",
      chooseFile: "Choose a file.",
      fileProblem: {
        too_large: (kilobytes) => `The file is too large: at most ${kilobytes} KB.`,
        not_json: "The file is no workflow: it is no JSON.",
        format: "The file is no workflow of Nacho.",
        later_version: "The file comes from a later version of Nacho, which this installation cannot read yet.",
        version: "The file names no version Nacho knows.",
        unreadable: "The file could not be read.",
      },
      refused: {
        file: "The file is no workflow this installation can read.",
        tooLong: (kilobytes) =>
          `The file is too large: at most ${kilobytes} KB, and the workflow in it must fit a save in the editor.`,
        format: "The file is no workflow of Nacho.",
        version: "The file comes from a later version of Nacho, which this installation cannot read yet.",
        step: (type) => `This installation knows no step of the type “${type}”.`,
        trigger: (kind) => `This installation knows no trigger of the kind “${kind}”.`,
        field: (field) => `The file holds something this installation does not take (at ${field}).`,
        template: "This template is no longer offered here. Choose another one.",
        copy: "This workflow no longer exists.",
        place: {
          step: (position) => `step ${position}`,
          branch: (position) => `branch ${position}`,
          otherwise: "otherwise",
          separator: ", ",
        },
        draft: (field) => `The workflow holds something this installation does not take (at ${field}).`,
        draftTooLong: "The workflow is too large to be saved in the editor.",
      },
      preview: "What the file does",
      starts: (trigger) => `Starts: ${trigger}`,
      previewSteps: "Steps",
      noSteps: "No steps yet.",
      tooManySteps: (max) =>
        `The file has more steps than a workflow may have (at most ${max}); the first of them stand here. This installation does not take it.`,
      unknownStep: (type) => (type === "" ? "A step Nacho does not know" : `A step of the type “${type}”`),
      calls: (hosts) => `Calls: ${hosts}`,
      callsWarning:
        "A workflow from somebody else can send what it reads to their system. Check the addresses before you publish it.",
      sendsMessageText: "It sends the text of messages along.",
    },
    duplicate: {
      title: "Duplicate workflow",
      description:
        "The copy is a draft with the same steps, without the channels the original is switched on in, and with a secret of its own.",
      name: (name) => `${name} (copy)`,
      submit: "Duplicate and open",
      noMentionChannel:
        "The original may address everybody. The copy may not, since only who may use @channel themselves allows it; steps with @channel, @here or large groups fail in it.",
    },
    origin: {
      file: "Created from a file",
      copy: "A copy",
      template: "Created from a template",
    },
    gaps: {
      intro: "Choose what is marked before you publish the workflow.",
      publishTitle: "Publish anyway?",
      publishText: (count) =>
        count === 1
          ? "One place above still differs from the original. Check it before the workflow runs."
          : `${count} places above still differ from the original. Check them before the workflow runs.`,
      list: "What still needs a choice",
      channel: (step, name) =>
        name === null ? `${step}: Choose a channel.` : `${step}: Choose a channel (in the original: #${name}).`,
      member: (step, name) =>
        name === null ? `${step}: Choose a person.` : `${step}: Choose a person (in the original: ${name}).`,
      address: (step) => `${step}: Enter the address.`,
      text: (step, name) =>
        name === null
          ? `${step}: The text mentions somebody this space does not have.`
          : `${step}: The text mentioned ${name}; the name now stands there as text.`,
    },
    menu: {
      label: (name) => `More about ${name}`,
      duplicate: "Duplicate",
      export: "Export",
      exportFailed: "The workflow was not exported",
      saveFirst: "Takes what is saved: save first.",
    },
    editor: {
      title: "Workflow",
      description: "Set it up, publish it and switch it on in channels.",
      about: {
        title: "About",
        name: "Name",
        emoji: "Emoji",
        emojiHint: "Exactly one emoji. It stands before the name in messages and menus.",
        description: "Description",
        descriptionHint: "What the workflow does. The composer's menu shows it.",
        timeZone: "Time zone",
        timeZoneHint: "Times in its messages are written in this time zone.",
        bot: "Acts as",
        botHint: "The bot was fixed when the workflow was created.",
        mentionChannel: "May address everybody",
        mentionChannelHint: "Its messages may then use @channel and @here and mention large groups.",
        tooLong: (max) => `At most ${max} characters.`,
        emojiInvalid: "Please enter exactly one emoji.",
      },
      trigger: {
        title: "Starts",
        label: "What starts it",
        hint: {
          manual: "Everybody in a channel it is switched on in starts it from the composer, with the lightning button.",
          message_posted:
            "Starts when somebody writes a message with one of the keywords in a channel it is switched on in. Upper and lower case do not matter, and a keyword also counts inside a word. Messages of bots and edits start nothing.",
          reaction_added:
            "Starts when somebody reacts with the emoji to a message in a channel it is switched on in: once per person, message and emoji while its run is kept, in any skin tone. Reactions of bots start nothing.",
          member_joined:
            "Starts when somebody joins a channel it is switched on in, every way in: on their own, added, with a group or when joining the space. A bot joining starts nothing.",
          webhook:
            "Starts when another system, a build server or a form, calls the address it gets when it is switched on in a channel. The call hands over the variables below; members and channels are checked only by the run.",
          schedule:
            "Starts at the chosen time in every channel it is switched on in, with one run per channel. A time missed because the server was down runs once when it is back.",
        },
        locked: "The trigger changes only while the workflow is a draft.",
        readsMessages:
          "It reads the messages of the channels it is switched on in; a channel's list of workflows says so.",
        keywords: "Keywords",
        keywordsHint: (max, length) => `Up to ${max} words or phrases of at most ${length} characters.`,
        keyword: (position) => `Keyword ${position}`,
        addKeyword: "Add keyword",
        removeKeyword: (position) => `Remove keyword ${position}`,
        noKeywords: "No keywords yet.",
        keywordsRequired: "Add at least one keyword.",
        keywordsFull: (max) => `At most ${max} keywords.`,
        keywordTooLong: (max) => `At most ${max} characters.`,
        includeReplies: "Replies in threads count too",
        includeRepliesHint: "Otherwise only messages in the channel itself count.",
        emoji: "Emoji",
        emojiHint: "Every skin tone of this emoji counts.",
        chooseEmoji: "Choose emoji",
        changeEmoji: "Change emoji",
        noEmoji: "No emoji chosen yet.",
        emojiInvalid: "Please choose exactly one emoji.",
        variables: "Variables",
        variablesHint: (max, length) =>
          `What a call hands over, as an object whose values are texts. Up to ${max} variables; a key has at most ${length} characters: lower case letters, digits and underscores, starting with a letter. In the steps a variable is trigger.data.<key>.`,
        variable: (position) => `Variable ${position}`,
        key: "Key",
        keyOf: (position) => `Key of variable ${position}`,
        type: "Type",
        typeOf: (position) => `Type of variable ${position}`,
        required: "Required",
        requiredOf: (position) => `Variable ${position} is required`,
        types: {
          text: "Text",
          member: "Member (by ID)",
          member_email: "Member (by email address)",
          channel: "Channel",
        },
        addVariable: "Add variable",
        removeVariable: (position) => `Remove variable ${position}`,
        noVariables: "No variables yet. A call without any starts the workflow all the same.",
        variablesFull: (max) => `At most ${max} variables.`,
        keyTooLong: (max) => `At most ${max} characters.`,
        keyInvalid: "Lower case letters, digits and underscores only, starting with a letter, and each key only once.",
        repeat: "Repeats",
        repeats: { once: "Once", daily: "Every day", weekly: "Every week", monthly: "Every month" },
        time: "Time",
        timeRequired: "Please choose a time.",
        timeInvalid: "Please choose a time such as 09:00.",
        timeZone: (zone) => `Time zone: ${zone}`,
        changeTimeZone: "Change",
        date: "Date",
        dateRequired: "Please choose a date.",
        datePassed: "This time has passed. Please choose one in the future.",
        dateInvalid: "Please choose a date the calendar has.",
        weekdays: "Weekdays",
        weekdaysRequired: "Please choose at least one weekday.",
        dayOfMonth: "Day of the month",
        dayOfMonthRequired: "Please choose a day.",
        day: (day) => `${day}`,
        lastDay: "Last day",
        dayOfMonthHint: "Day 29, 30 or 31 runs on the last day of shorter months.",
        clocksHint:
          "A time the clocks skip when they change runs at the first minute after; one that comes twice runs once, the first time.",
        nextRun: (when, zone) => `Next run: ${when} (your time, ${zone})`,
        ran: (when) => `Its time was ${when}. It does not run again.`,
        draft: "It runs on this schedule once it is published.",
        stopped:
          "The schedule stopped after repeated errors. Make the workflow a draft and publish it again to plan its next run.",
        unsaved: "Saving works out the next run anew.",
      },
      steps: {
        title: "Steps",
        text: (max) => `They run one after another, in this order. At most ${max} steps.`,
        list: "Steps",
        empty: "No steps yet. Add the first one.",
        emptyList: "No steps here yet.",
        add: "Add step",
        type: {
          send_message: "Send a message",
          send_buttons: "Send a message with buttons",
          form: "Collect answers in a form",
          delay: "Wait",
          condition: "Continue only if",
          add_reaction: "React to the message",
          add_to_channel: "Add to a channel",
          web_request: "Send a web request",
          branch: "Branch",
        },
        notAllowed: {
          needs_message: "Only for a trigger with a message",
          too_deep: "A branch inside a branch holds no further branch",
        },
        requestsFull: (max) => `A workflow sends at most ${max} web requests.`,
        number: (position) => `Step ${position}`,
        actions: (position) => `Actions for step ${position}`,
        moveUp: "Move up",
        moveDown: "Move down",
        moveTo: "Move to …",
        moveTargets: {
          branch: (name, step) => (step === null ? `Branch “${name}”` : `Branch “${name}” of step ${step}`),
          otherwise: (step) => (step === null ? "Otherwise" : `Otherwise of step ${step}`),
          around: (step) => `Out of the branch, after step ${step}`,
        },
        remove: "Remove",
        removeConfirm: {
          title: (position) => `Remove step ${position}?`,
          text: "It is gone once you save.",
          branchText: (count) =>
            count === 0
              ? "It holds no steps. It is gone once you save."
              : plural.select(count) === "one"
                ? `The ${count} step it holds goes with it. Both are gone once you save.`
                : `The ${count} steps it holds go with it. They are gone once you save.`,
          confirm: "Remove",
        },
        problem: "Incomplete or wrong. Open it to see what is missing.",
        misplaced: (variables) => `Uses what is not available at this place: ${list.format(variables)}.`,
        tooDeep: "A branch inside a branch holds no further branch. Move this step out.",
        limitReached: (max) => `A workflow has at most ${max} steps.`,
        inBranch: (name) => `Steps of “${name}”`,
        inOtherwise: "Steps of otherwise",
      },
      branch: {
        label: "Branches",
        hint: (max) =>
          `The first branch whose conditions all hold runs its steps; if none does, otherwise runs. Then the run goes on after this step. At most ${max} branches.`,
        heading: (position, name) => (name === "" ? `Branch ${position}` : name),
        defaultName: (position) => `Branch ${position}`,
        name: (position) => `Name of branch ${position}`,
        nameRequired: "Give the branch a name.",
        tooLong: (max) => `At most ${max} characters.`,
        conditions: "If all of these hold",
        conditionsHint: (max) =>
          `The branch runs only if all of them hold; if not, the next branch is tried. At most ${max}. Texts are compared without regard to case.`,
        conditionList: (name) => `Conditions of “${name}”`,
        conditionsFull: (max) => `A branch has at most ${max} conditions.`,
        actions: (position) => `Actions for branch ${position}`,
        moveUp: "Move up",
        moveDown: "Move down",
        remove: "Remove branch",
        removeConfirm: {
          title: (name) => `Remove the branch “${name}”?`,
          text: (count) =>
            count === 0
              ? "It holds no steps. It is gone once you save."
              : plural.select(count) === "one"
                ? `The ${count} step it holds goes with it. Both are gone once you save.`
                : `The ${count} steps it holds go with it. They are gone once you save.`,
          confirm: "Remove",
        },
        add: "Add branch",
        full: (max) => `A step has at most ${max} branches.`,
        tooFew: (min) => `A branch step needs at least ${min} branches.`,
        otherwise: "Otherwise",
        otherwiseHint: "Runs when no branch holds. It may stay empty.",
        summary: {
          comparison: (variable, operator, value) =>
            value === null ? `${variable} ${operator}` : `${variable} ${operator} ${value}`,
          text: (value) => `“${value}”`,
          channel: (name) => `#${name}`,
          someChannel: "a channel",
          someMember: "a member",
          someVariable: "a variable",
          all: (comparisons) => `If ${list.format(comparisons)}`,
          none: "No condition yet",
        },
      },
      sendMessage: {
        to: "Send to",
        chooseDestination: "Choose where it goes",
        runChannel: "The channel the run starts in",
        thread: "In the thread of the message",
        channel: "Another channel",
        member: "A member, as a direct message",
        variable: (label) => `${label}, as a direct message`,
        channelVariable: (label) => `${label}, as a channel`,
        channelLabel: "Channel",
        chooseChannel: "Choose a channel",
        hiddenChannel: "A channel you cannot see",
        memberLabel: "Member",
        noMembers: "Nobody else is in the space.",
        text: "Message",
        textHint:
          "Markdown as in messages. {{name}} stands for a variable; \\{{ writes two braces as text. @channel and @here address everybody if the workflow may.",
        insert: "Insert variable",
        variables: "Available variables",
        types: { member: "Member", channel: "Channel", time: "Time", text: "Text" },
        textInvalid: "A placeholder names no variable that is available at this step.",
        channelInvalid: "This channel no longer exists, is archived, or you may not add the bot to it.",
        memberInvalid: "This member is no longer active.",
        variableInvalid: "This variable holds neither a member nor a channel.",
        threadInvalid: "This trigger has no message whose thread a reply could go into.",
        tooLong: (max) => `At most ${max} characters.`,
      },
      sendButtons: {
        key: "Key",
        keyHint: (button, member) => `Names the step's variables for the steps after it: ${button} and ${member}.`,
        keyInvalid:
          "Lower case letters, digits and underscores, starting with a letter; each key only once in the workflow.",
        buttons: "Buttons",
        buttonsHint: (max) => `At most ${max}, in this order. The first choice decides.`,
        buttonsList: "Buttons of the step",
        buttonLabel: (position) => `Label of button ${position}`,
        buttonStyle: (position) => `Look of button ${position}`,
        buttonActions: (position) => `Actions for button ${position}`,
        styles: { plain: "Plain", primary: "Primary", danger: "Danger" },
        add: "Add button",
        moveUp: "Move up",
        moveDown: "Move down",
        remove: "Remove",
        full: (max) => `A step has at most ${max} buttons.`,
        buttonsRequired: "At least one button.",
        labelInvalid: "Each label only once.",
        tooLong: (max) => `At most ${max} characters.`,
        choosers: "Who may choose",
        chooserKinds: {
          everyone: "Everybody in the conversation",
          starter: "Whoever started the run",
          members: "Certain members",
        },
        chooserDirect: "In a direct message, the person it goes to chooses.",
        chooserReset: "Let that person choose",
        chooserMembers: "Members",
        chooserVariables: "Members from variables",
        noVariables: "No variable with a member is available at this step.",
        choosersCount: (count, max) => `${count} of ${max} chosen`,
        choosersFull: (max) => `At most ${max} members and variables together.`,
        choosersRequired: "Choose at least one member or variable.",
        choosersInvalid: "A member is no longer active, or a variable holds no member.",
        starterInvalid: "With this trigger, no person starts the run.",
        expiry: "Open for",
        expiryHint: "Then the buttons expire, and the run ends as expired.",
        expiryInvalid: "Between one hour and 30 days.",
        hours: (hours) =>
          hours % 24 !== 0
            ? plural.select(hours) === "one"
              ? `${hours} hour`
              : `${hours} hours`
            : plural.select(hours / 24) === "one"
              ? `${hours / 24} day`
              : `${hours / 24} days`,
      },
      formStep: {
        keyHint: (answer, member) =>
          `Names the step's variables for the steps after it: ${answer} for an answer, ${member} for whoever filled it in.`,
        start:
          "As the first step, the form opens when somebody starts the workflow; it is not sent as a message. Anywhere else it sends a message with a button that opens it.",
        title: "Title",
        titleHint: "Stands above the form and in its message.",
        intro: "Introduction",
        introHint: "Stands below the title.",
        optional: "optional",
        fields: "Fields",
        fieldsHint: (max) => `At most ${max}, in this order.`,
        fieldsList: "Fields of the form",
        fieldsRequired: "At least one field.",
        field: (position) => `Field ${position}`,
        fieldLabel: "Label",
        fieldKey: "Key",
        fieldKeyHint: (variable) => `The answer is in ${variable}.`,
        fieldKeyInvalid:
          "Lower case letters, digits and underscores, starting with a letter; each key only once in the form, and not “member”.",
        fieldType: "Type",
        fieldHint: "Hint",
        fieldRequired: "Must be filled in",
        fieldActions: (position) => `Actions for field ${position}`,
        types: {
          text: "Text",
          long_text: "Long text",
          select: "Choice",
          checkbox: "Checkbox",
          date: "Date",
          member: "Member",
          channel: "Channel",
        },
        options: "Options",
        optionsHint: (min, max) => `${min} to ${max}, each only once.`,
        option: (field, position) => `Option ${position} of field ${field}`,
        removeOption: (field, position) => `Remove option ${position} of field ${field}`,
        addOption: "Add option",
        optionsTooShort: (min) => `At least ${min} options.`,
        optionsFull: (max) => `At most ${max} options.`,
        optionInvalid: "Each option only once.",
        add: "Add field",
        moveUp: "Move up",
        moveDown: "Move down",
        remove: "Remove",
        full: (max) => `A form has at most ${max} fields.`,
        tooLong: (max) => `At most ${max} characters.`,
        buttonLabel: "Label of the button",
        buttonLabelHint: (fallback) => `The button in the message opens the form. Without a label: “${fallback}”.`,
        fillers: "Who may fill it in",
        fillersDirect: "In a direct message, the person it goes to fills it in.",
        fillersReset: "Let that person fill it in",
        expiryHint: "Then the form takes nothing any more, and the run ends as expired.",
      },
      delay: {
        label: "Wait for",
        amount: "Number",
        unit: "Unit",
        chooseUnit: "Choose a unit",
        units: { minutes: "Minutes", hours: "Hours", days: "Days" },
        hint: (max) =>
          `From one minute to ${max} days. The run then goes on with the next step, which checks what it needs at that moment.`,
        invalid: (max) => `Between one minute and ${max} days.`,
      },
      condition: {
        label: "Conditions",
        hint: (max) =>
          `All of them must hold, or the run stops here. At most ${max}. Texts are compared without regard to case.`,
        list: "Conditions of the step",
        empty: "No condition yet.",
        add: "Add condition",
        full: (max) => `A step has at most ${max} conditions.`,
        required: "Add at least one condition.",
        variable: (position) => `Variable of condition ${position}`,
        operator: (position) => `Comparison of condition ${position}`,
        value: (position) => `Value of condition ${position}`,
        channel: (position) => `Channel of condition ${position}`,
        member: (position) => `Member of condition ${position}`,
        remove: (position) => `Remove condition ${position}`,
        chooseVariable: "Choose a variable",
        chooseChannel: "Choose a channel",
        operators: {
          equals: "equals",
          not_equals: "does not equal",
          contains: "contains",
          not_contains: "does not contain",
          starts_with: "starts with",
          ends_with: "ends with",
          is_empty: "is empty",
          is_not_empty: "is not empty",
          is: "is",
          is_not: "is not",
        },
        variableInvalid: "This variable is not available at this step, or it cannot be compared.",
        operatorInvalid: "This comparison does not fit the variable.",
        memberInvalid: "This member is no longer active.",
        channelInvalid: "This channel no longer exists, or you cannot see it.",
        tooLong: (max) => `At most ${max} characters.`,
      },
      reaction: {
        emoji: "Emoji",
        hint: "The bot reacts with it to the message that started the run.",
        noEmoji: "No emoji chosen yet.",
        chooseEmoji: "Choose emoji",
        changeEmoji: "Change emoji",
        emojiInvalid: "Please choose exactly one emoji.",
        needsMessage:
          "Only a trigger with a message has a message to react to: a message with a keyword or a reaction.",
      },
      addToChannel: {
        who: "Whom",
        chooseWho: "Choose whom",
        member: "A member",
        memberLabel: "Member",
        memberInvalid: "This member is no longer active, is a guest or is the bot itself.",
        variableInvalid: "This variable holds no member.",
        where: "To",
        whereHint: "The bot joins another channel when the workflow is published.",
        chooseWhere: "Choose the channel",
        runChannel: "The channel the run starts in",
        channel: "Another channel",
        channelLabel: "Channel",
        chooseChannel: "Choose a channel",
      },
      summary: {
        runChannel: "Send a message to the channel of the run",
        thread: "Reply in the thread of the message",
        channel: (name) => `Send a message to #${name}`,
        someChannel: "Send a message to another channel",
        member: (name) => `Send a direct message to ${name}`,
        someMember: "Send a direct message",
        variable: (label) => `Send a direct message to ${label}`,
        channelVariable: (label) => `Send a message to ${label}`,
        nowhere: "Send a message",
      },
      summaryButtons: {
        runChannel: "Ask with buttons in the channel of the run",
        thread: "Ask with buttons in the thread of the message",
        channel: (name) => `Ask with buttons in #${name}`,
        someChannel: "Ask with buttons in another channel",
        member: (name) => `Ask ${name} with buttons in a direct message`,
        someMember: "Ask with buttons in a direct message",
        variable: (label) => `Ask ${label} with buttons in a direct message`,
        channelVariable: (label) => `Ask with buttons in ${label}`,
        nowhere: "Send a message with buttons",
      },
      summaryForm: {
        runChannel: "Send a form to the channel of the run",
        thread: "Send a form to the thread of the message",
        channel: (name) => `Send a form to #${name}`,
        someChannel: "Send a form to another channel",
        member: (name) => `Send a form to ${name} in a direct message`,
        someMember: "Send a form in a direct message",
        variable: (label) => `Send a form to ${label} in a direct message`,
        channelVariable: (label) => `Send a form to ${label}`,
        nowhere: "Collect answers in a form",
      },
      summaryFormStart: (title) => `Form at the start: ${title}`,
      summaryFormStartUntitled: "Form at the start",
      summaryOther: {
        delay: (amount, unit) =>
          unit === "minutes"
            ? plural.select(amount) === "one"
              ? `Wait ${amount} minute`
              : `Wait ${amount} minutes`
            : unit === "hours"
              ? plural.select(amount) === "one"
                ? `Wait ${amount} hour`
                : `Wait ${amount} hours`
              : plural.select(amount) === "one"
                ? `Wait ${amount} day`
                : `Wait ${amount} days`,
        delayUnset: "Wait",
        condition: (count) =>
          count === 0
            ? "Continue only if"
            : plural.select(count) === "one"
              ? "Continue only if a condition holds"
              : `Continue only if ${count} conditions hold`,
        branch: (count) =>
          plural.select(count) === "one"
            ? `Branch: ${count} branch and otherwise`
            : `Branch: ${count} branches and otherwise`,
        reaction: (emoji) => `React with ${emoji}`,
        reactionUnset: "React to the message",
        add: (member, channel) => `Add ${member} to ${channel}`,
        someMember: "a member",
        runChannel: "the channel of the run",
        channel: (name) => `#${name}`,
        someChannel: "another channel",
      },
      stepVariables: {
        button: (key) => `the button chosen in “${key}”`,
        member: (key) => `whoever chose in “${key}”`,
        answer: (key, label) => `the answer “${label}” in “${key}”`,
        filler: (key) => `whoever filled in “${key}”`,
        output: (key, name) => `the answer “${name}” of “${key}”`,
      },
      stepVariableNames: {
        button: (key) => `Chosen button (${key})`,
        member: (key) => `Who chose (${key})`,
        answer: (key, label) => `${label} (${key})`,
        filler: (key) => `Who filled it in (${key})`,
        output: (key, name) => `Answer “${name}” (${key})`,
      },
      webRequestSummary: {
        to: (host) => `Web request to ${host}`,
        nowhere: "Send a web request",
      },
      webRequest: {
        url: "Address",
        urlHint: (seconds) =>
          `Nacho sends a signed POST with JSON and waits at most ${seconds} seconds for the answer. Any status from 200 to 299 counts.`,
        urlInvalid: "Please enter an address with http:// or https://, without credentials and without #.",
        urlNotAllowed: "Nacho may not call this address, for example because it is in the internal network.",
        data: "Data",
        dataHint:
          "Sent under data, each value as text. {{name}} stands for a variable: a member and a channel as their ID, a time in UTC.",
        dataEmpty: "No data. The call still names the workflow, the run, the step, the space and the channel.",
        dataKey: (position) => `Key ${position}`,
        dataText: (position) => `Value ${position}`,
        dataKeyInvalid: "Letters, digits, _ and -, starting with a letter, and each key only once.",
        dataTextInvalid: "A placeholder names no variable that is available at this step.",
        addData: "Add field",
        removeData: (position) => `Remove field ${position}`,
        dataFull: (max) => `At most ${max} fields.`,
        outputs: "Outputs",
        outputsHint:
          "Keys Nacho reads from an answer that is a JSON object. A text, a number or a boolean becomes a text variable of the steps after it; a missing key leaves it empty.",
        outputsEmpty: "No outputs.",
        output: (position) => `Output ${position}`,
        outputInvalid: "Lower case letters, digits and _, starting with a letter, and each name only once.",
        addOutput: "Add output",
        removeOutput: (position) => `Remove output ${position}`,
        outputsFull: (max) => `At most ${max} outputs.`,
        key: "Key of the step",
        keyHint: (example) => `Names the variables of its outputs, such as ${example}.`,
        keyInvalid: "Lower case letters, digits and _, starting with a letter, and only once in a workflow.",
        tooLong: (max) => `At most ${max} characters.`,
      },
      secret: {
        title: "Secret",
        text: "Every web request of the workflow is signed with its secret. A new one replaces the old one at once.",
        none: "It gets a secret as soon as you save its first web request.",
        button: "New secret",
        confirmTitle: "Create a new secret?",
        confirmText:
          "From now on, Nacho signs every web request with the new secret. Store it right away with the systems the workflow calls.",
        confirm: "New secret",
        failed: "No new secret was created",
        dialogTitle: "The secret of the workflow",
        dialogDescription: "It is shown only now.",
        createdTitle: "The secret of the workflow",
        reissuedTitle: "The new secret",
        warning:
          "Store the secret now with the systems the workflow calls. It cannot be shown again later; then only a new one helps.",
        reissuedWarning: "Store the new secret now with the systems the workflow calls. The old one no longer counts.",
        signature:
          "Every call carries the headers X-Nacho-Timestamp, X-Nacho-Request-Id and X-Nacho-Signature: v1= and HMAC-SHA256 with this secret over “v1:”, the timestamp, “:” and the body, in hexadecimal. Reject calls whose timestamp is more than five minutes off. An attempt that comes again carries the same run and step in the body: do what it asks only once, and answer it as you answered the first time. Go by the body, which the signature covers, not by the header X-Nacho-Request-Id.",
        label: "Secret",
        copy: "Copy",
        copied: "Secret copied",
        copyFailed: "Copying was not possible. Select the secret and copy it by hand.",
        done: "Done",
      },
      variables: {
        "trigger.member": "whoever started the run",
        "trigger.channel": "the channel of the run",
        "trigger.time": "when the run started",
        "workflow.name": "the name of the workflow",
        "trigger.message.author": "whoever wrote the message",
        "trigger.message.text": "the text of the message",
        "trigger.message.link": "the link to the message",
        "trigger.emoji": "the emoji",
      },
      dataVariable: (key) => `“${key}” from the call`,
      dataVariableName: (key) => `“${key}” from the call`,
      triggerMember: {
        message_posted: "whoever wrote the message",
        reaction_added: "whoever reacted",
        member_joined: "whoever joined",
      },
      triggerTime: {
        schedule: "the planned time of the run",
      },
      variableNames: {
        "trigger.member": "Whoever started the run",
        "trigger.channel": "Channel of the run",
        "trigger.time": "Start of the run",
        "workflow.name": "Name of the workflow",
        "trigger.message.author": "Whoever wrote the message",
        "trigger.message.text": "Text of the message",
        "trigger.message.link": "Link to the message",
        "trigger.emoji": "Emoji of the reaction",
      },
      triggerMemberNames: {
        message_posted: "Whoever wrote the message",
        reaction_added: "Whoever reacted",
        member_joined: "Whoever joined",
      },
      triggerTimeNames: {
        schedule: "Planned time of the run",
      },
      save: "Save",
      saving: "Saving …",
      saved: "Workflow saved",
      unsaved: "Unsaved changes",
      unsavedPublish: "Unsaved changes. Save them before you publish.",
      invalid: "Not saved: correct what is marked above.",
      state: "State",
      publish: "Publish",
      unpublish: "Make a draft",
      published: "Workflow published",
      unpublished: "The workflow is a draft again",
      notEditable:
        "It cannot be edited here, because this version does not know everything it holds. If the server was just updated, reload the page.",
      publishInvalid: "Not published: complete what is marked below.",
      postingRestricted:
        "This workflow posts in a channel in which only certain people may post, and you are not one of them.",
      publishFailed: "Not published",
      unpublishFailed: "The workflow was not made a draft",
      remove: {
        title: "Remove workflow",
        text: "Switches it off in every channel and cancels its runs that have not ended. Its bot and what it wrote stay.",
        button: "Remove workflow",
        confirmTitle: (name) => `Remove ${name}?`,
        confirmText: (channels) =>
          channels === 0
            ? "Its runs that have not ended are cancelled. Its bot and what it wrote stay."
            : plural.select(channels) === "one"
              ? `It is switched off in ${channels} channel, and its runs that have not ended are cancelled. Its bot and what it wrote stay.`
              : `It is switched off in ${channels} channels, and its runs that have not ended are cancelled. Its bot and what it wrote stay.`,
        confirm: "Remove",
        removed: (name) => `${name} removed`,
        failed: "The workflow was not removed",
      },
    },
    channels: {
      title: "Channels",
      text: (max) => `Where it runs. Switching it on lets its bot into the channel. At most ${max} channels.`,
      list: "Channels of this workflow",
      empty: "Not switched on in any channel yet.",
      hidden: (count) =>
        plural.select(count) === "one"
          ? `Also switched on in ${count} private channel you do not belong to.`
          : `Also switched on in ${count} private channels you do not belong to.`,
      activatedBy: (name, date) => `Switched on by ${name} on ${date}`,
      unknownChannel: "A channel",
      channel: "Channel",
      choose: "Choose a channel",
      none: "You belong to no other channel that takes a workflow.",
      activate: "Switch on",
      deactivate: "Switch off",
      activated: (name) => `Switched on in #${name}`,
      deactivated: "Switched off",
      activateFailed: "Not switched on",
      deactivateFailed: "Not switched off",
      limitReached: (perWorkflow, perChannel) =>
        `A limit has been reached: a workflow is switched on in at most ${perWorkflow} channels, a channel has at most ${perChannel} workflows.`,
      full: (max) => `It is switched on in ${max} channels, which is the most.`,
      confirm: {
        title: (channel) => `Switch it on in #${channel}?`,
        text: (bot) =>
          `Its bot ${bot} joins the channel if it is not there yet. It stays there when the workflow is switched off.`,
        calls: (hosts) => `Its runs send data to ${list.format(hosts)}.`,
        messageText: "The text of messages goes along.",
        confirm: "Switch on",
      },
      noAddress: "No address: it was switched on with another trigger, or the trigger changed since.",
      readdress: "New address",
      readdressLabel: (channel) => `New address for ${channel}`,
      readdressFailed: "No new address",
      readdressConfirm: {
        title: (channel) => `New address for #${channel}?`,
        text: "The current address stops working at once. Whoever uses it needs the new one.",
        textFirst: "Whoever knows the address starts the workflow in this channel.",
        confirm: "New address",
      },
    },
    address: {
      title: (channel) => `The address for #${channel}`,
      warning:
        "Copy the address now. It cannot be shown again later. Whoever knows it starts the workflow in this channel.",
      label: "Address",
      copy: "Copy",
      copied: "Address copied",
      copyFailed: "Copying was not possible. Select the address and copy it by hand.",
      example: "Example",
      exampleHint:
        "A POST with one JSON object whose values are texts. Members and channels go in by their IDs, the type email address by a member's address. The example takes you and this channel, so it runs as it is. The header Idempotency-Key keeps a repeated call from starting a second run.",
      sampleText: "Hello",
      copyExample: "Copy example",
      exampleCopied: "Example copied",
      done: "Done",
      leave: {
        title: "Address not copied yet",
        text: "The address cannot be shown again later. If you leave this page, it is gone, and only a new address helps.",
        confirm: "Leave",
        cancel: "Stay",
      },
    },
    runs: {
      title: "Runs",
      text: "The history, newest first. It shows what each step came to, never what was sent; a run goes 30 days after it ended.",
      list: "Runs of this workflow",
      filter: "State",
      all: "All",
      refresh: "Refresh",
      empty: "No runs yet.",
      emptyFiltered: "No runs in this state.",
      capped: (count) =>
        plural.select(count) === "one"
          ? `In the last 24 hours, ${count} run did not start because too many had not ended.`
          : `In the last 24 hours, ${count} runs did not start because too many had not ended.`,
      state: {
        queued: "Queued",
        running: "Running",
        waiting: "Waiting",
        succeeded: "Succeeded",
        failed: "Failed",
        cancelled: "Cancelled",
        expired: "Expired",
        stopped: "Stopped",
      },
      waiting: "Waits for an answer",
      filledBy: (name) => `Filled in by ${name}`,
      waitingUntil: (time) => `Waits until ${time}`,
      stopped: "Stopped at a condition that did not hold",
      stoppedAt: (step) => `Stopped at ${step}: its condition did not hold`,
      waitingLink: "Go to the message",
      hiddenChannel: "A private channel",
      unknownChannel: "A channel",
      startedBy: (name) => `Started by ${name}`,
      startedByNobody: "Started on its own",
      startedByHidden: "Started in a channel you do not belong to",
      details: (time) => `Run of ${time}`,
      steps: "Steps of the run",
      noSteps: "No step has run yet.",
      stepRemoved: "A step the workflow no longer has",
      step: (position, within) => (within === null ? `step ${position}` : `step ${position} ${within}`),
      stepTitle: (position, within) => (within === null ? `Step ${position}` : `Step ${position} ${within}`),
      within: {
        branch: (name) => `in “${name}”`,
        numbered: (position) => `in branch ${position}`,
        otherwise: "in otherwise",
        around: (within, outer) => `${within} ${outer}`,
      },
      took: (name) => `Took “${name}”`,
      tookNumbered: (position) => `Took branch ${position}`,
      tookOtherwise: "Took otherwise",
      outcome: { succeeded: "Done", failed: "Failed", expired: "Expired", stopped: "Did not hold" },
      failure: {
        bot_gone: "The bot of the workflow was no longer a member of the space.",
        no_access: "The bot did not belong to the conversation, or it was gone.",
        archived: "The channel was archived.",
        posting_restricted: "Only certain people may post in the channel, and the bot is not named there.",
        mention_not_allowed: "The text addresses everybody or a large group, and the workflow may not do that.",
        recipient_gone: "The member the direct message was for, or who was to be added, was no longer active.",
        thread_gone: "The message whose thread the reply was for was gone.",
        message_gone: "The message to react to had been deleted.",
        invalid:
          "The step could not run as it stands, for example because its text was empty once the variables were filled in.",
        limit_exceeded:
          "It went beyond a limit: the text was longer than a message once the variables were filled in, or the workflow has more steps, web requests or nested branches than one run may have.",
        invalid_input:
          "A member or a channel from the call led nowhere: it is not here, it is not active, or it was left out.",
        request_failed:
          "The web request did not arrive or was refused: no status from 200 to 299, also after trying again, an address Nacho may not call, or a secret that can no longer be opened.",
        error: "The server could not run the step.",
      },
      call: (status, duration) => `Answer ${status} after ${duration}`,
      noAnswer: (duration) => `No answer after ${duration}`,
      failedAt: (step, reason) => `${step} failed: ${reason}`,
      failedStep: (reason) => `A step failed: ${reason}`,
      cancel: "Cancel",
      cancelConfirm: {
        title: "Cancel this run?",
        text: "It starts no further step. What it has done stays, and a step under way can still send, react or add somebody.",
        confirm: "Cancel run",
        cancel: "Keep it running",
      },
      cancelled: "Run cancelled",
      alreadyEnded: "The run had already ended. It now shows how it ended.",
      cancelFailed: "The run was not cancelled",
    },
    channelDialog: {
      title: (name) => `Workflows in #${name}`,
      description:
        "What runs in this channel. Those that start by hand start from the composer, with the lightning button.",
      list: "Workflows of this channel",
      empty: "No workflow is switched on in this channel.",
      startable: "Starts from the composer",
      startableByPosters: "Started from the composer by those who may post here",
      notStartable: "Cannot be started at the moment",
      calls: (hosts) => `Sends data to ${list.format(hosts)}`,
      messageText: "Sends the text of messages along",
      edit: "Edit",
      editLabel: (name) => `Edit ${name}`,
      deactivate: "Switch off",
      deactivateLabel: (name) => `Switch off ${name}`,
      activateLabel: "Switch on a workflow",
      choose: "Choose a workflow",
      activate: "Switch on",
      noneLeft: "Every published workflow of this space is switched on here already.",
      archived: "This channel is archived: it takes no new workflow.",
      noPost: "Only those who may post in this channel switch workflows on here.",
    },
    start: {
      label: "Start a workflow",
      menu: "Workflows of this channel",
      started: (name) => `${name} started`,
    },
    answers: {
      title: "Form",
      description: "Fill in the form.",
      optional: "optional",
      chooseOption: "Please choose",
      noMembers: "Nobody else is in the space.",
      chooseChannel: "Choose a channel",
      start: "Start",
      starting: "Starting …",
      send: "Send",
      sending: "Sending …",
      sent: "Form sent",
      loading: "Loading the form …",
      closed: "This form takes nothing any more: somebody sent it already, or it expired or was closed.",
      changed: "The form no longer fits your answers. Close it and open it again.",
      tooLong: (max) => `At most ${max} characters.`,
      optionInvalid: "Choose one of the options.",
      dateInvalid: "A date such as 2026-12-24.",
      memberInvalid: "You cannot choose this member here.",
      channelInvalid: "You cannot choose this channel here.",
      checkboxRequired: "Must be ticked.",
      unknownType: "This version does not know this type of field. Reload the page.",
    },
  },
};
