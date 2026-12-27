package imports

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

func mayImport(scope *tenant.Scope) error {
	if !scope.Member.Can(authz.ImportWorkspace, scope.Settings()) {
		return apierror.Forbidden()
	}
	return nil
}

// asOwner runs fn in the space for an owner, and for nobody else.
func (s *Service) asOwner(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, fn func(scope *tenant.Scope) error) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayImport(scope); err != nil {
			return err
		}
		return fn(scope)
	})
}

// find returns an import of the space.
func find(ctx context.Context, scope *tenant.Scope, importID uuid.UUID) (dbgen.SpaceImport, error) {
	found, err := scope.Queries.GetSpaceImport(ctx, dbgen.GetSpaceImportParams{SpaceID: scope.Space.ID, ID: importID})
	if isNoRows(err) {
		return found, apierror.NotFound()
	}
	if err != nil {
		return found, fmt.Errorf("load import: %w", err)
	}
	return found, nil
}

// lock is find for a change: the import stays as it is until the transaction ends.
func lock(ctx context.Context, scope *tenant.Scope, importID uuid.UUID) (dbgen.SpaceImport, error) {
	locked, err := scope.Queries.LockSpaceImport(ctx, dbgen.LockSpaceImportParams{SpaceID: scope.Space.ID, ID: importID})
	if isNoRows(err) {
		return locked, apierror.NotFound()
	}
	if err != nil {
		return locked, fmt.Errorf("lock import: %w", err)
	}
	return locked, nil
}

// Create registers an archive and returns where it goes. language is what the browser of the request prefers, for the
// email at the end.
func (s *Service) Create(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, language string, body openapi.SpaceImportCreate) (openapi.SpaceImportUpload, error) {
	var fields validate.Fields
	// The name comes from the disk of whoever uploads, as that of a file does (chat.CreateFile).
	name := validate.Shown(storage.SafeName(body.Name))
	switch length := utf8.RuneCountInString(name); {
	case !utf8.ValidString(body.Name):
		fields.Add("name", apierror.FieldInvalid)
	case length == 0:
		fields.Add("name", apierror.FieldRequired)
	case length > maxFileNameLength:
		fields.Add("name", apierror.FieldTooLong)
	}
	if body.Size < 1 || body.Size > MaxArchiveSize {
		fields.Add("size", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.SpaceImportUpload{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.SpaceImportUpload{}, err
	}
	key, err := newKey(spaceID)
	if err != nil {
		return openapi.SpaceImportUpload{}, err
	}

	var result openapi.SpaceImportUpload
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		account, err := scope.Queries.GetAccount(ctx, who.AccountID)
		if err != nil {
			return fmt.Errorf("load acting account: %w", err)
		}
		created, err := scope.Queries.CreateSpaceImport(ctx, dbgen.CreateSpaceImportParams{
			SpaceID: spaceID, ID: id, CreatedBy: scope.Member.ID, Language: locale.Resolve(account.Locale, language),
			FileName: name, FileSize: body.Size, ObjectKey: &key,
		})
		if alreadyRunning(err) {
			return apierror.ImportRunning()
		}
		if err != nil {
			return fmt.Errorf("create import: %w", err)
		}
		// Counted with the new one: from here on nobody else starts one, so the limit holds for two at the same time too.
		now := s.now()
		oldest, err := scope.Queries.NthNewestImportSince(ctx, dbgen.NthNewestImportSinceParams{
			SpaceID: spaceID, Since: now.Add(-day), Skip: MaxPerSpaceAndDay,
		})
		switch {
		case err == nil:
			return apierror.RateLimited(oldest.Add(day).Sub(now))
		case !isNoRows(err):
			return fmt.Errorf("count imports: %w", err)
		}
		shown, err := s.show(ctx, scope, created)
		if err != nil {
			return err
		}
		result.Import = shown[0]
		return nil
	})
	if err != nil {
		return openapi.SpaceImportUpload{}, err
	}
	upload := s.store.UploadURL(key, body.Size)
	result.Upload = openapi.UploadTarget{Url: upload.URL, Headers: upload.Headers, ExpiresAt: upload.ExpiresAt}
	return result, nil
}

