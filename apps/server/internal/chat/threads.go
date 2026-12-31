package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A thread is the answers to one message of a conversation, one level deep (docs/specification.md 3.8).
// Answers count in a sequence of their own per thread, so that the conversation keeps its own without a
// gap and its unread counter knows nothing of them; one that was also sent to the conversation has a number in both.
// Whoever follows a thread has a read state in it.

// rootOf returns the message a thread hangs on. An answer has no thread of its own.
func rootOf(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID) (dbgen.Message, error) {
	root, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && root.ThreadRootID != nil) {
		return root, apierror.NotFound()
	}
	if err != nil {
		return root, fmt.Errorf("load root of thread: %w", err)
	}
	return root, nil
}

// noteReply makes room for one more answer on a message by author: it returns the root with the sequence number
// of the answer as its last. The caller holds the lock of the conversation. A deleted message starts no
// thread; one that has answers keeps taking them.
func (s *Service) noteReply(ctx context.Context, scope *tenant.Scope, conversationID, rootID, author uuid.UUID) (*dbgen.Message, error) {
	root, err := lockMessage(ctx, scope, conversationID, rootID)
	if err != nil {
		return nil, err
	}
	if root.ThreadRootID != nil || (root.DeletedAt != nil && root.ReplyCount == 0) {
		return nil, apierror.NotFound()
	}
	if err := notSelfDeleting(ctx, scope, root); err != nil {
		return nil, err
	}
	root, err = scope.Queries.NoteReply(ctx, dbgen.NoteReplyParams{SpaceID: scope.Space.ID, ID: rootID, AuthorID: author})
	if err != nil {
		return nil, fmt.Errorf("count answer: %w", err)
	}
	return &root, nil
}

// followReply makes those follow a thread whom an answer concerns: who wrote it, or ran the command it answers,
// with everything read up to it; whom it mentions; and with the first answer whoever wrote the message it answers.
func (s *Service) followReply(ctx context.Context, scope *tenant.Scope, root, reply dbgen.Message, named mentioned, unread bool) error {
	spaceID := scope.Space.ID
	// A reply the acting member did not write (unread, the later answer of a custom command) makes them follow with
	// the reply still to read, and leaves the read state of whoever follows already as it is.
	readSeq := reply.Seq
	if unread {
		readSeq = reply.Seq - 1
	}
	if reply.Via != nil {
		// Whoever begins to follow through an application has read nothing by that: what a mention of a group told them
		// about before is still to read.
		first, err := scope.Queries.GetFirstThreadNotice(ctx, dbgen.GetFirstThreadNoticeParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, RootID: &root.ID,
		})
		if err != nil {
			return fmt.Errorf("load first notice of thread: %w", err)
		}
		if first > 0 {
			readSeq = first - 1
		}
	}
	rows, err := scope.Queries.FollowThread(ctx, dbgen.FollowThreadParams{
		SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID, ConversationID: root.ConversationID, LastReadSeq: readSeq,
	})
	if err != nil {
		return fmt.Errorf("follow thread: %w", err)
	}
	if rows == 0 && reply.Via != nil {
		// As in send: what an application says tells nothing about what the person has read.
		err := scope.Queries.PassOwnReply(ctx, dbgen.PassOwnReplyParams{
			SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID, Seq: reply.Seq, ExpiredReplySeq: root.ExpiredReplySeq,
		})
		if err != nil {
			return fmt.Errorf("pass own reply: %w", err)
		}
	} else if rows == 0 && !unread {
		_, err := scope.Queries.SetThreadReadSeq(ctx, dbgen.SetThreadReadSeqParams{
			SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID, LastReadSeq: reply.Seq,
		})
		if err != nil {
			return fmt.Errorf("set read state of thread: %w", err)
		}
	}
	others := slices.Clone(named.members)
	if root.ReplyCount == 1 && !slices.Contains(others, root.AuthorID) {
		others = append(others, root.AuthorID)
	}
	return s.follow(ctx, scope, root.ID, root.ConversationID, others, reply.Seq-1)
}

