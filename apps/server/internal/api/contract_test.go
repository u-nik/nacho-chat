package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/commands"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/imports"
	"github.com/u-nik/nacho-chat/apps/server/internal/mcpserver"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// An operation is open exactly when the description says `security: []`. A mismatch in either direction
// is a hole or a broken route.
func TestPublicOperationsMatchTheDescription(t *testing.T) {
	described := map[string]bool{}
	for _, op := range LoadDescription(t).Operations {
		if op.Public {
			described[op.HandlerName()] = true
		}
	}
	for name := range publicOperations {
		if !described[name] {
			t.Errorf("%s is open in the code, but the description demands a session", name)
		}
	}
	for name := range described {
		if !publicOperations[name] {
			t.Errorf("%s is `security: []` in the description, but the code demands a session", name)
		}
	}
}

// countedExactly are operations that answer rate_limited from an exact count where they store, not from a
// bucket of the middleware (docs/specification.md 5.7).
var countedExactly = map[string]bool{"CreateFile": true, "CreateSpaceImport": true}

// brakedPerSpace are operations whose bucket belongs to the space instead of the account: the service takes from it once
// it knows that the caller may act there, so that nobody else empties it.
var brakedPerSpace = map[string]bool{"CreateSpaceDomainCheck": true}

// An operation is braked exactly when the description lists rate_limited for it: the client needs the
// text, and a brake the description does not name would surprise it.
func TestLimitedOperationsMatchTheDescription(t *testing.T) {
	described := map[string]bool{}
	for _, op := range LoadDescription(t).Operations {
		if slices.Contains(op.ErrorCodes, string(apierror.CodeRateLimited)) {
			described[op.HandlerName()] = true
		}
	}
	for name := range limitedOperations {
		if !described[name] {
			t.Errorf("%s is braked in the code, but the description does not list rate_limited", name)
		}
	}
	for name := range guessedOperations {
		if !described[name] {
			t.Errorf("%s is braked per IP address in the code, but the description does not list rate_limited", name)
		}
	}
	for name := range countedExactly {
		if !described[name] {
			t.Errorf("%s counts exactly, but the description does not list rate_limited", name)
		}
		if _, ok := limitedOperations[name]; ok {
			t.Errorf("%s counts exactly and is braked in a bucket as well", name)
		}
	}
	for name := range brakedPerSpace {
		if !described[name] {
			t.Errorf("%s is braked per space, but the description does not list rate_limited", name)
		}
	}
	for name := range described {
		if _, ok := limitedOperations[name]; !ok && !countedExactly[name] && !guessedOperations[name] && !brakedPerSpace[name] {
			t.Errorf("%s lists rate_limited in the description, but the code does not brake it", name)
		}
	}
}

// Whatever takes something before there is a session is braked per IP address: only the captcha, which takes nothing,
// is not. A new operation of the sign-in is decided here.
func TestEveryOperationBeforeASessionThatTakesSomethingIsBraked(t *testing.T) {
	for _, op := range LoadDescription(t).Operations {
		name := op.HandlerName()
		// What the web client reports of its errors is no guess: every report counts, not only one that fails.
		if _, limited := limitedOperations[name]; limited {
			if guessedOperations[name] {
				t.Errorf("%s is braked twice", name)
			}
			continue
		}
		if signInOperations[name] && (op.Method == "POST") != guessedOperations[name] {
			t.Errorf("%s (%s): braked per IP address: %v", name, op.Method, guessedOperations[name])
		}
	}
	for name := range guessedOperations {
		if !signInOperations[name] {
			t.Errorf("%s is braked as an operation before a session, but is none", name)
		}
	}
}

// Clients generate their error catalogue from x-error-codes; a code the backend can answer with must be
// listed there, and every operation may only name known codes.
func TestErrorCodesMatchTheDescription(t *testing.T) {
	doc := LoadDescription(t)
	known := map[string]bool{}
	var inCode []string
	for _, code := range apierror.Codes {
		known[string(code)] = true
		inCode = append(inCode, string(code))
	}

	inDescription := append([]string(nil), doc.ErrorCodes...)
	for _, op := range doc.Operations {
		if len(op.ErrorCodes) == 0 {
			t.Errorf("%s lists no x-error-codes", op.ID)
		}
		if !slices.Contains(op.ErrorCodes, string(apierror.CodeInternal)) {
			t.Errorf("%s does not list %q, which every operation can answer with", op.ID, apierror.CodeInternal)
		}
		for _, code := range op.ErrorCodes {
			if !known[code] {
				t.Errorf("%s lists the unknown code %q", op.ID, code)
			}
		}
		inDescription = append(inDescription, op.ErrorCodes...)
	}
	sort.Strings(inCode)
	sort.Strings(inDescription)
	inDescription = slices.Compact(inDescription)
	if !slices.Equal(inCode, inDescription) {
		t.Errorf("codes in apierror %v differ from x-error-codes in the description %v", inCode, inDescription)
	}
}

