package spaces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// DomainCheckInterval is how often worker looks which proven domains are due: each is once a day
	// (domainCheckInterval).
	DomainCheckInterval = 10 * time.Minute
	// A run checks at most a batch, domainLookups of them at once; whatever is left is due again in the next one. With
	// every name server silent, a batch takes about a minute.
	domainCheckBatch   = 200
	domainLookups      = 16
	domainCheckTimeout = 2 * time.Minute
	// maxUnansweredNamed bounds how many domains without an answer the log names in one run.
	maxUnansweredNamed = 10
)

// DomainCheckArgs looks for the records of the proven domains that are due. The job is periodic and carries nothing.
type DomainCheckArgs struct{}

func (DomainCheckArgs) Kind() string { return "space_domain_check" }

func (DomainCheckArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type DomainCheckWorker struct {
	river.WorkerDefaults[DomainCheckArgs]
	service *Service
}

func NewDomainCheckWorker(service *Service) *DomainCheckWorker {
	return &DomainCheckWorker{service: service}
}

func (w *DomainCheckWorker) Timeout(*river.Job[DomainCheckArgs]) time.Duration {
	return domainCheckTimeout
}

// dueDomain is a domain whose record worker looks for, and what the DNS said.
type dueDomain struct {
	spaceID, id   uuid.UUID
	domain, value string
	asked         time.Time
	found         bool
	// err means that there was no answer.
	err error
}

// Work reads the domains that are due, asks the DNS about all of them outside of any transaction, and then notes what it
// said, one after the other: the lookups wait for name servers, and the job holds one connection to the database at most.
func (w *DomainCheckWorker) Work(ctx context.Context, _ *river.Job[DomainCheckArgs]) error {
	s := w.service
	var rows []dbgen.SpaceDomainsDueRow
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		rows, err = queries.SpaceDomainsDue(ctx, domainCheckBatch)
		return err
	})
	if err != nil {
		return fmt.Errorf("list domains due: %w", err)
	}
	var failed []error
	due := make([]*dueDomain, 0, len(rows))
	for _, row := range rows {
		domain, err := s.dueDomain(ctx, row.SpaceID, row.DomainID)
		if err != nil {
			failed = append(failed, fmt.Errorf("read domain %s: %w", row.DomainID, err))
			continue
		}
		if domain != nil {
			due = append(due, domain)
		}
	}
	var lookups errgroup.Group
	lookups.SetLimit(domainLookups)
	for _, domain := range due {
		lookups.Go(func() error {
			domain.asked = s.now()
			domain.found, domain.err = s.domains.proof.Holds(ctx, domain.domain, domain.value)
			return nil
		})
	}
	_ = lookups.Wait()
	var unanswered []string
	for i, domain := range due {
		if ctx.Err() != nil {
			// Timed out or shutting down: a lookup that was broken off says nothing. The next run takes what is left.
			failed = append(failed, fmt.Errorf("stopped with %d domains left: %w", len(due)-i, ctx.Err()))
			break
		}
		if domain.err != nil {
			unanswered = append(unanswered, domain.id.String())
		}
		if err := s.noteCheck(ctx, domain); err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
			// A domain that cannot be noted holds up none of the others; the job fails afterwards, and the next run tries
			// again.
			failed = append(failed, fmt.Errorf("note check of domain %s: %w", domain.id, err))
		}
	}
	if len(unanswered) > 0 {
		// By their IDs: whoever runs the installation sees whether it is always the same ones.
		slog.WarnContext(ctx, "records of domains not looked up", "count", len(unanswered), "of", len(due),
			"domainIds", unanswered[:min(len(unanswered), maxUnansweredNamed)])
	}
	return errors.Join(failed...)
}

// dueDomain returns the domain to ask about, nil if it is no longer due: removed, lapsed or checked by an owner since the
// list was read, or its space is gone or not in use.
func (s *Service) dueDomain(ctx context.Context, spaceID, domainID uuid.UUID) (*dueDomain, error) {
	var due *dueDomain
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		due = nil
		domain, err := scope.Queries.GetSpaceDomain(ctx, dbgen.GetSpaceDomainParams{SpaceID: spaceID, ID: domainID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if domain.NextCheckAt != nil && !domain.NextCheckAt.After(s.now()) && tenant.InUse(scope.Space) {
			due = &dueDomain{spaceID: spaceID, id: domainID, domain: domain.Domain, value: domain.Value}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil, nil
	}
	return due, err
}

// noteCheck writes down what the DNS said about a domain. No answer is no missing record: worker asks again soon, and
// until then nothing changes.
func (s *Service) noteCheck(ctx context.Context, due *dueDomain) error {
	return s.tenants.InSpaceAsSystem(ctx, due.spaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !tenant.InUse(scope.Space) {
			// Deleted or suspended meanwhile. Once it is back, the domain is due again.
			return nil
		}
		if due.err != nil {
			return scope.Queries.PostponeSpaceDomainCheck(ctx, dbgen.PostponeSpaceDomainCheckParams{
				SpaceID: due.spaceID, ID: due.id, NextCheckAt: s.now().Add(domainRetry),
			})
		}
		domain, err := scope.Queries.GetSpaceDomain(ctx, dbgen.GetSpaceDomainParams{SpaceID: due.spaceID, ID: due.id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if domain.State != domainProven {
			// Lapsed meanwhile, through the check of an owner: it is theirs to prove again.
			return nil
		}
		_, err = s.settleDomain(ctx, scope, domain, due.found, due.asked, "")
		return err
	})
}
