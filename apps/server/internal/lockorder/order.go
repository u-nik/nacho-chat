package lockorder

import (
	"reflect"
	"slices"
	"strings"
)

// Kind is a kind of row that transactions lock.
type Kind struct {
	Table string
	// Under is the kind above for rows that nobody locks without the row of that kind they belong to, which By names,
	// locked for no key update or for update first. Behind that lock, their own order does not matter.
	Under, By string
	// One is a table that has a single row.
	One bool
}

// Exception is a lock that breaks the rule and still never closes a circle.
type Exception struct {
	// Query is the name of the statement.
	Query string
	// Table is the kind of row it locks. Without it, the check passes over the statement as a whole.
	Table string
	// After is what the transaction has locked before, where the order between the two is what breaks the rule: kinds of
	// rows, or statements that have locked rows of the same kind.
	After []string
	// Held is a statement that has locked the same rows before, where the check cannot tell that they are the same.
	Held string
	// Behind is what the transaction has to hold for the reason to be true. Without it, the exception does not count.
	Behind Hold
	// Reason says why no circle can close. An exception without After and Held is for what the statement does by itself:
	// it locks several rows in no order, one row that the check takes for several, or a row without the one it is under.
	Reason string
}

// Hold is a lock on a row of a kind, and how strong it is at the least.
type Hold struct {
	Table    string
	Strength Strength
}

// Rules are the order of locks and its exceptions.
type Rules struct {
	Kinds      []Kind
	Exceptions []Exception
}

// Order is the order in which every transaction of the server locks rows: from the top to the bottom, several rows of
// one kind in the order of their primary key. ARCHITECTURE.md tells what it means for a change.
var Order = Rules{
	Kinds: []Kind{
		// What lines up behind a limit does so before it locks any row.
		{Table: Advisory},

		// Who acts, and how they sign in.
		{Table: "accounts"},
		{Table: "account_avatars", Under: "accounts", By: "account_id"},
		{Table: "client_settings"},
		{Table: "account_totp"},
		{Table: "account_passkeys"},
		{Table: "account_credentials"},
		{Table: "account_browsers"},
		{Table: "account_recovery_codes"},
		{Table: "account_identities"},
		{Table: "captcha_solutions"},
		{Table: "used_passkey_challenges"},
		{Table: "email_sends"},
		{Table: "email_links"},
		{Table: "email_notices"},

		{Table: "spaces"},
		{Table: "space_icons", Under: "spaces", By: "space_id"},
		{Table: "space_domains", Under: "spaces", By: "space_id"},
		{Table: "space_roles", Under: "spaces", By: "space_id"},
		{Table: "user_groups", Under: "spaces", By: "space_id"},
		{Table: "user_group_members", Under: "spaces", By: "space_id"},
		// The job that fills the partitions of the search index holds the Space only so that it stays.
		{Table: "search_unfilled"},

		// A command is held while its answer is posted.
		{Table: "custom_commands"},
		{Table: "command_responses"},

		// An import holds its row while it writes the channels and what is said in them.
		{Table: "space_imports"},
		{Table: "import_channels", Under: "space_imports", By: "import_id"},
		{Table: "import_people", Under: "space_imports", By: "import_id"},

		// Where something is said. An invitation names channels, so it comes after them.
		{Table: "conversations"},
		{Table: "shared_conversations", Under: "conversations", By: "conversation_id"},
		{Table: "conversation_links", Under: "conversations", By: "conversation_id"},
		{Table: "calls"},
		{Table: "call_participants", Under: "calls", By: "call_id"},
		{Table: "invitations", Under: "spaces", By: "space_id"},
		{Table: "invitation_channels", Under: "invitations", By: "invitation_id"},

		// What a person is signed in with, and what hangs on it.
		{Table: "sessions"},
		{Table: "app_sign_in_codes"},
		{Table: "push_subscriptions"},
		{Table: "call_joins"},
		{Table: "app_connection_codes"},
		{Table: "app_connections"},
		{Table: "app_connection_tokens"},

		{Table: "messages"},
		{Table: "mentions", Under: "messages", By: "message_id"},
		{Table: "reactions", Under: "messages", By: "message_id"},
		{Table: "message_acknowledgements", Under: "messages", By: "message_id"},
		{Table: "pinned_messages", Under: "messages", By: "message_id"},
		{Table: "message_search", Under: "messages", By: "message_id"},
		{Table: "search_entries", Under: "messages", By: "message_id"},
		{Table: "message_forwards", Under: "messages", By: "message_id"},
		{Table: "self_deleting_messages", Under: "messages", By: "message_id"},
		{Table: "message_openings", Under: "messages", By: "message_id"},
		{Table: "message_versions", Under: "messages", By: "message_id"},
		{Table: "message_copies"},
		{Table: "message_actions"},
		{Table: "link_previews"},
		{Table: "link_preview_images_removed"},
		{Table: "link_preview_budgets"},

		{Table: "workflows"},
		{Table: "workflow_channels", Under: "workflows", By: "workflow_id"},
		{Table: "workflow_runs"},
		{Table: "workflow_request_budgets"},
		{Table: "workflow_capped_starts"},

		// Who belongs to a Space, and what they have there.
		{Table: "memberships"},
		{Table: "member_avatars", Under: "memberships", By: "member_id"},
		{Table: "external_members", Under: "memberships", By: "member_id"},
		{Table: "imported_members", Under: "memberships", By: "member_id"},
		{Table: "channel_groups", Under: "memberships", By: "member_id"},
		{Table: "channel_group_entries", Under: "memberships", By: "member_id"},
		{Table: "sidebar_sections", Under: "memberships", By: "member_id"},
		{Table: "notification_keywords", Under: "memberships", By: "member_id"},
		{Table: "bots"},
		{Table: "api_tokens"},
		{Table: "app_connection_spaces"},
		{Table: "incoming_webhooks"},
		{Table: "custom_emoji"},
		{Table: "scheduled_messages"},
		{Table: "files"},
		{Table: "thread_subscriptions"},
		{Table: "saved_messages"},
		{Table: "notifications"},
		{Table: "drafts"},
		{Table: "conversation_members"},
		{Table: "channel_invitations"},

		// What goes out.
		{Table: "event_subscriptions"},
		{Table: "event_deliveries", Under: "event_subscriptions", By: "subscription_id"},
		{Table: "event_delivery_budgets"},
		{Table: "search_engine", One: true},
		{Table: "river_job"},
		{Table: "river_leader"},
		{Table: "river_queue"},
		{Table: "river_notification"},
	},
	Exceptions: slices.Concat(ofRiver, ofOurs),
}