// What every operation of a kind can answer with, whatever else it does. The description must say so, or
// the web client has no text for the case.
func TestOperationsListTheCodesOfTheirKind(t *testing.T) {
	for _, op := range LoadDescription(t).Operations {
		expect := func(code apierror.Code, why string) {
			t.Helper()
			if !slices.Contains(op.ErrorCodes, string(code)) {
				t.Errorf("%s does not list %q: %s", op.ID, code, why)
			}
		}
		if !op.Public {
			expect(apierror.CodeUnauthenticated, "it needs a session")
		}
		if !safeMethod(op.Method) {
			expect(apierror.CodeOriginRejected, "it writes, so origin and CSRF header are checked")
		}
		if op.Path != "/api/v1/spaces" && len(op.Path) > len(spacesRoute) && op.Path[:len(spacesRoute)] == spacesRoute {
			expect(apierror.CodeNotFound, "it is bound to a space, and whoever is no member gets not_found")
		}
		if op.Scope != "" {
			expect(apierror.CodeInsufficientScope, "a bot's token without its scope gets insufficient_scope")
		}
		if op.Token == tokenForbidden {
			expect(apierror.CodeForbidden, "it is closed to tokens, and a bot's token gets forbidden")
		}
	}
}

// Every operation says what a guest may do with it (x-guest), and the guest matrix test
// (TestAGuestSeesOnlyWhatTheyBelongTo) holds each to it. An operation outside a space is a guest's like
// anybody's; one a guest may not use answers forbidden, which it must then list.
func TestOperationsSayWhatGuestsMayDo(t *testing.T) {
	for _, op := range LoadDescription(t).Operations {
		inSpace := strings.HasPrefix(op.Path, spacesRoute)
		switch op.Guest {
		case "allowed", "filtered":
		case "forbidden":
			if !slices.Contains(op.ErrorCodes, string(apierror.CodeForbidden)) {
				t.Errorf("%s is forbidden to guests but does not list %q", op.ID, apierror.CodeForbidden)
			}
		default:
			t.Errorf("%s has x-guest %q, want allowed, filtered or forbidden", op.ID, op.Guest)
			continue
		}
		if !inSpace && op.Guest != "allowed" {
			t.Errorf("%s is not bound to a space but has x-guest %q", op.ID, op.Guest)
		}
	}
}

// Every operation bound to a space says what it needs beyond the membership (x-permission), and the matrix
// (TestEveryOperationAsksForThePermissionItDeclares) holds each to it. One that needs something answers forbidden, which
// it must then list.
func TestOperationsSayWhichPermissionTheyNeed(t *testing.T) {
	for _, op := range LoadDescription(t).Operations {
		if !strings.HasPrefix(op.Path, spacesRoute) {
			if len(op.Permission) > 0 {
				t.Errorf("%s is not bound to a space but has x-permission %q", op.ID, op.Permission)
			}
			continue
		}
		if len(op.Permission) == 0 {
			t.Errorf("%s is bound to a space but has no x-permission", op.ID)
			continue
		}
		if op.Permission.Is(permissionNone) {
			continue
		}
		if !op.Permission.Is(permissionOwner) && !op.Permission.Is(permissionConditional) {
			for _, permission := range op.Permission {
				if !slices.Contains(authz.Permissions(), authz.Permission(permission)) {
					t.Errorf("%s has x-permission %q, want permissions, %s, %s or %s", op.ID, op.Permission, permissionOwner, permissionNone, permissionConditional)
				}
			}
		}
		if !slices.Contains(op.ErrorCodes, string(apierror.CodeForbidden)) {
			t.Errorf("%s needs %q but does not list %q", op.ID, op.Permission, apierror.CodeForbidden)
		}
	}
}

