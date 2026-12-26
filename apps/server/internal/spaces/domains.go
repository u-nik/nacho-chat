package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The domains of a space (docs/specification.md 3.34): owners name a domain and prove with a record in the DNS that it
// is theirs; from then on every account with a confirmed address under it is offered the space and joins without an
// invitation. Nobody is put into a space without asking for it, and nobody else learns that it is there.

const (
	// MaxDomainsPerSpace is how many domains a space may have, whatever their state.
	MaxDomainsPerSpace = 10
	// DomainGraceDays is for how many days the record of a proven domain may be missing before the domain lapses.
	DomainGraceDays = 7

	// domainCheckInterval is how often worker looks for the record of a proven domain, and domainRetry when it asks again
	// after the DNS gave no answer.
	domainCheckInterval = day
	domainRetry         = time.Hour
	domainGrace         = DomainGraceDays * day
	// domainUnseen is after how long without finding the record of a proven domain the settings say so (uncheckedSince in
	// apps/web/src/lib/domains.ts).
	domainUnseen = 2 * day

	// maxOfferAudience bounds how many accounts hear that the spaces they are offered have changed: as many as a space
	// has members at most (docs/specification.md 4.1). Whoever is beyond it sees the change when the page loads.
	maxOfferAudience = 10000
)

// States of a domain, as the schema has them.
const (
	domainPending = "pending"
	domainProven  = "proven"
	domainLapsed  = "lapsed"
)

// DomainProof says whether the DNS holds a value for a domain (dnsproof.Checker). An error means that there was no
// answer.
type DomainProof interface {
	Holds(ctx context.Context, domain, value string) (bool, error)
}

// DomainLimits brakes the questions to the DNS (ratelimit.Set).
type DomainLimits interface {
	Allow(class ratelimit.Class, key string) (bool, time.Duration)
}

type domainSettings struct {
	proof  DomainProof
	limits DomainLimits
}

// Domains says how the service looks a record up, and what brakes the owners who ask for it; without limits, nothing
// does.
func (s *Service) Domains(proof DomainProof, limits DomainLimits) {
	s.domains = domainSettings{proof: proof, limits: limits}
}

func domainView(domain dbgen.SpaceDomain) openapi.SpaceDomain {
	view := openapi.SpaceDomain{
		Id:           domain.ID,
		Domain:       domain.Display,
		State:        openapi.SpaceDomainState(domain.State),
		Record:       openapi.SpaceDomainRecord{Type: openapi.TXT, Name: dnsproof.Name(domain.Domain), Value: domain.Value},
		ProvenAt:     domain.ProvenAt,
		LastSeenAt:   domain.LastSeenAt,
		MissingSince: domain.MissingSince,
		CreatedAt:    domain.CreatedAt,
	}
	if domain.State == domainProven && domain.MissingSince != nil {
		lapses := domain.MissingSince.Add(domainGrace)
		view.LapsesAt = &lapses
	}
	return view
}

// domainsChanged tells the owners of a space that its domains have changed. Nobody else sees them.
func domainsChanged(ctx context.Context, scope *tenant.Scope) error {
	owners, err := scope.Queries.ListOwnerAccounts(ctx, scope.Space.ID)
	if err != nil {
		return fmt.Errorf("list owners who see domains: %w", err)
	}
	for _, owner := range owners {
		scope.Emit(events.ToAccount(owner.ID), openapi.DomainsChangedEvent{Type: openapi.DomainsChanged, SpaceId: scope.Space.ID})
	}
	return nil
}

