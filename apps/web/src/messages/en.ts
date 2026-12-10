import type { ChannelField, ChannelLock } from "@/lib/channels";
import type { Messages } from "./de";

const plural = new Intl.PluralRules("en");
const days = (count: number) => (plural.select(count) === "one" ? `${count} day` : `${count} days`);
const times = (count: number) => (plural.select(count) === "one" ? `${count} time` : `${count} times`);
const unread = (count: number) =>
  plural.select(count) === "one" ? `${count} unread message` : `${count} unread messages`;
const mentions = (count: number) => (plural.select(count) === "one" ? `${count} mention` : `${count} mentions`);
const members = (count: number) => (plural.select(count) === "one" ? `${count} member` : `${count} members`);
const groups = (count: number) => (plural.select(count) === "one" ? `${count} group` : `${count} groups`);
const chosen = (memberCount: number, groupCount: number) =>
  [memberCount > 0 ? members(memberCount) : null, groupCount > 0 ? groups(groupCount) : null]
    .filter((part) => part !== null)
    .join(" and ");
const reactions = (count: number) => (plural.select(count) === "one" ? `${count} reaction` : `${count} reactions`);
const replies = (count: number) => (plural.select(count) === "one" ? `${count} reply` : `${count} replies`);
const files = (count: number) => (plural.select(count) === "one" ? `${count} file` : `${count} files`);
const privateChannels = (count: number) =>
  plural.select(count) === "one" ? `${count} private channel` : `${count} private channels`;
// What goes with a member who is removed or leaves: the private channels nobody else belongs to.
const deletesPrivateChannels = (count: number) =>
  plural.select(count) === "one"
    ? `This also deletes ${privateChannels(count)} that has no other member.`
    : `This also deletes ${privateChannels(count)} that have no other member.`;
const hits = (count: number) => (plural.select(count) === "one" ? `${count} hit` : `${count} hits`);
const entries = (count: number) => (plural.select(count) === "one" ? `${count} entry` : `${count} entries`);
const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" });
const threadsWithReplies = (count: number) =>
  plural.select(count) === "one" ? `${count} thread with new replies` : `${count} threads with new replies`;
const scheduledMessages = (count: number) =>
  plural.select(count) === "one" ? `${count} scheduled message` : `${count} scheduled messages`;

function channelLock(field: ChannelField, lock: ChannelLock): string {
  switch (lock) {
    case "right":
      if (field === "name" || field === "private") {
        return "Owners, admins and whoever created the channel change this.";
      }
      return field === "topic" || field === "description"
        ? "The members of the channel, owners and admins change this."
        : "Owners and admins decide this.";
    case "member":
      return "Only somebody who belongs to a channel makes it private. Join it first.";
    case "archived":
      return "This is not possible while the channel is archived.";
    case "private":
      return field === "private"
        ? "A private channel cannot be made public again."
        : "This is only possible for a public channel.";
    case "default":
      return field === "archived"
        ? "A default channel cannot be archived. Take that property away first."
        : "A default channel stays public. Take that property away first.";
    case "main":
      if (field === "default") {
        return "The main channel is always a default channel.";
      }
      if (field === "main") {
        return "It stays the main channel until you make another one the main channel.";
      }
      return field === "archived" ? "The main channel cannot be archived." : "The main channel stays public.";
  }
}