// Complete confirms that the archive has arrived and hands it over to the job that reads it.
func (s *Service) Complete(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID) (openapi.SpaceImport, error) {
	var current dbgen.SpaceImport
	var result openapi.SpaceImport
	view := func(scope *tenant.Scope) error {
		shown, err := s.show(ctx, scope, current)
		if err != nil {
			return err
		}
		result = shown[0]
		return nil
	}
	err := s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		var err error
		if current, err = find(ctx, scope, importID); err != nil {
			return err
		}
		return view(scope)
	})
	if err != nil || current.Status != statusUploading || current.ObjectKey == nil {
		return result, err
	}
	// The object store is asked outside of any transaction: it may take its time.
	size, err := s.store.Size(ctx, *current.ObjectKey)
	if errors.Is(err, storage.ErrNotFound) || (err == nil && size != current.FileSize) {
		return openapi.SpaceImport{}, apierror.UploadIncomplete()
	}
	if err != nil {
		return openapi.SpaceImport{}, err
	}
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		var err error
		if current, err = lock(ctx, scope, importID); err != nil {
			return err
		}
		// Confirmed a second time at the same moment, or cancelled in between.
		if current.Status == statusUploading {
			if current, err = s.enter(ctx, scope, importID, statusChecking, ""); err != nil {
				return err
			}
		}
		return view(scope)
	})
	return result, err
}

// Get returns an import.
func (s *Service) Get(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID) (openapi.SpaceImport, error) {
	var result openapi.SpaceImport
	err := s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		found, err := find(ctx, scope, importID)
		if err != nil {
			return err
		}
		shown, err := s.show(ctx, scope, found)
		if err != nil {
			return err
		}
		result = shown[0]
		return nil
	})
	return result, err
}

type importCursor struct {
	ID uuid.UUID `json:"i"`
}

// List returns a page of the imports of a space, the latest first.
func (s *Service) List(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, cursor *string, limit *int) (openapi.SpaceImportList, error) {
	var list openapi.SpaceImportList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	position := importCursor{ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		list = openapi.SpaceImportList{Items: []openapi.SpaceImport{}}
		rows, err := scope.Queries.ListSpaceImports(ctx, dbgen.ListSpaceImportsParams{SpaceID: spaceID, BeforeID: position.ID, MaxRows: int32(size + 1)})
		if err != nil {
			return fmt.Errorf("list imports: %w", err)
		}
		rows, more := page.Next(rows, size)
		if len(rows) == 0 {
			return nil
		}
		if list.Items, err = s.show(ctx, scope, rows...); err != nil {
			return err
		}
		if more {
			list.NextCursor, err = page.Encode(importCursor{ID: rows[len(rows)-1].ID})
		}
		return err
	})
	return list, err
}

// show returns the imports as owners see them.
func (s *Service) show(ctx context.Context, scope *tenant.Scope, rows ...dbgen.SpaceImport) ([]openapi.SpaceImport, error) {
	ids, starters := make([]uuid.UUID, len(rows)), make([]uuid.UUID, len(rows))
	for i, row := range rows {
		ids[i], starters[i] = row.ID, row.CreatedBy
	}
	sums, err := scope.Queries.SumImports(ctx, dbgen.SumImportsParams{SpaceID: scope.Space.ID, ImportIds: ids})
	if err != nil {
		return nil, fmt.Errorf("sum imports: %w", err)
	}
	held := map[uuid.UUID]dbgen.SumImportsRow{}
	for _, sum := range sums {
		held[sum.ImportID] = sum
	}
	members, err := scope.Queries.ListImportOwners(ctx, dbgen.ListImportOwnersParams{SpaceID: scope.Space.ID, Ids: starters})
	if err != nil {
		return nil, fmt.Errorf("load who started imports: %w", err)
	}
	started := map[uuid.UUID]openapi.MemberRef{}
	for _, member := range members {
		started[member.ID] = chat.MemberRefOf(scope.Space.ID, member.ID, member.Kind, member.Name, member.Status, member.Role, member.AvatarID)
	}
	views := make([]openapi.SpaceImport, len(rows))
	for i, row := range rows {
		view := openapi.SpaceImport{
			Id: row.ID, Status: openapi.SpaceImportStatus(row.Status), FileName: row.FileName, FileSize: row.FileSize,
			StartedBy: started[row.CreatedBy], CreatedAt: row.CreatedAt, FinishedAt: row.FinishedAt, Progress: progress(row, held[row.ID]),
		}
		if row.Failure != nil {
			failure := openapi.SpaceImportFailure(*row.Failure)
			view.Failure = &failure
		}
		if row.Status != statusCancelled && row.Status != statusFailed {
			sum := held[row.ID]
			view.Contents = openapi.SpaceImportContents{
				Channels: int(sum.Channels), Messages: sum.Messages, Files: sum.Files, LeftOut: sum.LeftOut,
				Unreadable: sum.Unreadable + int64(row.Unreadable), WorkspaceEmoji: sum.WorkspaceEmoji,
				PrivateConversations: int(row.PrivateConversations), Members: int(row.Members), StandIns: int(row.StandIns),
			}
		}
		views[i] = view
	}
	return views, nil
}