const riversOwn = "a statement of River: it runs in a transaction of River's own, which locks nothing of ours"

// ofRiver are the statements of the library that runs the jobs. JobInsertFastMany is not among them: with a unique key
// it locks the job that is there already.
var ofRiver = []Exception{
	{Query: "JobDelete", Reason: "takes back the job that a row names, which the transaction holds: nobody else waits for that job"},
	{Query: "JobDeleteMany", Reason: "as JobDelete, for the jobs of several rows; it passes over what somebody else holds"},
	{Query: "JobCancel", Reason: riversOwn},
	{Query: "JobDeleteBefore", Reason: riversOwn},
	{Query: "JobGetAvailable", Reason: riversOwn},
	{Query: "JobRescueMany", Reason: riversOwn},
	{Query: "JobRetry", Reason: riversOwn},
	{Query: "JobSchedule", Reason: riversOwn},
	{Query: "JobSetStateIfRunningMany", Reason: riversOwn},
	{Query: "LeaderAttemptElect", Reason: riversOwn},
	{Query: "LeaderAttemptReelect", Reason: riversOwn},
	{Query: "LeaderDeleteExpired", Reason: riversOwn},
	{Query: "LeaderResign", Reason: riversOwn},
	{Query: "QueueCreateOrSetUpdatedAt", Reason: riversOwn},
	{Query: "QueueDeleteExpired", Reason: riversOwn},
	{Query: "NotificationDeleteBefore", Reason: riversOwn},
}

const (
	heldForUpdate = "the conversation is held for update, and whoever locks a message of it and such a row holds the conversation first"
	oneConnection = "takes no codes: the function does so only where it ends all connections of an account"
	oneOpen       = "one row: a channel has one open invitation at the most"
)

