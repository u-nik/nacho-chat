package tenant_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// doors are the ways into tenant data that do not check a membership: InSpace and AsAccount bind a
// transaction to somebody who acts, these do not. Each caller is listed here, so that a new one is a
// decision somebody made and a reviewer saw, not a line that slipped in.
var doors = map[string][]string{
	// Into a space the account is about to join or has just created; into the spaces it owns, to count
	// their owners before it is deleted. Into the spaces an account lets an application into, to note it in the
	// audit log of each: the spaces come from the account's own active memberships, listed in the same transaction (openSpaces) and then held.
	// Join enters a space only once the schema has offered it to the account through the domain of its address
	// (nacho_joinable_spaces).
	"Enter": {
		"internal/auth/connections.go: Connections.connect",
		"internal/auth/connections.go: hold",
		"internal/spaces/account_deletion.go: lastOwnerOf",
		"internal/spaces/domains.go: Join",
		"internal/spaces/invitations.go: AcceptAccountInvitation",
		"internal/spaces/invitations.go: AcceptInvitation",
		"internal/spaces/spaces.go: Create",
	},
	// Jobs, which act for the system. A call of an event subscription reads its subscription and notes how it went,
	// or that it was given up, as the system; what it is about, it reads as the bot, through InSpace (prepareCall).
	// Buttons on a message expire and close as the system, and the run that waited for them goes on, or fails, as the
	// system.
	// The start of workflows on a change reads what happened and starts runs as the system; a step reads the text of
	// the message as the bot, through InSpace (chat.Quote). So does the call of the address of a workflow, once its
	// secret matched (VerifyHook): it starts the run of that one activation; every step then sends as the bot. So does
	// the job of a schedule: nobody acts when its time comes, and the runs send as the bot; when it gives up, it ends the
	// schedule of its workflow as the system. The media server reports who joins and leaves a call, and nobody of the
	// space acts: the report notes it, or ends the call, as the system once its signature matched; so do the jobs that
	// compare a call with its room and take out who may no longer be there (docs/specification.md 3.29).
	"InSpaceAsSystem": {
		"internal/chat/actions.go: ActionsCloseWorker.Work",
		"internal/chat/actions.go: ActionsExpireWorker.Work",
		"internal/chat/calls.go: CallEvent",
		"internal/chat/calls.go: CallLeaveWorker.Work",
		"internal/chat/calls.go: checkCall",
		"internal/chat/calls.go: endNow",
		"internal/chat/file_jobs.go: FileScanWorker.Work",
		"internal/chat/file_jobs.go: FileScanWorker.block",
		"internal/chat/file_jobs.go: FileScanWorker.release",
		"internal/chat/file_jobs.go: FileThumbnailWorker.Work",
		"internal/chat/file_jobs.go: closeUploads",
		"internal/chat/file_jobs.go: fileChanged",
		"internal/chat/file_jobs.go: removeDeletedFiles",
		"internal/chat/files.go: reserveThumbnail",
		"internal/chat/forward_jobs.go: ForwardFilesWorker.Work",
		"internal/chat/forward_jobs.go: ForwardsClearWorker.Work",
		"internal/chat/forward_jobs.go: ForwardsSweepWorker.Work",
		"internal/chat/forward_jobs.go: settleForwardedFiles",
		"internal/chat/notification_jobs.go: DigestWorker.read",
		"internal/chat/notification_jobs.go: DigestWorker.settle",
		"internal/chat/notification_jobs.go: NotifyWorker.candidates",
		"internal/chat/notification_jobs.go: NotifyWorker.tell",
		"internal/chat/previews.go: LinkPreviewWorker.Work",
		"internal/chat/previews.go: LinkPreviewWorker.note",
		"internal/chat/previews.go: LinkPreviewWorker.picture",
		"internal/chat/previews.go: LinkPreviewWorker.resolve",
		"internal/chat/previews.go: removeRemovedPreviewImages",
		"internal/chat/purge.go: MessagePurge.step",
		"internal/chat/purge.go: PurgeWorker.remove",
		"internal/chat/reaction_keys.go: keyReactions",
		"internal/chat/retention_jobs.go: SpaceRetentionWorker.Work",
		"internal/chat/retention_jobs.go: expireBatch",
		"internal/chat/saved_jobs.go: SavedReminderWorker.due",
		"internal/chat/saved_jobs.go: SavedReminderWorker.remind",
		"internal/chat/scheduled.go: failScheduled",
		"internal/chat/search.go: SearchIndexWorker.Work",
		"internal/chat/search.go: indexSpace",
		// Shared channels (docs/specification.md 5.14): each job reads the space it copies from in one transaction
		// and writes the other space in another; none sees two spaces at once.
		"internal/chat/shared_forwards.go: forgetForwardAuthor",
		"internal/chat/shared_sync.go: SharedDirectWorker.Work",
		"internal/chat/shared_sync.go: SharedForgetWorker.Work",
		"internal/chat/shared_sync.go: SharedLeaveWorker.Work",
		"internal/chat/shared_sync.go: SharedMemberShownWorker.Work",
		"internal/chat/shared_sync.go: SharedMembersWorker.Work",
		"internal/chat/shared_sync.go: SharedMessageWorker.Work",
		"internal/chat/shared_sync.go: SharedRelinkWorker.Work",
		"internal/chat/shared_sync.go: SharedReturnWorker.move",
		"internal/chat/shared_sync.go: SharedReturnWorker.work",
		"internal/chat/shared_sync.go: SharedStartWorker.Work",
		"internal/chat/shared_sync.go: copyFiles",
		"internal/chat/shared_sync.go: copyPictures",
		"internal/chat/shared_sync.go: endFromPeer",
		"internal/chat/shared_sync.go: peerEnded",
		"internal/chat/shared_sync.go: readSourceMessage",
		// The import of a workspace (docs/specification.md 5.16): an owner starts it, through InSpace, and its jobs go on
		// for hours, also once that owner has gone. They write channels nobody sees until the last job.
		"internal/imports/check.go: StepWorker.channels",
		"internal/imports/check.go: StepWorker.count",
		"internal/imports/check.go: StepWorker.list",
		"internal/imports/check.go: StepWorker.ready",
		"internal/imports/jobs.go: CleanupWorker.tidy",
		"internal/imports/jobs.go: StepWorker.begin",
		"internal/imports/jobs.go: StepWorker.clear",
		"internal/imports/jobs.go: StepWorker.end",
		"internal/imports/jobs.go: StepWorker.fail",
		"internal/imports/jobs.go: StepWorker.goOn",
		"internal/imports/jobs.go: StepWorker.load",
		"internal/imports/jobs.go: StepWorker.removeSome",
		"internal/imports/jobs.go: deleteArchive",
		"internal/imports/people.go: StepWorker.directory",
		"internal/imports/people.go: StepWorker.meet",
		"internal/imports/report.go: ReportWorker.write",
		"internal/imports/write.go: StepWorker.finish",
		"internal/imports/write.go: writer.pins",
		"internal/imports/write.go: writer.store",
		"internal/spaces/account_deletion.go: AccountDeleteWorker.Work",
		"internal/spaces/custom_status.go: CustomStatusEndWorker.Work",
		"internal/spaces/deliveries.go: EventSubscriptionNoticeWorker.Work",
		"internal/spaces/deliveries.go: expireCall",
		"internal/spaces/deliveries.go: noteCall",
		"internal/spaces/deliveries.go: prepareCall",
		"internal/spaces/domain_checks.go: dueDomain",
		"internal/spaces/domain_checks.go: noteCheck",
		"internal/spaces/guest_expiry.go: GuestExpiryWorker.expire",
		"internal/spaces/jobs.go: InvitationEmailWorker.Work",
		"internal/spaces/jobs.go: OwnerNoticeWorker.Work",
		// A platform admin suspends a space, lifts that or deletes the space, without being a member of it
		// (docs/specification.md 3.37): only once administers has let them, with an entry in the log of the platform
		// admins and one in the log of the space.
		"internal/spaces/platform.go: changeAsPlatformAdmin",
		"internal/spaces/purge.go: RemovalWorker.begin",
		"internal/spaces/purge.go: RemovalWorker.remove",
		"internal/spaces/restore.go: RestoreNotifyWorker.Work",
		"internal/workflows/engine.go: cancel",
		"internal/workflows/engine.go: failWaiting",
		"internal/workflows/engine.go: handOff",
		"internal/workflows/engine.go: note",
		"internal/workflows/engine.go: read",
		"internal/workflows/engine.go: settle",
		"internal/workflows/hooks.go: StartFromHook",
		"internal/workflows/requests.go: prepareRequest",
		"internal/workflows/requests.go: secretReplaced",
		"internal/workflows/schedule.go: fireSchedule",
		"internal/workflows/schedule.go: giveUpSchedule",
		"internal/workflows/triggers.go: startTriggered",
	},
	// The invitation behind a token, for somebody who is not a member yet. InvitationIcon reads the picture
	// of its space with it: only for whoever the invitation is open to, the check PreviewInvitation makes
	// before it shows them the space.
	"PresentInvitationToken": {
		"internal/spaces/invitations.go: AcceptInvitation",
		"internal/spaces/invitations.go: AddressOf",
		"internal/spaces/invitations.go: InvitationIcon",
		"internal/spaces/invitations.go: PreviewInvitation",
	},
	// Questions across spaces that the schema answers through functions, and the look at an invitation
	// before anybody has signed in. A bot's token names its space only once it is found
	// (nacho_bot_of_token), and so does the address of an incoming webhook (nacho_incoming_webhook);
	// everything the bot does then goes through InSpace as the bot. The answer address of a custom command
	// names its space once it is found (nacho_command_response); its post then goes through InSpace as the
	// person who ran the command. The address of a workflow that starts from a webhook names its space once it is
	// found (nacho_workflow_hook); its start then goes through InSpaceAsSystem. The code and the tokens of a connected
	// application name their account once they are found (nacho_connection_code, nacho_connection_of_code,
	// nacho_connection_token); what follows goes through AsAccount. What a platform admin sees of the spaces and the
	// accounts of the installation comes from functions that return the columns of docs/specification.md 3.37, IDs and
	// the times of a deletion, and nothing else (nacho_platform_spaces, nacho_platform_space_owners, nacho_platform_account).
	"Unbound": {
		"internal/accounts/platform.go: FindForPlatformAdmin",
		"internal/auth/connections.go: Connections.accountOfCode",
		"internal/auth/connections.go: Connections.codeReused",
		"internal/auth/connections.go: Connections.presented",
		"internal/auth/tokens.go: BotTokens.Lookup",
		"internal/chat/file_jobs.go: FileCleanupWorker.Work",
		"internal/chat/file_jobs.go: closeLapsedUploads",
		"internal/chat/file_jobs.go: queueWaitingScans",
		"internal/chat/forward_jobs.go: ForwardsSweepWorker.Work",
		"internal/chat/forward_jobs.go: queueForwardedFiles",
		"internal/chat/left_channels.go: LeftChannelCleanupWorker.Work",
		"internal/chat/notification_jobs.go: NotificationCleanupWorker.Work",
		"internal/chat/reaction_keys.go: ReactionKeysWorker.Work",
		"internal/chat/retention_jobs.go: RetentionWorker.Work",
		"internal/chat/search.go: SearchSweepWorker.Work",
		"internal/imports/jobs.go: CleanupWorker.stale",
		"internal/spaces/account_deletion.go: AccountDeleteWorker.Work",
		"internal/spaces/cleanup.go: CommandResponseCleanupWorker.Work",
		"internal/spaces/cleanup.go: EmojiCleanupWorker.Work",
		"internal/spaces/cleanup.go: InvitationCleanupWorker.Work",
		"internal/spaces/commands.go: VerifyCommandResponse",
		"internal/spaces/deletion_marks.go: DeletionRedoWorker.redo",
		"internal/spaces/domain_checks.go: DomainCheckWorker.Work",
		"internal/spaces/guest_expiry.go: GuestExpiryWorker.Work",
		"internal/spaces/invitations.go: AddressOf",
		"internal/spaces/platform.go: GetPlatformSpace",
		"internal/spaces/platform.go: ListPlatformSpaces",
		"internal/spaces/platform.go: PlatformAuditCleanupWorker.Work",
		"internal/spaces/purge.go: PurgeWorker.Work",
		"internal/spaces/webhooks.go: VerifyHook",
		"internal/workflows/engine.go: RunCleanupWorker.Work",
		"internal/workflows/hooks.go: VerifyHook",
	},
	// Which running calls ended sessions had joined, in every space: a session belongs to none (nacho_end_call_joins).
	// The caller queues with it that their people are taken out, and hands it to nobody.
	"EndCallJoins": {
		"internal/chat/calls.go: LeaveCallsOfSessions",
	},
}