// followMentioned makes whoever an edited answer mentions and did not mention before follow its thread,
// from that answer on. Whom it mentioned already has decided since whether to follow.
func (s *Service) followMentioned(ctx context.Context, scope *tenant.Scope, reply dbgen.Message, named, before mentioned) error {
	fresh := slices.DeleteFunc(slices.Clone(named.members), func(id uuid.UUID) bool { return slices.Contains(before.members, id) })
	added, err := s.followAsMembers(ctx, scope, *reply.ThreadRootID, reply.ConversationID, fresh, reply.Seq-1)
	if err != nil {
		return err
	}
	for _, memberID := range added {
		threadsChanged(scope, memberID, reply.ConversationID, *reply.ThreadRootID)
	}
	return nil
}

// follow is followAsMembers for a new answer, after which everybody who follows hears of the thread anyway.
func (s *Service) follow(ctx context.Context, scope *tenant.Scope, rootID, conversationID uuid.UUID, memberIDs []uuid.UUID, readSeq int64) error {
	_, err := s.followAsMembers(ctx, scope, rootID, conversationID, memberIDs, readSeq)
	return err
}

// followAsMembers makes the given members follow a thread, with everything up to readSeq read. Only who
// belongs to the conversation follows, the acting member is left out, and who follows already keeps their
// read state. It returns who is new.
func (s *Service) followAsMembers(ctx context.Context, scope *tenant.Scope, rootID, conversationID uuid.UUID, memberIDs []uuid.UUID, readSeq int64) ([]uuid.UUID, error) {
	memberIDs = slices.DeleteFunc(slices.Clone(memberIDs), func(id uuid.UUID) bool { return id == scope.Member.ID })
	if len(memberIDs) == 0 {
		return nil, nil
	}
	added, err := scope.Queries.FollowThreadAsMembers(ctx, dbgen.FollowThreadAsMembersParams{
		SpaceID: scope.Space.ID, RootID: rootID, ConversationID: conversationID, MemberIds: memberIDs, LastReadSeq: max(readSeq, 0),
	})
	if err != nil {
		return nil, fmt.Errorf("make mentioned members follow thread: %w", err)
	}
	return added, nil
}

// threadsChanged tells one member, on all devices, that a thread is something else to them than before.
func threadsChanged(scope *tenant.Scope, memberID, conversationID, rootID uuid.UUID) {
	scope.Emit(events.ToMember(scope.Space.ID, memberID), openapi.ThreadsChangedEvent{
		Type: openapi.ThreadsChanged, SpaceId: scope.Space.ID, ConversationId: &conversationID, MessageId: &rootID,
	})
}

// threadMoved tells about a new answer: the conversation sees the root with one more, and everybody who
// follows the thread hears that there is something for them.
func (s *Service) threadMoved(ctx context.Context, scope *tenant.Scope, root dbgen.Message) error {
	shown, err := s.show(ctx, scope, root)
	if err != nil {
		return err
	}
	if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{}); err != nil {
		return err
	}
	followers, err := scope.Queries.ListThreadFollowers(ctx, dbgen.ListThreadFollowersParams{SpaceID: scope.Space.ID, RootID: root.ID})
	if err != nil {
		return fmt.Errorf("list followers of thread: %w", err)
	}
	for _, memberID := range followers {
		threadsChanged(scope, memberID, root.ConversationID, root.ID)
	}
	return nil
}

// threadView shows a thread to the acting member: readSeq is their read state in it, nil if they do not
// follow it.
// noticeSeq is, for a member who does not follow the thread, the latest reply that notified them through a
// group or a keyword and that they have not read; nil if there is none.
func threadView(shown openapi.Message, root dbgen.Message, readSeq, noticeSeq *int64) openapi.Thread {
	view := openapi.Thread{Root: shown}
	if readSeq != nil {
		view.Following = true
		view.LastReadSeq = readUpTo(*readSeq, root.ExpiredReplySeq)
		view.UnreadCount = unread(root.LastReplySeq, view.LastReadSeq)
		return view
	}
	view.NoticeSeq = noticeSeq
	return view
}

// notice returns what threadView calls noticeSeq for the acting member: only who does not follow a thread
// has notices there (docs/specification.md 3.14).
func notice(ctx context.Context, scope *tenant.Scope, rootID uuid.UUID) (*int64, error) {
	seq, err := scope.Queries.GetThreadNotice(ctx, dbgen.GetThreadNoticeParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID, RootID: &rootID})
	if err != nil {
		return nil, fmt.Errorf("load notices of thread: %w", err)
	}
	if seq == 0 {
		return nil, nil
	}
	return &seq, nil
}