var (
	account      = Hold{Table: "accounts", Strength: NoKeyUpdate}
	space        = Hold{Table: "spaces", Strength: NoKeyUpdate}
	conversation = Hold{Table: "conversations", Strength: Update}
)

var ofOurs = []Exception{
	// Accounts and what they are signed in with.
	{
		Query: "CreateSessionFrom", Table: "accounts",
		Reason: "one row: the account of the session it copies",
	},
	{
		Query: "DeleteAccount", Table: "accounts",
		Reason: "one row: the account that nacho_delete_account is given",
	},
	{
		Query: "DeleteAccountLinks", Table: "email_links", After: []string{"TakeEmailLink"}, Behind: account,
		Reason: "the links of one account, whose row the transaction holds, as whoever takes or replaces one of them does; sending one locks nothing after it, and the removal of expired links waits for nobody",
	},
	{
		Query: "DeleteIdentityLink", Table: "email_links",
		Reason: "one row: an account has one link of a purpose at the most",
	},
	{
		Query: "SetPassword", Table: "account_credentials", After: []string{"email_links"}, Behind: account,
		Reason: "the password of an account whose row the transaction holds or has created, as whoever takes a link and a password of it does",
	},
	{
		Query: "DeleteAccountBrowsers", Table: "account_browsers", After: []string{"email_links"}, Behind: account,
		Reason: "the browsers of an account whose row the transaction holds or has created: whoever locks one of them and then anything else holds the account first",
	},
	{
		Query: "DeleteAccountBrowser", Table: "account_browsers", After: []string{"email_links"}, Behind: account,
		Reason: "the browser that sets the password through a link, as DeleteAccountBrowsers",
	},
	{
		Query: "CreateOwnSession", Table: "accounts", After: []string{"email_links"}, Behind: account,
		Reason: "the account the transaction has created with the link: nobody else knows it yet",
	},
	{
		Query: "DeleteStaleEmailNotices", Table: "email_notices",
		Reason: "every other transaction locks one notice and then nothing more",
	},
	{
		Query: "EndAppConnection", Table: "app_connections", Held: "LockAppConnection",
		Reason: "ends the connection whose refresh token somebody used twice",
	},
	{
		Query: "EndAppConnections", Table: "app_connection_codes", Behind: account,
		Reason: "the codes of one account, whose row the transaction holds",
	},
	{
		Query: "EndAppConnection", Table: "app_connection_codes", Reason: oneConnection,
	},
	{
		Query: "EndAppConnection", Table: "app_connection_codes", After: []string{"app_connections", "app_connection_tokens"}, Reason: oneConnection,
	},
	{
		Query: "RemoveExpiredAppConnections", Table: "app_connections", Held: "RemoveExpiredAppConnections",
		Reason: "ends the connections it has just locked with skip locked",
	},
	{
		Query: "HoldActiveMembership", Table: "memberships", After: []string{"HoldActiveMembership"},
		Reason: "one in each Space of a connection, in the order of the Spaces (auth.hold)",
	},

	// Conversations and members.
	{
		Query: "GetMainConversation", Table: "conversations",
		Reason: "one row: a Space has one main channel at the most",
	},
	{
		Query: "GetMainConversation", Table: "conversations", Held: "LockMainAndChannel",
		Reason: "the main channel is locked together with the channel that takes its place",
	},
	{
		Query: "LockConversation", Table: "conversations", Held: "LockMainAndChannel",
		Reason: "the channel that becomes the main one is locked together with the one before",
	},
	{
		Query: "CountMembersChange", Table: "shared_conversations", Behind: space,
		Reason: "counts for the copies that a member has changed, under the lock of the Space: whoever else holds such a link waits only for external members then",
	},
	{
		Query: "ListDefaultConversations", Table: "conversations", Held: "LockChannelsOfNewcomer",
		Reason: "the default channels are locked before somebody joins, and none becomes one without the lock of the Space",
	},
	{
		Query: "ForgetCallJoins", Table: "call_joins", Held: "LockJoinsOfChannels",
		Reason: "the joins of the call that ends with its channel, locked together with it",
	},
	{
		Query: "LockMember", Table: "memberships", Held: "GetMembershipOfAccount",
		Reason: "the member whose membership of the account it was",
	},
	{
		Query: "RemoveExternalMembersOfPeer", Table: "conversation_members",
		After:  []string{"channel_invitations", "RemoveConversationMember", "RemoveExternalMembersOfPeer", "RemoveMemberFromChannels"},
		Behind: conversation,
		Reason: "the conversation is held for update, which whoever locks such a row holds first, except for a member who changes only their own and then locks nothing more",
	},
	{
		Query: "UpdateExternalMembership", Table: "memberships", After: []string{"UpdateExternalMembership", "ForgetExternalMember"}, Behind: space,
		Reason: "external members only, and those change only under the lock of the Space, which the transaction has",
	},
	{
		Query: "ForgetExternalMember", Table: "memberships", After: []string{"UpdateExternalMembership", "ForgetExternalMember"}, Behind: space,
		Reason: "external members only, and those change only under the lock of the Space, which the transaction has",
	},
	{
		Query: "RemoveUnsharedExternalMembers", Table: "memberships",
		After: []string{
			"app_connection_spaces", "scheduled_messages", "files", "thread_subscriptions", "saved_messages", "notifications", "drafts", "conversation_members",
			"channel_invitations", "UpdateExternalMembership", "ForgetExternalMember", "LockMember", "RemoveUnsharedExternalMembers",
			"ForgetActivityVisited", "SetMemberColors", "UpdateMembership",
		},
		Behind: space,
		Reason: "external members only, and those change only under the lock of the Space, which the transaction has",
	},
	{
		Query: "RevokeOpenChannelInvitations", Table: "channel_invitations", Reason: oneOpen,
	},
	{
		Query: "AcceptChannelInvitation", Table: "channel_invitations", Reason: "one row: the invitation with this token",
	},
	{
		Query: "RevokeOpenChannelInvitationsOfSpace", Table: "channel_invitations", After: []string{"RevokeOpenChannelInvitations"}, Behind: space,
		Reason: "the Space is being deleted under its lock, and only a transaction with that lock locks more than one invitation",
	},

	// Messages.
	{
		Query: "LockMessage", Table: "messages", After: []string{"scheduled_messages", "memberships"},
		Behind: conversation, Reason: heldForUpdate,
	},
	{
		Query: "FillMessageTombstone", Table: "message_copies", After: []string{"memberships"},
		Behind: conversation, Reason: heldForUpdate,
	},
	{
		Query: "DeleteMessageActions", Table: "message_actions", After: []string{"memberships"},
		Behind: conversation, Reason: heldForUpdate,
	},
	{
		Query: "RemovePreviewsExcept", Table: "link_previews", After: []string{"memberships"},
		Behind: conversation, Reason: heldForUpdate,
	},
	{
		Query: "TakePreviewsOfMessage", Table: "link_previews", After: []string{"memberships"},
		Behind: conversation, Reason: heldForUpdate,
	},
	{
		Query: "RemovePreviewsExcept", Table: "link_preview_images_removed", After: []string{"memberships"},
		Reason: "notes pictures under names of their own that nobody else notes",
	},
	{
		Query: "DeleteScheduledMessagesOfConversation", Table: "scheduled_messages",
		After: []string{
			"files", "thread_subscriptions", "saved_messages", "notifications", "drafts", "conversation_members", "channel_invitations",
			"LockScheduledMessagesOfMember", "DeleteScheduledMessagesOfMember", "DeleteScheduledMessagesOfConversation",
		},
		Behind: space,
		Reason: "whoever else locks more than one has the lock of the Space, as the transaction does; sending one holds the conversation first, and its author changes one and then waits only for its own files and its job",
	},
	{
		Query: "DeleteReminderNotification", Table: "notifications",
		Reason: "one row: a member has one reminder of a message at the most",
	},
	{
		Query: "DeleteSavedMessagesOfConversation", Table: "saved_messages",
		After: []string{
			"notifications", "drafts", "conversation_members", "channel_invitations",
			"DeleteSavedMessagesOfMemberIn", "DeleteSavedMessagesOfMember", "DeleteSavedMessagesOfConversation",
		},
		Behind: conversation,
		Reason: "whoever else locks what several members saved from the channel holds it first, as whoever saves from it and the job of a reminder do; a member changes one entry and then waits only for its notification and its job",
	},
	{
		Query: "IndexMessages", Table: "message_search", Behind: Hold{Table: "space_imports", Strength: NoKeyUpdate},
		Reason: "an import writes the rows of messages it has just stored, which nobody else knows of yet",
	},
	{
		Query: "RemoveStandIns", Table: "memberships", Held: "LockStandInsToDiscard",
		Reason: "removes the members that statement has locked, all of them and no others",
	},
	{
		Query: "NoteImportedReplies", Table: "messages", Held: "LockImportedRoots",
		Reason: "changes the messages that statement has locked, all of them and no others",
	},

	{
		Query: "LockDraft", Table: "drafts",
		Reason: "one row: a member has one draft of a conversation or a thread at the most",
	},
	{
		Query: "DeleteDraftsOfConversation", Table: "drafts",
		After:  []string{"conversation_members", "channel_invitations", "DeleteDraftsOfMember", "DeleteDraftsOfConversation"},
		Behind: space,
		Reason: "whoever else locks more than one has the lock of the Space, as the transaction does, or like retention holds the Space against it; sending one holds the conversation first, and saving or deleting one waits for nothing after it",
	},

	// Bots.
	{
		Query: "MatchEventSubscriptions", Table: "event_subscriptions", After: []string{"DeleteEventSubscriptionsOfBot"}, Behind: space,
		Reason: "held for key share, for which only a removal under the lock of the Space keeps others waiting, and the transaction has that lock",
	},
}