// glimpses are the queries of the owners' cleanup of private channels and of the warning before a member
// goes (docs/specification.md 3.5): they read a private channel for somebody who does not belong to it,
// although it stays invisible to them otherwise, owners included (3.3). They return numbers and the few
// columns an owner needs to judge an orphaned channel, never what was said there or by whom. Each caller is
// listed here and checks the right itself.
var glimpses = map[string][]string{
	// The private channels an owner does not belong to, as a list.
	"ListPrivateChannelsOutside": {
		"internal/chat/private_channels.go: ListPrivateChannels",
	},
	// One of them, for its deletion by an owner.
	"LockPrivateChannelOutside": {
		"internal/chat/private_channels.go: DeletePrivateChannel",
	},
	// The channels a workflow is switched on in and its runs, for whoever manages bots (docs/specification.md
	// 3.25): with whether the reader sees the channel, and the caller leaves out the channel and who started a run
	// where they do not.
	"ListActivationsOfWorkflow": {
		"internal/workflows/channels.go: ListChannels",
	},
	"ListRunsOfWorkflow": {
		"internal/workflows/runs.go: ListRuns",
	},
	"GetRunOfWorkflow": {
		"internal/workflows/runs.go: showRunDetail",
	},
	// The channels a guest invitation names, for whoever manages invitations (docs/specification.md 3.4): with
	// whether the reader sees each, and the caller only counts the ones they do not.
	"ListInvitationChannels": {
		"internal/spaces/invitations.go: invitationViews",
	},
	// Any channel, for an owner who sets how long it keeps its messages (docs/specification.md 3.35): whether it is there
	// and what is set for it, and how many messages a period would delete, in it or in all that follow the space.
	"LockChannelForRetention": {
		"internal/chat/retention.go: SetRetention",
	},
	"ChannelExists": {
		"internal/chat/retention.go: CountRetention",
	},
	"CountMessagesOfConversationBefore": {
		"internal/chat/retention.go: CountRetention",
	},
	"CountMessagesOfSpaceBefore": {
		"internal/chat/retention.go: CountRetention",
	},
	// How many private channels go with a member who is removed or deactivated, for the member detail; only
	// for whoever may remove that member.
	"CountPrivateChannelsLeftBehind": {
		"internal/chat/private_channels.go: PrivateChannelsLeftBehind",
	},
	// The messages of the space with the words of a search, from every conversation, as IDs (docs/specification.md
	// 5.11). The caller asks under row-level security which of them the member finds and hands on only those.
	"SearchCandidates": {
		"internal/chat/search.go: findMessages",
	},
}