// The permissions of the description are those the server decides by, in the same order: whoever adds one adds it to both.
func TestPermissionsMatchTheDescription(t *testing.T) {
	var decided []string
	for _, permission := range authz.Permissions() {
		decided = append(decided, string(permission))
	}
	if described := LoadDescription(t).Permissions; !slices.Equal(described, decided) {
		t.Errorf("the description names the permissions %v, the server decides by %v", described, decided)
	}
}

// A workflow is created no larger than its editor can save: the body of a save is bounded by maxBodyBytes.
func TestACreatedWorkflowFitsASave(t *testing.T) {
	if workflows.MaxRecordBytes > maxBodyBytes {
		t.Errorf("a workflow may be created with %d bytes, a save carries %d", workflows.MaxRecordBytes, maxBodyBytes)
	}
	if _, larger := largerBodies["PUT /api/v1/spaces/{spaceId}/workflows/{workflowId}"]; larger {
		t.Error("a save takes a larger body than the workflows are bounded to")
	}
}

// The larger bodies are those of routes that exist: under another pattern, the limit of all others would apply.
func TestLargerBodiesAreOfOperations(t *testing.T) {
	described := map[string]bool{}
	for _, op := range LoadDescription(t).Operations {
		described[op.Method+" "+op.Path] = true
	}
	for pattern := range largerBodies {
		if !described[pattern] {
			t.Errorf("%s may have a larger body, but the description has no such operation", pattern)
		}
	}
}

// As many channels as a Space may have, with the longest names there are, are a valid choice for an import, however the
// client writes a character.
func TestTheLargestSelectionOfAnImportIsRead(t *testing.T) {
	const pattern = "PUT /api/v1/spaces/{spaceId}/imports/{importId}/selection"
	var fields validate.Fields
	var selection openapi.SpaceImportSelection
	for i := range chat.MaxChannelsPerSpace {
		// A small letter that takes four bytes.
		name := strings.Repeat("\U00010428", chat.MaxChannelNameLength-4) + fmt.Sprintf("%04d", i)
		if chat.CheckChannelName(&fields, "name", name) != name || fields.Err() != nil {
			t.Fatalf("%q is no name of a channel: %v", name, fields.Err())
		}
		selection.Channels = append(selection.Channels, openapi.ImportChannelChoice{Id: fmt.Sprintf("C%0*d", slack.MaxID-1, i), Name: name})
	}
	raw, err := json.Marshal(selection)
	if err != nil {
		t.Fatal(err)
	}
	for encoding, body := range map[string]string{
		"as it is": string(raw),
		"escaped":  strings.ReplaceAll(string(raw), "\U00010428", `\ud801\udc28`),
	} {
		var read openapi.SpaceImportSelection
		mux := http.NewServeMux()
		mux.Handle(pattern, limitBody(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if err := json.NewDecoder(r.Body).Decode(&read); err != nil {
				t.Errorf("%s, %d bytes: %v", encoding, len(body), err)
			}
		})))
		mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPut, "/api/v1/spaces/a/imports/b/selection", strings.NewReader(body)))
		if !slices.Equal(read.Channels, selection.Channels) {
			t.Errorf("%s: %d channels were read", encoding, len(read.Channels))
		}
	}
}

