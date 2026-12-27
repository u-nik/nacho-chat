package imports

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// countFiles and countPeople are after how many files, or people with something new, a check notes what it has
	// counted, and countTime after how long at the latest.
	countFiles  = 200
	countPeople = 5000
	countTime   = 2 * time.Second
	// listBatch is how many people or channels one statement stores.
	listBatch = 1000
)

// check reads the archive: who and which channels there are, and then every file, to count what is in it. Each file goes
// through the virus scanner first. Nothing in the space changes.
func (w *StepWorker) check(ctx context.Context, args StepArgs, until time.Time) (bool, error) {
	current, err := w.load(ctx, args, statusChecking)
	if err != nil {
		return false, err
	}
	archive, err := w.open(ctx, current)
	if err != nil {
		return false, err
	}
	if !current.Listed {
		if err := w.scan(ctx, archive, archive.Lists()...); err != nil {
			return false, err
		}
		if err := w.list(ctx, args, archive); err != nil {
			return false, err
		}
	}
	people, err := w.directory(ctx, args.SpaceID, args.ImportID)
	if err != nil {
		return false, err
	}
	channels, err := w.channels(ctx, args)
	if err != nil {
		return false, err
	}
	at := positionOf(current)
	counted := newTally()
	for _, channel := range channels {
		if channel.Position < at.channel {
			continue
		}
		days := archive.Days(slack.Channel{Folder: channel.SourceName})
		first := 0
		if channel.Position == at.channel {
			first = int(at.day)
		}
		for i := first; i < len(days); i++ {
			if err := w.scan(ctx, archive, days[i]); err != nil {
				return false, err
			}
			read, err := archive.Messages(days[i], current.CreatedAt)
			if err != nil {
				return false, err
			}
			counted.add(channel.Position, read, people)
			if !counted.due() {
				continue
			}
			next := position{channel: channel.Position, day: int32(i + 1)}
			if err := w.count(ctx, args, at, next, counted); err != nil {
				return false, err
			}
			at, counted = next, newTally()
			if time.Now().After(until) {
				return false, nil
			}
		}
	}
	return true, w.ready(ctx, args, at, counted, channels)
}

// channels loads the channels of an import, in the order of the export.
func (w *StepWorker) channels(ctx context.Context, args StepArgs) ([]dbgen.ImportChannel, error) {
	var channels []dbgen.ImportChannel
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		channels, err = scope.Queries.ListAllImportChannels(ctx, dbgen.ListAllImportChannelsParams{SpaceID: args.SpaceID, ImportID: args.ImportID})
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("list channels of import: %w", err)
	}
	return channels, nil
}

// pin is a pinned message as import_channels.pins keeps it until the message is written.
type pin struct {
	Message slack.Timestamp `json:"m"`
	At      time.Time       `json:"t"`
	By      string          `json:"b"`
}

// list stores the people and the channels of the workspace.
func (w *StepWorker) list(ctx context.Context, args StepArgs, archive *slack.Archive) error {
	var people []slack.Person
	unreadable, err := archive.People(func(one slack.Person) error {
		people = append(people, one)
		return nil
	})
	if err != nil {
		return err
	}
	channels, broken, err := archive.Channels()
	if err != nil {
		return err
	}
	others, err := archive.Others()
	if err != nil {
		return err
	}
	return w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, stepTimeout); err != nil {
			return err
		}
		if err := hold(ctx, scope, args.ImportID, statusChecking, position{}); err != nil {
			return err
		}
		for from := 0; from < len(people); from += listBatch {
			if err := addPeople(ctx, scope, args.ImportID, people[from:min(from+listBatch, len(people))]); err != nil {
				return err
			}
		}
		for from := 0; from < len(channels); from += listBatch {
			if err := addChannels(ctx, scope, args.ImportID, from, channels[from:min(from+listBatch, len(channels))]); err != nil {
				return err
			}
		}
		err := scope.Queries.NoteImportLists(ctx, dbgen.NoteImportListsParams{
			SpaceID: args.SpaceID, ID: args.ImportID, Unreadable: int32(unreadable + broken), PrivateConversations: int32(others),
		})
		if err != nil {
			return fmt.Errorf("note lists of import: %w", err)
		}
		return nil
	})
}

func addPeople(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, people []slack.Person) error {
	rows := dbgen.AddImportPeopleParams{SpaceID: scope.Space.ID, ImportID: importID}
	for _, one := range people {
		name := one.Name
		if name == "" {
			name = one.ID
		}
		rows.SourceIds, rows.Names, rows.Emails = append(rows.SourceIds, one.ID), append(rows.Names, name), append(rows.Emails, one.Email)
		rows.Bots, rows.Aliases = append(rows.Bots, one.Bot), append(rows.Aliases, strings.Join(one.Aliases, " "))
	}
	if err := scope.Queries.AddImportPeople(ctx, rows); err != nil {
		return fmt.Errorf("store people of import: %w", err)
	}
	return nil
}