// offersChanged tells whoever a domain offers the space to that their offers have changed, because the domain was proven,
// has lapsed or was removed. It names no space: the browser asks what is there now.
func offersChanged(ctx context.Context, scope *tenant.Scope, domain dbgen.SpaceDomain) error {
	accounts, err := scope.Queries.ListAccountsOfDomain(ctx, dbgen.ListAccountsOfDomainParams{
		SpaceID: scope.Space.ID, Domain: domain.Domain, Display: domain.Display, MaxRows: maxOfferAudience,
	})
	if err != nil {
		return fmt.Errorf("list accounts of domain: %w", err)
	}
	if len(accounts) == maxOfferAudience {
		slog.WarnContext(ctx, "domain has more accounts than hear of a change", "spaceId", scope.Space.ID, "domainId", domain.ID)
	}
	for _, accountID := range accounts {
		scope.Emit(events.ToAccount(accountID), openapi.InvitationsChangedEvent{Type: openapi.InvitationsChanged})
	}
	return nil
}

// recordDomain writes what happened to a domain into the audit log. It names the domain, which lives nowhere once it is
// removed. actor is uuid.Nil where the system acted.
func recordDomain(ctx context.Context, scope *tenant.Scope, action string, domain dbgen.SpaceDomain, actor uuid.UUID) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     action,
		Actor:      actor,
		TargetType: audit.TargetDomain,
		Target:     domain.ID,
		Data:       map[string]any{"domain": domain.Display},
	})
}

func getDomain(ctx context.Context, scope *tenant.Scope, domainID uuid.UUID) (dbgen.SpaceDomain, error) {
	domain, err := scope.Queries.GetSpaceDomain(ctx, dbgen.GetSpaceDomainParams{SpaceID: scope.Space.ID, ID: domainID})
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.SpaceDomain{}, apierror.NotFound()
	}
	if err != nil {
		return dbgen.SpaceDomain{}, fmt.Errorf("load domain: %w", err)
	}
	return domain, nil
}

// ListDomains returns the domains of the space, the oldest first.
func (s *Service) ListDomains(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.SpaceDomainList, error) {
	var list openapi.SpaceDomainList
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SpaceDomainList{Items: []openapi.SpaceDomain{}}
		if !scope.Member.Can(authz.ManageDomains, scope.Settings()) {
			return apierror.Forbidden()
		}
		domains, err := scope.Queries.ListSpaceDomains(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("list domains: %w", err)
		}
		for _, domain := range domains {
			list.Items = append(list.Items, domainView(domain))
		}
		return nil
	})
	return list, err
}

// GetDomain returns one domain of the space.
func (s *Service) GetDomain(ctx context.Context, actor Actor, spaceID, domainID uuid.UUID) (openapi.SpaceDomain, error) {
	domain, err := s.readDomain(ctx, actor, spaceID, domainID)
	if err != nil {
		return openapi.SpaceDomain{}, err
	}
	return domainView(domain), nil
}

func (s *Service) readDomain(ctx context.Context, actor Actor, spaceID, domainID uuid.UUID) (domain dbgen.SpaceDomain, err error) {
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.ManageDomains, scope.Settings()) {
			return apierror.Forbidden()
		}
		domain, err = getDomain(ctx, scope, domainID)
		return err
	})
	return domain, err
}

// AddDomain notes a domain of the space with the value that proves it. Until the record is found, it lets nobody in.
func (s *Service) AddDomain(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.SpaceDomainCreate) (openapi.SpaceDomain, error) {
	fields := &validate.Fields{}
	name, display := fields.Domain("domain", body.Domain, dnsproof.MaxDomainLength)
	if publicMailProviders[name] {
		// Everybody has an address there: the record would prove a domain that says nothing about whom it lets in.
		fields.Add("domain", apierror.FieldNotAllowed)
	}
	if err := fields.Err(); err != nil {
		return openapi.SpaceDomain{}, err
	}
	domainID, err := uuid.NewV7()
	if err != nil {
		return openapi.SpaceDomain{}, err
	}
	value, _ := secret.NewToken()
	var view openapi.SpaceDomain
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ManageDomains, scope.Settings()) {
			return apierror.Forbidden()
		}
		domains, err := scope.Queries.ListSpaceDomains(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("list domains: %w", err)
		}
		for _, existing := range domains {
			if existing.Domain == name {
				return apierror.DomainTaken()
			}
		}
		if len(domains) >= MaxDomainsPerSpace {
			return apierror.LimitReached("a space can have at most 10 domains")
		}
		domain, err := scope.Queries.CreateSpaceDomain(ctx, dbgen.CreateSpaceDomainParams{
			SpaceID: spaceID, ID: domainID, Domain: name, Display: display, Value: value,
		})
		if err != nil {
			return fmt.Errorf("add domain: %w", err)
		}
		if err := recordDomain(ctx, scope, audit.DomainAdded, domain, scope.Member.ID); err != nil {
			return err
		}
		view = domainView(domain)
		return domainsChanged(ctx, scope)
	})
	return view, err
}

