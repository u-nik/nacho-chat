//go:build integration

package tenant_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// world is two spaces side by side, put in place by the owner of the tables, past every rule:
//
//	acme:   ada (owner), bob (member), cy (deactivated), one open link invitation, one audit entry;
//	        the channel general with all three and two messages of ada that bob has not read, and the
//	        private channel secret with ada alone and one message; a channel group of ada with general
//	globex: eve (owner), ada (member), one open e-mail invitation to bob, one audit entry;
//	        the channel general with both and one message of eve that ada has not read, and a direct
//	        conversation of the two with one message of eve that ada has not read; a channel group of ada
//	        with general
//
// Each space has a bot and a workflow that acts as it, switched on in general, with a run of one executed step.
//
// dan has an account and nothing else: no membership, no invitation.
type world struct {
	database *testenv.DB
	owner    *pgx.Conn
	tenants  *tenant.Tenants

	acme, globex      uuid.UUID
	ada, bob, cy, eve uuid.UUID
	dan               uuid.UUID
	adaInAcme         uuid.UUID
	bobInAcme         uuid.UUID
	cyInAcme          uuid.UUID
	eveInGlobex       uuid.UUID
	adaInGlobex       uuid.UUID
	acmeInvitation    uuid.UUID
	acmeToken         []byte
	globexInvitation  uuid.UUID
	globexToken       []byte
	acmeGeneral       uuid.UUID
	acmeSecret        uuid.UUID
	globexGeneral     uuid.UUID
	globexDirect      uuid.UUID
	// botInAcme is a bot of acme, in its general channel, with a token whose hash is botToken.
	botInAcme uuid.UUID
	botToken  []byte
	// webhookInAcme posts into the general channel of acme as botInAcme.
	webhookInAcme uuid.UUID
	// responseInAcme is the answer address of a call of acme's custom command, which answers as botInAcme; ada ran it
	// in the general channel.
	responseInAcme uuid.UUID
	// workflowInAcme acts as botInAcme and is switched on in the general channel of acme.
	workflowInAcme uuid.UUID
	// importInGlobex is an import whose owner is choosing, and carlaInGlobex the stand-in an earlier one made.
	importInGlobex, carlaInGlobex uuid.UUID
	// roleInAcme is a role of acme that bob has, roleInGlobex one of globex that ada has: with the permission to delete
	// the messages of others, which a member has not.
	roleInAcme, roleInGlobex uuid.UUID
}