// Clients read the limits from x-limits instead of repeating them; the numbers there are the ones enforced.
func TestLimitsMatchTheDescription(t *testing.T) {
	enforced := map[string]int{
		"spacesPerAccount":               spaces.MaxSpacesPerAccount,
		"spacesCreatedPerDay":            spaces.MaxSpacesCreatedPerDay,
		"invitationsPerSpaceAndDay":      spaces.MaxInvitationsPerSpaceAndDay,
		"emailInvitationDays":            spaces.EmailInvitationDays,
		"domainsPerSpace":                spaces.MaxDomainsPerSpace,
		"domainGraceDays":                spaces.DomainGraceDays,
		"guestChannelsPerInvitation":     spaces.MaxGuestChannels,
		"channelInvitationDays":          chat.ChannelInvitationDays,
		"sharedChannelPeoplePerRequest":  chat.MaxSharedChannelPeople,
		"pageSizeDefault":                page.DefaultLimit,
		"pageSizeMax":                    page.MaxLimit,
		"channelNameLength":              chat.MaxChannelNameLength,
		"channelTopicLength":             chat.MaxChannelTopicLength,
		"channelDescriptionLength":       chat.MaxChannelDescriptionLength,
		"directConversationMembers":      chat.MaxDirectConversationMembers,
		"messageLength":                  chat.MaxMessageLength,
		"mentionsPerMessage":             chat.MaxMentionsPerMessage,
		"reactionsPerMessage":            chat.MaxReactionsPerMessage,
		"acknowledgementUndoMinutes":     chat.AcknowledgementUndoMinutes,
		"pinsPerConversation":            chat.MaxPinsPerConversation,
		"versionsPerMessage":             chat.MaxVersionsPerMessage,
		"linksPerConversation":           chat.MaxLinksPerConversation,
		"linkTitleLength":                chat.MaxLinkTitleLength,
		"linkUrlLength":                  chat.MaxLinkURLLength,
		"presenceWatchMembers":           realtime.MaxWatchedMembers,
		"fileSize":                       chat.MaxFileSize,
		"fileNameLength":                 chat.MaxFileNameLength,
		"searchQueryLength":              chat.MaxSearchQueryLength,
		"searchBeginningLength":          chat.MinSearchBeginning,
		"rankedSearchResults":            chat.MaxRankedSearchResults,
		"attachmentsPerMessage":          chat.MaxAttachmentsPerMessage,
		"uploadsPerMemberAndHour":        chat.MaxUploadsPerMemberAndHour,
		"mediaDurationMs":                chat.MaxMediaDurationMs,
		"mediaSide":                      chat.MaxMediaSide,
		"deletedFileDays":                int(chat.DeletedFileRetention / (24 * time.Hour)),
		"channelsPerSpace":               chat.MaxChannelsPerSpace,
		"importSize":                     imports.MaxArchiveSize,
		"importsPerSpaceAndDay":          imports.MaxPerSpaceAndDay,
		"importArchiveDays":              imports.ArchiveDays,
		"readAllConversations":           chat.MaxReadAllConversations,
		"scheduledMessagesPerMember":     chat.MaxScheduledMessagesPerMember,
		"draftsPerMember":                chat.MaxDraftsPerMember,
		"mentionsPerDraft":               chat.MaxMentionsPerDraft,
		"savedMessagesPerMember":         chat.MaxSavedMessagesPerMember,
		"selfDeletingDays":               chat.MaxSelfDeletingDays,
		"scheduleMinSeconds":             chat.ScheduleMinSeconds,
		"scheduleMaxDays":                chat.ScheduleMaxDays,
		"notificationPauseMaxDays":       quiet.MaxPauseDays,
		"customStatusLength":             customstatus.MaxLength,
		"customStatusMaxDays":            customstatus.MaxDays,
		"retentionMaxDays":               retention.MaxDays,
		"retentionNoticeDays":            int(retention.Notice / (24 * time.Hour)),
		"retentionCountMax":              chat.RetentionCountLimit,
		"memberTitleLength":              spaces.MaxMemberTitleLength,
		"memberPhoneLength":              spaces.MaxMemberPhoneLength,
		"pictureBytes":                   pictures.MaxBytes,
		"pictureSourceSide":              pictures.MaxSourceSide,
		"pictureSide":                    pictures.Side,
		"customEmojiPerSpace":            spaces.MaxCustomEmojiPerSpace,
		"customEmojiNameLength":          spaces.MaxCustomEmojiNameLength,
		"customEmojiBytes":               pictures.EmojiBytes,
		"customEmojiSourceSide":          pictures.EmojiSourceSide,
		"customEmojiSide":                pictures.EmojiSide,
		"customEmojiFrames":              pictures.EmojiAnimationFrames,
		"customEmojiAnimationBytes":      pictures.EmojiAnimationBytes,
		"rolesPerSpace":                  spaces.MaxRolesPerSpace,
		"roleNameLength":                 spaces.MaxRoleNameLength,
		"roleDescriptionLength":          spaces.MaxRoleDescriptionLength,
		"groupsPerSpace":                 spaces.MaxGroupsPerSpace,
		"membersPerGroup":                spaces.MaxMembersPerGroup,
		"groupHandleLength":              spaces.MaxGroupHandleLength,
		"groupDescriptionLength":         spaces.MaxGroupDescriptionLength,
		"groupMentionsPerMessage":        chat.MaxGroupMentionsPerMessage,
		"groupMentionFreeMembers":        chat.GroupMentionFreeMembers,
		"channelGroupsPerMember":         chat.MaxChannelGroupsPerMember,
		"channelGroupNameLength":         chat.MaxChannelGroupNameLength,
		"keywordsPerMember":              chat.MaxKeywordsPerMember,
		"keywordMinLength":               chat.MinKeywordLength,
		"keywordLength":                  chat.MaxKeywordLength,
		"keywordWords":                   chat.MaxKeywordWords,
		"botsPerSpace":                   spaces.MaxBotsPerSpace,
		"botNameLength":                  validate.MaxNameLength,
		"botDescriptionLength":           spaces.MaxBotDescriptionLength,
		"tokensPerBot":                   spaces.MaxTokensPerBot,
		"tokenNameLength":                spaces.MaxTokenNameLength,
		"passkeysPerAccount":             auth.MaxPasskeysPerAccount,
		"passkeyNameLength":              auth.MaxPasskeyNameLength,
		"connectionsPerToken":            realtime.MaxConnectionsPerToken,
		"webhooksPerChannel":             spaces.MaxWebhooksPerChannel,
		"webhookBurst":                   ratelimit.Defaults()[ratelimit.Webhooks].Burst,
		"webhookIdempotencyKeyLength":    validate.MaxIdempotencyKeyLength,
		"customCommandsPerSpace":         spaces.MaxCustomCommandsPerSpace,
		"customCommandNameLength":        spaces.MaxCommandNameLength,
		"customCommandDescriptionLength": spaces.MaxCommandDescriptionLength,
		"customCommandUsageLength":       spaces.MaxCommandUsageLength,
		"customCommandUrlLength":         spaces.MaxCommandURLLength,
		"commandTimeoutSeconds":          int(commands.CommandTimeout / time.Second),
		"commandsAtOncePerSpace":         commands.MaxCommandsAtOnce,
		"commandResponseMinutes":         int(spaces.CommandResponseValidity / time.Minute),
		"commandResponseUses":            spaces.CommandResponseUses,
		"eventSubscriptionsPerBot":       spaces.MaxEventSubscriptionsPerBot,
		"eventSubscriptionUrlLength":     spaces.MaxEventSubscriptionURLLength,
		"eventDeliveryTimeoutSeconds":    int(spaces.EventDeliveryTimeout / time.Second),
		"eventDeliveryRetryHours":        int(spaces.EventDeliveryRetry / time.Hour),
		"eventDeliveriesPerMinute":       spaces.MaxEventDeliveriesPerMinute,
		"eventDeliveriesWaiting":         spaces.MaxEventDeliveriesWaiting,
		"eventPauseSeconds":              int(spaces.EventPause / time.Second),
		"eventDeliveriesListed":          spaces.MaxEventDeliveriesListed,
		"eventDeliveriesKeptDays":        int(spaces.EventDeliveriesKept / (24 * time.Hour)),
		"workflowsPerSpace":              workflows.MaxWorkflowsPerSpace,
		"workflowFileBytes":              workflows.MaxFileBytes,
		"workflowNameLength":             workflows.MaxWorkflowNameLength,
		"workflowDescriptionLength":      workflows.MaxWorkflowDescriptionLength,
		"stepsPerWorkflow":               workflows.MaxStepsPerWorkflow,
		"channelsPerWorkflow":            workflows.MaxChannelsPerWorkflow,
		"workflowsPerChannel":            workflows.MaxWorkflowsPerChannel,
		"unfinishedRunsPerWorkflow":      workflows.MaxUnfinishedRunsPerWorkflow,
		"unfinishedRunsPerSpace":         workflows.MaxUnfinishedRunsPerSpace,
		"workflowRunBurst":               ratelimit.Defaults()[ratelimit.Workflows].Burst,
		"clientSettingBytes":             accounts.MaxClientSettingBytes,
		"clientSettingsPerAccount":       accounts.MaxClientSettingsPerAccount,
		"buttonsPerMessage":              chat.MaxButtonsPerMessage,
		"buttonLabelLength":              chat.MaxButtonLabelLength,
		"choosersPerMessage":             chat.MaxChoosersPerMessage,
		"buttonsDefaultHours":            chat.ButtonsDefaultHours,
		"buttonsMinHours":                chat.ButtonsMinHours,
		"buttonsMaxHours":                chat.ButtonsMaxHours,
		"formFields":                     chat.MaxFormFields,
		"formTitleLength":                chat.MaxFormTitleLength,
		"formIntroLength":                chat.MaxFormIntroLength,
		"formLabelLength":                chat.MaxFormLabelLength,
		"formHintLength":                 chat.MaxFormHintLength,
		"formOptionLength":               chat.MaxFormOptionLength,
		"formOptionsMin":                 chat.MinFormOptions,
		"formOptionsMax":                 chat.MaxFormOptions,
		"formTextLength":                 chat.MaxFormTextLength,
		"formLongTextLength":             chat.MaxFormLongTextLength,
		"triggerKeywords":                workflows.MaxTriggerKeywords,
		"triggerKeywordLength":           workflows.MaxTriggerKeywordLength,
		"delayMaxDays":                   workflows.MaxDelayDays,
		"conditionsPerStep":              workflows.MaxConditionsPerStep,
		"comparisonValueLength":          workflows.MaxComparisonValueLength,
		"webRequestStepsPerWorkflow":     workflows.MaxWebRequestStepsPerWorkflow,
		"webRequestUrlLength":            workflows.MaxWebRequestURLLength,
		"webRequestDataKeys":             workflows.MaxWebRequestDataKeys,
		"webRequestDataKeyLength":        workflows.MaxWebRequestDataKeyLength,
		"webRequestTextLength":           workflows.MaxWebRequestTextLength,
		"webRequestOutputs":              workflows.MaxWebRequestOutputs,
		"webRequestOutputNameLength":     workflows.MaxWebRequestOutputNameLen,
		"stepKeyLength":                  workflows.MaxStepKeyLength,
		"webRequestTimeoutSeconds":       int(workflows.RequestTimeout / time.Second),
		"webRequestAnswerKiB":            workflows.MaxRequestAnswerBytes / 1024,
		"webRequestsPerMinute":           workflows.MaxRequestsPerMinute,
		"triggerVariables":               workflows.MaxTriggerVariables,
		"triggerVariableKeyLength":       workflows.MaxTriggerVariableKeyLength,
		"triggerTextLength":              workflows.MaxTriggerTextLength,
		"triggerEmailLength":             workflows.MaxTriggerEmailLength,
		"workflowHookBurst":              ratelimit.Defaults()[ratelimit.WorkflowHooks].Burst,
		"branchesMinPerStep":             workflows.MinBranchesPerStep,
		"branchesPerStep":                workflows.MaxBranchesPerStep,
		"branchNameLength":               workflows.MaxBranchNameLength,
		"branchLevels":                   workflows.MaxBranchLevels,
	}
	description := LoadDescription(t)
	if described := description.Limits; !maps.Equal(described, enforced) {
		t.Errorf("x-limits of the description = %v, enforced are %v", described, enforced)
	}
	if description.CursorMaxLength != page.MaxCursorLength {
		t.Errorf("the description takes cursors of up to %d characters, the lists take %d", description.CursorMaxLength, page.MaxCursorLength)
	}
}