// RemoveDomain takes a domain from the space: from now on it lets nobody in. Whoever came through it stays.
func (s *Service) RemoveDomain(ctx context.Context, actor Actor, spaceID, domainID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ManageDomains, scope.Settings()) {
			return apierror.Forbidden()
		}
		domain, err := scope.Queries.DeleteSpaceDomain(ctx, dbgen.DeleteSpaceDomainParams{SpaceID: spaceID, ID: domainID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("remove domain: %w", err)
		}
		if err := recordDomain(ctx, scope, audit.DomainRemoved, domain, scope.Member.ID); err != nil {
			return err
		}
		if domain.State == domainProven {
			if err := offersChanged(ctx, scope, domain); err != nil {
				return err
			}
		}
		return domainsChanged(ctx, scope)
	})
}

// CheckDomain looks for the record of a domain now, because an owner asks for it. Finding it proves the domain; not
// finding it counts for a proven one as a check of worker does. The question goes out between two transactions: no name
// server holds up the space.
func (s *Service) CheckDomain(ctx context.Context, actor Actor, spaceID, domainID uuid.UUID) (openapi.SpaceDomainCheck, error) {
	domain, err := s.readDomain(ctx, actor, spaceID, domainID)
	if err != nil {
		return openapi.SpaceDomainCheck{}, err
	}
	// Only now, so that nobody but an owner uses up what the space may ask.
	if s.domains.limits != nil {
		if allowed, wait := s.domains.limits.Allow(ratelimit.DomainChecks, spaceID.String()); !allowed {
			return openapi.SpaceDomainCheck{}, apierror.RateLimited(wait)
		}
	}
	asked := s.now()
	found, err := s.domains.proof.Holds(ctx, domain.Domain, domain.Value)
	if err != nil {
		if ctx.Err() != nil {
			return openapi.SpaceDomainCheck{}, ctx.Err()
		}
		slog.WarnContext(ctx, "record of domain not looked up", "spaceId", spaceID, "domainId", domainID, "error", err)
		return openapi.SpaceDomainCheck{Result: openapi.SpaceDomainCheckNoAnswer, Domain: domainView(domain)}, nil
	}
	check := openapi.SpaceDomainCheck{Result: openapi.SpaceDomainCheckMissing}
	if found {
		check.Result = openapi.SpaceDomainCheckFound
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.ManageDomains, scope.Settings()) {
			return apierror.Forbidden()
		}
		domain, err := getDomain(ctx, scope, domainID)
		if err != nil {
			return err
		}
		language, err := languageOf(ctx, scope.Queries, actor)
		if err != nil {
			return err
		}
		if domain, err = s.settleDomain(ctx, scope, domain, found, asked, language); err != nil {
			return err
		}
		check.Domain = domainView(domain)
		return nil
	})
	return check, err
}

