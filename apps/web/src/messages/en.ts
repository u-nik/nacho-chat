import type { ChannelField, ChannelLock } from "@/lib/channels";
import type { Messages } from "./de";

const plural = new Intl.PluralRules("en");
const days = (count: number) => (plural.select(count) === "one" ? `${count} day` : `${count} days`);
const times = (count: number) => (plural.select(count) === "one" ? `${count} time` : `${count} times`);
const unread = (count: number) =>
  plural.select(count) === "one" ? `${count} unread message` : `${count} unread messages`;
const members = (count: number) => (plural.select(count) === "one" ? `${count} member` : `${count} members`);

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
  },
  notifications: {
    region: "Notifications",
  },
  signedOut: {
    title: "You are signed out",
    text: "Your session has ended in all tabs of this browser.",
    signIn: "Sign in again",
  },
  loginFailed: {
    title: "Sign-in not completed",
    reasons: {
      expired: "Signing in took too long or was started again in another tab.",
      denied: "Signing in was cancelled.",
      unverified: "Your email address is not verified yet. Please open the link in the email from Nacho.",
      unavailable: "Signing in is unavailable right now. Please try again in a few minutes.",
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
    channel_name_taken: "There is already a channel with this name.",
    conversation_archived: "This channel is archived. Nothing changes here any more.",
    default_channel: "This is not possible while the channel is a default channel.",
    forbidden: "You do not have permission to do this.",
    internal: "Something went wrong on the server.",
    invalid_request: "Your input was not accepted.",
    invitation_gone: "This invitation is no longer valid.",
    invitation_not_for_you: "This invitation is for a different email address.",
    last_owner: "A space needs at least one owner. Appoint another one first.",
    limit_reached: "A limit has been reached. Please try again later.",
    main_channel: "Everyone belongs to the main channel. It cannot be left.",
    member_deactivated: "Your membership in this space is deactivated.",
    name_required: "Please enter your name first.",
    not_found: "This does not exist, or not any more.",
    origin_rejected: "The request was rejected for security reasons. Please reload the page.",
    precondition_failed: "Someone has changed this in the meantime. Your input is not saved.",
    precondition_required: "The version to save against is missing. Please reload the page.",
    slug_taken: "This address is already taken.",
    unauthenticated: "You are no longer signed in.",
    unknown_command: "There is no such command. /help shows them all.",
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
    spaceWithUnread: (name, count) => `${name}, ${unread(count)}`,
  },
  accountMenu: {
    signedInAs: "Signed in as",
    profile: "Profile",
    signOut: "Sign out",
    signingOut: "Signing out …",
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
      restored: (name) => `${name} has been restored`,
      limitReached: (perAccount) =>
        `There is no room to restore it: an account can be in at most ${perAccount} spaces. Leave another space, then try again.`,
    },
    nav: {
      manage: "Administration",
      members: "Members",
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
    failed: "Your conversations could not be loaded.",
    createChannel: "Create channel",
    browseChannels: "Browse channels",
    newDirect: "New direct message",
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
      rolesFailed: "The roles of the members were not loaded",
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
        submit: (count) => (count === 0 ? "Add" : `Add ${members(count)}`),
        submitting: "Adding …",
        added: (count) => `${members(count)} added`,
        failed: "Not everyone was added",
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
    loading: "Loading more members …",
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
    newMessages: "New messages",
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
    markUnread: "Mark as unread",
    markUnreadFailed: "The message was not marked as unread",
    edit: "Edit",
    editLabel: "Edit message",
    editHint: "Enter saves, Shift+Enter starts a new line, Escape cancels.",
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
  },
  composer: {
    label: (name) => `Message to ${name}`,
    hint: "Enter sends, Shift+Enter starts a new line.",
    send: "Send",
    remaining: (count) => (plural.select(count) === "one" ? `${count} character left` : `${count} characters left`),
    tooLong: (count) =>
      plural.select(count) === "one" ? `${count} character too many` : `${count} characters too many`,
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
    rename: "Change display name",
    leave: "Leave space",
    confirmRemove: {
      title: (name) => `Remove ${name}?`,
      text: "The person loses access to this space immediately. Their messages stay.",
      confirm: "Remove",
    },
    confirmLeave: {
      title: (space) => `Leave ${space}?`,
      text: "You lose access to this space. You can only come back with a new invitation.",
      confirm: "Leave",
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
    displayName: {
      title: "Display name in this space",
      description: (space) => `This is how you appear in ${space}. Leave it empty to use the name from your profile.`,
      label: "Display name",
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
    rights: "Member permissions",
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
    },
    saved: "Settings saved",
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
  accountInvitations: {
    title: "Open invitations",
    description: "Invitations sent to your email address.",
    empty: "There is no invitation for you at the moment.",
    invitedBy: (name) => `Invited by ${name}`,
    expires: (date) => `Valid until ${date}`,
    accept: "Join",
    acceptSpace: (space) => `Join ${space}`,
  },
  profile: {
    title: "Profile",
    description: "Your name and language apply in all spaces.",
    name: "Name",
    locale: "Language",
    locales: {
      auto: "Same as browser",
      de: "Deutsch",
      en: "English",
    },
    saved: "Profile saved",
    security: {
      title: "Sign-in and security",
      text: "You manage your email address, password and two-factor sign-in on the account pages of the sign-in service.",
      email: "Email address",
      link: "Open account pages",
      newTab: "(opens in a new tab)",
    },
  },
};
