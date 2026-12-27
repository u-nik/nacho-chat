package imports

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// person is somebody of the workspace, or a bot.
type person struct {
	id, name, email string
	bot             bool
	// member is who they are here, nil until something of theirs is written.
	member *uuid.UUID
}

// directory finds the people of a workspace by the names messages have for them. A bot has several: its user, itself
// and the application behind it.
type directory struct {
	people  map[string]*person
	aliases map[string]string
	// most is how many people the directory may have.
	most int
}

// maxPeople is how many people an import may know. The list of a workspace has at most 100,000 (slack.Limits); the
// others are known only by what they wrote, and an archive can name a new one with every message.
const maxPeople = 150_000

// full reports whether the archive names more people than an import may know.
func (d *directory) full() bool {
	return len(d.people) > d.most
}

func (d *directory) add(one *person, aliases []string) {
	d.people[one.id] = one
	for _, alias := range aliases {
		if _, taken := d.aliases[alias]; !taken {
			d.aliases[alias] = one.id
		}
	}
}

// find returns whom an ID means, nil if nobody in the workspace has it.
func (d *directory) find(id string) *person {
	if found := d.people[id]; found != nil {
		return found
	}
	return d.people[d.aliases[id]]
}

// author returns who wrote a message. Whoever the workspace does not list, such as somebody of another one, is known by
// what their messages say about them.
func (d *directory) author(of slack.Author) *person {
	if found := d.find(of.ID); found != nil {
		return found
	}
	added := &person{id: of.ID, name: of.Name, bot: of.Bot}
	if added.name == "" {
		added.name = of.ID
	}
	d.add(added, nil)
	return added
}

// directory loads the people of an import.
func (w *StepWorker) directory(ctx context.Context, spaceID, importID uuid.UUID) (*directory, error) {
	var rows []dbgen.ListAllImportPeopleRow
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		var err error
		rows, err = scope.Queries.ListAllImportPeople(ctx, dbgen.ListAllImportPeopleParams{SpaceID: spaceID, ImportID: importID})
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("load people of import: %w", err)
	}
	loaded := &directory{people: make(map[string]*person, len(rows)), aliases: map[string]string{}, most: w.people}
	for _, row := range rows {
		loaded.add(&person{id: row.SourceID, name: row.Name, email: row.Email, bot: row.Bot, member: row.MemberID}, row.Aliases)
	}
	return loaded, nil
}

// meet makes sure that each of the people is a member here: the active one with their address, the stand-in an earlier
// import made for them, or a new one (docs/specification.md 5.16). Nobody is among them twice. It happens in a
// transaction of its own, ahead of the batch that needs them: whatever changes members holds the space, and a batch
// would hold it for too long.
func (w *StepWorker) meet(ctx context.Context, spaceID, importID uuid.UUID, at position, people []*person) error {
	var strangers []*person
	for _, one := range people {
		if one.member == nil {
			strangers = append(strangers, one)
		}
	}
	if len(strangers) == 0 {
		return nil
	}
	slices.SortFunc(strangers, func(a, b *person) int { return strings.Compare(a.id, b.id) })
	var found map[*person]uuid.UUID
	err := w.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := hold(ctx, scope, importID, statusImporting, at); err != nil {
			return err
		}
		var err error
		found, err = members(ctx, scope, importID, strangers)
		return err
	})
	if err != nil {
		return err
	}
	for one, member := range found {
		one.member = &member
	}
	return nil
}

// members finds the members for people who have none yet, and makes the stand-ins that are missing.
func members(ctx context.Context, scope *tenant.Scope, importID uuid.UUID, strangers []*person) (map[*person]uuid.UUID, error) {
	spaceID := scope.Space.ID
	var emails, sources []string
	for _, one := range strangers {
		if one.email != "" {
			emails = append(emails, one.email)
		} else {
			sources = append(sources, one.id)
		}
	}
	active, err := scope.Queries.ListActiveMembersByEmail(ctx, dbgen.ListActiveMembersByEmailParams{SpaceID: spaceID, Emails: emails})
	if err != nil {
		return nil, fmt.Errorf("look for members: %w", err)
	}
	earlier, err := scope.Queries.ListImportedMembers(ctx, dbgen.ListImportedMembersParams{SpaceID: spaceID, Emails: emails, SourceIds: sources})
	if err != nil {
		return nil, fmt.Errorf("look for stand-ins: %w", err)
	}
	byEmail, bySource := map[string]uuid.UUID{}, map[string]uuid.UUID{}
	for _, standIn := range earlier {
		if standIn.Email != nil {
			byEmail[*standIn.Email] = standIn.MemberID
		} else {
			bySource[standIn.SourceID] = standIn.MemberID
		}
	}
	for _, member := range active {
		byEmail[member.Email] = member.ID
	}

	found := map[*person]uuid.UUID{}
	noted := dbgen.SetImportPeopleMembersParams{SpaceID: spaceID, ImportID: importID}
	added := dbgen.CreateImportedMembershipsParams{SpaceID: spaceID}
	known := dbgen.CreateImportedMembersParams{SpaceID: spaceID, ImportID: importID}
	for _, one := range strangers {
		member, there := bySource[one.id]
		if one.email != "" {
			member, there = byEmail[one.email]
		}
		if !there {
			if member, err = uuid.NewV7(); err != nil {
				return nil, err
			}
			added.Ids, added.Names = append(added.Ids, member), append(added.Names, one.name)
			known.MemberIds = append(known.MemberIds, member)
			known.SourceIds, known.Emails = append(known.SourceIds, one.id), append(known.Emails, one.email)
			// Two people of one address are one here, whatever the export makes of them.
			if one.email != "" {
				byEmail[one.email] = member
			}
		}
		found[one] = member
		noted.SourceIds, noted.MemberIds = append(noted.SourceIds, one.id), append(noted.MemberIds, member)
	}
	if len(added.Ids) > 0 {
		if err := scope.Queries.CreateImportedMemberships(ctx, added); err != nil {
			return nil, fmt.Errorf("create stand-ins: %w", err)
		}
		if err := scope.Queries.CreateImportedMembers(ctx, known); err != nil {
			return nil, fmt.Errorf("note whom stand-ins stand for: %w", err)
		}
	}
	if err := scope.Queries.SetImportPeopleMembers(ctx, noted); err != nil {
		return nil, fmt.Errorf("note members of import: %w", err)
	}
	return found, nil
}

// nameOf is what stands for somebody or something in a text that names it without a token: the name it is known by, what
// the text itself says, or at least its ID.
func nameOf(known, said, id string) string {
	if known != "" {
		return known
	}
	if said = validate.Shown(said); said != "" {
		return said
	}
	return id
}