// The actions of the audit log in the description are exactly those the server records: the web client has a
// sentence for every one of them in each language (tests/unit/audit.test.mjs), so none reaches an owner as a
// bare code. That the filter takes every one of them is TestTheFilterTakesEveryAction in internal/spaces.
func TestAuditActionsMatchTheDescription(t *testing.T) {
	described := slices.Clone(LoadDescription(t).AuditActions)
	recorded := slices.Clone(audit.Actions)
	sort.Strings(described)
	sort.Strings(recorded)
	if !slices.Equal(described, recorded) {
		t.Errorf("the description names the actions %v, the server records %v", described, recorded)
	}
}

// tokenForbidden is the value of x-token for an operation only a signed-in person may call.
const tokenForbidden = "forbidden"

// Every operation that needs a session says what a bot's token may do with it: x-scope names the scope it
// needs, or x-token says that only a person may call it. The guard applies exactly that, so an operation
// the description adds is closed to tokens until both name its scope (docs/specification.md 3.22).
func TestEveryOperationSaysWhatATokenMayDoWithIt(t *testing.T) {
	used := map[openapi.Scope]bool{}
	described := map[string]bool{}
	for _, op := range LoadDescription(t).Operations {
		described[op.HandlerName()] = true
		switch {
		case op.Public:
			// Open to everybody needs no rule for tokens, except for the sign-in and the errors of the web client, which
			// are closed to them.
			if op.Scope != "" || (op.Token != "" && op.Token != tokenForbidden) {
				t.Errorf("%s is open to everybody and needs no rule for tokens but x-token: forbidden", op.ID)
			}
			if (op.Token == tokenForbidden) != signInOperations[op.HandlerName()] {
				t.Errorf("%s: x-token %q in the description, but closed to tokens in the code: %t", op.ID, op.Token, signInOperations[op.HandlerName()])
			}
			continue
		case op.Scope != "" && op.Token != "":
			t.Errorf("%s declares both x-scope and x-token", op.ID)
		case op.Scope == "" && op.Token != tokenForbidden:
			t.Errorf("%s declares neither x-scope nor x-token: forbidden", op.ID)
		}
		inCode, open := operationScopes[op.HandlerName()]
		if op.Token == tokenForbidden && open {
			t.Errorf("%s is x-token: forbidden in the description, but the code lets tokens with %s call it", op.ID, inCode)
		}
		// Tools of third parties do not read x-token; the security of the operation says the same to them.
		if (op.Token == tokenForbidden) != op.SessionOnly {
			t.Errorf("%s: x-token %q, but security names only the session: %v", op.ID, op.Token, op.SessionOnly)
		}
		if op.Scope == "" {
			continue
		}
		if !openapi.Scope(op.Scope).Valid() {
			t.Errorf("%s needs the unknown scope %q", op.ID, op.Scope)
		}
		if !open || string(inCode) != op.Scope {
			t.Errorf("%s needs %q in the description, but %q in the code", op.ID, op.Scope, inCode)
		}
		used[openapi.Scope(op.Scope)] = true
	}
	for name := range operationScopes {
		if !described[name] {
			t.Errorf("%s has a scope in the code, but no operation of the description is called so", name)
		}
	}
	for _, scope := range []openapi.Scope{
		openapi.SpacesRead, openapi.MembersRead, openapi.ConversationsRead, openapi.ConversationsWrite, openapi.MessagesRead,
		openapi.MessagesWrite, openapi.ReactionsWrite, openapi.PinsWrite, openapi.FilesRead, openapi.FilesWrite,
	} {
		if !used[scope] {
			t.Errorf("no operation needs the scope %q; a token given it could do nothing with it", scope)
		}
	}
}

