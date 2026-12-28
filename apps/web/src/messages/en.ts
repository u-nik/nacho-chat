import type { Messages } from "./de";

const plural = new Intl.PluralRules("en");
const number = new Intl.NumberFormat("en");
const days = (count: number) => (plural.select(count) === "one" ? `${count} day` : `${count} days`);
const times = (count: number) => (plural.select(count) === "one" ? `${count} time` : `${count} times`);
const mentions = (count: number) => (plural.select(count) === "one" ? `${count} mention` : `${count} mentions`);
const members = (count: number) => (plural.select(count) === "one" ? `${count} member` : `${count} members`);
// Whoever is gone, with the role of the Space they had; `role` is empty for one of the roles every Space has.
const withRole = (name: string, role: string) => (role === "" ? name : `${name} with the role ${role}`);
const people = (count: number) => (plural.select(count) === "one" ? `${count} person` : `${count} people`);
const channels = (count: number) => (plural.select(count) === "one" ? `${count} channel` : `${count} channels`);
const manyMessages = (count: number) =>
  plural.select(count) === "one" ? `${number.format(count)} message` : `${number.format(count)} messages`;
// How far another person's clock is from one's own: "1 hour", "5 hours 30 minutes".
const clockDifference = (hours: number, minutes: number) =>
  [
    hours === 0 ? null : plural.select(hours) === "one" ? `${hours} hour` : `${hours} hours`,
    minutes === 0 ? null : plural.select(minutes) === "one" ? `${minutes} minute` : `${minutes} minutes`,
  ]
    .filter((part) => part !== null)
    .join(" ");
const privateChannels = (count: number) =>
  plural.select(count) === "one" ? `${count} private channel` : `${count} private channels`;
// What goes with a member who is removed or leaves: the private channels nobody else belongs to.
const deletesPrivateChannels = (count: number) =>
  plural.select(count) === "one"
    ? `This also deletes ${privateChannels(count)} that has no other member.`
    : `This also deletes ${privateChannels(count)} that have no other member.`;