func addChannels(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, from int, channels []slack.Channel) error {
	rows := dbgen.AddImportChannelsParams{SpaceID: scope.Space.ID, ImportID: importID}
	for i, channel := range channels {
		pins := make([]pin, len(channel.Pins))
		for j, one := range channel.Pins {
			pins[j] = pin{Message: one.Message, At: one.At, By: one.By}
		}
		// The newest ones are all a channel can have (chat.PinImported).
		encoded, err := json.Marshal(newestPins(pins))
		if err != nil {
			return err
		}
		created := channel.Created
		if created.IsZero() {
			created = time.Unix(0, 0)
		}
		rows.Positions = append(rows.Positions, int32(from+i))
		rows.SourceIds, rows.SourceNames = append(rows.SourceIds, channel.ID), append(rows.SourceNames, channel.Folder)
		rows.Topics, rows.Descriptions = append(rows.Topics, channel.Topic), append(rows.Descriptions, channel.Purpose)
		rows.Archived, rows.CreatedAts, rows.Pins = append(rows.Archived, channel.Archived), append(rows.CreatedAts, created), append(rows.Pins, encoded)
	}
	if err := scope.Queries.AddImportChannels(ctx, rows); err != nil {
		return fmt.Errorf("store channels of import: %w", err)
	}
	return nil
}

// tally is what a check has counted and not yet noted.
type tally struct {
	since    time.Time
	files    int
	channels map[int32]*dbgen.CountImportChannelContentsParams
	people   map[*person]int32
}

func newTally() *tally {
	return &tally{since: time.Now(), channels: map[int32]*dbgen.CountImportChannelContentsParams{}, people: map[*person]int32{}}
}

func (t *tally) due() bool {
	return t.files >= countFiles || len(t.people) >= countPeople || time.Since(t.since) >= countTime
}

func (t *tally) add(channel int32, read slack.Day, people *directory) {
	t.files++
	sum := t.channels[channel]
	if sum == nil {
		sum = &dbgen.CountImportChannelContentsParams{Position: channel}
		t.channels[channel] = sum
	}
	sum.LeftOut += int32(read.LeftOut)
	sum.Unreadable += int32(read.Unreadable)
	for _, message := range read.Messages {
		if message.Gone {
			continue
		}
		at := message.At.Time()
		if sum.FirstAt == nil || at.Before(*sum.FirstAt) {
			sum.FirstAt = &at
		}
		if sum.LastAt == nil || at.After(*sum.LastAt) {
			sum.LastAt = &at
		}
		sum.Messages++
		sum.Files += int32(message.Files)
		sum.WorkspaceEmoji += int32(message.WorkspaceEmoji)
		t.people[people.author(message.Author)]++
	}
}

// store notes what was counted. The caller holds the import.
func (t *tally) store(ctx context.Context, scope *tenant.Scope, importID uuid.UUID) error {
	for _, sum := range t.channels {
		sum.SpaceID, sum.ImportID = scope.Space.ID, importID
		if err := scope.Queries.CountImportChannelContents(ctx, *sum); err != nil {
			return fmt.Errorf("count messages of channel: %w", err)
		}
	}
	rows := dbgen.CountImportPeopleMessagesParams{SpaceID: scope.Space.ID, ImportID: importID}
	for one, count := range t.people {
		rows.SourceIds, rows.Names = append(rows.SourceIds, one.id), append(rows.Names, one.name)
		rows.Bots, rows.Counts = append(rows.Bots, one.bot), append(rows.Counts, count)
	}
	if len(rows.SourceIds) == 0 {
		return nil
	}
	if err := scope.Queries.CountImportPeopleMessages(ctx, rows); err != nil {
		return fmt.Errorf("count messages of people: %w", err)
	}
	return nil
}

// count notes what was counted between two positions.
func (w *StepWorker) count(ctx context.Context, args StepArgs, from, to position, counted *tally) error {
	return w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := hold(ctx, scope, args.ImportID, statusChecking, from); err != nil {
			return err
		}
		if err := counted.store(ctx, scope, args.ImportID); err != nil {
			return err
		}
		return move(ctx, scope, args.ImportID, to)
	})
}

// ready ends the check: every channel has a name it can have here, and the owner chooses.
func (w *StepWorker) ready(ctx context.Context, args StepArgs, from position, counted *tally, channels []dbgen.ImportChannel) error {
	named := dbgen.NameImportChannelsParams{SpaceID: args.SpaceID, ImportID: args.ImportID}
	wanted := make([]string, len(channels))
	for i, channel := range channels {
		named.Positions, wanted[i] = append(named.Positions, channel.Position), chat.ImportedChannelName(channel.SourceName)
	}
	return w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := hold(ctx, scope, args.ImportID, statusChecking, from); err != nil {
			return err
		}
		if err := counted.store(ctx, scope, args.ImportID); err != nil {
			return err
		}
		var err error
		if named.Names, err = chat.FreeChannelNames(ctx, scope, wanted); err != nil {
			return err
		}
		if err := scope.Queries.NameImportChannels(ctx, named); err != nil {
			return fmt.Errorf("name channels of import: %w", err)
		}
		if err := scope.Queries.NoteImportPeople(ctx, dbgen.NoteImportPeopleParams{SpaceID: args.SpaceID, ID: args.ImportID}); err != nil {
			return fmt.Errorf("count people of import: %w", err)
		}
		_, err = w.enter(ctx, scope, args.ImportID, statusReady, "")
		return err
	})
}