// What a connected application can do is a list on purpose (docs/specification.md 3.30): a new operation gets into it
// with this test, and with the tool that calls it. An operation a bot may call as well needs the same scope for both.
func TestOperationsOfConnectedApplications(t *testing.T) {
	want := []string{
		"CreateMessage", "CreateReply", "CreateScheduledMessage", "DeleteReaction", "GetConversation", "GetMessage", "GetThread",
		"GetUnread", "ListChannels", "ListConversations", "ListMembers", "ListMessages", "ListReplies", "ListSpaces",
		"ListThreads", "OpenDirectConversation", "PutReaction", "SearchMessages", "UpdateMessage",
	}
	if got := slices.Sorted(maps.Keys(connectionOperations)); !slices.Equal(got, want) {
		t.Errorf("a connected application may call %v, want %v", got, want)
	}
	described := map[string]bool{}
	for _, op := range LoadDescription(t).Operations {
		described[op.HandlerName()] = true
	}
	for name, scope := range connectionOperations {
		if !described[name] {
			t.Errorf("no operation of the description is called %s", name)
		}
		if forBots, open := operationScopes[name]; open && forBots != scope {
			t.Errorf("%s needs %q for an application and %q for a bot", name, scope, forBots)
		}
	}
	called := map[string]bool{}
	for tool, needs := range mcpserver.Tools() {
		scopes := map[openapi.Scope]bool{}
		for _, operation := range needs.Operations {
			called[operation] = true
			scope, open := connectionOperations[operation]
			if !open {
				t.Errorf("%s calls %s, which is closed to applications", tool, operation)
			}
			scopes[scope] = true
		}
		if got, want := slices.Sorted(slices.Values(needs.Scopes)), slices.Sorted(maps.Keys(scopes)); !slices.Equal(got, want) {
			t.Errorf("%s asks for %v, its operations need %v", tool, got, want)
		}
	}
	for name := range connectionOperations {
		if !called[name] {
			t.Errorf("%s is open to applications, but no tool calls it", name)
		}
	}
}