// What can go with a member who is removed: the open invitations they created, by email and as links.
const revokesInvitations = (count: number) =>
  plural.select(count) === "one"
    ? `Also revoke ${count} open invitation this person created`
    : `Also revoke ${count} open invitations and links this person created`;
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
  switcher: {
    title: "Quick switcher",
    description: "Switch to a conversation, a person or another space.",
    open: "Jump to …",
    placeholder: "Search for a channel, person or space",
    results: "Destinations",
    empty: "Nothing found",
    searching: "Searching …",
    groups: {
      conversations: "Conversations",
      people: "People",
      channels: "More channels",
      spaces: "Spaces",
    },
    unread: (count) => `${count} unread`,
    mentions,
    directFailed: "The direct message was not opened",
  },
  roles: {
    owner: "Owner",
    admin: "Admin",
    member: "Member",
    guest: "Guest",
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
  roleEditor: {
    title: "Roles",
    description: "Who may what in this space.",
    builtIn: {
      title: "Built-in roles",
      text: "Every space has these four. They cannot be renamed or deleted.",
      hints: {
        owner: "May do everything, including what only owners may.",
        admin: "Has every permission except reading the audit log.",
        member: "What every member may. You decide some of it here.",
        guest: "Sees only their own conversations and who is in them.",
      },
    },
    own: {
      title: "Roles of this space",
      text: (max) =>
        `Up to ${max} roles in addition to the built-in ones. Everybody has exactly one role, and what it does not allow, they may not do, even if all members may.`,
      empty: "This space has no roles of its own yet.",
      readOnly: "Only owners create, change and delete them.",
    },
    people,
    nobody: "Nobody",
    create: "New role",
    page: {
      description: "What this role allows in this space.",
      descriptionNew: "A role of this space, with permissions of its own.",
      pending: "Loading the role …",
      back: "All roles",
      gone: "This role no longer exists.",
      showMembers: (count) => `Show ${people(count)} with this role`,
      nobody: "Nobody has this role.",
      give: "Give it in the member list",
      about: "About the role",
      name: "Name",
      nameHint: "Everybody in the space sees it, for example “Moderator”.",
      nameErrors: (max) => ({
        required: "Please fill in this field.",
        too_short: "Please fill in this field.",
        too_long: `At most ${max} characters.`,
        invalid: "This name contains characters that are not allowed.",
        reserved: "A built-in role is called that. Please choose another name.",
        not_allowed: "This name is not allowed.",
        taken: "There is already a role with this name.",
      }),
      descriptionLabel: "Description",
      tooLong: (max) => `At most ${max} characters.`,
      from: "Start with the permissions of",
      fromHint: "The new role is a copy: later changes to the other one do not reach it.",
      permissions: "Permissions",
      permissionsText: "What is switched off, whoever has the role may not do, even if all members may.",
      permissionsMember: "What everybody with the role Member may. Roles of this space have permissions of their own.",
      permissionsGuest: "What guests may, besides taking part in their own conversations.",
      guestsLock: "This applies only once members may use @channel and @here as well.",
      readOnly: "Only owners change the roles of a space. You see what this one allows.",
      fixed: {
        owner: "Owners have every permission. Nobody can change that.",
        admin: "What admins may is fixed. For less, create a role that starts with their permissions.",
      },
      switchLock: "You can only switch what your own role allows.",
      saved: (name) => `The role ${name} is saved`,
    },
    new: {
      title: "New role",
      submit: "Create role",
      submitting: "Creating …",
      created: (name) => `The role ${name} is created`,
      limitReached: (max) => `This space already has ${max} roles of its own. Delete one first.`,
    },
    confirmTake: {
      title: (name) => `Take permissions from ${name}?`,
      text: (count, permissions) =>
        `This affects ${people(count)}. No longer allowed from now on: ${list.format(permissions)}.`,
      confirm: "Take away and save",
    },
    delete: {
      action: "Delete role",
      title: (name) => `Delete the role ${name}?`,
      text: (count) =>
        count === 0
          ? "Nobody has this role. It cannot be brought back."
          : `This affects ${people(count)}. Whoever has the role becomes a plain member and may only do what all members may. The role cannot be brought back.`,
      confirm: "Delete role",
      done: (name) => `The role ${name} is deleted`,
      failed: "The role was not deleted",
    },
    saveFailed: "The role was not saved",
    duplicate: "Duplicate",
    ownersOnly: {
      title: "Only owners",
      text: "No role allows any of this. Whoever is to do it has to be an owner.",
      items: {
        deleteSpace: "Delete and restore the space",
        exportSpace: "Export the space",
        importWorkspace: "Import a workspace from Slack",
        retention: "Decide for how long messages are kept",
        cleanUpPrivateChannels: "Clean up private channels one does not belong to",
        openToApplications: "Open the space to connected applications",
        appointOwners: "Appoint and demote owners",
        editRoles: "Create, change and delete roles",
      },
    },
  },
  members: {
    title: "Members",
    description: "Who belongs to this space and which role each person has.",
    descriptionGuest: "Who shares a conversation with you.",
    filter: {
      label: "Role",
      all: "All roles",
      builtIn: "Built-in roles",
      own: "Roles of this space",
    },
    noGuests: "This space has no guests.",
    nobody: "Nobody has this role.",
    rolesFailed: "The roles of this space could not be loaded.",
    guestUntil: (date) => `Guest until ${date}`,
    you: "You",
    bot: "Bot",
    external: {
      of: (space) => `Member of the space ${space}`,
      unnamed: "Another space",
    },
    imported: "Imported",
    deletedAccount: "Deleted user",
    status: {
      active: "Active",
      deactivated: "Deactivated",
      removed: "Removed",
    },
    actionsFor: (name) => `Actions for ${name}`,
    role: "Role",
    roleLocks: {
      owners: "Only owners appoint owners.",
      guests: "Only whoever may manage guests changes who is a guest.",
      beyond: "Allows more than your own role.",
    },
    deactivate: "Deactivate",
    activate: "Reactivate",
    remove: "Remove from space",
    rename: "Your profile in this space",
    leave: "Leave space",
    confirmRemove: {
      title: (name) => `Remove ${name}?`,
      text: "The person loses access to this space immediately. Their messages stay.",
      privateChannels: deletesPrivateChannels,
      invitations: revokesInvitations,
      confirm: "Remove",
    },
    confirmLeave: {
      title: (space) => `Leave ${space}?`,
      text: "You lose access to this space. You can only come back with a new invitation.",
      privateChannels: deletesPrivateChannels,
      confirm: "Leave",
    },
    confirmDeactivate: {
      title: (name) => `Deactivate ${name}?`,
      text: "The person loses access to this space until somebody reactivates them.",
      privateChannels: (count) => `${privateChannels(count)} will have no active person left.`,
      confirm: "Deactivate",
    },
    confirmDemote: {
      title: (role) => `Lower your own role to ${role}?`,
      text: "You give up permissions in this space and cannot give them back to yourself.",
      confirm: "Lower my role",
    },
    confirmGuest: {
      title: (name) => `Make ${name} a guest?`,
      text: "The person leaves the main channel and from then on sees only the conversations they belong to and who is in them. They keep their other channels and direct messages.",
      confirm: "Make guest",
    },
    roleChanged: (name, role) => `${name} is now ${role}`,
    deactivated: (name) => `${name} is deactivated`,
    activated: (name) => `${name} is active again`,
    removed: "The member has been removed",
    left: (space) => `You have left ${space}`,
    renamed: "Your profile in this space is saved",
    roleFailed: "The role was not changed",
    statusFailed: "The status was not changed",
    removeFailed: "The member was not removed",
    leaveFailed: "You have not left the space",
    profile: {
      title: "Your profile in this space",
      description: (space) =>
        `This is how you appear in ${space}. Without a name or picture of your own here, the ones from your profile apply.`,
      displayName: "Display name",
      displayNameHint: "Your profile card shows the name of your account next to a different one.",
      memberTitle: "Title",
      memberTitleHint: "What you do here, for example “Design, Team Apollo”.",
      phone: "Phone",
      phoneHint: "Whoever sees your email address here sees this number as well.",
      picture: "Picture",
      pictureHint:
        "Shown next to your name in this space only, instead of your profile picture. Nacho crops it to a square.",
      colors: {
        title: "Colors",
        text: "Only you see them, and only in this space. Text stays readable on every color.",
        nacho: "Nacho",
        presets: {
          plum: "Plum",
          forest: "Forest",
          ocean: "Ocean",
          ember: "Ember",
          sand: "Sand",
          lagoon: "Lagoon",
          slate: "Slate",
          midnight: "Midnight",
          nightshade: "Nightshade",
        },
        custom: "Custom colors …",
        selected: "(selected)",
        failed: "The colors were not saved.",
      },
      customColors: {
        title: "Custom colors",
        description: "Four colors for this space. Nacho derives all others from them.",
        readable:
          "Text stays readable on every color: where a color would have too little contrast, Nacho adjusts the text.",
        fields: {
          navigation: "Navigation",
          selected: "Selected",
          accent: "Accent",
          background: "Background",
        },
        hints: {
          navigation: "Space rail and sidebar",
          selected: "The current entry in the sidebar",
          accent: "The main action, counters and highlights",
          background: "History, pages, cards and dialogs",
        },
        picker: (field) => `${field}: pick a color`,
        invalid: (example) => `A hex value such as ${example}.`,
        preview: "Preview",
        previewSpace: "Space",
        previewChannel: "general",
        previewOther: "random",
        previewAuthor: "Ada",
        previewMessage: "What do you think of this?",
        previewAction: "Send",
        shareCode: "Share code",
        shareHint: "The four colors in one line: copy your code, or paste somebody else's here.",
        codeInvalid: (example) => `A code of four colors such as ${example}.`,
        copy: "Copy code",
        copied: "Code copied",
        copyFailed: "The code was not copied",
        cancel: "Cancel",
        save: "Save",
        saving: "Saving …",
      },
    },
  },
  // The card behind a name and a picture (specification 3.3).
  profileCard: {
    open: (name) => `Show profile of ${name}`,
    label: (name) => `Profile of ${name}`,
    loading: "Loading the profile …",
    hidden: "You do not see more about this person.",
    former: "No longer in this space",
    accountName: (name) => `Account name: ${name}`,
    localTime: "Local time",
    localTimes: {
      same: (time) => `${time}, same time as you`,
      ahead: (time, hours, minutes) => `${time}, ${clockDifference(hours, minutes)} ahead of you`,
      behind: (time, hours, minutes) => `${time}, ${clockDifference(hours, minutes)} behind you`,
    },
    email: "Email address",
    phone: "Phone",
    memberSince: "Member since",
    message: "Message",
    mention: "Mention",
    edit: "Edit profile",
    manage: "Manage member",
    copyEmail: "Copy email address",
    emailCopied: "Email address copied",
    emailCopyFailed: "The email address was not copied",
  },
  customEmoji: {
    title: "Emoji",
    description: "The emoji of this space: everyone here uses them in messages and as reactions, with :name:.",
    list: "Emoji of this space",
    empty: "This space has no emoji of its own yet.",
    add: {
      open: "Add emoji",
      title: "Add emoji",
      description: "A picture and a name under which everyone in this space uses it.",
      picture: "Picture",
      choose: "Choose picture",
      change: "Choose another",
      preparing: "Reading …",
      previewAlt: "Preview of the emoji",
      pictureHint: ({ kilobytes, side, frames }) =>
        `PNG, JPEG, GIF or WebP. Nacho scales it down to at most ${side} × ${side} pixels. An animated GIF keeps moving if it has at most ${side} × ${side} pixels, ${frames} frames and ${kilobytes} KB.`,
      animationExceeds: (limits, { kilobytes, side, frames }) =>
        `This GIF cannot move as an emoji. It has ${list.format(
          limits.map(
            (limit) =>
              ({
                bytes: `more than ${kilobytes} KB`,
                side: `a side of more than ${side} pixels`,
                frames: `more than ${frames} frames`,
              })[limit],
          ),
        )}. You can add its first frame as a still emoji.`,
      useStill: "Use first frame",
      stillNote: "This emoji will stand still: only the first frame of the GIF is added.",
      imageErrors: {
        required: "Please choose a picture.",
        unreadable: "This file cannot be read as an image.",
        too_short: "This picture is not accepted.",
        too_long: "This picture is too large.",
        invalid: "This picture is not accepted.",
        reserved: "This picture is not accepted.",
        not_allowed: "This picture is not accepted.",
      },
      name: "Name",
      nameHint: (max) =>
        `Lowercase letters, digits, - and _, 2 to ${max} characters. Messages show the emoji as :name:.`,
      namePlaceholder: "e.g. party_parrot",
      nameErrors: (max) => ({
        required: "Please enter a name.",
        too_short: "At least 2 characters.",
        too_long: `At most ${max} characters.`,
        invalid: "Lowercase letters, digits, - and _ only.",
        reserved: "This name is reserved.",
        not_allowed: "This name is not allowed.",
        taken: "This space already has an emoji with this name.",
      }),
      submit: "Add",
      submitting: "Adding …",
      added: (name) => `:${name}: has been added`,
      limitReached: (max) => `A space has at most ${max} emoji. Remove another one first.`,
    },
    remove: {
      open: (name) => `Remove :${name}:`,
      confirm: {
        title: (name) => `Remove :${name}:?`,
        text: "Its name is free again afterwards. Messages and reactions that already use the emoji keep showing it; new ones cannot use it any more.",
        confirm: "Remove emoji",
      },
      done: (name) => `:${name}: has been removed`,
      failed: "The emoji was not removed",
    },
  },
  groups: {
    title: "Groups",
    description: "A group mentions everyone who belongs to it with one name.",
    list: "Groups of this space",
    empty: "There are no groups in this space yet.",
    failed: "The groups could not be loaded.",
    count: members,
    actionsFor: (handle) => `Actions for @${handle}`,
    handle: "Handle",
    handleHint: "This is how the group is mentioned, with @ in front: lowercase letters, digits and hyphens.",
    handlePlaceholder: "e.g. design-team",
    handleErrors: (max) => ({
      required: "Please enter a handle.",
      too_short: "This is too short.",
      too_long: `At most ${max} characters.`,
      invalid: "Lowercase letters, digits and hyphens only, and not hyphens alone.",
      reserved: "This handle is reserved. Please choose another one.",
      not_allowed: "This handle is not allowed.",
      taken: "There is already a group with this handle.",
    }),
    name: "Name",
    namePlaceholder: "e.g. Design team",
    descriptionLabel: "Description",
    descriptionHint: "What the group stands for. Everyone in the space sees it.",
    tooLong: (max) => `At most ${max} characters.`,
    create: {
      open: "Create group",
      title: "Create group",
      description: "You add members afterwards.",
      submit: "Create group",
      submitting: "Creating …",
      created: (handle) => `@${handle} has been created`,
      limitReached: (max) => `A space has at most ${max} groups. Delete another one first.`,
    },
    edit: {
      open: "Edit",
      title: (handle) => `Edit @${handle}`,
      description: "Messages then mention the group under its new handle.",
      saved: "Group saved",
    },
    delete: {
      open: "Delete",
      confirm: {
        title: (handle) => `Delete @${handle}?`,
        text: "Whoever the group mentioned in old messages stays mentioned; there it then appears only as text. This cannot be undone.",
        confirm: "Delete group",
      },
      done: (handle) => `@${handle} has been deleted`,
      failed: "The group was not deleted",
    },
    members: {
      open: "Members",
      title: (handle) => `Members of @${handle}`,
      description: "Who belongs to this group. Deactivated members stay in it but do not count.",
      empty: "The group has no members yet.",
      add: "Add",
      remove: (name) => `Remove ${name} from the group`,
      removed: (name) => `${name} no longer belongs to the group`,
      removeFailed: "The member was not removed",
      confirmRemove: {
        title: (name, handle) => `Remove ${name} from @${handle}?`,
        description: "Mentioning the group no longer reaches the person. Earlier messages stay as they are.",
        confirm: "Remove",
      },
      limitReached: (max) => `A group has at most ${max} members.`,
      adding: {
        title: "Add members",
        none: "All active members of the space already belong to the group.",
        guestLocked: "Guests belong to no group.",
        submit: (count) => (count === 0 ? "Add" : `Add ${members(count)}`),
        submitting: "Adding …",
        added: (count) => `${members(count)} added`,
        failed: "Not everyone was added",
      },
    },
  },
  invitations: {
    title: "Invitations",
    description: "Invite people by email or share a link.",
    limitReached: (perDay) =>
      `${perDay} invitations have already been sent in this space within the last 24 hours. More are possible once the oldest of them are a day old.`,
    email: {
      title: "Invite by email",
      text: (count) => `The person receives a link that is valid for ${days(count)} and only works with this address.`,
      label: "Email address",
      placeholder: "name@example.com",
      invalid: "Please enter a valid email address.",
      submit: "Invite",
      sent: (email) => `Invitation sent to ${email}`,
      guestNotInvited: "The guest was not invited: the server is being updated. Try again in a moment.",
      guestsLost: {
        title: "Nothing was sent",
        text: "You may no longer invite guests. The form now invites a member: check it and send it again.",
      },
      guestNotTakenBack:
        "The invitation was stored as one for a member and could not be taken back. Revoke it in the list.",
      role: "Invite as",
      roleHint: "A guest sees only the channels you choose for them and who belongs to them.",
      channels: "Channels",
      channelsHint: (max) => `The guest joins them, at most ${max}. No guest sees the main channel.`,
      channelSearch: "Search channels",
      channelSearchPlaceholder: "Part of the name",
      channelOptions: "Channels for the guest",
      channelsSelected: (count, max) => `${count} of ${max} selected`,
      channelsNone: "There is no channel you can invite a guest into.",
      channelsNoMatch: "No channel matches the search.",
      channelsSearching: "Searching channels …",
      channelErrors: (max) => ({
        required: "Please choose at least one channel.",
        too_short: "Please choose at least one channel.",
        too_long: `At most ${max} channels.`,
        invalid: "At least one of the channels is archived or no longer visible to you. Please choose again.",
        reserved: "At least one of the channels cannot be chosen. Please choose again.",
        not_allowed: "No guest sees the main channel. Please choose other channels.",
      }),
      until: "Guest until",
      untilHint:
        "Up to and including this day. After that the guest is deactivated. Without a date they stay until someone deactivates them.",
      untilInvalid: "Please choose today or a later day.",
    },
    link: {
      title: "Invitation link",
      text: "Anyone with the link can join until it expires, is used up or is revoked.",
      days: "Valid for (days)",
      daysInvalid: (min, max) => `Please enter a whole number from ${min} to ${max}.`,
      uses: "Maximum number of uses",
      usesHint: "Leave empty for unlimited.",
      usesInvalid: (min, max) => `Please enter a whole number from ${min} to ${max}, or leave it empty.`,
      submit: "Create link",
      disabled: "Invitation links are turned off for this space.",
      enable: "Turn on in settings",
      created: {
        title: "Your invitation link",
        warning: "Copy the link now. It cannot be shown again later.",
        label: "Invitation link",
        copy: "Copy",
        copied: "Link copied",
        copyFailed: "Copying was not possible. Select the link and copy it by hand.",
        done: "Done",
        missing: "The server did not return the link. Revoke the invitation and create a new one.",
        pending: "Copy the link above first, or confirm it with “Done”. A new link would replace it.",
        leave: {
          title: "Invitation link not copied yet",
          text: "The link cannot be shown again later. If you leave this page, it is gone.",
          confirm: "Leave",
          cancel: "Stay",
        },
      },
    },
    list: {
      title: "Open invitations",
      empty: "Nobody is invited at the moment.",
      link: "Invitation link",
      expires: (date) => `Valid until ${date}`,
      uses: (used, max) => (max === null ? `Used ${times(used)}` : `${used} of ${max} used`),
      channels,
      resend: "Send again",
      resent: "Invitation sent again",
      resendFailed: "The invitation was not sent again",
      revoke: "Revoke",
      revoked: "Invitation revoked",
      revokeFailed: "The invitation was not revoked",
      confirmRevoke: {
        title: "Revoke this invitation?",
        text: "The link stops working. Anyone who has already joined stays a member.",
        confirm: "Revoke",
      },
    },
  },
  settings: {
    title: "Settings",
    description: "Name, icon and rules of this space.",
    general: "General",
    name: "Name",
    icon: "Icon",
    slug: "Address",
    slugHint: "The address has been fixed since the space was created.",
    picture: "Picture as icon",
    pictureHint: "Takes precedence over the emoji. Nacho crops it to a square.",
    invitations: "Invitations",
    messages: "Messages",
    switches: {
      invitationLinksEnabled: {
        label: "Allow invitation links",
        hint: "When turned off, invitation links can neither be created nor accepted.",
      },
      linkPreviews: {
        label: "Previews of links",
        hint: "Nacho fetches the page behind the first three links of a message and shows its title, description and picture below it.",
      },
      membersMayConnectApps: {
        label: "Open this space to applications",
        hint: "Everybody but guests may then connect an application. Whoever provides it receives what it reads: everything its person can see here, private channels and direct messages included. While this is off, no application reaches this space.",
      },
    },
    applications: {
      title: "Connected applications",
      text: "An application, such as an AI assistant, that acts here as the member who connected it.",
      ownersOnly: "Only owners change this.",
    },
    usage: {
      title: "Members and guests",
      members: "Active members",
      guests: "Active guests",
    },
    storage: {
      title: "Storage",
      description: (days) =>
        `A deleted file stays in storage for another ${days} days. Once the files in use, or all files together, reach their limit, nobody can upload anything.`,
      used: "In use",
      of: (size, limit) => `${size} of ${limit}`,
      kept: "Kept after deletion",
      removedOn: (date) => `Removed for good on ${date}`,
      removedBetween: (first, last) => `Removed for good between ${first} and ${last}`,
      occupied: "All files together, with thumbnails",
    },
    search: {
      title: "Search",
      language: "Search language",
      languageHint:
        "The search stems words in this language: “report” then finds “reports” as well. After a change it takes a moment until older messages are found that way.",
      languages: { de: "German", en: "English" },
    },
    saved: "Settings saved",
    emoji: {
      title: "Emoji",
      text: "Add and remove the emoji of this space. Who may do that is up to their role.",
      open: "Manage emoji",
    },
    domains: {
      title: "Domains",
      text: "Everybody with a confirmed email address under one of these domains can join this space as a member, without an invitation. Only owners see and change this.",
      list: "Domains of this space",
      standing: { pending: "Not proven", proven: "Proven", missing: "Record missing", lapsed: "Lapsed" },
      explain: {
        pending:
          "Add this record to the DNS of the domain to prove that it is yours, then check it. Until then the domain lets nobody in.",
        proven: "Leave the record in the DNS: Nacho looks for it every day.",
        unchecked: (since) =>
          `Leave the record in the DNS. Nacho last found it on ${since} and has not been able to check it since. The domain still lets people in.`,
        missing: (since, lapses) =>
          `The record has been missing since ${since}. If it is not back by ${lapses}, the domain no longer lets anybody in.`,
        lapsed: (count) =>
          `The record was missing for ${days(count)}, so the domain no longer lets anybody in. Whoever joined stays a member. Add the record again, then check it.`,
      },
      record: {
        type: "Type",
        name: "Name",
        value: "Value",
        copyName: "Copy name",
        copyValue: "Copy value",
        nameCopied: "Name copied",
        valueCopied: "Value copied",
        copyFailed: "Copying did not work. Select the text and copy it yourself.",
      },
      check: "Check",
      checking: "Checking …",
      checkDomain: (domain) => `Check ${domain}`,
      checkFailed: "The domain was not checked",
      found: (domain) => `The record of ${domain} is there`,
      remarks: {
        missing: "The record was not found. It can take a few hours until a new record is visible everywhere.",
        no_answer: "The DNS gave no answer. Please try again later.",
      },
      add: {
        open: "Add domain",
        title: "Add a domain",
        description: (max) =>
          `You then get a record for its DNS that proves that the domain is yours. A space has at most ${max} domains.`,
        domain: "Domain",
        domainHint: "What comes after the @ in the addresses. Subdomains are not included.",
        domainPlaceholder: "example.com",
        problems: {
          required: "Please enter a domain.",
          too_short: "This is not a domain.",
          too_long: "This domain is too long.",
          invalid: "Please enter a domain such as example.com.",
          reserved: "This domain is reserved.",
          not_allowed: "Anybody can get an address under this domain, so it cannot open a space.",
          taken: "This space already has this domain.",
        },
        limitReached: (max) => `This space already has ${max} domains.`,
        submit: "Add",
        submitting: "Adding …",
      },
      remove: {
        open: "Remove",
        domain: (domain) => `Remove ${domain}`,
        failed: "The domain was not removed",
        done: (domain) => `${domain} is removed`,
        confirm: {
          title: (domain) => `Remove ${domain}?`,
          text: "Nobody can join through this domain any more. Whoever joined stays a member. If you add it again later, you prove it again with a new record.",
          confirm: "Remove domain",
        },
      },
    },
    roles: {
      title: "Roles",
      text: "What members and guests may in this space, and roles with permissions of their own.",
      open: "Open roles",
    },
    auditLog: {
      title: "Audit log",
      text: "Who changed members, roles, invitations, channels and settings, and when. Reading the log is not recorded in it.",
      open: "Open audit log",
    },
    import: {
      title: "Import from Slack",
      text: "Brings the history of a Slack workspace’s public channels into this space, with people, times and threads. The search finds it from then on.",
      open: "Open import",
    },
    export: {
      title: "Export",
      text: "A JSON file with settings, members and the audit log, with the public channels and the conversations you belong to, including their messages. Files appear as references. Every export is recorded in the audit log.",
      button: "Export space",
    },
    danger: {
      title: "Danger zone",
      deleteTitle: "Delete space",
      deleteText: (count) =>
        `Nobody can use the space afterwards. For ${days(count)} every owner can restore it, then it is removed for good.`,
      deleteButton: "Delete space …",
      dialog: {
        title: (name) => `Delete ${name}?`,
        text: (count) =>
          `All members lose access immediately, and all owners are told by email. After ${days(count)} the space is removed for good, with all messages and files.`,
        confirmLabel: (slug) => `To confirm, enter the address of the space: ${slug}`,
        confirm: "Delete space",
        deleting: "Deleting …",
      },
      deleted: (name) => `${name} is deleted`,
      deleteFailed: "The space was not deleted",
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
  webhooks: {
    title: (name) => `Webhooks in #${name}`,
    description: "Addresses a service posts to as a bot in this channel, with a single HTTP call.",
    empty: "This channel has no webhooks yet.",
    list: "Webhooks of this channel",
    create: "Create webhook",
    archived: "This channel is archived: it takes no new webhooks, and its webhooks post nothing.",
    noCreate: "Whoever may add others to this channel creates a webhook here.",
    noPost: "Only those who may post in this channel create webhooks here or give one a new address.",
    createdBy: (name, date) => `Created by ${name} on ${date}`,
    reissued: (date) => `Address replaced on ${date}`,
    revokedOn: (date) => `Revoked on ${date}`,
    state: { active: "Active", inactive: "Inactive", revoked: "Revoked" },
    inactive: {
      botRemoved: "Its bot was removed from the space: the webhook posts nothing anymore. Revoke it to free its place.",
      botAway: "The bot is no longer in this channel. Add it again, and the webhook posts again.",
    },
    mentionChannel: "@channel and @here",
    reissue: "New address",
    revoke: "Revoke",
    revoked: "Webhook revoked",
    revokeFailed: "The webhook was not revoked",
    reissueFailed: "The address was not replaced",
    confirmReissue: {
      title: (bot) => `New address for the webhook of ${bot}?`,
      text: "The current address stops working at once. The new one is shown once.",
      confirm: "Replace address",
    },
    confirmRevoke: {
      title: (bot) => `Revoke the webhook of ${bot}?`,
      text: "Its address stops working at once and for good. The bot and what it wrote stay.",
      confirm: "Revoke",
    },
    form: {
      bot: "Posts as",
      newBot: "New bot",
      name: "Name of the bot",
      nameHint: "Appears next to every message of the webhook. The bot then also appears under Integrations.",
      chooseHint: "The bot joins this channel with the webhook.",
      mentionChannel: "May use @channel and @here",
      mentionChannelHint: "Messages through the webhook may then address everybody in the channel at once.",
      submit: "Create webhook",
      submitting: "Creating …",
      back: "Back",
      limitReached: (webhooks, bots) =>
        `A limit has been reached: a channel has at most ${webhooks} webhooks, a space at most ${bots} bots.`,
    },
    created: {
      title: "The address of the webhook",
      warning:
        "Copy the address now. It cannot be shown again later. Whoever knows it posts into this channel as the bot.",
      label: "Address",
      copy: "Copy",
      copied: "Address copied",
      copyFailed: "Copying was not possible. Select the address and copy it by hand.",
      example: "Example",
      exampleText: "Hello from a webhook",
      exampleHint: "text is required; username and iconEmoji are optional and appear next to the bot.",
      copyExample: "Copy example",
      exampleCopied: "Example copied",
      done: "Done",
    },
  },
  weekdays: {
    monday: "Monday",
    tuesday: "Tuesday",
    wednesday: "Wednesday",
    thursday: "Thursday",
    friday: "Friday",
    saturday: "Saturday",
    sunday: "Sunday",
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
  sharedChannels: {
    title: "Shared channels",
    description:
      "The channels this space shares with other spaces, and the open invitations of other spaces into its channels.",
    channels: {
      title: "Shared channels",
      text: "Private channels you do not belong to are not listed.",
      empty: "This space shares no channel.",
      with: (space) => `Shared with ${space}`,
      since: (date) => `since ${date}`,
      origin: "Shared by this space",
      copy: "Invitation accepted",
      members,
      end: "End sharing",
    },
    invitations: {
      title: "Open invitations",
      text: (count) => `Links for one use, valid for ${days(count)}. Create a new one in the settings of a channel.`,
      empty: "No invitation is open.",
      validUntil: (date) => `Valid until ${date}`,
      revoke: "Revoke",
    },
  },
  imports: {
    title: "Import from Slack",
    description: "Bring the history of your public channels in Slack into this space.",
    start: {
      title: "Begin an import",
      text: "Nacho reads the export that Slack itself creates; there is no connection to Slack. Before anything appears in this space, you see what the export holds and choose from it.",
      steps: "How to get the export",
      slack:
        "In Slack, click “Admin” in the sidebar, then “Workspace settings”, “Security” and “Import & export data”. Only people who manage the workspace can do this.",
      range:
        "On the “Export” tab, choose the date range and click “Start Export”. Slack sends you an email once the export is ready.",
      download:
        "Download the ZIP file through the link in that email and choose it here just as it is: you do not have to unpack it.",
      scope:
        "Public channels are imported with their messages, threads, reactions and pinned messages. Private channels and direct messages stay in Slack, and of files only the name remains. Nobody is notified.",
      file: "Export",
      choose: "Choose ZIP file",
      hint: (size, perDay, keptDays) =>
        `At most ${size}. Nacho deletes the file as soon as the import has ended, after ${days(keptDays)} at the latest. A space begins at most ${perDay} imports a day.`,
      problem: (problem, size) =>
        ({
          not_zip: "This is not a ZIP file.",
          empty: "This file is empty.",
          too_large: `This file is larger than ${size}.`,
        })[problem],
    },
    upload: {
      title: "The export is being uploaded",
      text: "Keep this tab open until the file has arrived. Meanwhile, you can go on elsewhere in Nacho.",
      progress: (percent) => `${percent}% uploaded`,
      confirming: "The file has arrived and is being handed over …",
      failed: (reason) => `The upload broke off: ${reason}`,
      retry: "Upload again",
      elsewhere: {
        title: "This import is waiting for its file",
        text: (name) =>
          `${name} started it. The file is being uploaded in another tab, or the upload broke off. In that case, cancel the import and begin again.`,
      },
    },
    working: {
      checking: {
        title: "Nacho is looking through the export",
        text: "Nothing in this space changes meanwhile. You can leave the page; afterwards you choose the channels here.",
      },
      importing: {
        title: "The import is running",
        text: "The channels appear together once all of them are finished; until then, nobody sees them. You can leave the page and get an email when the import has ended.",
      },
      cancelling: {
        title: "The import is being undone",
        text: "Nacho removes what was already written. Afterwards the space is as it was before.",
      },
      progress: (percent) => `${percent}%`,
    },
    preview: {
      title: "What the export holds",
      text: "Nothing is imported yet. Choose the channels, and change their names if you like.",
      kept: {
        title: "Imported channels keep their messages",
        text: "This space has a period after which it deletes messages in channels. It does not apply to the channels you import: each of them keeps its messages forever, until an owner sets another period in the settings of the channel, under “Retention”.",
      },
      channels: {
        title: "Channels",
        text: "Every chosen channel is created new and public, at first with you as its only member. If its name is taken here, it gets the ending “-slack”.",
        filter: "Filter channels",
        all: "Choose all",
        none: "Choose none",
        chosen: (count, total) => `${number.format(count)} of ${number.format(total)} chosen`,
        choose: (name) => `Import #${name}`,
        name: (name) => `Name of #${name} in this space`,
        messages: manyMessages,
        empty: "no messages",
        archived: "archived",
        noMatch: "No channel matches the filter.",
        problems: (count) =>
          plural.select(count) === "one"
            ? `The name of ${count} channel does not work like this.`
            : `The names of ${count} channels do not work like this.`,
        showAll: "Show all channels",
        problem: {
          required: "Please enter a name.",
          too_long: "This name is too long.",
          invalid: "Lower-case letters, digits and hyphens are allowed.",
          taken: "There is already a channel with this name.",
        },
      },
      people: {
        title: "People",
        text: "Whoever has the address of an active member is that member. Everybody else stands next to their messages by name, marked “Imported”, without an account and without rights. If somebody with that confirmed address joins later, the messages become theirs.",
        messages: manyMessages,
        noEmail: "no address",
        bot: "Bot or app",
        is: (name) => `is ${name}`,
        empty: "Nobody wrote anything in the export.",
      },
      start: (count) =>
        plural.select(count) === "one"
          ? `Import ${number.format(count)} channel`
          : `Import ${number.format(count)} channels`,
      starting: "The import begins …",
      none: "Choose at least one channel.",
      tooMany: (max) => `A space has at most ${number.format(max)} channels. Choose fewer.`,
      limitReached: (max) =>
        `This space has no room for that many channels: it has at most ${number.format(max)}. Choose fewer.`,
      leave: {
        title: "Leave this page?",
        text: "What you have chosen is lost then. The import waits for you here.",
        confirm: "Leave",
        cancel: "Stay",
      },
    },
    contents: {
      channels: "Channels",
      messages: "Messages",
      members: "Members",
      standIns: "Imported people",
      leftOut: "What does not come along",
      kinds: {
        files: (count) =>
          plural.select(count) === "one"
            ? `${number.format(count)} file; its message names it with its size`
            : `${number.format(count)} files; their messages name them with their size`,
        workspaceEmoji: (count) =>
          plural.select(count) === "one"
            ? `${number.format(count)} reaction with a custom emoji of the workspace`
            : `${number.format(count)} reactions with custom emoji of the workspace`,
        privateConversations: (count) =>
          plural.select(count) === "one"
            ? `${number.format(count)} private channel or direct message`
            : `${number.format(count)} private channels and direct messages`,
        leftOut: (count) =>
          plural.select(count) === "one"
            ? `${number.format(count)} notice of Slack itself, such as who joined`
            : `${number.format(count)} notices of Slack itself, such as who joined`,
        unreadable: (count) =>
          plural.select(count) === "one"
            ? `${number.format(count)} entry that Nacho could not read`
            : `${number.format(count)} entries that Nacho could not read`,
      },
    },
    cancel: {
      button: "Cancel import",
      failed: "The import was not cancelled",
      confirm: "Cancel import",
      keep: "Keep importing",
      title: "Cancel the import?",
      waiting: "The uploaded file is deleted. Nothing in this space has changed yet.",
      importing: "Everything already written is removed again, and the uploaded file is deleted.",
    },
    report: {
      title: "Latest import",
      done: "The import is finished",
      doneText: (date) =>
        `Finished on ${date}. The channels are public: whoever wants to read and search them joins them.`,
      cancelled: "The import was cancelled",
      cancelledText: (date) => `Cancelled on ${date}. Nothing of it is left in this space.`,
      failed: "The import failed",
      failure: {
        no_export: "This file is not the export of a Slack workspace.",
        too_large: "There is more in this file than Nacho reads.",
        infected: "This file contains known malware.",
        expired: "The import was not finished in time, and its file is deleted.",
        error: "The server could not finish the import.",
      },
      nothingLeft: "Nothing of it is left in this space. You can begin again.",
      channels: "Imported channels",
    },
    history: {
      title: "Earlier imports",
      startedBy: (name, date) => `Started by ${name} on ${date}`,
      summary: (channelCount, messageCount) => `${channels(channelCount)}, ${manyMessages(messageCount)}`,
      status: {
        uploading: "Waiting for the file",
        checking: "Being read",
        ready: "Waiting for your choice",
        importing: "Running",
        cancelling: "Being undone",
        done: "Finished",
        cancelled: "Cancelled",
        failed: "Failed",
      },
    },
    showMore: "Show more",
  },
  channelInvitation: {
    title: (space) => `${space} shares a channel`,
    text: (channel) =>
      `The space invites one of your spaces into #${channel}. If you accept, your space gets a private channel of its own, and what is said in either channel is copied into the other.`,
    expires: (date) => `The invitation is valid until ${date}.`,
    form: "Accept the invitation",
    space: "Your space",
    spaceChoose: "Choose a space",
    spaceHint: "Only spaces in which you may share channels can accept.",
    noSpace:
      "You may not share channels in any of your spaces. Send the link to somebody who may, such as an owner of your space: they accept the invitation.",
    name: "Name in your space",
    people: "Who joins besides you",
    peopleHint: (max) =>
      `Active people of the space, at most ${max}. Whoever is a member of the inviting space as well takes part there.`,
    peopleNone: "Apart from you nobody is active in this space.",
    locks: {
      guest: "Guests do not join a shared channel.",
      bot: "Bots do not join a shared channel.",
    },
    selected: (count, max) => `${count} of ${max} selected`,
    full: (max) => `At most ${max} people join at once. Add more afterwards.`,
    submit: "Accept",
    submitting: "Accepting …",
    accepted: (name) => `#${name} is shared now`,
    skipped: (names) =>
      names.length === 1
        ? `${list.format(names)} takes part through the other space and was not added.`
        : `${list.format(names)} take part through the other space and were not added.`,
    skippedSelf: "You take part through the other space yourself, so you do not belong to the new channel.",
    nobodyJoins:
      "Everybody chosen, you included, takes part through the other space already. Choose somebody of this space who joins the channel.",
    problems: {
      gone: {
        title: "This invitation is no longer valid",
        text: "It has expired, was revoked or used, or the channel is no longer available. Ask the other space for a new link.",
      },
      notFound: {
        title: "Invitation not found",
        text: "The link is incomplete or wrong. Copy it once more from the message it came with.",
      },
    },
  },
  invitation: {
    title: (space) => `Invitation to ${space}`,
    text: "You have been invited to join this space.",
    textGuest:
      "You have been invited as a guest: you see only the channels you are invited into and who belongs to them.",
    expires: (date) => `The invitation is valid until ${date}.`,
    join: "Join",
    joining: "Joining …",
    joined: (space) => `Welcome to ${space}`,
    alreadyMember: "You are already a member. One moment …",
    problems: {
      gone: {
        title: "This invitation is no longer valid",
        text: "It has expired, was revoked or is used up. Ask the person who invited you for a new one.",
      },
      notForYou: {
        title: "This invitation is for a different address",
        text: (email) =>
          `You are signed in as ${email}. The invitation only works for the address it was sent to. Sign out, open the link again and sign in with the invited address.`,
      },
      deactivated: {
        title: "Your membership is deactivated",
        text: "Your membership in this space has been deactivated. Please contact somebody who manages its members.",
      },
      ended: {
        title: "You need a new invitation",
        text: "Your membership in this space ended after this invitation was made. Ask somebody in the space for a new one.",
      },
      notFound: {
        title: "Invitation not found",
        text: "The link is incomplete or wrong. It is best to open it straight from the email.",
      },
      limit: {
        title: "No more spaces",
        text: (max) => `An account can be a member of at most ${max} spaces. Leave a space to join this one.`,
      },
    },
  },
  picture: {
    choose: "Choose picture …",
    change: "Other picture …",
    remove: "Remove picture",
    saved: "Picture saved",
    removed: "Picture removed",
    unreadable: "This file cannot be read as a picture.",
    refused: "The picture was not accepted.",
    confirmRemove: {
      avatar: {
        title: "Remove your profile picture?",
        description: "Your initials will appear next to your name again in all spaces.",
      },
      icon: {
        title: "Remove the space icon?",
        description: "All members will see the emoji or the initials of the space again right away.",
      },
      bot: {
        title: "Remove the picture of the bot?",
        description: "Its initials will appear next to everything the bot wrote again.",
      },
      member: {
        title: "Remove your picture in this space?",
        description: "Your profile picture, or without one your initials, will appear next to your name here again.",
      },
      confirm: "Remove picture",
    },
  },
  accountInvitations: {
    title: "Open invitations",
    description: "Invitations sent to your email address, and spaces you can join with it.",
    empty: "There is no invitation for you at the moment.",
    throughDomain: "Open to your email address",
    notOffered: "This space is no longer open to your email address.",
    invitedBy: (name) => `Invited by ${name}`,
    asGuest: "As a guest",
    expires: (date) => `Valid until ${date}`,
    accept: "Join",
    acceptSpace: (space) => `Join ${space}`,
  },
  keywords: {
    title: "Notifications",
    description:
      "What you are notified about in this space. How much you hear from a conversation, you choose at the conversation.",
    section: "Keywords",
    sectionText:
      "You are notified when somebody writes one of them in a conversation you are in, even where you otherwise only hear about mentions, but not in muted ones. They are highlighted in the messages. Only you see them.",
    label: "Your keywords",
    placeholder: "invoice\nrelease notes",
    hint: (perMember, maxWords) =>
      `One per line, at most ${perMember}: a word, or up to ${maxWords} words in a row. Only whole words match, in upper or lower case: “release” does not match “releases”. Code, the addresses of links and mentions do not count.`,
    tooMany: (perMember) => `You can have at most ${perMember} keywords.`,
    problems: (entry, rules) => ({
      too_short: `“${entry}” is too short: at least ${rules.minLength} letters or digits.`,
      too_long: `“${entry}” is too long: at most ${rules.maxLength} characters.`,
      no_word: `“${entry}” contains no word.`,
      too_many_words: `“${entry}” has more than ${rules.maxWords} words; a hyphen separates words.`,
      refused: `“${entry}” is not possible.`,
    }),
    saved: "Your keywords are saved",
  },
  notify: {
    level: {
      label: (level) => `Notifications of this conversation: ${level}`,
      title: "Notify me about",
      levels: {
        all: "All messages",
        mentions: "Mentions only",
        muted: "Nothing (muted)",
      },
      hints: {
        all: "Every new message notifies you.",
        mentions: "When somebody mentions you or writes one of your keywords, and for replies in threads you follow.",
        muted: "No notifications, not even for mentions and keywords. Unread messages do not count.",
      },
      failed: "The notifications were not changed",
      muted: "Muted",
    },
    profile: {
      title: "Notifications",
      text: "The ways Nacho reaches you. What it notifies you about, you choose at each conversation, and your keywords under “Notifications” in the menu of each space.",
      browser: "In the browser",
      browserHint: "A notification while Nacho is open in a tab and you are not looking at it.",
      push: "Web push",
      pushHint: "Even when no tab is open, in every browser where you allowed notifications.",
      email: "Email",
      emailHint:
        "When something stays unread for 15 minutes and you are not on Nacho. The email says where something is waiting, not what was written.",
      sound: "Play a sound",
      soundHint:
        "With a notification in the browser, in a tab you have used, and in the desktop app. Notifications by web push sound as set in your system.",
    },
    quiet: {
      pause: "Pause notifications",
      choices: (morning) => ({
        thirty_minutes: "For 30 minutes",
        one_hour: "For 1 hour",
        two_hours: "For 2 hours",
        tomorrow: `Until tomorrow, ${morning}`,
        monday: `Until Monday, ${morning}`,
      }),
      custom: "Until …",
      zone: (zone) => `Mornings in ${zone}`,
      pausedUntil: (until) => `Notifications paused until ${until}`,
      outsideUntil: (until) => `Outside your working hours until ${until}`,
      resume: "Resume",
      notifyAnyway: "Notify me anyway",
      paused: (until) => `Notifications are paused until ${until}`,
      resumed: "You are notified again",
      failed: "The pause was not changed",
      dialog: {
        title: "Pause notifications",
        description:
          "Pick when you want to be notified again. Until then nothing makes itself heard; the counters go on.",
        submit: "Pause",
        submitting: "Pausing …",
        problems: (days) => ({
          invalid: "Please enter a date and a time.",
          past: "Pick a time that is still ahead.",
          too_late: `Pick a time at most ${days} days from now.`,
          server: `Pick a time in the next ${days} days.`,
        }),
      },
    },
    hours: {
      title: "Working hours",
      text: "When Nacho may disturb you, in all your spaces and on all your devices. The others see that your notifications are paused, not until when.",
      enabled: "Notify me only during my working hours",
      enabledHint:
        "Outside of them there is no notification, no push, no email and no ringing. The counters go on, and an email about what is still unread comes once they begin.",
      weekdays: "Days",
      weekdaysRequired: "Please choose at least one day.",
      from: "From",
      to: "To",
      timeRequired: "Please enter a time.",
      span: { next_day: "On the next day", whole_day: "The whole day, up to the same time on the next" },
      timeZone: "Time zone",
      timeZoneHint: "The working hours and the pauses “until tomorrow” and “until Monday” go by it.",
      timeZoneFollows: "Follows your browser until you choose one here. The working hours and pauses go by it.",
      automatic: (zone) => `Automatic: ${zone}`,
      differs: (zone) => `This browser is in another time zone, ${zone}.`,
      takeBrowserZone: (zone) => `Use ${zone}`,
    },
    device: {
      title: "This browser",
      text: "Whether a browser may show notifications is yours to decide in each browser.",
      access: {
        unsupported: "This browser cannot show notifications.",
        default: "Notifications are not allowed in this browser yet.",
        granted: "Notifications are allowed in this browser.",
        denied: "Notifications are blocked in this browser. You can allow them in its settings for this site.",
      },
      allow: "Allow notifications",
      asking: "The browser is asking …",
      push: {
        unsupported: "Web push: this browser cannot do it.",
        off: "Web push: off",
        pending: "Web push: being set up …",
        on: "Web push: set up",
        unavailable: "Web push: not set up in this environment.",
        refused: "Web push: the push service of this browser did not take the sign-up.",
        failed: "Web push: Nacho could not sign this browser up right now.",
      },
      retry: "Try again",
      homeScreen: {
        title: "On iPhone and iPad",
        text: (app) =>
          `Notifications arrive here only in the app on the Home Screen. In Safari, tap “Share” and then “Add to Home Screen”, open ${app} from there and allow notifications in the app.`,
      },
    },
    desktop: {
      title: "This app",
      text: "The app shows notifications while it runs, even when its window is closed.",
      access:
        "Whether the app may show notifications is set in your system's settings. Whether Nacho plays a sound with them, you choose above with “Play a sound”.",
      unknownTitle: "Nacho",
      unknownBody: "There is something new for you.",
    },
    prompt: {
      label: "Allow notifications",
      text: "Allow notifications so that Nacho tells you about direct messages, mentions and replies while you are elsewhere. You can also do this later in your profile.",
      allow: "Allow",
      dismiss: "Hide",
      allowed: "Notifications are allowed",
    },
  },
  profile: {
    title: "Profile",
    description: "Your name, language and notifications apply in all spaces.",
    name: "Name",
    locale: "Language",
    locales: {
      auto: "Same as browser",
      de: "Deutsch",
      en: "English",
    },
    saved: "Profile saved",
    card: {
      title: "Profile card",
      localTime: "Show others my local time",
      localTimeHint: "It follows from your time zone. Switched off, nobody learns your time zone.",
    },
    picture: "Picture",
    pictureHint: "Shown next to your name in all spaces. Nacho crops it to a square.",
    appearance: {
      title: "Appearance",
      text: "Light or dark, on all your devices. A space with colors of your own shows those.",
      schemes: {
        system: "System",
        light: "Light",
        dark: "Dark",
      },
      failed: "The appearance was not saved.",
      animatedEmoji: {
        label: "Play animated emoji",
        hint: "Animated emoji of your spaces move, on all your devices. If a device asks for reduced motion, they stand still there either way.",
        unknown: "This setting could not be loaded. Emoji stand still.",
        failed: "Whether animated emoji play was not saved.",
      },
    },
    security: {
      title: "Sign-in and security",
      text: "Your email address, your password, and the one-time codes and passkeys that guard your sign-in as well.",
      email: "Email address",
      loading: "Loading …",
      password: "Password",
      passwordChanged: (date: string) => `Last changed on ${date}.`,
      noPassword: "No password: you sign in through a provider.",
      oneTimeCodes: "One-time codes",
      codesOff: "Off: signing in asks only for your password.",
      codesOffWithPasskeys: "Off: after your password, signing in asks for a passkey.",
      codesOn: (date: string) => `On since ${date}.`,
      currentPassword: "Current password",
      wrongPassword: "The password is not right, or the account is locked for a few minutes.",
      changeEmail: {
        button: "Change address",
        title: "Change your email address",
        text: "We send a link to the new address. Once you open it, the address is the one you sign in with and Nacho writes to.",
        label: "New email address",
        submit: "Send the link",
        submitting: "Sending …",
        sent: (email: string) =>
          `Unless another account uses ${email}, a link is on its way there. It is valid for 30 minutes; until then your address stays as it is.`,
        same: "This is your address already.",
        notAllowed: "Nobody signs in here with this email address.",
      },
      changePassword: {
        button: "Change password",
        title: "Change your password",
        text: "With the new password, your sessions on other devices end; this one stays.",
        textWithApplications:
          "With the new password, your sessions on other devices end and your connected applications lose their access; this session stays.",
        label: "New password",
        submit: "Save the password",
        submitting: "Saving …",
        done: "Your new password is saved.",
      },
      setup: {
        button: "Set up",
        title: "Set up one-time codes",
        text: "An authenticator app makes a new code every 30 seconds, which signing in asks for after your password.",
        textWithPasskeys:
          "An authenticator app makes a new code every 30 seconds, which you can use instead of a passkey when you sign in. You also get new recovery codes; the old ones hold no more.",
        scan: "Scan the QR code with your authenticator app, or type in the key.",
        qr: "QR code for the authenticator app",
        qrFailed: "The QR code could not be loaded. Type in the key instead.",
        secret: "Key",
        code: "Code from the app",
        submit: "Turn on",
        submitting: "Turning on …",
        expired: "Setting up took too long. Start again with a new key.",
        restart: "Start again",
        failed: "Setting up could not begin.",
        wrongCode: "The code does not fit. Enter the current one from the app.",
      },
      recovery: {
        title: "Your recovery codes",
        text: "Without your authenticator app or your passkey, you sign in with one of these codes, each of them once. Keep them somewhere safe: Nacho shows them only now.",
        list: "Recovery codes",
        left: (count: number) => (count === 1 ? "1 code left." : `${count} codes left.`),
        copy: "Copy",
        copied: "The codes are copied.",
        copyFailed: "Copying did not work. Select the codes and copy them by hand.",
        download: "Download",
        fileName: "nacho-recovery-codes.txt",
        done: "Done",
        renew: "New codes",
        renewTitle: "New recovery codes",
        renewText: "The new codes replace the old ones; the old ones hold no more.",
        renewSubmit: "Make new codes",
        renewing: "Making …",
      },
      passkeys: {
        title: "Passkeys",
        none: "None. A passkey signs you in after your password with your fingerprint, your face, a PIN or a security key.",
        some: (count: number): string =>
          count === 1
            ? "You use it after your password when you sign in."
            : "You use any of them after your password when you sign in.",
        addInBrowser: "You add one in the browser, not in the app.",
        unsupported: "This browser cannot use passkeys here.",
        addedOn: (date: string) => `Added on ${date}`,
        add: {
          button: "Add a passkey",
          title: "Add a passkey",
          text: "Your browser asks you next for your fingerprint, your face, a PIN or a security key. After your password, this passkey then signs you in as well.",
          // For the first second factor of the account.
          textFirst:
            "Your browser asks you next for your fingerprint, your face, a PIN or a security key. From then on, you sign in with your password and this passkey.",
          name: "Name",
          nameHint: "So that you recognize it later, for example the device it is on.",
          nameTooLong: (max: number) => `The name may have at most ${max} characters.`,
          submit: "Continue",
          submitting: "Waiting for your passkey …",
          done: (name: string) => `The passkey “${name}” is added.`,
          limit: (max: number) => `An account has at most ${max} passkeys. Remove one first.`,
          // The server offers none: people no longer sign in with passwords, or it is of a release before passkeys, during
          // the rollout.
          notOffered: "Passkeys are not available here at the moment.",
          problems: {
            cancelled: "The browser did not make a passkey: it was cancelled, or it took too long.",
            exists: "This device or security key already has a passkey for your account.",
            failed: "The passkey could not be added. Try again, or use another device or security key.",
            expired: "Adding it took too long. Please try again.",
          },
        },
        remove: {
          button: "Remove",
          label: (name: string) => `Remove the passkey “${name}”`,
          title: (name: string) => `Remove the passkey “${name}”`,
          text: "You then no longer sign in with it. On your device it stays until you delete it there.",
          textLast:
            "Signing in then asks only for your password, and your recovery codes hold no more. On your device the passkey stays until you delete it there.",
          submit: "Remove",
          submitting: "Removing …",
          done: (name: string) => `The passkey “${name}” is removed.`,
        },
      },
      providers: {
        linkedSince: (date: string) => `Linked since ${date}.`,
        notLinked: "Not linked.",
        linkInBrowser: "Not linked. Linking works in the browser, not in the app.",
        linked: (name: string) => `${name} is linked to your account now.`,
        link: {
          button: "Link",
          title: (name: string) => `Link ${name}`,
          text: (name: string) =>
            `Then you sign in with ${name} as well. You go to ${name} next and come back here afterwards.`,
          submit: (name: string) => `Continue to ${name}`,
          submitting: "One moment …",
        },
        unlink: {
          button: "Unlink",
          title: (name: string) => `Unlink ${name}`,
          text: (name: string) => `Then you no longer sign in with ${name}; your other sessions through it end.`,
          textWithApplications: (name: string) =>
            `Then you no longer sign in with ${name}; your other sessions through it end, and so does the access of the applications you connected in one.`,
          submit: "Unlink",
          submitting: "Unlinking …",
          done: (name: string) => `${name} is unlinked.`,
        },
      },
      off: {
        button: "Turn off",
        title: "Turn off one-time codes",
        text: "Signing in then asks only for your password, and your recovery codes hold no more.",
        textWithPasskeys:
          "After your password, signing in then asks for a passkey. Your recovery codes stay as they are.",
        submit: "Turn off",
        submitting: "Turning off …",
        done: "One-time codes are off.",
      },
    },
    applications: {
      title: "Connected applications",
      text: "Applications that act here as you, such as an AI assistant, in the spaces you chose for them.",
      endpoint: "Address for applications",
      endpointHint:
        "Enter it in the application. It then opens Nacho in your browser, where you decide what it may do.",
      copy: "Copy",
      copied: "Address copied",
      copyFailed: "Copying was not possible. Copy the selected address by hand.",
      loading: "Loading …",
      empty: "You have not connected any application.",
      from: (host) => `From ${host}`,
      named: "Named by whoever runs this installation",
      reads: "May read",
      writes: "May read and write",
      spaces: "Spaces it was allowed in",
      noSpaces: "It reaches none of your spaces.",
      closed: "(closed to applications at the moment)",
      guest: "(closed to applications, because you are a guest there)",
      connectedSince: (date) => `Connected since ${date}`,
      lastUsed: (hour) => `last used around ${hour}`,
      neverUsed: "not used yet",
      expires: (date) => `ends on ${date} unless it is used`,
      ends: (date) => `ends on ${date}`,
      disconnect: {
        button: "Disconnect",
        label: (name) => `Disconnect ${name}`,
        title: (name) => `Disconnect ${name}?`,
        text: "From now on it gets nothing from Nacho any more. What it has read stays with whoever provides it.",
        done: (name) => `${name} is disconnected`,
        failed: "The application was not disconnected",
      },
    },
    export: {
      title: "Your data",
      text: "A JSON file with your profile, your sign-ins and everything you wrote in your spaces. Passwords and other secrets are not in it.",
      button: "Download data",
    },
    deletion: {
      title: "Delete account",
      text: "Removes your sign-in, your profile and your membership in all spaces. This cannot be undone.",
      button: "Delete account …",
      dialog: {
        title: "Delete account?",
        text: "You are signed out on all devices at once. Your messages and files stay in the spaces; instead of your name they show “Deleted user”. The chats with yourself are deleted, with everything in them.",
        lastOwner:
          "You are the only owner of these spaces. Make someone else an owner there or delete the space first, then you can delete your account.",
        confirmLabel: (email: string) => `To confirm, enter your email address: ${email}`,
        confirm: "Delete account",
        deleting: "Deleting …",
      },
    },
  },
};