// readNotices marks read what notified the acting member in a thread they do not follow, up to seq.
func readNotices(ctx context.Context, scope *tenant.Scope, rootID uuid.UUID, seq int64) (bool, error) {
	settled, err := scope.Queries.SettleThreadNotices(ctx, dbgen.SettleThreadNoticesParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, RootID: &rootID, Seq: seq,
	})
	if err != nil {
		return false, fmt.Errorf("mark notices of thread read: %w", err)
	}
	return settled > 0, nil
}

// subscription returns the read state of the acting member in a thread, nil if they do not follow it.
func subscription(ctx context.Context, scope *tenant.Scope, rootID uuid.UUID) (*int64, error) {
	readSeq, err := scope.Queries.GetThreadSubscription(ctx, dbgen.GetThreadSubscriptionParams{
		SpaceID: scope.Space.ID, RootID: rootID, MemberID: scope.Member.ID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load subscription of thread: %w", err)
	}
	return &readSeq, nil
}

// inThread runs fn for a thread of a conversation the acting member belongs to, and shows them the thread
// as it is afterwards. fn gets their read state there, nil if they do not follow it, and reports whether
// it changed what the thread is to them: their other devices hear of that. check is readable, or writable
// for an fn that adds a row which refers to the conversation.
func (s *Service) inThread(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID,
	check func(context.Context, *tenant.Scope, uuid.UUID) (dbgen.Conversation, error),
	fn func(scope *tenant.Scope, root dbgen.Message, readSeq *int64) (changed bool, err error)) (openapi.Thread, error) {
	var result openapi.Thread
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := check(ctx, scope, conversationID); err != nil {
			return err
		}
		root, err := rootOf(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		readSeq, err := subscription(ctx, scope, root.ID)
		if err != nil {
			return err
		}
		changed, err := fn(scope, root, readSeq)
		if err != nil {
			return err
		}
		if changed {
			if readSeq, err = subscription(ctx, scope, root.ID); err != nil {
				return err
			}
			threadsChanged(scope, scope.Member.ID, conversationID, root.ID)
		}
		var noticeSeq *int64
		if readSeq == nil {
			if noticeSeq, err = notice(ctx, scope, root.ID); err != nil {
				return err
			}
		}
		shown, err := s.show(ctx, scope, root)
		if err != nil {
			return err
		}
		result = threadView(shown, root, readSeq, noticeSeq)
		return nil
	})
	return result, err
}