// progress is how far an import is, in percent. What is not finished never says 100.
func progress(row dbgen.SpaceImport, sum dbgen.SumImportsRow) int {
	part := func(of, all int64) int {
		if all <= 0 {
			return 0
		}
		return int(min(of*100/all, 99))
	}
	switch row.Status {
	case statusUploading:
		return 0
	case statusChecking:
		return part(int64(row.AtChannel), int64(sum.Channels))
	case statusImporting:
		return part(sum.Imported, sum.Messages)
	}
	return 100
}

type channelCursor struct {
	Position int32 `json:"p"`
}

// ListChannels returns a page of the channels of an import, as soon as they are counted.
func (s *Service) ListChannels(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID, cursor *string, limit *int) (openapi.ImportChannelList, error) {
	var list openapi.ImportChannelList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	position := channelCursor{Position: -1}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		list = openapi.ImportChannelList{Items: []openapi.ImportChannel{}}
		found, err := find(ctx, scope, importID)
		if err != nil {
			return err
		}
		if found.Status == statusUploading || found.Status == statusChecking {
			return nil
		}
		rows, err := scope.Queries.ListImportChannels(ctx, dbgen.ListImportChannelsParams{
			SpaceID: spaceID, ImportID: importID, AfterPosition: position.Position, OnlyChosen: found.Status != statusReady, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list channels of import: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			channel := openapi.ImportChannel{
				Id: row.SourceID, SourceName: row.SourceName, Name: row.Name, Archived: row.Archived,
				Messages: int(row.Messages), FirstAt: row.FirstAt, LastAt: row.LastAt, Files: int(row.Files), LeftOut: int(row.LeftOut),
				Unreadable: int(row.Unreadable), WorkspaceEmoji: int(row.WorkspaceEmoji),
			}
			if found.Status == statusDone {
				channel.ConversationId = row.ConversationID
			}
			list.Items = append(list.Items, channel)
		}
		if more {
			list.NextCursor, err = page.Encode(channelCursor{Position: rows[len(rows)-1].Position})
		}
		return err
	})
	return list, err
}

type personCursor struct {
	Messages int32  `json:"m"`
	ID       string `json:"i"`
}

// ListPeople returns a page of who wrote something in the workspace, whoever wrote most first.
func (s *Service) ListPeople(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID, cursor *string, limit *int) (openapi.ImportPersonList, error) {
	var list openapi.ImportPersonList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	position := personCursor{Messages: math.MaxInt32}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.ID, 0) {
		return list, page.InvalidCursor()
	}
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		list = openapi.ImportPersonList{Items: []openapi.ImportPerson{}}
		found, err := find(ctx, scope, importID)
		if err != nil {
			return err
		}
		if found.Status == statusUploading || found.Status == statusChecking {
			return nil
		}
		rows, err := scope.Queries.ListImportPeople(ctx, dbgen.ListImportPeopleParams{
			SpaceID: spaceID, ImportID: importID, AfterMessages: position.Messages, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list people of import: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			person := openapi.ImportPerson{Id: row.SourceID, Name: row.Name, Bot: row.Bot, Messages: int(row.Messages)}
			if row.Email != "" {
				person.Email = &row.Email
			}
			if row.MemberID != uuid.Nil {
				member := chat.MemberRefOf(spaceID, row.MemberID, "person", row.MemberName, "active", row.MemberRole, row.AvatarID)
				person.Member = &member
			}
			list.Items = append(list.Items, person)
		}
		if more {
			last := rows[len(rows)-1]
			list.NextCursor, err = page.Encode(personCursor{Messages: last.Messages, ID: last.SourceID})
		}
		return err
	})
	return list, err
}

// Start takes the choice of the owner and starts to write.
func (s *Service) Start(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID, choice openapi.SpaceImportSelection) (openapi.SpaceImport, error) {
	names, err := checkChoice(choice.Channels)
	if err != nil {
		return openapi.SpaceImport{}, err
	}
	var result openapi.SpaceImport
	err = s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		// Behind the lock of the space, nobody else creates a channel: there is room for all of them, or for none.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayImport(scope); err != nil {
			return err
		}
		current, err := lock(ctx, scope, importID)
		if err != nil {
			return err
		}
		if current.Status != statusReady {
			return apierror.ImportMovedOn()
		}
		if err := s.create(ctx, scope, importID, choice.Channels, names); err != nil {
			return err
		}
		if current, err = s.enter(ctx, scope, importID, statusImporting, ""); err != nil {
			return err
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.ImportStarted, Actor: scope.Member.ID, TargetType: audit.TargetSpace, Target: spaceID,
			Data: map[string]any{"import": importID, "channels": len(names)},
		})
		if err != nil {
			return err
		}
		shown, err := s.show(ctx, scope, current)
		if err != nil {
			return err
		}
		result = shown[0]
		return nil
	})
	return result, err
}