// settleDomain notes what a look at the DNS that began at asked has found. The caller holds the lock of the space and
// has read the domain behind it. A record that is there proves the domain or keeps it proven. One that is missing says
// nothing new about a domain that lets nobody in; a proven one lapses once it has been missing for domainGrace, and all
// owners hear of it by e-mail: in language if they have chosen none themselves, which is that of the owner who asked and
// empty for worker.
func (s *Service) settleDomain(ctx context.Context, scope *tenant.Scope, domain dbgen.SpaceDomain, found bool, asked time.Time, language string) (dbgen.SpaceDomain, error) {
	now := s.now()
	key := dbgen.GetSpaceDomainParams{SpaceID: domain.SpaceID, ID: domain.ID}
	switch {
	case found && domain.State != domainProven:
		proven, err := scope.Queries.ProveSpaceDomain(ctx, dbgen.ProveSpaceDomainParams{
			SpaceID: key.SpaceID, ID: key.ID, SeenAt: now, NextCheckAt: now.Add(domainCheckInterval),
		})
		if err != nil {
			return domain, fmt.Errorf("prove domain: %w", err)
		}
		if err := recordDomain(ctx, scope, audit.DomainProven, proven, scope.Member.ID); err != nil {
			return domain, err
		}
		if err := offersChanged(ctx, scope, proven); err != nil {
			return domain, err
		}
		return proven, domainsChanged(ctx, scope)
	case found:
		seen, err := scope.Queries.SeeSpaceDomain(ctx, dbgen.SeeSpaceDomainParams{
			SpaceID: key.SpaceID, ID: key.ID, SeenAt: now, NextCheckAt: now.Add(domainCheckInterval),
		})
		if err != nil {
			return domain, fmt.Errorf("note record of domain: %w", err)
		}
		if domain.MissingSince == nil && domain.LastSeenAt != nil && now.Sub(*domain.LastSeenAt) < domainUnseen {
			// Every day the same: no reason for the settings of an owner to load again.
			return seen, nil
		}
		return seen, domainsChanged(ctx, scope)
	case domain.State != domainProven, domain.LastSeenAt != nil && !domain.LastSeenAt.Before(asked):
		// The second: somebody else asked meanwhile and found the record, so this answer is out of date.
		return domain, nil
	}
	since := now
	if domain.MissingSince != nil {
		since = *domain.MissingSince
	}
	if lapses := since.Add(domainGrace); now.Before(lapses) {
		next := now.Add(domainCheckInterval)
		if lapses.Before(next) {
			next = lapses
		}
		missed, err := scope.Queries.MissSpaceDomain(ctx, dbgen.MissSpaceDomainParams{
			SpaceID: key.SpaceID, ID: key.ID, MissingSince: since, NextCheckAt: next,
		})
		if err != nil {
			return domain, fmt.Errorf("note missing record of domain: %w", err)
		}
		if domain.MissingSince != nil {
			return missed, nil
		}
		return missed, domainsChanged(ctx, scope)
	}
	lapsed, err := scope.Queries.LapseSpaceDomain(ctx, dbgen.LapseSpaceDomainParams(key))
	if err != nil {
		return domain, fmt.Errorf("let domain lapse: %w", err)
	}
	// Whoever asked has not done this: the entry names nobody.
	if err := recordDomain(ctx, scope, audit.DomainLapsed, lapsed, uuid.Nil); err != nil {
		return domain, err
	}
	if err := offersChanged(ctx, scope, lapsed); err != nil {
		return domain, err
	}
	if err := s.queueOwnerNotices(ctx, scope, OwnerNoticeArgs{Notice: NoticeDomainLapsed, Domain: lapsed.ID, Language: language}, nil); err != nil {
		return domain, err
	}
	return lapsed, domainsChanged(ctx, scope)
}

type joinableCursor struct {
	ID uuid.UUID `json:"i"`
}