// GetThread returns the thread of a message as the acting member sees it.
func (s *Service) GetThread(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (openapi.Thread, error) {
	return s.inThread(ctx, who, spaceID, conversationID, messageID, readable, func(*tenant.Scope, dbgen.Message, *int64) (bool, error) {
		return false, nil
	})
}

// FollowThread makes the acting member follow a thread. What was answered until now counts as read.
// The new row refers to the message and to the conversation, and PostgreSQL locks both for it, the message
// first. The conversation is locked before that, as everywhere (AGENTS.md): otherwise an answer written
// at the same moment, which holds the conversation and waits for the message, and this call would wait for
// each other until the database ends one of them.
func (s *Service) FollowThread(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (openapi.Thread, error) {
	return s.inThread(ctx, who, spaceID, conversationID, messageID, writable, func(scope *tenant.Scope, root dbgen.Message, _ *int64) (bool, error) {
		rows, err := scope.Queries.FollowThread(ctx, dbgen.FollowThreadParams{
			SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID, ConversationID: conversationID, LastReadSeq: root.LastReplySeq,
		})
		if err != nil {
			return false, fmt.Errorf("follow thread: %w", err)
		}
		return rows > 0, nil
	})
}

// UnfollowThread ends following a thread. Writing in it or being mentioned there starts it again. What
// notified the member there before they followed, through a group or a keyword, is read as well: otherwise it would
// come back as unread without the read state of following.
func (s *Service) UnfollowThread(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) error {
	_, err := s.inThread(ctx, who, spaceID, conversationID, messageID, readable, func(scope *tenant.Scope, root dbgen.Message, _ *int64) (bool, error) {
		rows, err := scope.Queries.UnfollowThread(ctx, dbgen.UnfollowThreadParams{SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID})
		if err != nil {
			return false, fmt.Errorf("unfollow thread: %w", err)
		}
		if _, err := readNotices(ctx, scope, root.ID, math.MaxInt64); err != nil {
			return false, err
		}
		return rows > 0, nil
	})
	return err
}

// SetThreadReadState says up to which answer the acting member has read a thread. Only who follows a
// thread has a read state in it; for everybody else it marks read what notified them there through a group or a
// keyword.
func (s *Service) SetThreadReadState(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, body openapi.ReadStateUpdate) (openapi.Thread, error) {
	if body.LastReadSeq < 0 {
		return openapi.Thread{}, invalidField("lastReadSeq", apierror.FieldInvalid)
	}
	return s.inThread(ctx, who, spaceID, conversationID, messageID, readable, func(scope *tenant.Scope, root dbgen.Message, readSeq *int64) (bool, error) {
		if body.LastReadSeq > root.LastReplySeq {
			return false, invalidField("lastReadSeq", apierror.FieldInvalid)
		}
		if readSeq == nil {
			return readNotices(ctx, scope, root.ID, body.LastReadSeq)
		}
		if *readSeq == body.LastReadSeq {
			return false, nil
		}
		_, err := scope.Queries.SetThreadReadSeq(ctx, dbgen.SetThreadReadSeqParams{
			SpaceID: spaceID, RootID: root.ID, MemberID: scope.Member.ID, LastReadSeq: body.LastReadSeq,
		})
		if err != nil {
			return false, fmt.Errorf("set read state of thread: %w", err)
		}
		return true, nil
	})
}

// ListReplies returns a page of the answers in a thread, in the order they were given.
func (s *Service) ListReplies(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, before, after *int64, limit *int) (openapi.MessageList, error) {
	list := openapi.MessageList{Items: []openapi.Message{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	if err := pageBounds(before, after); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		root, err := rootOf(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		list.Items, err = s.readPage(ctx, scope, stream{conversationID: conversationID, rootID: &root.ID}, before, after, size)
		return err
	})
	return list, err
}

// CreateReply answers a message: Send into its thread.
func (s *Service) CreateReply(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, body openapi.ReplyCreate) (openapi.Message, bool, error) {
	return s.Send(ctx, who, spaceID, conversationID, Post{
		ClientID: body.ClientId, Body: body.Body, ThreadRootID: &messageID, Attachments: attachmentsIn(body.Attachments),
		AlsoInConversation: body.AlsoInConversation != nil && *body.AlsoInConversation, FromComposer: fromComposer(body.KeepDraft),
		// A reply never deletes itself; whoever asks for it must not find the text in the open (preparePost).
		SelfDeleting: readableFor(body.SelfDeleting),
	})
}

type threadCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// ListThreads returns a page of the threads the acting member follows, the latest answer first: all of the
// space, or with conversationID those of one conversation.
func (s *Service) ListThreads(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, conversationID *uuid.UUID, cursor *string, limit *int) (openapi.ThreadList, error) {
	var list openapi.ThreadList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any answer, behind any id.
	position := threadCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ThreadList{Items: []openapi.Thread{}}
		// Whoever names a conversation hears what reading it would say: that it does not exist, or that
		// they do not belong to it.
		if conversationID != nil {
			if _, err := readable(ctx, scope, *conversationID); err != nil {
				return err
			}
		}
		rows, err := scope.Queries.ListThreadsOfMember(ctx, dbgen.ListThreadsOfMemberParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, ConversationID: conversationID,
			BeforeAt: position.At, BeforeID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list threads: %w", err)
		}
		rows, more := page.Next(rows, size)
		roots := make([]dbgen.Message, 0, len(rows))
		for _, row := range rows {
			roots = append(roots, row.Message)
		}
		shown, err := s.present(ctx, scope, roots)
		if err != nil {
			return err
		}
		for i, row := range rows {
			list.Items = append(list.Items, threadView(shown[i], row.Message, &row.LastReadSeq, nil))
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(threadCursor{At: last.MovedAt, ID: last.Message.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}