func (r Rules) position(table string) int {
	return slices.IndexFunc(r.Kinds, func(k Kind) bool { return k.Table == table })
}

// passes reports whether the check passes over a statement as a whole.
func (r Rules) passes(query string) bool {
	return slices.ContainsFunc(r.Exceptions, func(e Exception) bool { return e.Query == query && e.Table == "" })
}

// excepts reports whether an exception covers a lock that breaks the order after what the transaction has locked before,
// or the order of its own rows without it; holds says what the transaction holds.
func (r Rules) excepts(query, table, after string, holds func(Hold) bool) bool {
	return slices.ContainsFunc(r.Exceptions, func(e Exception) bool {
		if e.Query != query || e.Table == "" || e.Table != table || e.Held != "" || (e.Behind != Hold{} && !holds(e.Behind)) {
			return false
		}
		return slices.Contains(e.After, after) || (after == "" && len(e.After) == 0)
	})
}

// locked reports whether a statement that ran has locked the rows of this one.
func (r Rules) locked(query, table string, ran func(string) bool) bool {
	return slices.ContainsFunc(r.Exceptions, func(e Exception) bool {
		return e.Held != "" && e.Query == query && e.Table == table && ran(e.Held)
	})
}

// queuesJobs is the statement of River that puts jobs into the queue. Where a job with the same unique key is there
// already, it locks that one.
const queuesJobs = "JobInsertFastMany"

// uniqueJobs returns the jobs with a unique key that the statement queues, by their kind and what they are given, in
// the order in which it queues them. A job that is given nothing runs at intervals: River queues these, on one pod and
// in a transaction of its own.
func uniqueJobs(sql string, args []any) []string {
	list := func(column string) []string {
		before, _, ok := strings.Cut(sql, "[]) AS "+column)
		if !ok {
			return nil
		}
		before = before[strings.LastIndexByte(before, '(')+1:]
		number, ok := parameter(token{text: before[:strings.IndexByte(before+":", ':')]})
		if !ok || number < 1 || number > len(args) {
			return nil
		}
		return parts(args[number-1], true)
	}
	nothing := []string{"{}", plain(reflect.ValueOf([]byte("{}")))}
	keys, kinds, given := list("unique_key"), list("kind"), list("args")
	var jobs []string
	for i, key := range keys {
		if key == "" || key == "null" {
			continue
		}
		if i < len(given) && slices.Contains(nothing, given[i]) {
			continue
		}
		job := key
		if i < len(kinds) && i < len(given) {
			job = kinds[i] + "/" + given[i]
		}
		jobs = append(jobs, job)
	}
	return jobs
}