export const en: Messages = {
  common: {
    cancel: "Cancel",
    close: "Close",
    save: "Save",
    saving: "Saving …",
    loadMore: "Load more",
    loadingMore: "Loading …",
    home: "Go to start",
    optional: "optional",
    back: "Back",
    exporting: "Putting it together …",
    exportsLimited: "You started several exports in a short time. Please try again in a few minutes.",
  },
  notifications: {
    region: "Notifications",
  },
  signedOut: {
    title: "You are signed out",
    text: "Your session has ended in all tabs of this browser.",
    signIn: "Sign in again",
  },
  accountDeleted: {
    title: "Your account is being deleted",
    text: "You are signed out on all devices. In a few minutes your sign-in, your profile and your memberships are gone. What you wrote stays in the spaces, as “Deleted user”.",
  },
  loginFailed: {
    title: "Sign-in not completed",
    reasons: {
      expired: "Signing in took too long or was started again in another tab.",
      denied: "Signing in was cancelled.",
      unverified: "Your email address is not verified yet. Please open the link in the email from Nacho.",
      unavailable: "Signing in is unavailable right now. Please try again in a few minutes.",
      deleted: "This account is being deleted. Afterwards you can sign up again with the same email address.",
      incomplete:
        "Signing in was not completed. If you end up here again after signing in, your browser does not accept the cookie of this site.",
    },
    retry: "Sign in again",
    register: "Create an account",
  },
  connection: {
    connecting: "Connecting …",
    open: "Connected",
    closed: "No connection. Nacho keeps trying.",
  },
  errors: {
    channel_has_members: "An active member still belongs to this channel. Its members manage it.",
    channel_name_taken: "There is already a channel with this name.",
    group_handle_taken: "There is already a group with this handle.",
    conversation_archived: "This channel is archived. Nothing changes here any more.",
    default_channel: "This is not possible while the channel is a default channel.",
    file_not_released: "This file has not been released yet.",
    forbidden: "You do not have permission to do this.",
    internal: "Something went wrong on the server.",
    invalid_request: "Your input was not accepted.",
    invitation_gone: "This invitation is no longer valid.",
    invitation_not_for_you: "This invitation is for a different email address.",
    last_owner: "A space needs at least one owner. Appoint another one first.",
    limit_reached: "A limit has been reached. Please try again later.",
    main_channel: "Everyone belongs to the main channel. It cannot be left.",
    member_deactivated: "Your membership in this space is deactivated.",
    message_would_be_empty: "A message keeps text or at least one file. Delete the message instead.",
    name_required: "Please enter your name first.",
    not_found: "This does not exist, or not any more.",
    origin_rejected: "The request was rejected for security reasons. Please reload the page.",
    precondition_failed: "Someone has changed this in the meantime. Your input is not saved.",
    precondition_required: "The version to save against is missing. Please reload the page.",
    rate_limited: "That was too much in a short time. Please wait a moment and try again.",
    slug_taken: "This address is already taken.",
    unauthenticated: "You are no longer signed in.",
    unknown_command: "There is no such command. /help shows them all.",
    upload_incomplete: "The file did not arrive completely.",
    network: "The server cannot be reached. Please check your connection.",
    timeout: "The server took too long to answer.",
    unknown: "Something went wrong.",
  },
  fieldErrors: {
    required: "Please fill this in.",
    too_short: "This is too short.",
    too_long: "This is too long.",
    invalid: "This is not valid.",
    reserved: "This name is reserved.",
    not_allowed: "This is not allowed here.",
  },
  errorView: {
    retry: "Try again",
    reference: (requestId) => `Reference: ${requestId}`,
  },
  notFound: {
    title: "Page not found",
    text: "There is nothing at this address.",
    home: "Go to start",
  },
  noAccess: {
    title: "No access",
    settings: "Only owners and admins change the settings of a space.",
    invitations: "Only owners and admins invite people to this space.",
    auditLog: "Only owners read the audit log of a space.",
  },
  loading: "Loading …",
  discard: {
    title: "Discard your input?",
    text: "Your input has not been saved yet.",
    confirm: "Discard",
    cancel: "Keep editing",
  },
  leavePage: {
    title: "Leave this page?",
    text: "Your changes have not been saved yet.",
    confirm: "Leave",
    cancel: "Stay",
  },
  dialogFailed: {
    title: "The confirmation could not be shown",
    text: "Nothing was changed. Please try again.",
  },
  conflict: {
    title: "Someone else has saved in the meantime",
    text: "Your input is still in the form but has not been saved. Decide how to continue.",
    discard: "Load the new version",
    keep: "Apply my changes",
  },
  form: {
    unsaved: "Unsaved changes",
  },
  shell: {
    spaces: "Spaces",
    createSpace: "Create a space",
    invitations: "Open invitations",
    invitationsWithCount: (count) => `Open invitations: ${count}`,
    account: "Account",
    deletedSpace: (name) => `${name} (deleted)`,
    invitationsFailed: "Open invitations could not be loaded.",
    spacesFailed: "Your spaces could not be loaded.",
    navigation: "Navigation",
    navigationLabel: (waiting) => ["Open navigation", ...waiting].join(", "),
    waiting: { unread, threads: threadsWithReplies, mentions },
    spaceLabel: (name, waiting) => [name, ...waiting].join(", "),
  },
  accountMenu: {
    signedInAs: "Signed in as",
    profile: "Profile",
    signOut: "Sign out",
    signingOut: "Signing out …",
    install: "Install app",
  },
  nameGate: {
    title: "What is your name?",
    text: "This is the name others see in your spaces. You can change it later in your profile.",
    label: "Name",
    submit: "Continue",
    signedInAs: (email) => `Signed in as ${email}`,
  },
  start: {
    pageTitle: "Start",
    title: (name) => `Welcome, ${name}`,
    text: "You are not in a space yet. Create one or accept an invitation.",
    textWithoutCreating:
      "You are not in a space yet. On this installation, only its platform admins create spaces. Accept an invitation to join one.",
    create: "Create a space",
    invitations: "Open invitations",
  },
  createSpace: {
    title: "Create a space",
    description: "A space is the shared place for a team, with its own members and channels.",
    name: "Name",
    namePlaceholder: "e.g. Team Nacho",
    slug: "Address",
    slugHint: (path) => `Reachable at ${path}. The address cannot be changed later.`,
    slugErrors: (min, max) => ({
      required: "Please enter an address.",
      too_short: `At least ${min} characters.`,
      too_long: `At most ${max} characters.`,
      invalid: "Lowercase letters, digits and hyphens only, no hyphen at the start or end.",
      reserved: "This address is reserved. Please choose another one.",
      not_allowed: "This address is not allowed.",
      taken: "This address is already taken.",
    }),
    icon: "Icon",
    iconHint: "One emoji. Without an icon Nacho shows the initials of the name.",
    iconInvalid: "Please enter an emoji only, without letters, digits or spaces.",
    pickIcon: (emoji) => `Choose icon ${emoji}`,
    submit: "Create space",
    submitting: "Creating …",
    limitReached: (perAccount, perDay) =>
      `No more spaces right now: at most ${perAccount} per account and ${perDay} new ones within 24 hours.`,
    created: (name) => `${name} has been created`,
  },
  space: {
    notFound: {
      title: "Space not found",
      text: "This space does not exist, or you are not a member of it.",
    },
    deleted: {
      badge: "Deleted",
      title: (name) => `${name} is deleted`,
      text: (date) =>
        `Nobody can use the space any more, and it will be removed for good on ${date}. Until then every owner can restore it.`,
      restore: "Restore",
      restoring: "Restoring …",
      export: "Export first",
      restored: (name) => `${name} has been restored`,
      limitReached: (perAccount) =>
        `There is no room to restore it: an account can be in at most ${perAccount} spaces. Leave another space, then try again.`,
    },
    nav: {
      manage: "Administration",
      members: "Members",
      groups: "Groups",
      invitations: "Invitations",
      settings: "Settings",
    },
  },
  sidebar: {
    channels: "Channels",
    directs: "Direct messages",
    noChannels: "You are not in any channel yet.",
    noDirects: "No direct messages yet.",
    unread,
    mentions,
    failed: "Your conversations could not be loaded.",
    createChannel: "Create channel",
    browseChannels: "Browse channels",
    newDirect: "New direct message",
    resize: "Width of the sidebar",
  },
  conversation: {
    channelTitle: (name) => `#${name}`,
    kinds: {
      public: "Public channel",
      private: "Private channel",
      dm: "Direct message",
      group_dm: "Group direct message",
    },
    members,
    archived: "Archived",
    inactive: "Not everyone is still active in the space",
    archivedNotice: {
      title: "This channel is archived",
      text: "You can still read it, but it no longer takes messages.",
    },
    join: {
      title: (name) => `You have not joined #${name} yet`,
      text: "Join to read the history and take part.",
      submit: "Join",
      submitting: "Joining …",
      failed: "Joining did not work",
    },
    gone: "This conversation no longer exists for you.",
  },
  channel: {
    name: "Name",
    nameHint: "Lowercase letters, digits and hyphens. Spaces turn into hyphens.",
    nameErrors: (max) => ({
      required: "Please enter a name.",
      too_short: "This is too short.",
      too_long: `At most ${max} characters.`,
      invalid: "Lowercase letters, digits and hyphens only, and not hyphens alone.",
      reserved: "This name is reserved. Please choose another one.",
      not_allowed: "This name is not allowed.",
      taken: "There already is a channel with this name.",
    }),
    topic: "Topic",
    topicHint: "One line that is shown in the header of the channel.",
    description: "Description",
    descriptionHint: "What the channel is for. People who have not joined yet see this too.",
    tooLong: (max) => `At most ${max} characters.`,
    private: "Private",
    create: {
      title: "Create a channel",
      description: "A channel gathers the conversation about one subject.",
      namePlaceholder: "e.g. team-design",
      privateHint: "Only people who are added see the channel. A private channel cannot be made public later.",
      submit: "Create channel",
      submitting: "Creating …",
      created: (name) => `#${name} has been created`,
      limitReached: (perSpace) =>
        `This space already has ${perSpace} channels, archived ones included. A new one is possible once one is deleted.`,
    },
    browse: {
      title: "Channels",
      description: "All public channels of this space.",
      search: "Search channels",
      searchPlaceholder: "Part of the name",
      empty: "There is no public channel in this space yet.",
      noMatch: (query) => `No channel matches “${query}”.`,
      joined: "Joined",
      join: "Join",
      joining: "Joining …",
      joinChannel: (name) => `Join #${name}`,
      open: "Open",
      openChannel: (name) => `Open #${name}`,
      leave: "Leave",
      leaving: "Leaving …",
      leaveChannel: (name) => `Leave #${name}`,
    },
    menu: {
      label: (name) => `Actions for #${name}`,
      settings: "Settings",
      details: "Details",
      members: "Members",
      leave: "Leave channel",
      leaveMain: "Everyone belongs to the main channel. Nobody can leave it.",
      delete: "Delete channel",
      deleteDefault: "A default channel cannot be deleted. Take that property away first.",
      deleteMain: "The main channel cannot be deleted. Make another channel the main channel first.",
    },
    settings: {
      title: (name) => `#${name}`,
      description: "Details and properties of this channel.",
      readOnly: "You cannot change anything about this channel.",
      readOnlyArchived: "This channel is archived. Owners and admins can restore it.",
      properties: "Properties",
      privateHint: "Only its members see the channel.",
      default: "Default channel",
      defaultHint: "Whoever joins the space belongs to it automatically.",
      addExistingMembers: "Also add all current members of the space",
      addExistingMembersHint: "Otherwise only those who join the space from now on are added.",
      main: "Main channel",
      mainHint: "All members of the space belong to it, and nobody can leave it. The space opens here.",
      archived: "Archived",
      archivedHint: "The channel stays readable but no longer takes messages.",
      lock: channelLock,
      saved: "Channel saved",
      confirmMain: {
        title: (name) => `Make #${name} the main channel?`,
        text: "All members of the space are added, and nobody can leave the channel any more. The previous main channel stays a default channel.",
        confirm: "Make main channel",
      },
      confirmPrivate: {
        title: (name) => `Make #${name} private?`,
        text: "Only the current members will still see the channel; new ones only join when somebody adds them. This cannot be undone.",
        confirm: "Make private",
      },
    },
    members: {
      title: (name) => `Members of #${name}`,
      description: "Who belongs to this channel.",
      count: members,
      add: "Add",
      main: "All members of the space belong to the main channel.",
      remove: (name) => `Remove ${name} from the channel`,
      removed: (name) => `${name} no longer belongs to the channel`,
      removeFailed: "The member was not removed",
      confirmRemove: {
        title: (name, channel) => `Remove ${name} from #${channel}?`,
        public: "The person can join the channel again.",
        private: "The person will no longer see the channel until somebody adds them again.",
        confirm: "Remove",
      },
      adding: {
        title: "Add members",
        none: "All active members of the space already belong to the channel.",
        submit: (memberCount, groupCount) =>
          memberCount + groupCount === 0 ? "Add" : `Add ${chosen(memberCount, groupCount)}`,
        submitting: "Adding …",
        added: (count) => `${members(count)} added`,
        failed: "Not everyone was added",
        groups: "Groups",
        groupsHint: "Their active members are added once. Later changes to the group do not change the channel.",
        noGroups: "There are no groups in this space.",
      },
    },
    leave: {
      confirm: {
        title: (name) => `Leave #${name}?`,
        public: "You can join the channel again at any time.",
        private: "You only get back in when somebody adds you again.",
        archived: "The channel is archived. You can only join it again once somebody restores it.",
        last: "You are the last member. With you the channel is gone for good, with all its messages.",
        confirm: "Leave",
      },
      done: (name) => `You have left #${name}`,
      failed: "You have not left the channel",
    },
    delete: {
      confirm: {
        title: (name) => `Delete #${name}?`,
        text: (name) => `#${name} and all its messages will be gone for everyone. This is final and cannot be undone.`,
        confirm: "Delete channel",
      },
      done: (name) => `#${name} has been deleted`,
      failed: "The channel was not deleted",
    },
  },
  memberPicker: {
    search: "Search people",
    searchPlaceholder: "Name",
    options: "People",
    searching: "Searching members …",
    noMatch: "Nobody matches the search.",
  },
  direct: {
    title: "New direct message",
    description: (max) => `Choose one or up to ${max} people from this space.`,
    none: "Apart from you nobody is active in this space.",
    selected: (count, max) => `${count} of ${max} selected`,
    full: (max) => `No more than ${max} people fit into a direct message.`,
    unavailable: "At least one of the people you chose is no longer active in this space. Please choose again.",
    submit: "Open conversation",
    submitting: "Opening …",
  },
  history: {
    label: (name) => `History: ${name}`,
    empty: {
      title: "No messages yet",
      text: "Write the first one.",
    },
    start: "This is where the conversation begins.",
    loadingOlder: "Loading older messages …",
    loadingNewer: "Loading newer messages …",
    loadFailed: "The history could not be loaded any further.",
    threadMarksFailed: "New replies in threads you follow could not be marked.",
    newMessages: "New messages",
    jumpToLatest: "Jump to latest",
    unreadDivider: "New",
    announce: (author, text) => `${author}: ${text}`,
  },
  message: {
    edited: "(edited)",
    deleted: "Message deleted",
    actionsFor: (author) => `Actions for the message from ${author}`,
    copyLink: "Copy link",
    linkCopied: "Link copied",
    copyFailed: "The link was not copied",
    copyRefused: "The browser refused access to the clipboard.",
    copyText: "Copy text",
    textCopied: "Text copied",
    copyTextFailed: "The text was not copied",
    markUnread: "Mark as unread",
    markUnreadFailed: "The message was not marked as unread",
    edit: "Edit",
    editLabel: "Edit message",
    editHint: "Enter saves, Shift+Enter starts a new line, Escape cancels.",
    editHintTouch: "Enter starts a new line.",
    editFailed: "The message was not changed",
    delete: "Delete",
    deleteFailed: "The message was not deleted",
    confirmDelete: {
      title: "Delete message?",
      own: "The text is gone for everyone right away. This cannot be undone.",
      other: (author) =>
        `You are deleting a message from ${author}. The text is gone for everyone right away. This cannot be undone.`,
      confirm: "Delete",
    },
    sending: "Sending …",
    notSent: (reason) => `Not sent: ${reason}`,
    retry: "Try again",
    discard: "Discard",
    newTab: "(opens in a new tab)",
    unknownChannel: "unknown channel",
    hiddenChannel: "private or deleted channel",
    group: {
      label: (handle) => `Group @${handle}, show members`,
      members: (count) => members(count),
      loading: "Loading members …",
      empty: "The group has no members.",
      more: "and more",
    },
  },
  linkPreviews: {
    list: "Link previews",
    label: (name) => `Preview: ${name}`,
    remove: (name) => `Remove the preview of ${name}`,
    removeShort: "Remove preview",
    removeFailed: "The preview was not removed",
    confirmRemove: {
      title: "Remove preview?",
      description:
        "The preview disappears for everybody and does not come back after editing. The link stays in the text.",
      confirm: "Remove",
    },
  },
  files: {
    attach: "Attach files",
    pending: "Attached files",
    count: files,
    uploading: (percent) => `Uploading … ${percent}%`,
    uploaded: "Uploaded",
    failed: (reason) => `Not uploaded: ${reason}`,
    refusedByStore: "The storage did not accept the file.",
    quota: "This space has run out of storage.",
    uploadsPerHour: (perHour) => `You have added ${perHour} files to this space in the last hour. Try again later.`,
    retry: "Try again",
    remove: (name) => `Remove ${name}`,
    refused: {
      empty: (name) => `${name} is empty and was not attached.`,
      too_large: (name, limit) => `${name} is larger than ${limit} and was not attached.`,
      too_many: (name, limit) => `${name} was not attached: a message takes at most ${limit} files.`,
    },
    dismiss: "Dismiss notice",
    dropHere: "Drop files here",
    list: "Files",
    scanning: "Being checked …",
    blocked: "Blocked",
    blockedNotice: (name) => `“${name}” was blocked`,
    blockedNoticeUnnamed: "A file was blocked",
    blockedNameMissing: (reason) => `Its name could not be loaded: ${reason}`,
    blockedReason: "The virus scan found malware in it. Nobody can download the file.",
    blockedPending: "Blocked: malware found",
    unscanned: "Not checked",
    download: (name) => `Download ${name}`,
    open: (name) => `Open ${name} in full size`,
    actionsFor: (name) => `Actions for ${name}`,
    removeFile: "Remove file",
    removeFailed: "The file was not removed",
    confirmRemove: {
      title: "Remove file?",
      own: (name) =>
        `“${name}” is gone from the message for everyone right away. The text, the other files, replies and reactions stay. This cannot be undone.`,
      other: (name, author) =>
        `You are removing “${name}” from a message by ${author}. The file is gone for everyone right away; the text, the other files, replies and reactions stay. This cannot be undone.`,
      confirm: "Remove",
    },
    confirmRemoveLast: {
      title: "Delete the message instead?",
      text: (name) =>
        `“${name}” is all this message holds, and a message keeps text or at least one file. To remove only the file, save some text first; otherwise delete the message. This cannot be undone.`,
      confirm: "Delete message",
    },
    editList: "Files of the message",
  },
  emoji: {
    title: "Pick an emoji",
    search: "Search emoji",
    none: "No emoji found.",
    loading: "Loading emoji …",
    groups: {
      0: "Smileys and emotion",
      1: "People and body",
      3: "Animals and nature",
      4: "Food and drink",
      5: "Travel and places",
      6: "Activities",
      7: "Objects",
      8: "Symbols",
      9: "Flags",
    },
    skinTone: {
      label: (tone) => `Skin tone: ${tone}`,
      title: "Skin tone of emoji",
      tones: {
        none: "Neutral",
        light: "Light",
        medium_light: "Medium-light",
        medium: "Medium",
        medium_dark: "Medium-dark",
        dark: "Dark",
      },
      failed: "The skin tone was not saved",
      variants: (label) => `Skin tones for ${label}`,
      hint: (keys) =>
        keys === null
          ? "Comes in several skin tones: a right click shows them."
          : `Comes in several skin tones: ${keys} or a right click shows them.`,
    },
  },
  reactions: {
    label: "Reactions",
    add: "React",
    toggle: (emoji, count) => `${emoji}, ${reactions(count)}`,
    show: "Show reactions",
    title: "Reactions",
    description: "Who reacted to the message and how.",
    empty: "Nobody has reacted to this message.",
    addFailed: "The reaction was not saved",
    removeFailed: "The reaction was not removed",
    limit: "A message does not take more different emoji.",
  },
  thread: {
    reply: "Reply in thread",
    replies,
    unread: (count) => `${count} new`,
    lastReply: (when) => `Last reply ${when}`,
    participants: (names) => `Participants: ${names}.`,
    title: "Thread",
    label: (name) => `Thread in ${name}`,
    close: "Close thread",
    follow: "Follow",
    following: "Following",
    followHint: "Whoever follows sees new replies under “Threads”.",
    followFailed: "Following was not changed",
    loadOlder: "Load older replies",
    loadingNewer: "Loading newer replies …",
    jumpToLatest: "Jump to latest",
    loadFailed: "The replies could not be loaded any further.",
    none: "No replies yet.",
    composer: "Reply in thread",
    resize: "Width of the thread column",
  },
  threads: {
    title: "Threads",
    description: "The threads you follow; the one with the latest reply comes first.",
    empty: {
      title: "You are not following any thread yet",
      text: "Whoever replies in a thread or follows it finds it here again.",
    },
    unread: (count) => (plural.select(count) === "one" ? `${count} new reply` : `${count} new replies`),
    unreadTotal: threadsWithReplies,
    failed: "The threads could not be loaded.",
  },
  pins: {
    title: "Pinned",
    button: (count) =>
      count === null
        ? "Pinned messages"
        : plural.select(count) === "one"
          ? `${count} pinned message`
          : `${count} pinned messages`,
    close: "Close pinned messages",
    label: (name) => `Pinned in ${name}`,
    resize: "Width of the column with the pinned messages",
    pin: "Pin",
    unpin: "Unpin",
    pinnedBy: (name) => `Pinned by ${name}`,
    pinnedAt: (name, when) => `Pinned by ${name} ${when}`,
    reply: "Reply in a thread",
    empty: {
      title: "Nothing pinned yet",
      text: "Pin a message from its menu, and it waits here for everybody in the conversation.",
    },
    pinFailed: "The message was not pinned",
    unpinFailed: "The message is still pinned",
    limit: (max) => `A conversation has at most ${max} pinned messages. Unpin one of them first.`,
  },
  scheduled: {
    title: "Scheduled",
    description: "Your messages in this space that go out later; the next one comes first.",
    count: (total, failed) =>
      failed > 0 ? `${scheduledMessages(total)}, ${failed} of them not sent` : scheduledMessages(total),
    empty: {
      title: "Nothing scheduled",
      text: "“Send later” next to the send button schedules a message for later.",
    },
    inConversation: (count) => `${scheduledMessages(count)} in this conversation`,
    scheduledFor: (when) => `Scheduled for ${when}`,
    dueAt: (when) => `Was due ${when}`,
    reply: "Reply in a thread",
    unknownConversation: "A conversation you no longer see",
    notSent: "Not sent",
    failures: {
      not_member: "You were no longer active in this space.",
      no_access: "You no longer belonged to the conversation.",
      archived: "The channel was archived.",
      mention_not_allowed: "You were no longer allowed to use @channel and @here there.",
      thread_gone: "The message you reply to was deleted.",
      invalid:
        "The text or the files no longer passed the checks for sending, for example a file the virus scan blocked.",
      error: "The server could not send it.",
    },
    newTime: "Pick a new time to send it after all.",
    files: "Files",
    edit: "Edit text",
    reschedule: "Change time",
    sendNow: "Send now",
    delete: "Delete",
    editDialog: {
      title: "Edit scheduled message",
      description: "The new text goes out at the scheduled time; the files stay as they are.",
      label: "Text",
      gone: "This message is no longer scheduled: it was sent or deleted in the meantime.",
      saved: "Text saved",
    },
    rescheduleDialog: {
      title: "Change time",
      description: "The message goes out at the new time.",
      submit: "Save time",
      saved: (when) => `Now scheduled for ${when}`,
    },
    sending: "The message is being sent now",
    sendNowFailed: "The message was not sent",
    deleteFailed: "The scheduled message was not deleted",
    confirmDelete: {
      title: "Delete scheduled message?",
      text: "Its text and its files will be gone. This cannot be undone.",
      confirm: "Delete",
    },
    deleted: "Scheduled message deleted",
    failedNotice: "A scheduled message was not sent",
    show: "Show",
    limit: (max) => `You already have ${max} scheduled messages in this space. Send or delete some first.`,
    later: {
      label: "Send later",
      inOneHour: "In one hour",
      tomorrowAt: (time) => `Tomorrow at ${time}`,
      weekdayAt: (weekday, time) => `${weekday} at ${time}`,
      custom: "Custom time …",
      failed: "The message was not scheduled.",
      threadGone: "The message you reply to no longer exists.",
    },
    picker: {
      title: "Send later",
      description: "Pick when the message goes out.",
      date: "Date",
      time: "Time",
      zone: (zone) => `In your time zone, ${zone}.`,
      submit: "Schedule",
      submitting: "Scheduling …",
      problems: (days) => ({
        invalid: "Please enter a date and a time.",
        too_soon: "Pick a time at least one minute from now.",
        too_late: `Pick a time at most ${days} days from now.`,
      }),
      bounds: (days) => `Pick a time between one minute and ${days} days from now.`,
    },
  },
  search: {
    title: "Search",
    description: "Messages and file names from the conversations you belong to.",
    label: "What are you looking for?",
    placeholder: "Words from a message or a file name",
    submit: "Search",
    tooLong: (max) => `A search holds at most ${max} characters.`,
    hint: "All words must occur, in any form of their stem. Text in quotes is searched as a phrase, “or” between two words lets one of them do, a minus in front of a word excludes it.",
    filters: {
      title: "Narrow the search",
      conversation: "Conversation",
      anyConversation: "All conversations",
      unknownConversation: "Another conversation",
      author: "Written by",
      anyAuthor: "Anybody",
      unknownAuthor: "Somebody else",
      authorsFailed: "The members for “Written by” were not loaded",
      authorFailed: "The member chosen for “Written by” was not loaded",
      authorSearch: "Search authors",
      authorSearchPlaceholder: "Name",
      authorsMore: "There are more; the search field narrows the choice.",
      since: "From",
      until: "To",
      hasFile: "Only messages with a file",
      reset: "Reset filters",
    },
    start: {
      title: "No search yet",
      text: "Type what you are looking for above and press Enter.",
    },
    pending: "Searching …",
    empty: {
      title: (query) => `Nothing found for “${query}”`,
      text: "The search finds whole words, not parts of words. Check the spelling or leave a word out.",
      filtered: "The search is narrowed. Without filters there may be hits.",
    },
    results: "Hits",
    count: (count, more) => (more ? `${hits(count)}, more to come` : hits(count)),
    open: "Go to message",
    inThread: "Reply in a thread",
  },
  composer: {
    label: (name) => `Message to ${name}`,
    hint: "Enter sends, Shift+Enter starts a new line.",
    hintTouch: "Enter starts a new line, “Send” sends.",
    send: "Send",
    remaining: (count) => (plural.select(count) === "one" ? `${count} character left` : `${count} characters left`),
    tooLong: (count) =>
      plural.select(count) === "one" ? `${count} character too many` : `${count} characters too many`,
    emoji: "Insert emoji",
    suggestions: {
      label: {
        member: "Members and groups to mention",
        channel: "Channels to refer to",
        emoji: "Emoji",
        command: "Commands",
      },
      broadcast: {
        channel: "Everyone in this conversation",
        here: "Everyone who is here right now",
      },
      group: (name, count) => `Group ${name}, ${members(count)}`,
    },
    command: {
      onlyYou: "Only you can see this.",
      dismiss: "Hide reply",
      failed: "The command was not run.",
    },
    typing: {
      one: (name) => `${name} is typing …`,
      two: (first, second) => `${first} and ${second} are typing …`,
      three: (first, second, third) => `${first}, ${second} and ${third} are typing …`,
      several: "Several people are typing …",
    },
  },
  presence: {
    status: {
      online: "Online",
      away: "Away",
      offline: "Offline",
    },
    own: {
      label: (status) => `Your status in this space: ${status}`,
      title: "Your status in this space",
      active: "Active",
      activeHint: "Online for as long as you are doing something here",
      away: "Away",
      awayHint: "Until you take it back",
      failed: "The status was not changed",
    },
  },
  hotkeys: {
    title: "Keyboard shortcuts",
    description: "Every shortcut can be reassigned. Your assignments apply on this device.",
    open: "Keyboard shortcuts",
    groups: {
      navigation: "Navigation",
      emoji: "Emoji",
      help: "Help",
    },
    names: {
      "switcher.open": "Open the quick switcher",
      "conversation.previous": "Previous conversation",
      "conversation.next": "Next conversation",
      "conversation.previousUnread": "Previous unread conversation",
      "conversation.nextUnread": "Next unread conversation",
      "threads.open": "Open threads",
      "search.open": "Open search",
      "emoji.skinTones": "Show the skin tones of an emoji",
      "pins.toggle": "Show or close pinned messages",
      "shortcuts.show": "Show keyboard shortcuts",
    },
    unbound: "Not assigned",
    custom: "Your assignment",
    change: "Change",
    changeFor: (name) => `Change the shortcut for “${name}”`,
    reset: "Reset",
    resetFor: (name) => `Reset the shortcut for “${name}”`,
    cancel: "Cancel",
    recording: "Press the new key combination. Escape cancels, Backspace removes the shortcut.",
    conflict: (name) => `Already in use: ${name}`,
    needsModifier:
      "A shortcut needs Ctrl or the command key, so that it does not fire while you type. Alt is enough only with a key that types nothing, such as an arrow.",
    rejected: "This key combination cannot be used.",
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
  },
  members: {
    title: "Members",
    description: "Who belongs to this space and which role each person has.",
    you: "You",
    deletedAccount: "Deleted user",
    status: {
      active: "Active",
      deactivated: "Deactivated",
      removed: "Removed",
    },
    actionsFor: (name) => `Actions for ${name}`,
    role: "Role",
    deactivate: "Deactivate",
    activate: "Reactivate",
    remove: "Remove from space",
    rename: "Your profile in this space",
    leave: "Leave space",
    confirmRemove: {
      title: (name) => `Remove ${name}?`,
      text: "The person loses access to this space immediately. Their messages stay.",
      privateChannels: deletesPrivateChannels,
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
      privateChannels: (count) => `${privateChannels(count)} will have no active member.`,
      confirm: "Deactivate",
    },
    confirmDemote: {
      title: (role) => `Lower your own role to ${role}?`,
      text: "You give up permissions in this space and cannot give them back to yourself.",
      confirm: "Lower my role",
    },
    roleChanged: (name, role) => `${name} is now ${role}`,
    deactivated: (name) => `${name} is deactivated`,
    activated: (name) => `${name} is active again`,
    removed: "The member has been removed",
    left: (space) => `You have left ${space}`,
    renamed: "Display name saved",
    roleFailed: "The role was not changed",
    statusFailed: "The status was not changed",
    removeFailed: "The member was not removed",
    leaveFailed: "You have not left the space",
    profile: {
      title: "Your profile in this space",
      description: (space) =>
        `This is how you appear in ${space}. Without a name or picture of your own here, the ones from your profile apply.`,
      displayName: "Display name",
      picture: "Picture",
      pictureHint:
        "Shown next to your name in this space only, instead of your profile picture. Nacho crops it to a square.",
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
    rights: "Member permissions",
    messages: "Messages",
    switches: {
      membersMayInvite: {
        label: "Members may invite",
        hint: "Otherwise only owners and admins invite.",
      },
      invitationLinksEnabled: {
        label: "Allow invitation links",
        hint: "When turned off, invitation links can neither be created nor accepted.",
      },
      membersMayCreateChannels: {
        label: "Members may create channels",
        hint: "Otherwise only owners and admins create channels.",
      },
      membersMayMentionChannel: {
        label: "Members may use @channel and @here",
        hint: "Otherwise only owners and admins mention a whole channel or a group of more than 50 members. In direct messages everybody may.",
      },
      membersMayManageGroups: {
        label: "Members may create groups",
        hint: "They then manage the groups they created. Otherwise only owners and admins create groups.",
      },
      linkPreviews: {
        label: "Previews of links",
        hint: "Nacho fetches the page behind the first three links of a message and shows its title, description and picture below it.",
      },
    },
    search: {
      title: "Search",
      language: "Search language",
      languageHint:
        "The search stems words in this language: “report” then finds “reports” as well. After a change it takes a moment until older messages are found that way.",
      languages: { de: "German", en: "English" },
    },
    saved: "Settings saved",
    auditLog: {
      title: "Audit log",
      text: "Who changed members, roles, invitations, channels and settings, and when. Reading the log is not recorded in it.",
      open: "Open audit log",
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
        members: "Members",
        invitations: "Invitations",
        channels: "Channels",
        groups: "User groups",
        content: "Messages and files",
      },
      wholeGroup: {
        space: "Everything about the space",
        members: "Everything about members",
        invitations: "Everything about invitations",
        channels: "Everything about channels",
        groups: "Everything about user groups",
        content: "Everything about messages and files",
      },
      actions: {
        "space.created": "Space created",
        "space.updated": "Settings changed",
        "space.deleted": "Space deleted",
        "space.restored": "Space restored",
        "space.exported": "Space exported",
        "member.joined": "Joined",
        "member.role_changed": "Role changed",
        "member.deactivated": "Deactivated",
        "member.reactivated": "Reactivated",
        "member.removed": "Removed from the space",
        "member.left": "Left the space",
        "invitation.created": "Invited",
        "invitation.renewed": "Invitation sent again",
        "invitation.revoked": "Invitation revoked",
        "channel.created": "Channel created",
        "channel.updated": "Channel changed",
        "channel.deleted": "Channel deleted",
        "channel.member_added": "Added to a channel",
        "channel.member_removed": "Removed from a channel",
        "group.created": "Group created",
        "group.updated": "Group changed",
        "group.deleted": "Group deleted",
        "group.member_added": "Added to a group",
        "group.member_removed": "Removed from a group",
        "message.deleted": "Message deleted",
        "message.file_removed": "File removed from a message",
        "file.blocked": "File blocked",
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
      "settings.linkPreviews": "link previews",
      handle: "handle",
      topic: "topic",
      description: "description",
      private: "visibility",
      archived: "archiving",
      default: "default channel",
      main: "main channel",
    },
    list: (items) => list.format(items),
    actions: {
      "space.created": ({ actor }) => `${actor} created the space`,
      "space.updated": ({ actor, changed }) =>
        changed === "" ? `${actor} changed the settings` : `${actor} changed the settings: ${changed}`,
      "space.deleted": ({ actor }) => `${actor} deleted the space`,
      "space.restored": ({ actor }) => `${actor} restored the space`,
      "space.exported": ({ actor }) => `${actor} exported the space`,
      "member.joined": ({ target }) => `${target} joined the space`,
      "member.role_changed": ({ actor, target, from, to }) => `${actor} changed ${target}’s role from ${from} to ${to}`,
      "member.deactivated": ({ actor, target }) => `${actor} deactivated ${target}`,
      "member.reactivated": ({ actor, target }) => `${actor} reactivated ${target}`,
      "member.removed": ({ actor, target }) => `${actor} removed ${target} from the space`,
      "member.left": ({ target, reason }) =>
        reason === "account_deleted"
          ? `${target} left the space because the account was deleted`
          : `${target} left the space`,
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
      "channel.deleted": ({ actor, target, reason }) =>
        reason === "empty"
          ? `The channel ${target} was deleted because no member was left`
          : reason === "orphaned"
            ? `${actor} deleted the private channel ${target}, which had no active member left`
            : `${actor} deleted the channel ${target}`,
      "channel.member_added": ({ actor, target, member, all, count }) =>
        all ? `${actor} added ${members(count)} of the space to ${target}` : `${actor} added ${member} to ${target}`,
      "channel.member_removed": ({ actor, target, member }) => `${actor} removed ${member} from ${target}`,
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
    },
    unknown: (actor, code) => `${actor}: ${code}`,
  },
  invitation: {
    title: (space) => `Invitation to ${space}`,
    text: "You have been invited to join this space.",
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
        text: "An admin has deactivated your membership in this space. Please contact the admins of the space.",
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
      member: {
        title: "Remove your picture in this space?",
        description: "Your profile picture, or without one your initials, will appear next to your name here again.",
      },
      confirm: "Remove picture",
    },
  },
  accountInvitations: {
    title: "Open invitations",
    description: "Invitations sent to your email address.",
    empty: "There is no invitation for you at the moment.",
    invitedBy: (name) => `Invited by ${name}`,
    expires: (date) => `Valid until ${date}`,
    accept: "Join",
    acceptSpace: (space) => `Join ${space}`,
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
        mentions: "When somebody mentions you, and for replies in threads you follow.",
        muted: "No notifications, not even for mentions. Unread messages do not count.",
      },
      failed: "The notifications were not changed",
      muted: "Muted",
    },
    profile: {
      title: "Notifications",
      text: "The ways Nacho reaches you. What it notifies you about, you choose at each conversation.",
      browser: "In the browser",
      browserHint: "A notification while Nacho is open in a tab and you are not looking at it.",
      push: "Web push",
      pushHint: "Even when no tab is open, in every browser where you allowed notifications.",
      email: "Email",
      emailHint:
        "When something stays unread for 15 minutes and you are not on Nacho. The email says where something is waiting, not what was written.",
      sound: "Play a sound",
      soundHint:
        "With a notification in the browser, in a tab you have used. Notifications by web push sound as set in your system.",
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
    picture: "Picture",
    pictureHint: "Shown next to your name in all spaces. Nacho crops it to a square.",
    security: {
      title: "Sign-in and security",
      text: "You manage your email address, password and two-factor sign-in on the account pages of the sign-in service.",
      email: "Email address",
      link: "Open account pages",
      newTab: "(opens in a new tab)",
    },
    export: {
      title: "Your data",
      text: "A JSON file with your profile, your sign-ins and everything you wrote in your spaces. Your password and sign-ins with Google or Microsoft are shown in the account settings.",
      button: "Download data",
    },
    deletion: {
      title: "Delete account",
      text: "Removes your sign-in, your profile and your membership in all spaces. This cannot be undone.",
      button: "Delete account …",
      dialog: {
        title: "Delete account?",
        text: "You are signed out on all devices at once. Your messages and files stay in the spaces; instead of your name they show “Deleted user”.",
        lastOwner:
          "You are the only owner of these spaces. Make someone else an owner there or delete the space first, then you can delete your account.",
        confirmLabel: (email: string) => `To confirm, enter your email address: ${email}`,
        confirm: "Delete account",
        deleting: "Deleting …",
      },
    },
  },
};