func id(t *testing.T) uuid.UUID {
	t.Helper()
	value, err := uuid.NewV7()
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func newWorld(t *testing.T) *world {
	t.Helper()
	database := testenv.Database(t)
	w := &world{database: database, owner: database.Owner(t), tenants: tenant.New(database.Pool, nil)}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := w.owner.Exec(context.Background(), statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	account := func(name string) uuid.UUID {
		accountID := id(t)
		exec("insert into accounts (id, keycloak_id, email, name) values ($1, $2, $3, $4)", accountID, "kc-"+name, name+"@example.com", name)
		return accountID
	}
	space := func(slug string) uuid.UUID {
		spaceID := id(t)
		exec("insert into spaces (id, slug, name) values ($1, $2, $2)", spaceID, slug)
		// As if the space were older than the partitions of the search index and still to be filled into them.
		exec("insert into search_unfilled (space_id) values ($1)", spaceID)
		exec("insert into audit_events (space_id, id, action) values ($1, $2, 'space.created')", spaceID, id(t))
		// The bytes stand for a picture; the table checks only that there are some.
		exec("insert into space_icons (space_id, id, media_type, data) values ($1, $2, 'image/png', '\\x89504e47'::bytea)", spaceID, id(t))
		// What worker keeps about link previews of the space: the minute of its fetches and a picture to remove.
		exec("insert into link_preview_budgets (space_id, window_start, used) values ($1, now(), 1)", spaceID)
		exec("insert into link_preview_images_removed (space_id, object_key) values ($1, $2)", spaceID, "spaces/"+spaceID.String()+"/previews/gone")
		// The minute of the calls of web request steps of workflows.
		exec("insert into workflow_request_budgets (space_id, window_start, used) values ($1, now(), 1)", spaceID)
		exec("insert into event_delivery_budgets (space_id, window_start, used) values ($1, now(), 1)", spaceID)
		exec("insert into space_domains (space_id, id, domain, display, value) values ($1, $2, 'example.com', 'example.com', 'proof')", spaceID, id(t))
		return spaceID
	}
	member := func(spaceID, accountID uuid.UUID, role, status string) uuid.UUID {
		memberID := id(t)
		exec("insert into memberships (space_id, id, account_id, role, status) values ($1, $2, $3, $4, $5)", spaceID, memberID, accountID, role, status)
		return memberID
	}
	w.ada, w.bob, w.cy, w.eve, w.dan = account("ada"), account("bob"), account("cy"), account("eve"), account("dan")
	w.acme, w.globex = space("acme"), space("globex")
	w.adaInAcme = member(w.acme, w.ada, "owner", "active")
	w.bobInAcme = member(w.acme, w.bob, "member", "active")
	w.cyInAcme = member(w.acme, w.cy, "member", "deactivated")
	w.eveInGlobex = member(w.globex, w.eve, "owner", "active")
	w.adaInGlobex = member(w.globex, w.ada, "member", "active")
	// A role of its own in each space, with a member who has it.
	role := func(spaceID, memberID uuid.UUID) uuid.UUID {
		roleID := id(t)
		exec("insert into space_roles (space_id, id, name, permissions) values ($1, $2, 'Moderator', '{messages.moderate}')", spaceID, roleID)
		exec("update memberships set role_id = $3 where space_id = $1 and id = $2", spaceID, memberID, roleID)
		return roleID
	}
	w.roleInAcme, w.roleInGlobex = role(w.acme, w.bobInAcme), role(w.globex, w.adaInGlobex)
	// A picture of one's own in each Space; like the icon, the bytes only stand for one.
	for _, own := range [][2]uuid.UUID{{w.acme, w.adaInAcme}, {w.globex, w.adaInGlobex}} {
		exec("insert into member_avatars (space_id, member_id, id, media_type, data) values ($1, $2, $3, 'image/png', '\\x89504e47'::bytea)", own[0], own[1], id(t))
	}
	// A user group in each space, with a member.
	for spaceID, memberID := range map[uuid.UUID]uuid.UUID{w.acme: w.bobInAcme, w.globex: w.adaInGlobex} {
		groupID := id(t)
		exec("insert into user_groups (space_id, id, handle, name, created_by) values ($1, $2, 'design', 'Design', $3)", spaceID, groupID, memberID)
		exec("insert into user_group_members (space_id, group_id, member_id) values ($1, $2, $3)", spaceID, groupID, memberID)
	}
	// Ada connected an application in both spaces (docs/specification.md 3.30).
	connectionID := id(t)
	exec(`insert into app_connections (id, account_id, client_id, application, scopes, code_hash, expires_at)
	      values ($1, $2, 'assistant', 'Assistant', '{messages:read}', $3, now() + interval '30 days')`, connectionID, w.ada, connectionID[:])
	for _, spaceID := range []uuid.UUID{w.acme, w.globex} {
		exec("insert into app_connection_spaces (space_id, connection_id, account_id) values ($1, $2, $3)", spaceID, connectionID, w.ada)
	}

	w.acmeInvitation, w.acmeToken = id(t), []byte("token-hash-of-the-acme-link-0001")
	exec(`insert into invitations (space_id, id, kind, token_hash, created_by, expires_at)
	      values ($1, $2, 'link', $3, $4, now() + interval '1 day')`, w.acme, w.acmeInvitation, w.acmeToken, w.adaInAcme)
	w.globexInvitation, w.globexToken = id(t), []byte("token-hash-of-the-globex-mail-01")
	exec(`insert into invitations (space_id, id, kind, email, token_hash, created_by, expires_at, max_uses)
	      values ($1, $2, 'email', 'Bob@Example.com', $3, $4, now() + interval '1 day', 1)`, w.globex, w.globexInvitation, w.globexToken, w.eveInGlobex)

	// conversation puts one in place with its members, who have read nothing, and messages of its first.
	conversation := func(spaceID uuid.UUID, kind, name string, messages int, members ...uuid.UUID) uuid.UUID {
		conversationID := id(t)
		if kind == "dm" {
			exec("insert into conversations (space_id, id, kind, dm_key, last_seq, member_count) values ($1, $2, 'dm', $3, $4, $5)",
				spaceID, conversationID, name, messages, len(members))
		} else {
			exec(`insert into conversations (space_id, id, kind, name, is_default, is_main, last_seq, member_count)
			      values ($1, $2, $3, $4, $5, $5, $6, $7)`, spaceID, conversationID, kind, name, name == "general", messages, len(members))
		}
		for _, memberID := range members {
			exec("insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", spaceID, conversationID, memberID)
		}
		for seq := 1; seq <= messages; seq++ {
			messageID := id(t)
			exec("insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body) values ($1, $2, $3, $4, $5, $6, 'hello')",
				spaceID, messageID, conversationID, seq, members[0], id(t))
			exec("insert into message_search (space_id, message_id, search) values ($1, $2, to_tsvector('simple', 'hello'))", spaceID, messageID)
			if seq > 1 {
				continue
			}
			// What hangs on a message: its first one carries a reaction and buttons, mentions its author, uses an emoji
			// of the space, is followed, pinned and saved, was edited, and its author was told about it.
			exec("insert into reactions (space_id, message_id, emoji, member_id) values ($1, $2, '👍', $3)", spaceID, messageID, members[0])
			exec("insert into message_acknowledgements (space_id, message_id, member_id) values ($1, $2, $3)", spaceID, messageID, members[0])
			emojiID := id(t)
			exec(`insert into custom_emoji (space_id, id, name, image_id, media_type, data, created_by)
			      values ($1, $2::uuid, left(replace($2::uuid::text, '-', ''), 30), $3, 'image/png', '\x00', $4)`, spaceID, emojiID, id(t), members[0])
			exec("insert into custom_emoji_uses (space_id, emoji_id, message_id) values ($1, $2, $3)", spaceID, emojiID, messageID)
			exec("insert into message_actions (space_id, message_id, buttons, expires_at) values ($1, $2, '[]', now() + interval '1 hour')", spaceID, messageID)
			exec("insert into pinned_messages (space_id, conversation_id, message_id, pinned_by) values ($1, $2, $3, $4)",
				spaceID, conversationID, messageID, members[0])
			exec(`insert into conversation_links (space_id, id, conversation_id, title, url, position, created_by)
			      values ($1, $2, $3, 'Plan', 'https://plan.example.com', 0, $4)`, spaceID, id(t), conversationID, members[0])
			// It is also the entry of a call that runs, with its author in it.
			callID := id(t)
			exec("insert into calls (space_id, id, conversation_id, message_id, started_by) values ($1, $2, $3, $4, $5)",
				spaceID, callID, conversationID, messageID, members[0])
			exec(`insert into call_participants (space_id, call_id, member_id, session, present, joined_at, changed_at)
			      values ($1, $2, $3, 'PA_1', true, now(), now())`, spaceID, callID, members[0])
			exec("insert into call_joins (space_id, call_id, session_id, member_id) values ($1, $2, $3, $4)", spaceID, callID, id(t), members[0])
			exec(`insert into mentions (space_id, message_id, conversation_id, seq, author_id, member_id)
			      values ($1, $2, $3, $4, $5, $5)`, spaceID, messageID, conversationID, seq, members[0])
			exec("insert into thread_subscriptions (space_id, root_id, member_id, conversation_id) values ($1, $2, $3, $4)",
				spaceID, messageID, members[0], conversationID)
			exec("insert into saved_messages (space_id, member_id, message_id, conversation_id) values ($1, $2, $3, $4)",
				spaceID, members[0], messageID, conversationID)
			exec(`insert into notifications (space_id, member_id, message_id, conversation_id, kind, seq)
			      values ($1, $2, $3, $4, 'mention', $5)`, spaceID, members[0], messageID, conversationID, seq)
			exec(`insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key, status, message_id, position)
			      values ($1, $2, $3, $4, 'notes.txt', 5, $5, 'released', $6, 1)`,
				spaceID, id(t), conversationID, members[0], "spaces/"+spaceID.String()+"/"+id(t).String(), messageID)
			exec(`insert into link_previews (space_id, message_id, position, url, state, title, fetched_at)
			      values ($1, $2, 0, 'https://example.com/', 'ready', 'Example', now())`, spaceID, messageID)
			exec(`insert into message_forwards (space_id, message_id, original_id, original_conversation_id, author_id, kind, body, said_at)
			      values ($1, $2, $3, $4, $5, 'text', 'forwarded', now())`, spaceID, messageID, id(t), conversationID, members[0])
			exec(`insert into self_deleting_messages (space_id, message_id, body, readable_seconds, ends_at)
			      values ($1, $2, 'for a minute', 60, now() + interval '7 days')`, spaceID, messageID)
			exec("insert into message_openings (space_id, message_id, member_id) values ($1, $2, $3)", spaceID, messageID, members[0])
			exec(`insert into message_versions (space_id, message_id, account_id, number, body, applied_at)
			      select space_id, $2, account_id, 1, 'hullo', now() from memberships where space_id = $1 and id = $3`, spaceID, messageID, members[0])
		}
		// Whoever writes has read.
		exec("update conversation_members set last_read_seq = $4 where space_id = $1 and conversation_id = $2 and member_id = $3",
			spaceID, conversationID, members[0], messages)
		// And has something to say later, with a file that waits for it.
		scheduledID := id(t)
		exec(`insert into scheduled_messages (space_id, id, conversation_id, author_id, client_id, body, send_at)
		      values ($1, $2, $3, $4, $5, 'later', now() + interval '1 hour')`, spaceID, scheduledID, conversationID, members[0], id(t))
		exec(`insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key, status, scheduled_message_id, position)
		      values ($1, $2, $3, $4, 'later.txt', 5, $5, 'released', $6, 1)`,
			spaceID, id(t), conversationID, members[0], "spaces/"+spaceID.String()+"/"+id(t).String(), scheduledID)
		// And has begun something else.
		exec(`insert into drafts (space_id, id, member_id, conversation_id, text, version, changed_at)
		      values ($1, $2, $3, $4, 'begun', $5, now())`, spaceID, id(t), members[0], conversationID, id(t))
		return conversationID
	}
	w.acmeGeneral = conversation(w.acme, "public", "general", 2, w.adaInAcme, w.bobInAcme, w.cyInAcme)
	w.acmeSecret = conversation(w.acme, "private", "secret", 1, w.adaInAcme)
	w.globexGeneral = conversation(w.globex, "public", "general", 1, w.eveInGlobex, w.adaInGlobex)
	w.globexDirect = conversation(w.globex, "dm", "eve-and-ada", 1, w.eveInGlobex, w.adaInGlobex)
	// The invitation by e-mail is one for a guest, with the channel the guest joins.
	exec("update invitations set role = 'guest' where space_id = $1 and id = $2", w.globex, w.globexInvitation)
	exec("insert into invitation_channels (space_id, invitation_id, conversation_id) values ($1, $2, $3)",
		w.globex, w.globexInvitation, w.globexGeneral)
	// Ada sorts the general channel of each space into a channel group of her own and collapses her direct messages
	// (3.24).
	for spaceID, own := range map[uuid.UUID][2]uuid.UUID{w.acme: {w.adaInAcme, w.acmeGeneral}, w.globex: {w.adaInGlobex, w.globexGeneral}} {
		groupID := id(t)
		exec("insert into channel_groups (space_id, id, member_id, name, position) values ($1, $2, $3, 'Release', 0)", spaceID, groupID, own[0])
		exec(`insert into channel_group_entries (space_id, member_id, conversation_id, group_id, position)
		      values ($1, $2, $3, $4, 0)`, spaceID, own[0], own[1], groupID)
		exec("insert into sidebar_sections (space_id, member_id, section, collapsed) values ($1, $2, 'directs', true)", spaceID, own[0])
		exec("insert into notification_keywords (space_id, member_id, normalized, keyword, position) values ($1, $2, 'invoice', 'Invoice', 1)", spaceID, own[0])
	}

	// A bot is a member without an account (docs/specification.md 3.22), with its picture and a token.
	w.botInAcme, w.botToken = id(t), []byte("token-hash-of-the-acme-bot-00001")
	exec("insert into memberships (space_id, id, role, status, display_name, kind) values ($1, $2, 'member', 'active', 'Deploy', 'bot')", w.acme, w.botInAcme)
	exec("insert into bots (space_id, member_id) values ($1, $2)", w.acme, w.botInAcme)
	exec("insert into member_avatars (space_id, member_id, id, media_type, data) values ($1, $2, $3, 'image/png', '\\x89504e47'::bytea)", w.acme, w.botInAcme, id(t))
	exec("insert into api_tokens (space_id, id, member_id, name, token_hash, scopes) values ($1, $2, $3, 'ci', $4, '{messages:write}')", w.acme, id(t), w.botInAcme, w.botToken)
	exec("insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", w.acme, w.acmeGeneral, w.botInAcme)
	// An incoming webhook of the general channel that posts as the bot (3.23).
	w.webhookInAcme = id(t)
	exec(`insert into incoming_webhooks (space_id, id, conversation_id, member_id, secret_hash, created_by)
	      values ($1, $2, $3, $4, 'secret-hash-of-the-acme-hook-001'::bytea, $5)`, w.acme, w.webhookInAcme, w.acmeGeneral, w.botInAcme, w.adaInAcme)
	// A custom command that answers as the bot, and the answer address of a call of it (3.10).
	command := id(t)
	exec(`insert into custom_commands (space_id, id, name, url, member_id, secret, created_by)
	      values ($1, $2, 'deploy', 'https://hooks.example.com/deploy', $3, '\x00'::bytea, $4)`, w.acme, command, w.botInAcme, w.adaInAcme)
	w.responseInAcme = id(t)
	exec(`insert into command_responses (space_id, id, command_id, conversation_id, member_id, account_id, secret_hash, uses_left, expires_at)
	      values ($1, $2, $3, $4, $5, $6, 'secret-hash-of-the-acme-answer01'::bytea, 5, now() + interval '30 minutes')`,
		w.acme, w.responseInAcme, command, w.acmeGeneral, w.adaInAcme, w.ada)
	// A workflow per space (3.25) that acts as a bot, switched on in general, with a run and its one executed step.
	botInGlobex := id(t)
	exec("insert into memberships (space_id, id, role, status, display_name, kind) values ($1, $2, 'member', 'active', 'Standup', 'bot')", w.globex, botInGlobex)
	exec("insert into bots (space_id, member_id) values ($1, $2)", w.globex, botInGlobex)
	workflow := func(spaceID, botID, createdBy, channel uuid.UUID) uuid.UUID {
		workflowID, runID := id(t), id(t)
		exec(`insert into workflows (space_id, id, name, member_id, trigger, steps, state, created_by)
		      values ($1, $2, 'Standup', $3, '{"kind":"manual"}', '[]', 'published', $4)`, spaceID, workflowID, botID, createdBy)
		exec("insert into workflow_channels (space_id, id, workflow_id, conversation_id, activated_by) values ($1, $2, $3, $4, $5)",
			spaceID, id(t), workflowID, channel, createdBy)
		exec(`insert into workflow_runs (space_id, id, workflow_id, workflow_version, conversation_id, trigger, steps, started_by, client_id, state, ended_at)
		      values ($1, $2, $3, 1, $4, '{"kind":"manual"}', '[]', $5, $6, 'succeeded', now())`, spaceID, runID, workflowID, channel, createdBy, id(t))
		exec("insert into workflow_run_steps (space_id, run_id, step_id, ordinal, type, outcome) values ($1, $2, $3, 0, 'send_message', 'succeeded')",
			spaceID, runID, id(t))
		exec("insert into workflow_capped_starts (space_id, workflow_id, hour, count) values ($1, $2, date_trunc('hour', now()), 3)", spaceID, workflowID)
		return workflowID
	}
	w.workflowInAcme = workflow(w.acme, w.botInAcme, w.adaInAcme, w.acmeGeneral)
	workflow(w.globex, botInGlobex, w.eveInGlobex, w.globexGeneral)
	// The general channels share each other (3.27): a link per side, an open invitation per space, and in globex the
	// stand-in of bob of acme.
	exec(`insert into shared_conversations (space_id, conversation_id, peer_space_id, peer_conversation_id, peer_space_name, origin)
	      values ($1, $2, $3, $4, 'Globex', true)`, w.acme, w.acmeGeneral, w.globex, w.globexGeneral)
	exec(`insert into shared_conversations (space_id, conversation_id, peer_space_id, peer_conversation_id, peer_space_name, origin)
	      values ($1, $2, $3, $4, 'Acme', false)`, w.globex, w.globexGeneral, w.acme, w.acmeGeneral)
	exec(`insert into channel_invitations (space_id, id, conversation_id, token_hash, created_by, expires_at, accepted_at)
	      values ($1, $2, $3, $4, $5, now() + interval '1 day', now())`, w.acme, id(t), w.acmeGeneral, []byte("acme-channel-invitation"), w.adaInAcme)
	exec(`insert into channel_invitations (space_id, id, conversation_id, token_hash, created_by, expires_at, revoked_at)
	      values ($1, $2, $3, $4, $5, now() + interval '1 day', now())`, w.globex, id(t), w.globexGeneral, []byte("globex-channel-invitation"), w.eveInGlobex)
	bobStandIn := id(t)
	exec(`insert into memberships (space_id, id, role, status, display_name, kind, external_space)
	      values ($1, $2, 'member', 'active', 'Bob', 'external', 'Acme')`, w.globex, bobStandIn)
	exec("insert into external_members (space_id, member_id, peer_space_id, peer_member_id, peer_account_id) values ($1, $2, $3, $4, $5)",
		w.globex, bobStandIn, w.acme, w.bobInAcme, w.bob)
	exec("insert into conversation_members (space_id, conversation_id, member_id) values ($1, $2, $3)", w.globex, w.globexGeneral, bobStandIn)
	// A message of bob in acme's general, copied into globex's.
	copied := id(t)
	exec("insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body) values ($1, $2, $3, 1000, $4, $5, 'copied')",
		w.globex, copied, w.globexGeneral, bobStandIn, id(t))
	exec("insert into message_copies (space_id, message_id, conversation_id, peer_space_id, original_id) values ($1, $2, $3, $4, $5)",
		w.globex, copied, w.globexGeneral, w.acme, id(t))
	// And the tombstone of a message of acme that was deleted before it was copied.
	exec("insert into message_copies (space_id, message_id, conversation_id, peer_space_id, original_id) values ($1, null, $2, $3, $4)",
		w.globex, w.globexGeneral, w.acme, id(t))
	// An event subscription of the bot and one of its calls (3.26).
	subscription := id(t)
	exec(`insert into event_subscriptions (space_id, id, member_id, url, event_types, secret, created_by)
	      values ($1, $2, $3, 'https://hooks.example.com/events', '{bot.mentioned}', '\x00'::bytea, $4)`, w.acme, subscription, w.botInAcme, w.adaInAcme)
	exec(`insert into event_deliveries (space_id, id, subscription_id, event_type) values ($1, $2, $3, 'bot.mentioned')`, w.acme, id(t), subscription)
	// An import of a Slack workspace per space (3.34), with a channel and somebody of the workspace, and a stand-in.
	imported := func(spaceID, owner uuid.UUID) (importID, standIn uuid.UUID) {
		importID, standIn = id(t), id(t)
		exec(`insert into space_imports (space_id, id, status, created_by, language, file_name, file_size, object_key)
		      values ($1, $2, 'ready', $3, 'en', 'export.zip', 1000, 'imports/' || $1::uuid || '/archive')`, spaceID, importID, owner)
		exec("insert into import_channels (space_id, import_id, position, source_id, source_name, name) values ($1, $2, 1, 'C1', 'ideas', 'ideas')", spaceID, importID)
		exec("insert into import_people (space_id, import_id, source_id, name, email) values ($1, $2, 'U1', 'Carla', 'carla@example.com')", spaceID, importID)
		exec("insert into memberships (space_id, id, role, status, display_name, kind) values ($1, $2, 'member', 'removed', 'Carla', 'imported')", spaceID, standIn)
		exec("insert into imported_members (space_id, member_id, import_id, source_id, email) values ($1, $2, $3, 'U1', 'carla@example.com')", spaceID, standIn, importID)
		return importID, standIn
	}
	imported(w.acme, w.adaInAcme)
	w.importInGlobex, w.carlaInGlobex = imported(w.globex, w.eveInGlobex)
	return w
}

// tenantTables are the tables that hold data of spaces: every table with a column space_id, and spaces. A partition is
// not one of its own: nobody reaches it but through its table (TestNobodyReachesAPartitionButThroughItsTable).
func tenantTables(t *testing.T, owner *pgx.Conn) []string {
	t.Helper()
	rows, err := owner.Query(context.Background(), `
		select c.relname
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
		  and (c.relname = 'spaces' or exists (
		      select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'space_id' and not a.attisdropped))
		order by c.relname`)
	if err != nil {
		t.Fatal(err)
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if len(names) < 4 {
		t.Fatalf("found only the tenant tables %v; the look-up is broken", names)
	}
	return names
}

// The rules of the schema are the second line behind the checks of the application (docs/specification.md
// 4.2). A new table with space_id that forgets them would be the hole, so the test finds tables itself.
func TestEveryTenantTableIsGuardedByRowLevelSecurity(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	for _, table := range tenantTables(t, w.owner) {
		var guarded bool
		var policies int
		err := w.owner.QueryRow(ctx, `
			select c.relrowsecurity, (select count(*) from pg_policy p where p.polrelid = c.oid)
			from pg_class c join pg_namespace n on n.oid = c.relnamespace
			where n.nspname = 'public' and c.relname = $1`, table).Scan(&guarded, &policies)
		if err != nil {
			t.Fatal(err)
		}
		if !guarded {
			t.Errorf("table %s holds tenant data but has no row-level security", table)
		}
		if policies == 0 {
			t.Errorf("table %s has row-level security but no rule: the application could not use it at all", table)
		}

		// Without a space and an account, the application sees nothing of it.
		var visible int
		if err := w.database.Pool.QueryRow(ctx, "select count(*) from "+pgx.Identifier{table}.Sanitize()).Scan(&visible); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if visible != 0 {
			t.Errorf("a transaction bound to nothing sees %d rows of %s", visible, table)
		}
		var total int
		if err := w.owner.QueryRow(ctx, "select count(*) from "+pgx.Identifier{table}.Sanitize()).Scan(&total); err != nil {
			t.Fatal(err)
		}
		if total == 0 {
			t.Errorf("table %s is empty in this test, so seeing nothing of it proves nothing; add rows to newWorld", table)
		}
	}
}

// The policies of a table do not apply to whoever reads one of its partitions, so the application may not.
func TestNobodyReachesAPartitionButThroughItsTable(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	var partitions int
	var open []string
	err := w.owner.QueryRow(context.Background(), `
		select count(*), coalesce(array_agg(c.relname::text) filter (
		    where has_table_privilege($1, c.oid, 'select, insert, update, delete, truncate, references, trigger')
		       or has_any_column_privilege($1, c.oid, 'select, insert, update, references')), '{}')
		from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public' and c.relispartition and c.relkind in ('r', 'p')`, db.AppRole).Scan(&partitions, &open)
	if err != nil {
		t.Fatal(err)
	}
	if partitions == 0 || len(open) != 0 {
		t.Errorf("of %d partitions, the application has rights to %v, want none", partitions, open)
	}
}

// space_id is part of every key, so that a row cannot point into another space and big tables can be
// partitioned by space later (AGENTS.md, docs/specification.md 5.5).
func TestTenantTablesCarryTheSpaceInTheirKeys(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	tables := tenantTables(t, w.owner)
	for _, table := range tables {
		if table == "spaces" {
			continue
		}
		var inPrimaryKey bool
		err := w.owner.QueryRow(ctx, `
			select exists (
			    select 1 from pg_index i
			    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
			    where i.indrelid = ('public.' || quote_ident($1))::regclass and i.indisprimary and a.attname = 'space_id')`, table).Scan(&inPrimaryKey)
		if err != nil {
			t.Fatal(err)
		}
		if !inPrimaryKey {
			t.Errorf("the primary key of %s does not include space_id", table)
		}
	}

	rows, err := w.owner.Query(ctx, `
		select c.conname, c.conrelid::regclass::text, c.confrelid::regclass::text,
		       exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any (c.conkey) and a.attname = 'space_id')
		from pg_constraint c
		where c.contype = 'f' and c.connamespace = 'public'::regnamespace`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	isTenant := map[string]bool{}
	for _, table := range tables {
		isTenant[table] = true
	}
	for rows.Next() {
		var name, from, to string
		var withSpace bool
		if err := rows.Scan(&name, &from, &to, &withSpace); err != nil {
			t.Fatal(err)
		}
		// A reference to the space itself is the space_id; one to a global table such as accounts has none.
		if !isTenant[from] || !isTenant[to] || to == "spaces" {
			continue
		}
		if !withSpace {
			t.Errorf("foreign key %s from %s to %s does not include space_id: a row could point into another space", name, from, to)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

func count(t *testing.T, queries interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, statement string, args ...any) (n int) {
	t.Helper()
	if err := queries.QueryRow(context.Background(), statement, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", statement, err)
	}
	return n
}

func rejectedByPolicy(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "42501"
}

func TestATransactionInOneSpaceCannotReachAnother(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.database.AnyOrder()
	ctx := context.Background()

	err := w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error {
		for table, want := range map[string]int{
			"spaces": 1, "memberships": 5, "invitations": 1, "audit_events": 1,
			"conversations": 2, "conversation_members": 5, "messages": 3,
			"reactions": 2, "message_acknowledgements": 2, "message_actions": 2, "mentions": 2, "thread_subscriptions": 2, "notifications": 2, "member_avatars": 2, "pinned_messages": 2,
			"conversation_links": 2,
			"calls":              2, "call_participants": 2, "call_joins": 2,
			"link_previews": 2, "message_forwards": 2, "message_versions": 2, "link_preview_budgets": 1, "link_preview_images_removed": 1,
			"bots": 1, "api_tokens": 1, "incoming_webhooks": 1, "channel_groups": 1, "channel_group_entries": 1,
			"custom_commands": 1, "command_responses": 1, "event_subscriptions": 1, "event_deliveries": 1,
			"sidebar_sections": 1, "notification_keywords": 1,
			"workflows": 1, "workflow_channels": 1, "workflow_runs": 1, "workflow_run_steps": 1, "workflow_capped_starts": 1,
			"workflow_request_budgets": 1, "event_delivery_budgets": 1,
			"shared_conversations": 1, "channel_invitations": 1, "external_members": 0, "message_copies": 0,
			"space_imports": 1, "import_channels": 1, "import_people": 1, "imported_members": 1,
			"scheduled_messages": 2, "drafts": 2, "space_roles": 1,
			// A view: it sees what whoever asks it sees. Of the two others in the general channel, one is active.
			"self_deleting_messages": 2, "message_openings": 2, "self_deleting_readers": 1,
		} {
			column := "space_id"
			if table == "spaces" {
				column = "id"
			}
			if got := count(t, scope.Tx, "select count(*) from "+table); got != want {
				t.Errorf("bound to acme, %d rows of %s are visible, want %d", got, table, want)
			}
			if got := count(t, scope.Tx, "select count(*) from "+table+" where "+column+" = $1", w.globex); got != 0 {
				t.Errorf("bound to acme, %d rows of %s of globex are visible", got, table)
			}
		}

		// Changing rows of the other space finds nothing to change.
		for _, statement := range []string{
			"update spaces set name = 'taken over' where id = $1",
			"update memberships set role = 'owner' where space_id = $1",
			"update space_roles set permissions = '{space.manage}' where space_id = $1",
			"delete from space_roles where space_id = $1",
			"update invitations set revoked_at = now() where space_id = $1",
			"update conversations set name = 'taken-over', deleted_at = now() where space_id = $1",
			"update conversation_members set last_read_seq = 99 where space_id = $1",
			"update messages set body = 'rewritten' where space_id = $1",
			"update thread_subscriptions set last_read_seq = 99 where space_id = $1",
			"delete from thread_subscriptions where space_id = $1",
			"update notifications set mail_pending = true where space_id = $1",
			"delete from notifications where space_id = $1",
			"delete from reactions where space_id = $1",
			"delete from message_acknowledgements where space_id = $1",
			"delete from pinned_messages where space_id = $1",
			"update conversation_links set url = 'https://taken-over.example.com' where space_id = $1",
			"delete from conversation_links where space_id = $1",
			"update calls set ended_at = now() where space_id = $1",
			"update call_participants set present = false where space_id = $1",
			"update call_joins set member_id = gen_random_uuid() where space_id = $1",
			"delete from call_joins where space_id = $1",
			"update link_previews set title = 'taken over' where space_id = $1",
			"delete from link_previews where space_id = $1",
			"update message_forwards set body = 'rewritten' where space_id = $1",
			"delete from message_forwards where space_id = $1",
			"delete from self_deleting_messages where space_id = $1",
			"delete from message_versions where space_id = $1",
			"update link_preview_budgets set used = 99 where space_id = $1",
			"update link_preview_images_removed set removed_at = now() where space_id = $1",
			"delete from link_preview_images_removed where space_id = $1",
			"delete from mentions where space_id = $1",
			"update message_actions set state = 'closed' where space_id = $1",
			"delete from message_actions where space_id = $1",
			"update drafts set text = 'rewritten' where space_id = $1",
			"delete from drafts where space_id = $1",
			"update channel_groups set name = 'taken over' where space_id = $1",
			"update channel_group_entries set position = 99 where space_id = $1",
			"delete from channel_group_entries where space_id = $1",
			"delete from channel_groups where space_id = $1",
			"update sidebar_sections set collapsed = false where space_id = $1",
			"delete from sidebar_sections where space_id = $1",
			"delete from notification_keywords where space_id = $1",
			"update workflow_runs set state = 'cancelled' where space_id = $1",
			"update workflow_capped_starts set count = 99 where space_id = $1",
			"delete from workflow_capped_starts where space_id = $1",
			"update workflow_request_budgets set used = 99 where space_id = $1",
			"update event_delivery_budgets set used = 99 where space_id = $1",
			"update workflow_channels set secret_hash = 'taken over'::bytea, reissued_at = now() where space_id = $1",
			"delete from workflow_channels where space_id = $1",
			"update workflows set name = 'taken over', removed_at = now() where space_id = $1",
			"update shared_conversations set ended_at = now() where space_id = $1",
			"update channel_invitations set revoked_at = null, accepted_at = null where space_id = $1",
			"update external_members set forgotten = true, peer_account_id = null where space_id = $1",
			"delete from external_members where space_id = $1",
			"update message_copies set message_id = null where space_id = $1",
			"update space_imports set object_key = null where space_id = $1",
			"update import_channels set chosen = true where space_id = $1",
			"delete from import_channels where space_id = $1",
			"update import_people set email = '' where space_id = $1",
			"delete from import_people where space_id = $1",
			"update imported_members set email = null where space_id = $1",
			"delete from imported_members where space_id = $1",
			"delete from conversation_members where space_id = $1",
			"update member_avatars set data = '\\x00'::bytea where space_id = $1",
			"delete from member_avatars where space_id = $1",
			"delete from conversations where space_id = $1",
			"delete from spaces where id = $1",
		} {
			tag, err := scope.Tx.Exec(ctx, statement, w.globex)
			if err != nil {
				return fmt.Errorf("%s: %w", statement, err)
			}
			if tag.RowsAffected() != 0 {
				t.Errorf("bound to acme, %q changed %d rows of globex", statement, tag.RowsAffected())
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Writing into the other space is refused. Each attempt gets a transaction of its own: the refusal
	// ends the one it happens in.
	for name, attempt := range map[string]func(scope *tenant.Scope) error{
		"membership": func(scope *tenant.Scope) error {
			return scope.Queries.CreateMembership(ctx, dbgen.CreateMembershipParams{SpaceID: w.globex, ID: id(t), AccountID: &w.bob, Role: "owner"})
		},
		"role": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateSpaceRole(ctx, dbgen.CreateSpaceRoleParams{
				SpaceID: w.globex, ID: id(t), Name: "Planted", Permissions: []string{"space.manage"},
			})
			return err
		},
		"invitation": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateLinkInvitation(ctx, dbgen.CreateLinkInvitationParams{
				SpaceID: w.globex, ID: id(t), TokenHash: []byte("another-token-hash-for-globex-01"),
				CreatedBy: w.eveInGlobex, ExpiresAt: time.Now().Add(time.Hour),
			})
			return err
		},
		"workflow": func(scope *tenant.Scope) error {
			return scope.Queries.CreateWorkflow(ctx, dbgen.CreateWorkflowParams{
				SpaceID: w.globex, ID: id(t), Name: "Planted", TimeZone: "UTC", MemberID: w.botInAcme,
				Trigger: []byte(`{"kind":"manual"}`), Steps: []byte("[]"), CreatedBy: w.eveInGlobex,
			})
		},
		"activation of a workflow": func(scope *tenant.Scope) error {
			return scope.Queries.CreateWorkflowChannel(ctx, dbgen.CreateWorkflowChannelParams{
				SpaceID: w.globex, ID: id(t), WorkflowID: w.workflowInAcme, ConversationID: w.globexGeneral, ActivatedBy: w.eveInGlobex,
			})
		},
		"run of a workflow": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateWorkflowRun(ctx, dbgen.CreateWorkflowRunParams{
				SpaceID: w.globex, ID: id(t), WorkflowID: w.workflowInAcme, WorkflowVersion: 1, ConversationID: w.globexGeneral,
				Trigger: []byte(`{"kind":"manual"}`), Steps: []byte("[]"),
			})
			return err
		},
		"step of a run": func(scope *tenant.Scope) error {
			return scope.Queries.AddWorkflowRunStep(ctx, dbgen.AddWorkflowRunStepParams{
				SpaceID: w.globex, RunID: id(t), StepID: id(t), Type: "send_message", Outcome: "succeeded",
			})
		},
		"audit entry": func(scope *tenant.Scope) error {
			return scope.Queries.InsertAuditEvent(ctx, dbgen.InsertAuditEventParams{SpaceID: w.globex, ID: id(t), Action: "forged", Data: []byte("{}")})
		},
		"space": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateSpace(ctx, dbgen.CreateSpaceParams{ID: id(t), Slug: "other", Name: "Other"})
			return err
		},
		"conversation": func(scope *tenant.Scope) error {
			name := "planted"
			_, err := scope.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{SpaceID: w.globex, ID: id(t), Kind: "public", Name: &name})
			return err
		},
		"member of a conversation": func(scope *tenant.Scope) error {
			_, err := scope.Queries.AddConversationMember(ctx, dbgen.AddConversationMemberParams{
				SpaceID: w.globex, ConversationID: w.globexGeneral, MemberID: w.eveInGlobex,
			})
			return err
		},
		"message": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateMessage(ctx, dbgen.CreateMessageParams{
				SpaceID: w.globex, ID: id(t), ConversationID: w.globexGeneral, Seq: 2, AuthorID: w.eveInGlobex, ClientID: id(t), Body: "forged",
			})
			return err
		},
		"reaction": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, `
				insert into reactions (space_id, message_id, emoji, member_id)
				select space_id, id, '🎉', author_id from messages where space_id = $1 limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("a reaction in the own space: %w", err)
			}
			_, err = scope.Queries.AddReaction(ctx, dbgen.AddReactionParams{SpaceID: w.globex, MessageID: id(t), Emoji: "🎉", MemberID: w.eveInGlobex})
			return err
		},
		"pin": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, `
				insert into pinned_messages (space_id, conversation_id, message_id, pinned_by)
				select space_id, conversation_id, id, author_id from messages where space_id = $1 and seq = 2 limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("a pin in the own space: %w", err)
			}
			_, err = scope.Queries.PinMessage(ctx, dbgen.PinMessageParams{
				SpaceID: w.globex, ConversationID: w.globexGeneral, MessageID: id(t), PinnedBy: w.eveInGlobex,
			})
			return err
		},
		"link of a conversation": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateConversationLink(ctx, dbgen.CreateConversationLinkParams{
				SpaceID: w.globex, ID: id(t), ConversationID: w.globexGeneral, Title: "Planted", Url: "https://planted.example.com", CreatedBy: w.eveInGlobex,
			})
			return err
		},
		"call": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, `
				insert into calls (space_id, id, conversation_id, message_id, started_by, ended_at)
				select space_id, gen_random_uuid(), conversation_id, id, author_id, now() from messages where space_id = $1 and seq = 2 limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("a call in the own space: %w", err)
			}
			_, err = scope.Queries.CreateCall(ctx, dbgen.CreateCallParams{
				SpaceID: w.globex, ID: id(t), ConversationID: w.globexGeneral, MessageID: id(t), StartedBy: w.eveInGlobex,
			})
			return err
		},
		"call participant": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, `
				insert into call_participants (space_id, call_id, member_id, session, present, joined_at, changed_at)
				select c.space_id, c.id, m.id, 'PA_2', true, now(), now()
				from calls c join memberships m on m.space_id = c.space_id
				where c.space_id = $1 and not exists (
					select 1 from call_participants p where p.space_id = c.space_id and p.call_id = c.id and p.member_id = m.id)
				limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("a participant in the own space: %w", err)
			}
			return scope.Queries.JoinCall(ctx, dbgen.JoinCallParams{
				SpaceID: w.globex, CallID: id(t), MemberID: w.eveInGlobex, Session: "PA_3", At: time.Now(),
			})
		},
		"session joined with a call": func(scope *tenant.Scope) error {
			const insert = `insert into call_joins (space_id, call_id, session_id, member_id) values ($1, $2, gen_random_uuid(), $3)`
			_, err := scope.Tx.Exec(ctx, `
				insert into call_joins (space_id, call_id, session_id, member_id)
				select space_id, call_id, gen_random_uuid(), member_id from call_joins where space_id = $1 limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("a join in the own space: %w", err)
			}
			_, err = scope.Tx.Exec(ctx, insert, w.globex, id(t), w.eveInGlobex)
			return err
		},
		"buttons": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, `
				insert into message_actions (space_id, message_id, buttons, expires_at)
				select m.space_id, m.id, '[]', now() from messages m
				where m.space_id = $1 and not exists (select 1 from message_actions a where a.space_id = m.space_id and a.message_id = m.id)
				limit 1`, w.acme)
			if err != nil {
				return fmt.Errorf("buttons in the own space: %w", err)
			}
			return scope.Queries.CreateMessageActions(ctx, dbgen.CreateMessageActionsParams{
				SpaceID: w.globex, MessageID: id(t), Buttons: []byte("[]"), ExpiresAt: time.Now(),
			})
		},
		"mention": func(scope *tenant.Scope) error {
			return scope.Queries.AddMentionOfEveryone(ctx, dbgen.AddMentionOfEveryoneParams{
				SpaceID: w.globex, MessageID: id(t), ConversationID: w.globexGeneral, Seq: 1, AuthorID: w.eveInGlobex,
			})
		},
		"subscription to a thread": func(scope *tenant.Scope) error {
			_, err := scope.Queries.FollowThread(ctx, dbgen.FollowThreadParams{
				SpaceID: w.globex, RootID: id(t), MemberID: w.eveInGlobex, ConversationID: w.globexGeneral,
			})
			return err
		},
		"link preview": func(scope *tenant.Scope) error {
			return scope.Queries.InsertPreview(ctx, dbgen.InsertPreviewParams{SpaceID: w.globex, MessageID: id(t), Url: "https://example.com/", State: "pending"})
		},
		"copy of a forwarded message": func(scope *tenant.Scope) error {
			name := "Planted"
			_, err := scope.Queries.CreateForward(ctx, dbgen.CreateForwardParams{
				SpaceID: w.globex, MessageID: id(t), AuthorName: &name, Kind: "text", SaidAt: time.Now(), Withheld: []byte("[]"),
			})
			return err
		},
		"fetch counted against another space": func(scope *tenant.Scope) error {
			_, err := scope.Queries.SpendPreviewBudget(ctx, dbgen.SpendPreviewBudgetParams{SpaceID: w.globex, Now: time.Now(), MinuteAgo: time.Now().Add(-time.Minute)})
			return err
		},
		"picture of a preview to remove": func(scope *tenant.Scope) error {
			return scope.Queries.NotePreviewImagesRemoved(ctx, dbgen.NotePreviewImagesRemovedParams{SpaceID: w.globex, ObjectKeys: []string{"spaces/x/previews/y"}})
		},
		"moving a message over": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, "update messages set space_id = $1 where space_id = $2", w.globex, w.acme)
			return err
		},
		"moving a member over": func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, "update memberships set space_id = $1 where space_id = $2 and id = $3", w.globex, w.acme, w.bobInAcme)
			return err
		},
		"link of a shared conversation": func(scope *tenant.Scope) error {
			_, err := scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
				SpaceID: w.globex, ConversationID: w.globexGeneral, PeerSpaceID: w.acme, PeerConversationID: w.acmeGeneral, PeerSpaceName: "Planted",
			})
			return err
		},
		"channel invitation": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateChannelInvitation(ctx, dbgen.CreateChannelInvitationParams{
				SpaceID: w.globex, ID: id(t), ConversationID: w.globexGeneral, TokenHash: []byte("planted-channel-invitation"),
				CreatedBy: w.eveInGlobex, ExpiresAt: time.Now().Add(time.Hour),
			})
			return err
		},
		"stand-in": func(scope *tenant.Scope) error {
			return scope.Queries.CreateExternalMember(ctx, dbgen.CreateExternalMemberParams{
				SpaceID: w.globex, MemberID: w.eveInGlobex, PeerSpaceID: w.acme, PeerMemberID: w.adaInAcme,
			})
		},
		"import": func(scope *tenant.Scope) error {
			_, err := scope.Queries.CreateSpaceImport(ctx, dbgen.CreateSpaceImportParams{
				SpaceID: w.globex, ID: id(t), CreatedBy: w.eveInGlobex, Language: "en", FileName: "planted.zip", FileSize: 1,
			})
			return err
		},
		"channel of an import": func(scope *tenant.Scope) error {
			return scope.Queries.AddImportChannels(ctx, dbgen.AddImportChannelsParams{
				SpaceID: w.globex, ImportID: w.importInGlobex, Positions: []int32{2}, SourceIds: []string{"C2"}, SourceNames: []string{"planted"},
				Topics: []string{""}, Descriptions: []string{""}, Archived: []bool{false}, CreatedAts: []time.Time{time.Now()}, Pins: [][]byte{[]byte("[]")},
			})
		},
		"person of an import": func(scope *tenant.Scope) error {
			return scope.Queries.CountImportPeopleMessages(ctx, dbgen.CountImportPeopleMessagesParams{
				SpaceID: w.globex, ImportID: w.importInGlobex, SourceIds: []string{"U2"}, Names: []string{"Planted"}, Bots: []bool{false}, Counts: []int32{1},
			})
		},
		"stand-in of an import": func(scope *tenant.Scope) error {
			return scope.Queries.CreateImportedMembers(ctx, dbgen.CreateImportedMembersParams{
				SpaceID: w.globex, ImportID: w.importInGlobex, MemberIds: []uuid.UUID{w.eveInGlobex}, SourceIds: []string{"U2"}, Emails: []string{"eve@example.com"},
			})
		},
		"tombstone of a copy": func(scope *tenant.Scope) error {
			return scope.Queries.CreateMessageTombstone(ctx, dbgen.CreateMessageTombstoneParams{
				SpaceID: w.globex, ConversationID: w.globexGeneral, OriginalID: id(t), PeerSpaceID: w.acme,
			})
		},
	} {
		err := w.tenants.InSpaceAsSystem(ctx, w.acme, attempt)
		if !rejectedByPolicy(err) {
			t.Errorf("bound to acme, writing a %s into another space: error = %v, want the refusal of the schema", name, err)
		}
	}
	if got := count(t, w.owner, "select count(*) from memberships where space_id = $1", w.globex); got != 5 {
		t.Errorf("globex has %d memberships after the attempts, want the 5 it had: two people, its bot and the stand-ins of bob and carla", got)
	}
	if got := count(t, w.owner, "select count(*) from workflows where space_id = $1 and name = 'Standup' and removed_at is null", w.globex); got != 1 {
		t.Errorf("globex has %d untouched workflows after the attempts, want the 1 it had", got)
	}
	if got := count(t, w.owner, "select count(*) from audit_events where action = 'forged'"); got != 0 {
		t.Error("a forged audit entry was written")
	}
	if got := count(t, w.owner, "select count(*) from messages where space_id = $1 and body = 'hello'", w.globex); got != 2 {
		t.Errorf("globex has %d untouched messages after the attempts, want the 2 it had", got)
	}
}

// The application may add to the audit log and read it, nothing else: the grants say so, whatever the rules allow.
func TestAuditEntriesCannotBeChanged(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	for _, statement := range []string{
		"update audit_events set action = 'rewritten' where space_id = $1",
		"delete from audit_events where space_id = $1",
		"delete from memberships where space_id = $1",
		"delete from invitations where space_id = $1",
	} {
		err := w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error {
			_, err := scope.Tx.Exec(ctx, statement, w.acme)
			return err
		})
		if !rejectedByPolicy(err) {
			t.Errorf("%q: error = %v, want it refused", statement, err)
		}
	}
}

// The one way a member goes for good without their space: a stand-in of an import, in its own space.
func TestOnlyStandInsOfAnImportAreRemoved(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.database.AnyOrder()
	ctx := context.Background()
	everybody := []uuid.UUID{w.adaInAcme, w.bobInAcme, w.cyInAcme, w.botInAcme, w.eveInGlobex, w.adaInGlobex, w.carlaInGlobex}
	for _, attempt := range []struct {
		space uuid.UUID
		want  int32
	}{{w.acme, 0}, {w.globex, 1}, {w.globex, 0}} {
		err := w.tenants.InSpaceAsSystem(ctx, attempt.space, func(scope *tenant.Scope) error {
			removed, err := scope.Queries.RemoveStandIns(ctx, everybody)
			if err == nil && removed != attempt.want {
				t.Errorf("%d members were removed, want %d", removed, attempt.want)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := count(t, w.owner, "select count(*) from memberships where id = any ($1)", everybody); got != len(everybody)-1 {
		t.Errorf("%d members are left, want all but the stand-in", got)
	}
	if got := count(t, w.owner, "select count(*) from imported_members where member_id = $1", w.carlaInGlobex); got != 0 {
		t.Error("whom the stand-in stood for is still noted")
	}
}

// The application may lock where a connection reaches, as it does before it takes a Space out of one, for which PostgreSQL
// asks for the right to change the row. It changes none: a Space only comes to a connection or goes.
func TestTheSpacesOfAConnectionAreLockedButNeverChanged(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	for _, door := range []struct {
		name  string
		shown int
		run   func(statement func(tx pgx.Tx) error) error
	}{
		{"in the space", 1, func(statement func(tx pgx.Tx) error) error {
			return w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error { return statement(scope.Tx) })
		}},
		{"as the account", 2, func(statement func(tx pgx.Tx) error) error {
			return w.tenants.AsAccount(ctx, w.ada, func(work *tenant.Account) error { return statement(work.Tx) })
		}},
	} {
		err := door.run(func(tx pgx.Tx) error {
			if n := count(t, tx, "select count(*) from (select 1 from app_connection_spaces order by space_id, connection_id for update) locked"); n != door.shown {
				t.Errorf("%s: %d rows locked, want %d", door.name, n, door.shown)
			}
			return nil
		})
		if err != nil {
			t.Errorf("%s: %v", door.name, err)
		}
		for _, column := range []string{"connection_id", "account_id", "space_id"} {
			err := door.run(func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, "update app_connection_spaces set "+column+" = "+column)
				return err
			})
			if !rejectedByPolicy(err) {
				t.Errorf("%s: a change of %s ends with %v, want it refused", door.name, column, err)
			}
		}
	}
}

func TestAnAccountSeesItsOwnMembershipsAndNobodyElses(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()

	err := w.tenants.AsAccount(ctx, w.ada, func(work *tenant.Account) error {
		tx, queries := work.Tx, work.Queries
		if got := count(t, tx, "select count(*) from memberships"); got != 2 {
			t.Errorf("ada sees %d memberships, want her 2", got)
		}
		if got := count(t, tx, "select count(*) from memberships where account_id <> $1", w.ada); got != 0 {
			t.Errorf("ada sees %d memberships of other people", got)
		}
		spaces, err := queries.ListSpacesOfAccount(ctx, dbgen.ListSpacesOfAccountParams{AccountID: &w.ada, MaxRows: 10})
		if err != nil {
			return err
		}
		if len(spaces) != 2 {
			t.Errorf("ada's switcher lists %d spaces, want 2", len(spaces))
		}
		// With each space comes what she may there: the role she has in globex, and no role of a space she does not have.
		for _, space := range spaces {
			if own := space.Space.ID == w.globex; own != (space.RoleID != nil && *space.RoleID == w.roleInGlobex && slices.Equal(space.RolePermissions, []string{"messages.moderate"})) {
				t.Errorf("ada's role in %s is %v with %v", space.Space.Slug, space.RoleID, space.RolePermissions)
			}
		}
		if all, own := count(t, tx, "select count(*) from space_roles"), count(t, tx, "select count(*) from space_roles where id = $1", w.roleInGlobex); all != 1 || own != 1 {
			t.Errorf("ada sees %d roles of spaces, her own among them %d times; want only her own", all, own)
		}
		// Nothing but the spaces themselves: no invitations of theirs, no audit entries, nothing said in them.
		for _, table := range []string{
			"invitations", "audit_events", "conversations", "conversation_members", "messages",
			"reactions", "message_acknowledgements", "mentions", "thread_subscriptions", "notifications", "pinned_messages", "calls",
			"call_participants", "call_joins", "message_forwards", "message_versions", "conversation_links",
		} {
			if got := count(t, tx, "select count(*) from "+table); got != 0 {
				t.Errorf("ada sees %d rows of %s without being in a space", got, table)
			}
		}
		// Nor their pictures: a membership shows them inside the space only, and changes none from outside.
		if got := count(t, tx, "select count(*) from space_icons"); got != 0 {
			t.Errorf("ada sees %d pictures of spaces without being in one", got)
		}
		for _, statement := range []string{
			"update space_icons set id = gen_random_uuid() where space_id = $1",
			"delete from space_icons where space_id = $1",
			// Seeing one's own role is not changing it.
			"update space_roles set permissions = '{space.manage}' where space_id = $1",
			"delete from space_roles where space_id = $1",
		} {
			tag, err := tx.Exec(ctx, statement, w.globex)
			if err != nil {
				return fmt.Errorf("%s: %w", statement, err)
			}
			if tag.RowsAffected() != 0 {
				t.Errorf("without being in the space, %q changed %d rows", statement, tag.RowsAffected())
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// cy is deactivated in acme: the space is gone from his view, the membership row is his to see.
	err = w.tenants.AsAccount(ctx, w.cy, func(work *tenant.Account) error {
		if got := count(t, work.Tx, "select count(*) from spaces"); got != 0 {
			t.Errorf("a deactivated member sees %d spaces", got)
		}
		if got := count(t, work.Tx, "select count(*) from space_icons"); got != 0 {
			t.Errorf("a deactivated member sees %d pictures of spaces", got)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// An invitation to one's address is visible with its space, across spaces, and only that one.
	err = w.tenants.AsAccount(ctx, w.bob, func(work *tenant.Account) error {
		tx, queries := work.Tx, work.Queries
		invitations, err := queries.ListInvitationsForEmail(ctx, dbgen.ListInvitationsForEmailParams{
			Email: "bob@example.com", AccountID: &w.bob, MaxRows: 10,
		})
		if err != nil {
			return err
		}
		if len(invitations) != 1 || invitations[0].ID != w.globexInvitation || invitations[0].SpaceName != "globex" {
			t.Errorf("bob's invitations = %+v, want the one to globex", invitations)
		}
		if got := count(t, tx, "select count(*) from invitations"); got != 1 {
			t.Errorf("bob sees %d invitations, want the one to his address", got)
		}
		if got := count(t, tx, "select count(*) from memberships where space_id = $1", w.globex); got != 0 {
			t.Errorf("an invited person sees %d members of the space", got)
		}
		// With the space he is invited to comes its picture, and no other: not that of acme, where he is a
		// member and gets it inside the space.
		if all, ofGlobex := count(t, tx, "select count(*) from space_icons"), count(t, tx, "select count(*) from space_icons where space_id = $1", w.globex); all != 1 || ofGlobex != 1 {
			t.Errorf("an invited person sees %d pictures of spaces, %d of them that of the space he is invited to; want its one", all, ofGlobex)
		}
		icon, err := queries.GetInvitedSpaceIcon(ctx, dbgen.GetInvitedSpaceIconParams{ID: w.globexInvitation, Email: "bob@example.com", AccountID: &w.bob})
		if err != nil || len(icon.Data) == 0 {
			t.Errorf("the picture behind bob's invitation: %d bytes, error = %v", len(icon.Data), err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// eve's address is invited nowhere; asking for bob's address does not get her his invitation.
	err = w.tenants.AsAccount(ctx, w.eve, func(work *tenant.Account) error {
		invitations, err := work.Queries.ListInvitationsForEmail(ctx, dbgen.ListInvitationsForEmailParams{
			Email: "bob@example.com", AccountID: &w.eve, MaxRows: 10,
		})
		if err != nil {
			return err
		}
		if len(invitations) != 0 {
			t.Errorf("eve got %d invitations by naming somebody else's address", len(invitations))
		}
		// Nor a picture: the invitation of her own space to bob shows her none either.
		if got := count(t, work.Tx, "select count(*) from space_icons"); got != 0 {
			t.Errorf("eve sees %d pictures of spaces without an invitation to her", got)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// dan belongs nowhere and is invited nowhere. Naming bob's address gets him as far as the schema lets
	// him see the invitation: not at all.
	err = w.tenants.AsAccount(ctx, w.dan, func(work *tenant.Account) error {
		if got := count(t, work.Tx, "select count(*) from space_icons"); got != 0 {
			t.Errorf("somebody without a space and an invitation sees %d pictures of spaces", got)
		}
		_, err := work.Queries.GetInvitedSpaceIcon(ctx, dbgen.GetInvitedSpaceIconParams{ID: w.globexInvitation, Email: "bob@example.com", AccountID: &w.dan})
		if !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("the picture behind bob's invitation, asked for by somebody else: error = %v, want no row", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestATokenShowsItsInvitationAndTheSpaceWhileItIsOpen(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.database.AnyOrder()
	ctx := context.Background()

	// icons are the pictures of spaces the token shows, and how many of them are that of acme.
	var icons, ofAcme int
	look := func(token []byte) (invitations, spaces, members int) {
		t.Helper()
		err := w.tenants.Unbound(ctx, func(tx pgx.Tx, _ *dbgen.Queries) error {
			if err := tenant.PresentInvitationToken(ctx, tx, token); err != nil {
				return err
			}
			invitations = count(t, tx, "select count(*) from invitations")
			spaces = count(t, tx, "select count(*) from spaces")
			members = count(t, tx, "select count(*) from memberships")
			icons = count(t, tx, "select count(*) from space_icons")
			ofAcme = count(t, tx, "select count(*) from space_icons where space_id = $1", w.acme)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return invitations, spaces, members
	}
	if invitations, spaces, members := look(w.acmeToken); invitations != 1 || spaces != 1 || members != 0 {
		t.Errorf("with the token: %d invitations, %d spaces, %d members; want 1, 1, 0", invitations, spaces, members)
	}
	// With the space comes its picture, and no other.
	if icons != 1 || ofAcme != 1 {
		t.Errorf("with the token: %d pictures of spaces, %d of them that of acme; want its one", icons, ofAcme)
	}
	if invitations, spaces, _ := look([]byte("no-token-hash-anybody-handed-out")); invitations != 0 || spaces != 0 || icons != 0 {
		t.Errorf("with a token nobody handed out: %d invitations, %d spaces, %d pictures", invitations, spaces, icons)
	}

	// The lock needs the space: a token alone reads the invitation but cannot hold it.
	err := w.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		if err := tenant.PresentInvitationToken(ctx, tx, w.acmeToken); err != nil {
			return err
		}
		if _, err := queries.LockInvitation(ctx, dbgen.LockInvitationParams{SpaceID: w.acme, ID: w.acmeInvitation}); !errors.Is(err, pgx.ErrNoRows) {
			t.Errorf("locking with the token alone: error = %v, want no row", err)
		}
		tag, err := tx.Exec(ctx, "update invitations set uses = uses + 1 where id = $1", w.acmeInvitation)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 0 {
			t.Error("a token alone could change its invitation")
		}
		// The picture is to look at: a token neither replaces nor removes it.
		for _, statement := range []string{
			"update space_icons set id = gen_random_uuid() where space_id = $1",
			"delete from space_icons where space_id = $1",
		} {
			tag, err := tx.Exec(ctx, statement, w.acme)
			if err != nil {
				return fmt.Errorf("%s: %w", statement, err)
			}
			if tag.RowsAffected() != 0 {
				t.Errorf("with a token alone, %q changed %d pictures", statement, tag.RowsAffected())
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	for name, statement := range map[string]string{
		"revoked": "update invitations set revoked_at = now() where id = $1",
		"expired": "update invitations set revoked_at = null, expires_at = now() - interval '1 second' where id = $1",
		"used up": "update invitations set expires_at = now() + interval '1 day', max_uses = 2, uses = 2 where id = $1",
	} {
		if _, err := w.owner.Exec(ctx, statement, w.acmeInvitation); err != nil {
			t.Fatal(err)
		}
		if invitations, spaces, _ := look(w.acmeToken); invitations != 1 || spaces != 0 || icons != 0 {
			t.Errorf("%s: %d invitations, %d spaces, %d pictures; want the invitation to stay readable and the space to be hidden with its picture",
				name, invitations, spaces, icons)
		}
	}
}

func notFound(err error) bool {
	var apiErr *apierror.Error
	return errors.As(err, &apiErr) && apiErr.Code == apierror.CodeNotFound
}

func TestInSpaceLetsOnlyActiveMembersIn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	enter := func(account, space uuid.UUID, access tenant.Access) (authz.Member, error) {
		var member authz.Member
		err := w.tenants.InSpace(ctx, tenant.Person(account), space, access, func(scope *tenant.Scope) error {
			member = scope.Member
			if scope.Space.ID != space {
				t.Errorf("scope carries the space %s, want %s", scope.Space.ID, space)
			}
			return nil
		})
		return member, err
	}

	member, err := enter(w.ada, w.acme, tenant.Live)
	if err != nil || member.ID != w.adaInAcme || member.Role() != authz.RoleOwner || member.AccountID != w.ada || member.SpaceID != w.acme {
		t.Fatalf("ada in acme: %+v, %v", member, err)
	}
	if member, err := enter(w.ada, w.globex, tenant.Live); err != nil || member.ID != w.adaInGlobex || member.Role() != authz.RoleMember {
		t.Errorf("ada in globex: %+v, %v", member, err)
	}
	for name, attempt := range map[string]struct{ account, space uuid.UUID }{
		"somebody from another space": {w.eve, w.acme},
		"a deactivated member":        {w.cy, w.acme},
		"a space that does not exist": {w.ada, id(t)},
		"an account nobody has":       {id(t), w.acme},
	} {
		if _, err := enter(attempt.account, attempt.space, tenant.Live); !notFound(err) {
			t.Errorf("%s: error = %v, want not_found", name, err)
		}
		if _, err := enter(attempt.account, attempt.space, tenant.IncludingDeleted); !notFound(err) {
			t.Errorf("%s, including deleted spaces: error = %v, want not_found", name, err)
		}
		if _, err := enter(attempt.account, attempt.space, tenant.OwnPart); !notFound(err) {
			t.Errorf("%s, for what is their own: error = %v, want not_found", name, err)
		}
	}

	// A deleted space is gone for everybody, except for its owners where they manage the deletion.
	if _, err := w.owner.Exec(ctx, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", w.acme); err != nil {
		t.Fatal(err)
	}
	if _, err := enter(w.ada, w.acme, tenant.Live); !notFound(err) {
		t.Errorf("owner of a deleted space, normal access: error = %v, want not_found", err)
	}
	if _, err := enter(w.ada, w.acme, tenant.IncludingDeleted); err != nil {
		t.Errorf("owner of a deleted space, managing the deletion: %v", err)
	}
	if _, err := enter(w.bob, w.acme, tenant.IncludingDeleted); !notFound(err) {
		t.Errorf("member of a deleted space: error = %v, want not_found", err)
	}
	// And for every active member, where they ask for what is their own (the account export).
	if _, err := enter(w.bob, w.acme, tenant.OwnPart); err != nil {
		t.Errorf("member of a deleted space, for what is their own: %v", err)
	}
	if _, err := enter(w.cy, w.acme, tenant.OwnPart); !notFound(err) {
		t.Errorf("deactivated member of a deleted space, for what is their own: error = %v, want not_found", err)
	}
	// What lets every member in only reads, whoever calls it: a write fails in the database.
	err = w.tenants.InSpace(ctx, tenant.Person(w.bob), w.acme, tenant.OwnPart, func(scope *tenant.Scope) error {
		_, err := scope.Tx.Exec(ctx, "update memberships set away = true where id = $1", w.bobInAcme)
		return err
	})
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "25006" {
		t.Errorf("writing in a deleted space, for what is their own: error = %v, want read_only_sql_transaction", err)
	}
}

// What a transaction was bound to ends with it: the next one on the same connection starts with nothing.
func TestTheBindingDoesNotOutliveItsTransaction(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig(db.DSN(w.database.App, "nacho-test-single"))
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tenants := tenant.New(pool, nil)

	bound := func() error {
		return tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(scope *tenant.Scope) error {
			return tenant.PresentInvitationToken(ctx, scope.Tx, w.acmeToken)
		})
	}
	failing := errors.New("the work in the space failed")
	for name, run := range map[string]func() error{
		"committed": bound,
		"rolled back": func() error {
			err := tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(*tenant.Scope) error { return failing })
			if !errors.Is(err, failing) {
				return fmt.Errorf("error of the work was not passed on: %w", err)
			}
			return nil
		},
	} {
		if err := run(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var settings string
		err := pool.QueryRow(ctx, `select concat_ws(',', current_setting('nacho.space_id', true),
			current_setting('nacho.account_id', true), current_setting('nacho.invitation_token', true))`).Scan(&settings)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Trim(settings, ",") != "" {
			t.Errorf("%s: the connection still carries %q after the transaction", name, settings)
		}
		if got := count(t, pool, "select count(*) from memberships"); got != 0 {
			t.Errorf("%s: the next statement on the connection sees %d memberships", name, got)
		}
	}
}

// Lock reads again what the transaction knew about the space and about who acts, as of the moment it
// holds the lock: rights are checked against that, not against what was true before the wait.
func TestLockReadsAgainWhoActs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const deleted = "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1"
	gone := func(t *testing.T, _ *tenant.Scope, err error) {
		t.Helper()
		if !notFound(err) {
			t.Errorf("error = %v, want not_found", err)
		}
	}
	for name, tc := range map[string]struct {
		access tenant.Access
		// meantime is what somebody else commits between the start of ada's transaction and her lock.
		meantime func(w *world) (statement string, args []any)
		check    func(*testing.T, *tenant.Scope, error)
	}{
		"demoted in the meantime": {
			meantime: func(w *world) (string, []any) {
				return "update memberships set role = 'member' where space_id = $1 and id = $2", []any{w.acme, w.adaInAcme}
			},
			check: func(t *testing.T, scope *tenant.Scope, err error) {
				if err != nil || scope.Member.Role() != authz.RoleMember {
					t.Errorf("role after the lock = %q, %v; want member", scope.Member.Role(), err)
				}
				if got := scope.Member.Permissions(); !slices.Equal(got, []authz.Permission{authz.CreateChannels, authz.MentionAll, authz.AddEmoji}) {
					t.Errorf("permissions after the lock = %v, want those of a member", got)
				}
			},
		},
		"demoted in the meantime, and the space takes a right from its members": {
			meantime: func(w *world) (string, []any) {
				return `with narrowed as (update spaces set members_may_create_channels = false where id = $1)
					update memberships set role = 'member' where space_id = $1 and id = $2`, []any{w.acme, w.adaInAcme}
			},
			check: func(t *testing.T, scope *tenant.Scope, err error) {
				if err != nil || scope.Member.Can(authz.CreateChannels) || !scope.Member.Can(authz.MentionAll) {
					t.Errorf("permissions after the lock = %v, %v; want them without channels.create", scope.Member.Permissions(), err)
				}
			},
		},
		"given a role of the space in the meantime": {
			meantime: func(w *world) (string, []any) {
				return "update memberships set role = 'member', role_id = $3 where space_id = $1 and id = $2", []any{w.acme, w.adaInAcme, w.roleInAcme}
			},
			check: func(t *testing.T, scope *tenant.Scope, err error) {
				if got := scope.Member.Permissions(); err != nil || !slices.Equal(got, []authz.Permission{authz.ModerateMessages}) {
					t.Errorf("permissions after the lock = %v, %v; want those of the role", got, err)
				}
			},
		},
		"deactivated in the meantime": {
			meantime: func(w *world) (string, []any) {
				return "update memberships set status = 'deactivated' where space_id = $1 and id = $2", []any{w.acme, w.adaInAcme}
			},
			check: gone,
		},
		"space changed in the meantime": {
			meantime: func(w *world) (string, []any) {
				return "update spaces set name = 'Renamed', version = version + 1 where id = $1", []any{w.acme}
			},
			check: func(t *testing.T, scope *tenant.Scope, err error) {
				if err != nil || scope.Space.Name != "Renamed" || scope.Space.Version != 2 {
					t.Errorf("space after the lock = %q in version %d, %v", scope.Space.Name, scope.Space.Version, err)
				}
			},
		},
		"space deleted in the meantime": {
			meantime: func(w *world) (string, []any) { return deleted, []any{w.acme} },
			check:    gone,
		},
		"space deleted in the meantime, owner managing the deletion": {
			access:   tenant.IncludingDeleted,
			meantime: func(w *world) (string, []any) { return deleted, []any{w.acme} },
			check: func(t *testing.T, scope *tenant.Scope, err error) {
				if err != nil || scope.Space.DeletedAt == nil {
					t.Errorf("deleted at %v, %v; want the deletion and no error", scope.Space.DeletedAt, err)
				}
			},
		},
		"space removed for good in the meantime": {
			meantime: func(w *world) (string, []any) { return "delete from spaces where id = $1", []any{w.acme} },
			check:    gone,
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			err := w.tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tc.access, func(scope *tenant.Scope) error {
				statement, args := tc.meantime(w)
				if _, err := w.owner.Exec(ctx, statement, args...); err != nil {
					t.Fatal(err)
				}
				tc.check(t, scope, scope.Lock(ctx))
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}

// Whoever holds the lock of a space keeps everybody else who asks for it waiting, and nobody who only adds
// something to the space.
func TestLockMakesChangesToASpaceTakeTurns(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	err := w.tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		waiting, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
		defer cancel()
		err := w.tenants.InSpace(waiting, tenant.Person(w.bob), w.acme, tenant.Live, func(second *tenant.Scope) error {
			return second.Lock(waiting)
		})
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("a second lock on the space: %v, want it to wait", err)
		}
		// A row that points at the space, as a message will: the lock lets it through.
		_, err = w.owner.Exec(ctx, "insert into audit_events (space_id, id, action) values ($1, $2, 'test')", w.acme, id(t))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// A few questions go across spaces; functions answer them with numbers and ids, never with rows.
func TestQuestionsAcrossSpaces(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	if _, err := w.owner.Exec(ctx, "update spaces set created_by = $1 where id = $2", w.ada, w.acme); err != nil {
		t.Fatal(err)
	}
	// own asks as the account what only the account itself may know.
	own := func(account uuid.UUID) (created, memberships int32) {
		t.Helper()
		err := w.tenants.AsAccount(ctx, account, func(work *tenant.Account) error {
			var err error
			if created, err = work.Queries.OwnSpacesCreatedSince(ctx, time.Now().Add(-time.Hour)); err != nil {
				return err
			}
			memberships, err = work.Queries.CountOwnActiveMemberships(ctx)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return created, memberships
	}
	// cy's deactivated membership does not count, ada's two do. Only ada has created a space.
	for name, tc := range map[string]struct {
		account              uuid.UUID
		created, memberships int32
	}{"ada": {w.ada, 1, 2}, "bob": {w.bob, 0, 1}, "cy": {w.cy, 0, 0}, "eve": {w.eve, 0, 1}} {
		if created, memberships := own(tc.account); created != tc.created || memberships != tc.memberships {
			t.Errorf("%s: %d spaces created and %d memberships, want %d and %d", name, created, memberships, tc.created, tc.memberships)
		}
	}
	// A space that is deleted does not count any more, not even for its owner. That ada created acme stays
	// true after she has left it and it is deleted: the limit per day cannot be dodged that way.
	for statement, args := range map[string][]any{
		"update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1": {w.globex},
		"update memberships set status = 'removed' where space_id = $1 and id = $2":                                    {w.acme, w.adaInAcme},
		"update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1":                    {w.acme},
	} {
		if _, err := w.owner.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	if created, memberships := own(w.ada); created != 1 || memberships != 0 {
		t.Errorf("ada after leaving: %d spaces created and %d memberships, want 1 and 0", created, memberships)
	}
	if _, memberships := own(w.eve); memberships != 0 {
		t.Errorf("eve owns a deleted space and nothing else, but counts %d memberships", memberships)
	}

	err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		// Without an account there is nobody to count for.
		if created, err := queries.OwnSpacesCreatedSince(ctx, time.Now().Add(-time.Hour)); err != nil || created != 0 {
			t.Errorf("spaces created by nobody: %d, %v", created, err)
		}
		if memberships, err := queries.CountOwnActiveMemberships(ctx); err != nil || memberships != 0 {
			t.Errorf("memberships of nobody: %d, %v", memberships, err)
		}
		due, err := queries.SpacesDueForPurge(ctx, dbgen.SpacesDueForPurgeParams{MaxRows: 10})
		if err != nil {
			return err
		}
		if len(due) != 1 || due[0] != w.globex {
			t.Errorf("due for removal: %v, want globex", due)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Removing a space for good works only from inside it and only past its deadline.
	removed := func(bind, target uuid.UUID) int64 {
		t.Helper()
		var n int64
		err := w.tenants.InSpaceAsSystem(ctx, bind, func(scope *tenant.Scope) error {
			var err error
			n, err = scope.Queries.PurgeSpace(ctx, target)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := removed(w.acme, w.globex); n != 0 {
		t.Error("a transaction bound to acme removed globex")
	}
	if n := removed(w.acme, w.acme); n != 0 {
		t.Error("a deleted space was removed before its deadline")
	}
	if n := removed(w.globex, w.globex); n != 1 {
		t.Errorf("globex past its deadline: %d spaces removed, want 1", n)
	}
	for column, got := range rowsOf(t, w.owner, w.globex) {
		if got != 0 {
			t.Errorf("%d rows are left that name the removed space in %s", got, column)
		}
	}
	if err := w.tenants.InSpaceAsSystem(ctx, w.globex, func(*tenant.Scope) error { return nil }); !errors.Is(err, tenant.ErrSpaceGone) {
		t.Errorf("entering the removed space: error = %v, want ErrSpaceGone", err)
	}
}

// The candidates of a search come from a function to which the policies do not apply (docs/specification.md 5.11). It
// keeps to the space of the transaction by itself, whatever the caller asks for, and finds nothing without one. Once the
// space is complete in the partitions of the index, it also keeps to the conversations of the member.
func TestTheCandidatesOfASearchStayInTheSpaceOfTheTransaction(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	// Every message says hello; one word is said in globex alone.
	if _, err := w.owner.Exec(ctx, "update message_search set search = to_tsvector('simple', 'hello zebra') where space_id = $1", w.globex); err != nil {
		t.Fatal(err)
	}
	const everybody = "00000000-0000-0000-0000-000000000000"
	indexed := func(spaceID uuid.UUID, member string) []uuid.UUID {
		t.Helper()
		rows, err := w.owner.Query(ctx, `
			select x.message_id
			from message_search x
			join messages m on m.space_id = x.space_id and m.id = x.message_id
			where x.space_id = $1
			  and ($2::uuid = $3::uuid or exists (
			      select from conversation_members c
			      where c.space_id = m.space_id and c.conversation_id = m.conversation_id and c.member_id = $2))
			order by x.message_id desc`, spaceID, member, everybody)
		if err != nil {
			t.Fatal(err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil || len(ids) < 2 {
			t.Fatalf("the search index of the space holds %v, %v", ids, err)
		}
		return ids
	}
	ask := func(queries *dbgen.Queries, member uuid.UUID, words string, before uuid.UUID, most int32) []uuid.UUID {
		t.Helper()
		ids, err := queries.SearchCandidates(ctx, dbgen.SearchCandidatesParams{Words: words, MemberID: member, BeforeID: before, MaxRows: most})
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	// The function reads the partition of a space, and as long as that is not filled, the table the entries come from,
	// which knows nothing of conversations.
	for _, state := range []string{"being filled", "filled"} {
		acme, globex := indexed(w.acme, everybody), indexed(w.globex, everybody)
		stranger := acme
		if state == "filled" {
			if _, err := w.owner.Exec(ctx, "delete from search_unfilled"); err != nil {
				t.Fatal(err)
			}
			acme, globex, stranger = indexed(w.acme, w.adaInAcme.String()), indexed(w.globex, w.eveInGlobex.String()), nil
		}
		for _, tc := range []struct {
			name   string
			space  uuid.UUID
			member uuid.UUID
			words  string
			before uuid.UUID
			most   int32
			want   []uuid.UUID
		}{
			{"for a member of the other space, in acme", w.acme, w.eveInGlobex, "hello", uuid.Max, 100, stranger},
			{"a word of both spaces, in acme", w.acme, w.adaInAcme, "hello", uuid.Max, 100, acme},
			{"a word of both spaces, in globex", w.globex, w.eveInGlobex, "hello", uuid.Max, 100, globex},
			{"a word of globex, in acme", w.acme, w.adaInAcme, "zebra", uuid.Max, 100, nil},
			{"a word of globex, in globex", w.globex, w.eveInGlobex, "zebra", uuid.Max, 100, globex},
			{"the beginning of a word of globex, in acme", w.acme, w.adaInAcme, "zeb:*", uuid.Max, 100, nil},
			{"the latest", w.acme, w.adaInAcme, "hello", uuid.Max, 1, acme[:1]},
			{"the ones before it", w.acme, w.adaInAcme, "hello", acme[0], 100, acme[1:]},
			{"before a message of globex, in acme", w.acme, w.adaInAcme, "zebra", globex[0], 100, nil},
		} {
			err := w.tenants.InSpaceAsSystem(ctx, tc.space, func(scope *tenant.Scope) error {
				if got := ask(scope.Queries, tc.member, tc.words, tc.before, tc.most); !slices.Equal(got, tc.want) {
					t.Errorf("%s, %s: candidates %v, want %v", state, tc.name, got, tc.want)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			for _, words := range []string{"hello", "zebra"} {
				if got := ask(queries, w.eveInGlobex, words, uuid.Max, 100); len(got) != 0 {
					t.Errorf("%s, bound to no space, %q finds %v", state, words, got)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	// A search locks the partition of its space and no other: with all 64 and their indexes, a few dozen searches at once
	// would fill the lock table of the server.
	err := w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error {
		if got := ask(scope.Queries, w.adaInAcme, "hello", uuid.Max, 100); len(got) == 0 {
			t.Error("nothing found in acme")
		}
		var partitions int
		if err := scope.Tx.QueryRow(ctx, `select count(distinct l.relation) from pg_locks l join pg_inherits i on i.inhrelid = l.relation
			where l.pid = pg_backend_pid() and i.inhparent = 'search_entries'::regclass`).Scan(&partitions); err != nil {
			return err
		}
		if partitions != 1 {
			t.Errorf("a search locks %d partitions, want the one of its space", partitions)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// The messages of a deleted channel stay for a while, and its members with them. They are no candidates.
	if _, err := w.owner.Exec(ctx, "update conversations set deleted_at = now(), is_main = false, is_default = false where space_id = $1", w.acme); err != nil {
		t.Fatal(err)
	}
	err = w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error {
		if got := ask(scope.Queries, w.adaInAcme, "hello", uuid.Max, 100); len(got) > 0 {
			t.Errorf("candidates in deleted channels: %v", got)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Nobody else may call it, and it finds its tables whatever the caller's search_path says.
	var open, application bool
	var settings []string
	if err := w.owner.QueryRow(ctx, `
		select has_function_privilege('public', p.oid, 'execute'), has_function_privilege($1, p.oid, 'execute'), p.proconfig
		from pg_proc p where p.proname = 'nacho_find_messages' and p.prosecdef`, db.AppRole).Scan(&open, &application, &settings); err != nil {
		t.Fatal(err)
	}
	if open || !application || !slices.Contains(settings, "search_path=public, pg_temp") {
		t.Errorf("everybody may call the function: %t, the application: %t, its settings: %q", open, application, settings)
	}
}

// Invitations that ran out or were revoked long ago go, in batches; everything else stays.
func TestClosedInvitationsAreRemovedAfterTheirTime(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	// revoked is nil for an invitation nobody took back.
	invitation := func(space, creator uuid.UUID, expires string, revoked any) uuid.UUID {
		t.Helper()
		invitationID := id(t)
		_, err := w.owner.Exec(ctx, `insert into invitations (space_id, id, kind, token_hash, created_by, expires_at, revoked_at)
			values ($1, $2, 'link', $3, $4, now() + $5::interval, now() + $6::interval)`,
			space, invitationID, invitationID[:], creator, expires, revoked)
		if err != nil {
			t.Fatal(err)
		}
		return invitationID
	}
	stale := []uuid.UUID{
		invitation(w.acme, w.adaInAcme, "-31 days", nil),
		invitation(w.acme, w.adaInAcme, "5 days", "-31 days"),
		invitation(w.globex, w.eveInGlobex, "-45 days", "-50 days"),
	}
	kept := []uuid.UUID{
		w.acmeInvitation, w.globexInvitation,
		invitation(w.acme, w.adaInAcme, "-29 days", nil),
		invitation(w.globex, w.eveInGlobex, "5 days", "-1 day"),
	}
	remove := func(maxRows int32) (removed int32) {
		t.Helper()
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			removed, err = queries.RemoveClosedInvitations(ctx, dbgen.RemoveClosedInvitationsParams{
				ClosedBefore: time.Now().Add(-30 * 24 * time.Hour),
				MaxRows:      maxRows,
			})
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return removed
	}
	if got := remove(2); got != 2 {
		t.Fatalf("first batch removed %d invitations, want 2", got)
	}
	if got := remove(2); got != 1 {
		t.Fatalf("second batch removed %d invitations, want the 1 that was left", got)
	}
	if got := remove(2); got != 0 {
		t.Fatalf("third batch removed %d invitations, want none", got)
	}
	for _, invitationID := range stale {
		if got := count(t, w.owner, "select count(*) from invitations where id = $1", invitationID); got != 0 {
			t.Errorf("stale invitation %s is still there", invitationID)
		}
	}
	for _, invitationID := range kept {
		if got := count(t, w.owner, "select count(*) from invitations where id = $1", invitationID); got != 1 {
			t.Errorf("invitation %s is gone before its time", invitationID)
		}
	}
}

// The cleanup takes no lock on a space, so an invitation by e-mail that ran out long ago can be renewed while
// it runs. It passes over a row somebody holds instead of waiting for it and then removing an invitation that
// has just become valid again.
func TestCleanupPassesOverAnInvitationThatIsBeingRenewed(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	invitationID := id(t)
	_, err := w.owner.Exec(ctx, `insert into invitations (space_id, id, kind, email, token_hash, created_by, expires_at)
		values ($1, $2, 'email', 'late@example.com', $3, $4, now() - interval '31 days')`,
		w.acme, invitationID, invitationID[:], w.adaInAcme)
	if err != nil {
		t.Fatal(err)
	}
	// What inviting the address again does to the row, not committed yet.
	renewal, err := w.owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = renewal.Rollback(ctx) }()
	if _, err := renewal.Exec(ctx, "update invitations set expires_at = now() + interval '7 days' where space_id = $1 and id = $2", w.acme, invitationID); err != nil {
		t.Fatal(err)
	}

	// A cleanup that waited for the row would sit here until the deadline.
	waiting, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var removed int32
	err = w.tenants.Unbound(waiting, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		removed, err = queries.RemoveClosedInvitations(waiting, dbgen.RemoveClosedInvitationsParams{
			ClosedBefore: time.Now().Add(-30 * 24 * time.Hour),
			MaxRows:      10,
		})
		return err
	})
	if err != nil {
		t.Fatalf("cleanup next to a renewal: %v", err)
	}
	if removed != 0 {
		t.Errorf("cleanup removed %d invitations, want none while the only stale one is being renewed", removed)
	}
	if err := renewal.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := count(t, w.owner, "select count(*) from invitations where id = $1 and expires_at > now()", invitationID); got != 1 {
		t.Errorf("the renewed invitation is there %d times, want once", got)
	}
}

// What an account belongs to across spaces: the counters of the switcher come from it, and realtime reads
// from it which events a connection gets. The view hands out ids and numbers of the asking account alone.
func TestAnAccountSeesTheConversationsItBelongsTo(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	type row struct {
		space, member uuid.UUID
		conversation  *uuid.UUID
		unread        int64
	}
	own := func(account uuid.UUID) map[uuid.UUID]row {
		t.Helper()
		found := map[uuid.UUID]row{}
		err := w.tenants.AsAccount(ctx, account, func(work *tenant.Account) error {
			rows, err := work.Tx.Query(ctx, "select space_id, member_id, conversation_id, unread from own_conversations")
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var r row
				if err := rows.Scan(&r.space, &r.member, &r.conversation, &r.unread); err != nil {
					return err
				}
				key := r.space
				if r.conversation != nil {
					key = *r.conversation
				}
				found[key] = r
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	expect := func(who string, got map[uuid.UUID]row, want map[uuid.UUID]int64) {
		t.Helper()
		if len(got) != len(want) {
			t.Errorf("%s belongs to %d conversations, want %d: %+v", who, len(got), len(want), got)
		}
		for conversation, unread := range want {
			if r, ok := got[conversation]; !ok || r.unread != unread {
				t.Errorf("%s: conversation %s has %d unread (listed: %t), want %d", who, conversation, r.unread, ok, unread)
			}
		}
	}

	ada := own(w.ada)
	expect("ada", ada, map[uuid.UUID]int64{w.acmeGeneral: 0, w.acmeSecret: 0, w.globexGeneral: 1, w.globexDirect: 1})
	if ada[w.acmeGeneral].member != w.adaInAcme || ada[w.globexDirect].member != w.adaInGlobex {
		t.Errorf("ada's rows name the members %s and %s, want hers in each space", ada[w.acmeGeneral].member, ada[w.globexDirect].member)
	}
	// bob is not in the private channel; it does not show, and neither does anything of globex.
	expect("bob", own(w.bob), map[uuid.UUID]int64{w.acmeGeneral: 2})
	// A deactivated member is locked out; so is whoever has no account at all.
	expect("cy", own(w.cy), map[uuid.UUID]int64{})
	if n := count(t, w.database.Pool, "select count(*) from own_conversations"); n != 0 {
		t.Errorf("a transaction bound to nothing sees %d conversations", n)
	}
	// Bound to a space but to no account, as a job is: the view is about an account.
	err := w.tenants.InSpaceAsSystem(ctx, w.acme, func(scope *tenant.Scope) error {
		if n := count(t, scope.Tx, "select count(*) from own_conversations"); n != 0 {
			t.Errorf("a job in acme sees %d conversations through the view", n)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// Naming somebody else in the question gets nothing: the rows are the asking account's.
	err = w.tenants.AsAccount(ctx, w.bob, func(work *tenant.Account) error {
		if n := count(t, work.Tx, "select count(*) from own_conversations where member_id = $1 or space_id = $2", w.adaInAcme, w.globex); n != 0 {
			t.Errorf("bob sees %d rows of ada or of globex", n)
		}
		rows, err := work.Queries.ListUnreadBySpace(ctx)
		if err != nil {
			return err
		}
		if len(rows) != 1 || rows[0].SpaceID != w.acme || rows[0].Unread != 2 {
			t.Errorf("bob's unread counts = %+v, want 2 in acme", rows)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// A channel that is deleted is gone, a space that is deleted as well; a space without a conversation
	// still shows, so that its member hears what happens to the space.
	for statement, args := range map[string][]any{
		"update conversations set is_default = false, is_main = false, deleted_at = now() where space_id = $1 and id = $2": {w.acme, w.acmeGeneral},
		"update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1":                        {w.globex},
	} {
		if _, err := w.owner.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	expect("ada afterwards", own(w.ada), map[uuid.UUID]int64{w.acmeSecret: 0})
	bob := own(w.bob)
	if r, ok := bob[w.acme]; len(bob) != 1 || !ok || r.conversation != nil || r.member != w.bobInAcme {
		t.Errorf("bob in a space without conversations of his: %+v, want one row for the space", bob)
	}
}

// recorder stands in for NATS. It notes what it is given and looks, at that moment, whether the change
// behind an event is there for others to see.
type recorder struct {
	published []events.Event
	committed func() bool
	seen      []bool
}

func (r *recorder) Publish(_ context.Context, batch []events.Event) {
	r.published = append(r.published, batch...)
	r.seen = append(r.seen, r.committed())
}

// Nobody hears of a change that did not happen: events go out after the commit, and not at all without one.
func TestEventsGoOutAfterTheCommitAndNotWithoutOne(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	out := &recorder{committed: func() bool {
		return count(t, w.owner, "select count(*) from spaces where id = $1 and name = 'renamed'", w.acme) == 1
	}}
	tenants := tenant.New(w.database.Pool, out)
	rename := func(scope *tenant.Scope) error {
		if _, err := scope.Tx.Exec(ctx, "update spaces set name = 'renamed' where id = $1", w.acme); err != nil {
			return err
		}
		scope.Emit(events.ToSpace(w.acme), map[string]string{"type": "space.changed"})
		return nil
	}

	failed := errors.New("changed my mind")
	err := tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(scope *tenant.Scope) error {
		if err := rename(scope); err != nil {
			return err
		}
		return failed
	})
	if !errors.Is(err, failed) || len(out.published) != 0 {
		t.Fatalf("a transaction that was taken back: error = %v, %d events went out", err, len(out.published))
	}

	if err := tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, rename); err != nil {
		t.Fatal(err)
	}
	if len(out.published) != 1 || out.published[0].Subject != events.ToSpace(w.acme) {
		t.Fatalf("published = %+v, want the one event to the space", out.published)
	}
	if !out.seen[0] {
		t.Error("the event went out before the change was committed")
	}

	// The same holds for what an account does outside of a space, and a transaction without events
	// publishes nothing.
	err = tenants.AsAccount(ctx, w.ada, func(work *tenant.Account) error {
		work.Outbox.Emit(events.ToAccount(w.ada), map[string]string{"type": "memberships.changed"})
		return nil
	})
	if err != nil || len(out.published) != 2 || out.published[1].Subject != events.ToAccount(w.ada) {
		t.Fatalf("as an account: error = %v, published = %+v", err, out.published)
	}
	if err := tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(*tenant.Scope) error { return nil }); err != nil || len(out.seen) != 2 {
		t.Fatalf("a transaction without events: error = %v, the publisher was called %d times, want 2", err, len(out.seen))
	}
}

// A transaction that ends in a deadlock runs once more, and only what the second run did counts: its events go out, those
// of the first do not.
func TestATransactionRunsOnceMoreAfterADeadlock(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	out := &recorder{committed: func() bool { return true }}
	tenants := tenant.New(w.database.Pool, out)
	runs := 0
	err := tenants.InSpace(ctx, tenant.Person(w.ada), w.acme, tenant.Live, func(scope *tenant.Scope) error {
		runs++
		if _, err := scope.Tx.Exec(ctx, "update spaces set name = name || $2 where id = $1", w.acme, fmt.Sprint(runs)); err != nil {
			return err
		}
		scope.Emit(events.ToSpace(w.acme), map[string]int{"run": runs})
		if runs == 1 {
			return fmt.Errorf("lock member: %w", &pgconn.PgError{Code: "40P01"})
		}
		return nil
	})
	if err != nil || runs != 2 {
		t.Fatalf("%d runs ended with %v, want two and no error", runs, err)
	}
	if n := count(t, w.owner, "select count(*) from spaces where id = $1 and name like '%2' and name not like '%12'", w.acme); n != 1 {
		t.Error("the space does not carry the change of the second run alone")
	}
	if len(out.published) != 1 || out.published[0].Payload.(map[string]int)["run"] != 2 {
		t.Errorf("published %+v, want the event of the second run", out.published)
	}
}

// A bot acts in its space through InSpace like a member, without an account: the transaction knows its
// space and nothing across spaces, and another space does not exist for it (docs/specification.md 3.22).
func TestABotActsInItsSpaceAndNowhereElse(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	err := w.tenants.InSpace(ctx, tenant.Bot(w.botInAcme), w.acme, tenant.Live, func(scope *tenant.Scope) error {
		if scope.Member.ID != w.botInAcme || !scope.Member.Bot || scope.Member.Role() != authz.RoleMember || scope.Member.AccountID != uuid.Nil {
			t.Errorf("the bot acts as %+v", scope.Member)
		}
		var account *uuid.UUID
		if err := scope.Tx.QueryRow(ctx, "select nacho_account()").Scan(&account); err != nil {
			return err
		}
		if account != nil {
			t.Errorf("the transaction of a bot is bound to the account %s", account)
		}
		var own int
		if err := scope.Tx.QueryRow(ctx, "select count(*) from own_conversations").Scan(&own); err != nil {
			return err
		}
		if own != 0 {
			t.Errorf("the bot sees %d rows across spaces", own)
		}
		return scope.Lock(ctx)
	})
	if err != nil {
		t.Fatalf("the bot in its space: %v", err)
	}
	for name, attempt := range map[string]struct {
		who   tenant.Principal
		space uuid.UUID
	}{
		"another space":           {tenant.Bot(w.botInAcme), w.globex},
		"a person named as a bot": {tenant.Bot(w.adaInAcme), w.acme},
		"nobody":                  {tenant.Principal{}, w.acme},
	} {
		err := w.tenants.InSpace(ctx, attempt.who, attempt.space, tenant.Live, func(*tenant.Scope) error { return nil })
		var apiErr *apierror.Error
		if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeNotFound {
			t.Errorf("%s: %v, want not_found", name, err)
		}
	}
	if err := w.tenants.AsAccount(ctx, uuid.Nil, func(*tenant.Account) error { return nil }); err == nil {
		t.Error("a transaction across spaces without an account was opened")
	}
	// Removed, the bot gets nowhere.
	if _, err := w.owner.Exec(ctx, "update memberships set status = 'removed' where id = $1", w.botInAcme); err != nil {
		t.Fatal(err)
	}
	err = w.tenants.InSpace(ctx, tenant.Bot(w.botInAcme), w.acme, tenant.Live, func(*tenant.Scope) error { return nil })
	var apiErr *apierror.Error
	if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeNotFound {
		t.Errorf("a removed bot: %v, want not_found", err)
	}
}

// The token a request presents is found without a space, and only while it counts: not revoked, not
// expired, its bot a member and its space not deleted. Without its hash, nobody finds it.
func TestATokenIsFoundByItsHashWhileItCounts(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	lookup := func() (dbgen.BotOfTokenRow, error) {
		var row dbgen.BotOfTokenRow
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			row, err = queries.BotOfToken(ctx, w.botToken)
			return err
		})
		return row, err
	}
	row, err := lookup()
	if err != nil || row.SpaceID != w.acme || row.MemberID != w.botInAcme || !slices.Equal(row.Scopes, []string{"messages:write"}) {
		t.Fatalf("lookup = %+v, %v", row, err)
	}
	var visible int
	if err := w.database.Pool.QueryRow(ctx, "select count(*) from api_tokens").Scan(&visible); err != nil || visible != 0 {
		t.Errorf("a transaction bound to nothing sees %d tokens (%v)", visible, err)
	}
	for name, change := range map[string]string{
		"expired":       "update api_tokens set expires_at = now() - interval '1 second'",
		"revoked":       "update api_tokens set revoked_at = now()",
		"bot removed":   "update memberships set status = 'removed' where kind = 'bot'",
		"space deleted": "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where slug = 'acme'",
	} {
		t.Run(name, func(t *testing.T) {
			tx, err := w.owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if _, err := tx.Exec(ctx, change); err != nil {
				t.Fatal(err)
			}
			var found int
			if err := tx.QueryRow(ctx, "select count(*) from nacho_bot_of_token($1)", w.botToken).Scan(&found); err != nil {
				t.Fatal(err)
			}
			if found != 0 {
				t.Errorf("a token that does not count is found")
			}
		})
	}
	if _, err := lookup(); err != nil {
		t.Errorf("the token no longer counts after the changes were rolled back: %v", err)
	}
	other := []byte("token-hash-of-nothing-0000000001")
	err = w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		_, err := queries.BotOfToken(ctx, other)
		return err
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("an unknown hash: %v", err)
	}
}

// The webhook an address names is found without a space, and only while it posts: not revoked, its bot a member and
// in the channel, its channel and its space not deleted. Bound to nothing, a transaction sees no webhook.
func TestAWebhookIsFoundWhileItPosts(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	lookup := func() (dbgen.IncomingWebhookOfRow, error) {
		var row dbgen.IncomingWebhookOfRow
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			row, err = queries.IncomingWebhookOf(ctx, w.webhookInAcme)
			return err
		})
		return row, err
	}
	row, err := lookup()
	if err != nil || row.SpaceID != w.acme || row.ConversationID != w.acmeGeneral || row.MemberID != w.botInAcme ||
		string(row.SecretHash) != "secret-hash-of-the-acme-hook-001" {
		t.Fatalf("lookup = %+v, %v", row, err)
	}
	var visible int
	if err := w.database.Pool.QueryRow(ctx, "select count(*) from incoming_webhooks").Scan(&visible); err != nil || visible != 0 {
		t.Errorf("a transaction bound to nothing sees %d webhooks (%v)", visible, err)
	}
	for name, change := range map[string]string{
		"revoked":            "update incoming_webhooks set revoked_at = now()",
		"bot removed":        "update memberships set status = 'removed' where kind = 'bot'",
		"bot out of channel": "delete from conversation_members where member_id in (select member_id from bots)",
		"channel deleted": `update conversations set is_main = false, is_default = false, deleted_at = now()
		                    where id = (select conversation_id from incoming_webhooks)`,
		"space deleted": "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where slug = 'acme'",
	} {
		t.Run(name, func(t *testing.T) {
			tx, err := w.owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if _, err := tx.Exec(ctx, change); err != nil {
				t.Fatal(err)
			}
			var found int
			if err := tx.QueryRow(ctx, "select count(*) from nacho_incoming_webhook($1)", w.webhookInAcme).Scan(&found); err != nil {
				t.Fatal(err)
			}
			if found != 0 {
				t.Errorf("a webhook that does not post is found")
			}
		})
	}
	if _, err := lookup(); err != nil {
		t.Errorf("the webhook no longer posts after the changes were rolled back: %v", err)
	}
	err = w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		_, err := queries.IncomingWebhookOf(ctx, id(t))
		return err
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("an unknown webhook: %v", err)
	}
}

// The address of a workflow started from a webhook is found without a space, and only while the activation has one
// and its channel and its space are not deleted. Bound to nothing, a transaction sees no activation.
func TestAWorkflowAddressIsFoundWhileItsChannelIsThere(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	var activation uuid.UUID
	if err := w.owner.QueryRow(ctx, `update workflow_channels set secret_hash = 'secret-hash-of-the-acme-flow-1'::bytea
	                                 where workflow_id = $1 returning id`, w.workflowInAcme).Scan(&activation); err != nil {
		t.Fatal(err)
	}
	lookup := func(id uuid.UUID) (dbgen.WorkflowHookOfRow, error) {
		var row dbgen.WorkflowHookOfRow
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			row, err = queries.WorkflowHookOf(ctx, id)
			return err
		})
		return row, err
	}
	row, err := lookup(activation)
	if err != nil || row.SpaceID != w.acme || row.ID != activation || string(row.SecretHash) != "secret-hash-of-the-acme-flow-1" {
		t.Fatalf("lookup = %+v, %v", row, err)
	}
	var visible int
	if err := w.database.Pool.QueryRow(ctx, "select count(*) from workflow_channels").Scan(&visible); err != nil || visible != 0 {
		t.Errorf("a transaction bound to nothing sees %d activations (%v)", visible, err)
	}
	for name, change := range map[string]string{
		"no address": "update workflow_channels set secret_hash = null",
		"channel deleted": `update conversations set is_main = false, is_default = false, deleted_at = now()
		                    where id = (select conversation_id from workflow_channels where secret_hash is not null)`,
		"space deleted": "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where slug = 'acme'",
	} {
		t.Run(name, func(t *testing.T) {
			tx, err := w.owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if _, err := tx.Exec(ctx, change); err != nil {
				t.Fatal(err)
			}
			var found int
			if err := tx.QueryRow(ctx, "select count(*) from nacho_workflow_hook($1)", activation).Scan(&found); err != nil {
				t.Fatal(err)
			}
			if found != 0 {
				t.Errorf("an activation whose address leads nowhere is found")
			}
		})
	}
	if _, err := lookup(activation); err != nil {
		t.Errorf("the address is gone after the changes were rolled back: %v", err)
	}
	if _, err := lookup(id(t)); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("an unknown activation: %v", err)
	}
}

// The answer address of a custom command's call is found without a space, and only while it may post: valid, with
// uses left, its command there, its bot not removed, who ran the command still an active member with the same account,
// the conversation and the space not deleted. Bound to nothing, a transaction sees no answer address.
func TestACommandResponseIsFoundWhileItMayPost(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	ctx := context.Background()
	lookup := func() (dbgen.CommandResponseOfRow, error) {
		var row dbgen.CommandResponseOfRow
		err := w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			row, err = queries.CommandResponseOf(ctx, w.responseInAcme)
			return err
		})
		return row, err
	}
	row, err := lookup()
	if err != nil || row.SpaceID != w.acme || row.ConversationID != w.acmeGeneral || row.AccountID != w.ada ||
		string(row.SecretHash) != "secret-hash-of-the-acme-answer01" {
		t.Fatalf("lookup = %+v, %v", row, err)
	}
	var visible int
	if err := w.database.Pool.QueryRow(ctx, "select count(*) from command_responses").Scan(&visible); err != nil || visible != 0 {
		t.Errorf("a transaction bound to nothing sees %d answer addresses (%v)", visible, err)
	}
	// Removing the command takes its answer addresses with it (foreign key); the lookup must find none either way.
	for name, change := range map[string]string{
		"expired":            "update command_responses set expires_at = now() - interval '1 second'",
		"used up":            "update command_responses set uses_left = 0",
		"command removed":    "delete from custom_commands",
		"bot removed":        "update memberships set status = 'removed' where kind = 'bot'",
		"caller left":        "update memberships set status = 'removed' where id = (select member_id from command_responses)",
		"caller deactivated": "update memberships set status = 'deactivated' where id = (select member_id from command_responses)",
		"channel deleted": `update conversations set is_main = false, is_default = false, deleted_at = now()
		                    where id = (select conversation_id from command_responses)`,
		"space deleted": "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where slug = 'acme'",
	} {
		t.Run(name, func(t *testing.T) {
			tx, err := w.owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if _, err := tx.Exec(ctx, change); err != nil {
				t.Fatal(err)
			}
			var found int
			if err := tx.QueryRow(ctx, "select count(*) from nacho_command_response($1)", w.responseInAcme).Scan(&found); err != nil {
				t.Fatal(err)
			}
			if found != 0 {
				t.Errorf("an answer address that may not post is found")
			}
		})
	}
	if _, err := lookup(); err != nil {
		t.Errorf("the answer address no longer counts after the changes were rolled back: %v", err)
	}
	err = w.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		_, err := queries.CommandResponseOf(ctx, id(t))
		return err
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("an unknown answer address: %v", err)
	}
}