// checkChoice checks the choice on its own and returns the names of the channels.
func checkChoice(channels []openapi.ImportChannelChoice) ([]string, error) {
	var fields validate.Fields
	switch {
	case len(channels) == 0:
		fields.Add("channels", apierror.FieldRequired)
	case len(channels) > chat.MaxChannelsPerSpace:
		fields.Add("channels", apierror.FieldTooLong)
	}
	if err := fields.Err(); err != nil {
		return nil, err
	}
	names, chosen, used := make([]string, len(channels)), map[string]bool{}, map[string]bool{}
	for i, channel := range channels {
		if chosen[channel.Id] || strings.ContainsRune(channel.Id, 0) {
			fields.Add(field(i, "id"), apierror.FieldInvalid)
		}
		chosen[channel.Id] = true
		names[i] = chat.CheckChannelName(&fields, field(i, "name"), channel.Name)
		if used[names[i]] {
			fields.Add(field(i, "name"), apierror.FieldTaken)
		}
		used[names[i]] = true
	}
	return names, fields.Err()
}

func field(index int, name string) string {
	return "channels." + strconv.Itoa(index) + "." + name
}

// create makes the chosen channels, still hidden. The caller holds the space and the import.
func (s *Service) create(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, choice []openapi.ImportChannelChoice, names []string) error {
	spaceID := scope.Space.ID
	known, err := scope.Queries.ListAllImportChannels(ctx, dbgen.ListAllImportChannelsParams{SpaceID: spaceID, ImportID: importID})
	if err != nil {
		return fmt.Errorf("list channels of import: %w", err)
	}
	bySource := map[string]dbgen.ImportChannel{}
	for _, channel := range known {
		bySource[channel.SourceID] = channel
	}
	taken, err := scope.Queries.ListTakenChannelNames(ctx, dbgen.ListTakenChannelNamesParams{SpaceID: spaceID, Names: names})
	if err != nil {
		return fmt.Errorf("look up names of channels: %w", err)
	}
	used := map[string]bool{}
	for _, name := range taken {
		used[name] = true
	}
	var fields validate.Fields
	picked := dbgen.ChooseImportChannelsParams{SpaceID: spaceID, ImportID: importID, Names: names}
	for i, channel := range choice {
		if _, found := bySource[channel.Id]; !found {
			fields.Add(field(i, "id"), apierror.FieldInvalid)
		}
		if used[names[i]] {
			fields.Add(field(i, "name"), apierror.FieldTaken)
		}
	}
	if err := fields.Err(); err != nil {
		return err
	}
	room, err := chat.RoomForChannels(ctx, scope, len(choice))
	if err != nil {
		return err
	}
	if !room {
		return apierror.LimitReached("the space has no room for that many channels")
	}
	for i, channel := range choice {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		from := bySource[channel.Id]
		created := s.now()
		if from.CreatedAt != nil && from.CreatedAt.Before(created) {
			created = *from.CreatedAt
		}
		err = chat.CreateImporting(ctx, scope, chat.ImportedChannel{
			ID: id, Name: names[i], Topic: from.Topic, Description: from.Description, CreatedAt: created,
		})
		if err != nil {
			return err
		}
		picked.SourceIds = append(picked.SourceIds, channel.Id)
		picked.ConversationIds = append(picked.ConversationIds, id)
	}
	if _, err := scope.Queries.ChooseImportChannels(ctx, picked); err != nil {
		return fmt.Errorf("note chosen channels: %w", err)
	}
	return nil
}

// Cancel ends an import that has not ended. What it has written is removed by a job.
func (s *Service) Cancel(ctx context.Context, who tenant.Principal, spaceID, importID uuid.UUID) (openapi.SpaceImport, error) {
	var result openapi.SpaceImport
	err := s.asOwner(ctx, who, spaceID, func(scope *tenant.Scope) error {
		current, err := lock(ctx, scope, importID)
		if err != nil {
			return err
		}
		switch current.Status {
		case statusDone, statusFailed:
			return apierror.ImportMovedOn()
		case statusCancelling, statusCancelled:
			// Asked for a second time.
		default:
			if current, err = s.stop(ctx, scope, current, ""); err != nil {
				return err
			}
		}
		shown, err := s.show(ctx, scope, current)
		if err != nil {
			return err
		}
		result = shown[0]
		return nil
	})
	return result, err
}