// ListJoinableSpaces returns a page of the spaces that the domain of the account's address opens to it: what the space
// switcher offers next to the open invitations.
func (s *Service) ListJoinableSpaces(ctx context.Context, actor Actor, cursor *string, limit *int) (openapi.JoinableSpaceList, error) {
	var list openapi.JoinableSpaceList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position joinableCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		list = openapi.JoinableSpaceList{Items: []openapi.JoinableSpace{}}
		rows, err := work.Queries.ListJoinableSpaces(ctx, dbgen.ListJoinableSpacesParams{AfterID: position.ID, MaxRows: int32(size + 1)})
		if err != nil {
			return fmt.Errorf("list joinable spaces: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			space := openapi.InvitedSpace{Name: row.Name, Icon: row.Icon}
			if row.IconImageID != uuid.Nil {
				address := urls.JoinableSpaceIcon(row.SpaceID.String(), row.IconImageID.String())
				space.IconUrl = &address
			}
			list.Items = append(list.Items, openapi.JoinableSpace{Id: row.SpaceID, Space: space})
		}
		if more {
			if list.NextCursor, err = page.Encode(joinableCursor{ID: rows[len(rows)-1].SpaceID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// JoinableSpaceIcon returns the picture of a space for whoever ListJoinableSpaces offers it to.
func (s *Service) JoinableSpaceIcon(ctx context.Context, actor Actor, spaceID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		row, err := work.Queries.GetJoinableSpaceIcon(ctx, spaceID)
		picture, err = pictureOf(row.ID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}

// offeredThrough returns the domain through which the account of the transaction is offered the space. Whoever is not
// offered it gets not_found: the answer does not tell a space that is not there from one that is.
func offeredThrough(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID) (string, error) {
	domain, err := queries.GetJoinableSpace(ctx, spaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", apierror.NotFound()
	}
	if err != nil {
		return "", fmt.Errorf("check offer of space: %w", err)
	}
	return domain, nil
}

// Join makes the account a member of a space that the domain of its address opens to it.
func (s *Service) Join(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.InvitationAcceptance, error) {
	var acceptance openapi.InvitationAcceptance
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		queries := work.Queries
		// From here on neither the address of the account nor the number of its spaces changes.
		account, err := lockAccount(ctx, queries, actor.AccountID)
		if err != nil {
			return err
		}
		// Before the space is entered and locked: whoever is not offered it waits for nothing there, and so does not learn
		// from the time it takes that it exists.
		if _, err := offeredThrough(ctx, queries, spaceID); err != nil {
			return err
		}
		if err := tenant.Enter(ctx, work.Tx, spaceID); err != nil {
			return err
		}
		space, err := queries.LockSpace(ctx, spaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock space to join: %w", err)
		}
		change := chat.Change{Tx: work.Tx, Queries: queries, Outbox: work.Outbox, SpaceID: spaceID}
		if err := s.channels.MemberJoining(ctx, change); err != nil {
			return err
		}
		// Again behind the lock: the domain may have lapsed or gone meanwhile, the space been deleted, or the account have
		// come in on another device.
		domain, err := offeredThrough(ctx, queries, spaceID)
		if err != nil {
			return err
		}
		if account.Name == "" {
			return apierror.NameRequired()
		}
		if err := checkMembershipLimit(ctx, queries); err != nil {
			return err
		}
		viewer := authz.Member{SpaceID: spaceID, AccountID: account.ID, Role: authz.RoleMember}
		if viewer.ID, err = s.newMembership(ctx, change, account.ID, viewer.Role, nil); err != nil {
			return err
		}
		err = audit.Record(ctx, queries, spaceID, audit.Event{
			Action:     audit.MemberJoined,
			Actor:      viewer.ID,
			TargetType: audit.TargetMember,
			Target:     viewer.ID,
			Data:       map[string]any{"domain": domain, "role": string(viewer.Role)},
		})
		if err != nil {
			return err
		}
		change.Actor = viewer.ID
		if err := s.channels.MemberJoined(ctx, change, viewer.ID); err != nil {
			return err
		}
		if err := membersChanged(ctx, queries, work.Outbox, spaceID, viewer.ID); err != nil {
			return err
		}
		membershipsChanged(work.Outbox, &account.ID)
		// The other devices of the account offer the space no longer.
		work.Outbox.Emit(events.ToAccount(account.ID), openapi.InvitationsChangedEvent{Type: openapi.InvitationsChanged})
		member, err := loadMember(ctx, queries, viewer, spaceID, viewer.ID)
		if err != nil {
			return err
		}
		acceptance = openapi.InvitationAcceptance{Space: spaceView(space, viewer), Member: member}
		return nil
	})
	return acceptance, err
}