// openings are the kinds of access that let a member into a deleted or suspended space without the role of owner. Their
// transactions are read-only; what a caller reads there is still theirs to check, so each is listed here.
var openings = map[string][]string{
	// What Nacho holds about the account, for the information it is owed (Auskunft).
	"OwnPart": {
		"internal/spaces/export.go: exportOwnPart",
	},
}

// receiver names the type a method belongs to, without pointer and type parameters.
func receiver(decl *ast.FuncDecl) string {
	if decl.Recv == nil || len(decl.Recv.List) == 0 {
		return ""
	}
	expr := decl.Recv.List[0].Type
	for {
		switch typed := expr.(type) {
		case *ast.StarExpr:
			expr = typed.X
		case *ast.IndexExpr:
			expr = typed.X
		case *ast.Ident:
			return typed.Name
		default:
			return ""
		}
	}
}

func TestTheDoorsWithoutAMembershipCheckHaveKnownCallers(t *testing.T) {
	const root = "../.."
	found := map[string][]string{}
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		// The package itself defines the doors and uses them to build one another.
		if strings.HasPrefix(relative, "internal/tenant/") {
			return nil
		}
		for _, decl := range file.Decls {
			function, ok := decl.(*ast.FuncDecl)
			if !ok || function.Body == nil {
				continue
			}
			name := function.Name.Name
			// Service is where every request starts; naming it adds nothing.
			if on := receiver(function); on != "" && on != "Service" {
				name = on + "." + name
			}
			ast.Inspect(function.Body, func(node ast.Node) bool {
				if used, ok := node.(*ast.SelectorExpr); ok {
					if _, opening := openings[used.Sel.Name]; opening {
						caller := relative + ": " + name
						if !slices.Contains(found[used.Sel.Name], caller) {
							found[used.Sel.Name] = append(found[used.Sel.Name], caller)
						}
					}
				}
				call, ok := node.(*ast.CallExpr)
				if !ok {
					return true
				}
				selector, ok := call.Fun.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				_, door := doors[selector.Sel.Name]
				_, glimpse := glimpses[selector.Sel.Name]
				if door || glimpse {
					caller := relative + ": " + name
					if !slices.Contains(found[selector.Sel.Name], caller) {
						found[selector.Sel.Name] = append(found[selector.Sel.Name], caller)
					}
				}
				return true
			})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for door, want := range doors {
		got := found[door]
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s is called from\n  %s\nwant\n  %s\nA new caller reaches tenant data without a membership check: make sure that is meant, then list it here.",
				door, strings.Join(got, "\n  "), strings.Join(want, "\n  "))
		}
	}
	for glimpse, want := range glimpses {
		got := found[glimpse]
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s is called from\n  %s\nwant\n  %s\nA new caller reads a conversation past its membership: make sure it shows nothing that was said there, then list it here.",
				glimpse, strings.Join(got, "\n  "), strings.Join(want, "\n  "))
		}
	}
	for opening, want := range openings {
		got := found[opening]
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s is used in\n  %s\nwant\n  %s\nA new caller lets members into deleted and suspended spaces: make sure it only reads what is theirs, then list it here.",
				opening, strings.Join(got, "\n  "), strings.Join(want, "\n  "))
		}
	}
}
