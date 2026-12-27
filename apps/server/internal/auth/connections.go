package auth

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A person lets an application, such as the assistant they use, act in Nacho as them (docs/specification.md 3.30,
// 5.3): in the Spaces they choose, reading or also writing. The application gets a connection of its own, never the
// person's session: a code that only the person's confirmation makes, and for it tokens that hold for the MCP endpoint
// alone. The exchange is OAuth 2.1, the authorization code with PKCE; the application proves itself with nothing else.

const (
	// connectionCodeLifetime is how long the code holds that a confirmation makes.
	connectionCodeLifetime = 2 * time.Minute
	// AccessTokenLifetime is how long an application uses a token before it exchanges its refresh token.
	AccessTokenLifetime = time.Hour
	// connectionIdle ends a connection nobody used, connectionMax every connection.
	connectionIdle = 30 * 24 * time.Hour
	connectionMax  = 90 * 24 * time.Hour
	// maxConnections is how many connections an account has at once.
	maxConnections = 50

	tokenKindAccess  = "access"
	tokenKindRefresh = "refresh"
)

// The rights a person gives an application: to read, or to read and write.
var (
	connectionReads  = []string{"spaces:read", "conversations:read", "members:read", "messages:read"}
	connectionWrites = []string{"messages:write", "reactions:write", "conversations:write"}
)

// ConnectionScopes are all the scopes an application can have.
func ConnectionScopes() []string {
	return append(slices.Clone(connectionReads), connectionWrites...)
}

// mayWrite reports whether scopes let an application write as well as read.
func mayWrite(scopes []string) bool {
	return slices.ContainsFunc(scopes, func(scope string) bool { return slices.Contains(connectionWrites, scope) })
}

var (
	// ErrInvalidGrant means that a code or a refresh token does not hold: unknown, used, expired, or not this
	// application's, or that what came with a code does not fit it.
	ErrInvalidGrant = errors.New("auth: code or token does not hold")
	// ErrInvalidTarget means that the application asked for access to something other than the MCP endpoint.
	ErrInvalidTarget = errors.New("auth: tokens hold only for the mcp endpoint")
	// ErrNoSpaceChosen means that none of the Spaces chosen is open to applications for the person.
	ErrNoSpaceChosen = errors.New("auth: no space chosen that is open to applications")
	// ErrPasswordRequired means that the person has to enter their password and entered none.
	ErrPasswordRequired = errors.New("auth: the password is required")
	// ErrNoConnection means that the account has no such connection, or has it no more.
	ErrNoConnection = errors.New("auth: no such connected application")
	// ErrTooManyConnections means that the account has maxConnections already, codes not exchanged yet included.
	ErrTooManyConnections = errors.New("auth: too many connected applications")
)

// ConnectionReadScopes are the scopes every application has: to read.
func ConnectionReadScopes() []string {
	return slices.Clone(connectionReads)
}

// Connection is a connected application that authenticated a request at the MCP endpoint.
type Connection struct {
	ID uuid.UUID
	// AccountID is the person the application acts as.
	AccountID uuid.UUID
	// Application and Host are what the person confirmed: the name of the application and the host its identity comes
	// from, empty for one the installation named.
	Application, Host string
	Scopes            []string
	CreatedAt         time.Time
	// LastUsedAt is the hour of the last use as the lookup found it; nil for a connection never used.
	LastUsedAt *time.Time
}

// Allows reports whether the person gave the application the scope.
func (c Connection) Allows(scope string) bool {
	return slices.Contains(c.Scopes, scope)
}

// Connections are the applications people connected.
type Connections struct {
	tenants *tenant.Tenants
	builtIn *BuiltIn
	now     func() time.Time
}

// NewConnections returns the connections of an installation; builtIn confirms who allows one.
func NewConnections(tenants *tenant.Tenants, builtIn *BuiltIn) *Connections {
	return &Connections{tenants: tenants, builtIn: builtIn, now: time.Now}
}

// ConnectableSpace is a Space of a person as the page shows it that asks what an application may reach.
type ConnectableSpace struct {
	Space dbgen.Space
	// Open says that the person may let applications in: the Space allows it, and they are no guest there.
	Open bool
	// Guest says that they are a guest.
	Guest bool
}

func connectable(rows []dbgen.ListSpacesForConnectionRow) []ConnectableSpace {
	spaces := make([]ConnectableSpace, 0, len(rows))
	for _, row := range rows {
		spaces = append(spaces, connectableSpace(row.Space, row.MemberRole))
	}
	return spaces
}

func connectableSpace(space dbgen.Space, role string) ConnectableSpace {
	// Whether the space lets applications in is no permission, so a role of the space makes no difference.
	member := authz.Member{}.As(authz.BuiltIn(authz.Role(role)), tenant.SettingsOf(space))
	return ConnectableSpace{
		Space: space,
		Open:  member.CanConnectApps(),
		Guest: member.Role() == authz.RoleGuest,
	}
}

// Spaces returns the Spaces of a person, each with whether an application may be let in.
func (c *Connections) Spaces(ctx context.Context, accountID uuid.UUID) ([]ConnectableSpace, error) {
	var spaces []ConnectableSpace
	err := c.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		rows, err := work.Queries.ListSpacesForConnection(ctx, &accountID)
		if err != nil {
			return fmt.Errorf("list spaces for a connection: %w", err)
		}
		spaces = connectable(rows)
		return nil
	})
	return spaces, err
}

// Consent is what a person confirms: which application, where the browser goes with the code, and what they allow.
type Consent struct {
	Application Application
	RedirectURI string
	Resource    string
	// Challenge is the SHA-256 of the application's verifier, as unpadded base64url.
	Challenge string
	SpaceIDs  []uuid.UUID
	// Write lets the application write as well as read.
	Write bool
}

// Allow makes the code for a connection, once the person has confirmed with their password or by having signed in within
// the last ten minutes. Nothing else makes one. ErrNoSession means that the session ended in the meantime.
func (c *Connections) Allow(ctx context.Context, identity Identity, consent Consent, password string) (string, error) {
	challenge, ok := challengeBytes(consent.Challenge)
	if !ok {
		return "", ErrInvalidGrant
	}
	checked, err := c.builtIn.confirmPerson(ctx, identity.AccountID, identity.SessionID, password)
	if err != nil {
		return "", err
	}
	scopes := slices.Clone(connectionReads)
	if consent.Write {
		scopes = ConnectionScopes()
	}
	code, hash := secret.NewToken()
	err = c.tenants.AsAccount(ctx, identity.AccountID, func(work *tenant.Account) error {
		// A reset of the password that came first has ended the session; one that comes later finds the code and ends it.
		if _, err := work.Queries.HoldAccount(ctx, identity.AccountID); errors.Is(err, pgx.ErrNoRows) {
			return ErrNoSession
		} else if err != nil {
			return fmt.Errorf("hold account: %w", err)
		}
		// A new password set in this very session keeps the session: what the old one confirmed does not hold any more.
		if checked != "" {
			if err := c.builtIn.stillCheckedBy(ctx, work.Queries, identity.AccountID, checked); err != nil {
				return err
			}
		}
		session, err := work.Queries.GetSessionSignIn(ctx, dbgen.GetSessionSignInParams{ID: identity.SessionID, AccountID: identity.AccountID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNoSession
		}
		if err != nil {
			return fmt.Errorf("load session: %w", err)
		}
		chosen, err := openSpaces(ctx, work.Queries, identity.AccountID, consent.SpaceIDs)
		if err != nil {
			return err
		}
		// Every Space the person chose, or none: they allow what the page showed them.
		if len(chosen) == 0 || len(chosen) != len(unique(consent.SpaceIDs)) {
			return ErrNoSpaceChosen
		}
		count, err := work.Queries.CountAppConnections(ctx, identity.AccountID)
		if err != nil {
			return fmt.Errorf("count connections: %w", err)
		}
		if count >= maxConnections {
			return ErrTooManyConnections
		}
		err = work.Queries.CreateAppConnectionCode(ctx, dbgen.CreateAppConnectionCodeParams{
			CodeHash: hash, AccountID: identity.AccountID, ClientID: consent.Application.ClientID,
			Application: consent.Application.Name, Host: consent.Application.Host,
			RedirectUri: consent.RedirectURI, Resource: consent.Resource, Challenge: challenge, Scopes: scopes,
			SpaceIds: chosen, IdentityProvider: session.IdentityProvider, ExpiresAt: c.now().Add(connectionCodeLifetime),
		})
		if err != nil {
			return fmt.Errorf("store code of a connection: %w", err)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return code, nil
}

func unique(ids []uuid.UUID) []uuid.UUID {
	ids = slices.Clone(ids)
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	return slices.Compact(ids)
}

// openSpaces returns those of ids the person may let an application into at the moment.
func openSpaces(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, ids []uuid.UUID) ([]uuid.UUID, error) {
	rows, err := queries.ListSpacesForConnection(ctx, &accountID)
	if err != nil {
		return nil, fmt.Errorf("list spaces for a connection: %w", err)
	}
	var open []uuid.UUID
	for _, space := range connectable(rows) {
		if space.Open && slices.Contains(ids, space.Space.ID) {
			open = append(open, space.Space.ID)
		}
	}
	return open, nil
}

// reach is a Space a connection reaches and who the person is there.
type reach struct {
	space, member uuid.UUID
}

// hold keeps the person in spaces until the transaction ends, and leaves out those they have left since they allowed the
// application there, also where they are back. The transaction is then in the last of them.
func hold(ctx context.Context, work *tenant.Account, accountID uuid.UUID, spaces []uuid.UUID, allowedAt time.Time) ([]reach, error) {
	var reached []reach
	for _, spaceID := range unique(spaces) {
		if err := tenant.Enter(ctx, work.Tx, spaceID); err != nil {
			return nil, err
		}
		member, err := work.Queries.HoldActiveMembership(ctx, dbgen.HoldActiveMembershipParams{SpaceID: spaceID, AccountID: &accountID, AllowedAt: allowedAt})
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("hold membership: %w", err)
		}
		reached = append(reached, reach{space: spaceID, member: member})
	}
	return reached, nil
}

// ConnectionTokens are what an application gets for a code or a refresh token.
type ConnectionTokens struct {
	Access string
	// ExpiresIn is how long the access token holds.
	ExpiresIn time.Duration
	Refresh   string
	Scopes    []string
}

// Exchange makes the connection for a code: once, for the application and the return address it was made for, with the
// verifier of its challenge. The first attempt uses the code up, whatever it brings; one that comes after a connection
// was made ends that connection, because somebody else then has the code as well. resource may be empty: the code is
// bound to the endpoint already.
func (c *Connections) Exchange(ctx context.Context, code, clientID, redirectURI, resource, verifier string) (ConnectionTokens, error) {
	hash, ok := secret.HashToken(code)
	if !ok {
		return ConnectionTokens{}, ErrInvalidGrant
	}
	accountID, found, err := c.accountOfCode(ctx, hash)
	if err != nil {
		return ConnectionTokens{}, err
	}
	if !found {
		return ConnectionTokens{}, c.codeReused(ctx, hash)
	}
	var tokens ConnectionTokens
	refused := ErrInvalidGrant
	taken := false
	err = c.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		tokens, refused, taken = ConnectionTokens{}, ErrInvalidGrant, false
		// The account first, then the code: the order in which a reset of the password locks them.
		if _, err := work.Queries.HoldAccount(ctx, accountID); errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return fmt.Errorf("hold account: %w", err)
		}
		row, err := work.Queries.TakeAppConnectionCode(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("take code of a connection: %w", err)
		}
		// From here on the transaction commits also where it refuses: the code is used up.
		taken = true
		sum := sha256.Sum256([]byte(verifier))
		if !c.now().Before(row.ExpiresAt) || row.ClientID != clientID || row.RedirectUri != redirectURI ||
			!verifierPattern.MatchString(verifier) || subtle.ConstantTimeCompare(sum[:], row.Challenge) != 1 {
			return nil
		}
		if resource != "" && resource != row.Resource {
			refused = ErrInvalidTarget
			return nil
		}
		spaces, err := openSpaces(ctx, work.Queries, accountID, row.SpaceIds)
		if err != nil {
			return err
		}
		reached, err := hold(ctx, work, accountID, spaces, row.CreatedAt)
		if err != nil {
			return err
		}
		if len(reached) == 0 {
			return nil
		}
		tokens, err = c.connect(ctx, work, row, reached)
		if err != nil {
			return err
		}
		refused = nil
		return nil
	})
	if err != nil {
		return ConnectionTokens{}, err
	}
	if !taken {
		// Another request took the code since it was looked up.
		return ConnectionTokens{}, c.codeReused(ctx, hash)
	}
	return tokens, refused
}

func (c *Connections) accountOfCode(ctx context.Context, hash []byte) (accountID uuid.UUID, found bool, err error) {
	err = c.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		accountID, found = uuid.Nil, false
		row, err := queries.PeekAppConnectionCode(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("look up code of a connection: %w", err)
		}
		accountID, found = row.AccountID, true
		return nil
	})
	return accountID, found, err
}

// codeReused ends the connection that was made from a code, if there is one, and returns what the attempt gets.
func (c *Connections) codeReused(ctx context.Context, hash []byte) error {
	err := c.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		connection, err := queries.AppConnectionOfCode(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("look up connection of a code: %w", err)
		}
		return endConnection(ctx, queries, connection.AccountID, connection.ID, audit.ConnectionReused, false)
	})
	if err != nil {
		return err
	}
	return ErrInvalidGrant
}

// connect makes the connection a code stands for, notes it in the audit log of each Space, and returns its tokens.
func (c *Connections) connect(ctx context.Context, work *tenant.Account, code dbgen.AppConnectionCode, spaces []reach) (ConnectionTokens, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return ConnectionTokens{}, err
	}
	now := c.now()
	err = work.Queries.CreateAppConnection(ctx, dbgen.CreateAppConnectionParams{
		ID: id, AccountID: code.AccountID, ClientID: code.ClientID, Application: code.Application, Host: code.Host,
		Scopes: code.Scopes, IdentityProvider: code.IdentityProvider, CodeHash: code.CodeHash,
		CreatedAt: now, ExpiresAt: now.Add(connectionIdle),
	})
	if err != nil {
		return ConnectionTokens{}, fmt.Errorf("store connection: %w", err)
	}
	writes := mayWrite(code.Scopes)
	for _, in := range spaces {
		err := work.Queries.AddAppConnectionSpace(ctx, dbgen.AddAppConnectionSpaceParams{SpaceID: in.space, ConnectionID: id, AccountID: code.AccountID})
		if err != nil {
			return ConnectionTokens{}, fmt.Errorf("store space of a connection: %w", err)
		}
		// The person is an active member of the Space (hold); only its audit log is written there.
		if err := tenant.Enter(ctx, work.Tx, in.space); err != nil {
			return ConnectionTokens{}, err
		}
		err = audit.Record(ctx, work.Queries, in.space, audit.Event{
			Action: audit.ConnectionCreated, Actor: in.member, TargetType: audit.TargetConnection, Target: id,
			Data: map[string]any{"member": in.member, "application": code.Application, "host": code.Host, "write": writes},
		})
		if err != nil {
			return ConnectionTokens{}, err
		}
	}
	return c.issue(ctx, work.Queries, code.AccountID, id, now, now.Add(connectionIdle), code.Scopes)
}

// issue makes the tokens of a connection: one to use, which holds until expiresAt at most, the end the connection has if
// nobody uses it, and one to exchange for the next two.
func (c *Connections) issue(ctx context.Context, queries *dbgen.Queries, accountID, connectionID uuid.UUID, connectedAt, expiresAt time.Time, scopes []string) (ConnectionTokens, error) {
	access, accessHash := secret.NewConnectionToken()
	refresh, refreshHash := secret.NewConnectionToken()
	now, ends := c.now(), connectedAt.Add(connectionMax)
	accessEnds := earlier(now.Add(AccessTokenLifetime), earlier(expiresAt, ends))
	for _, token := range []dbgen.CreateAppConnectionTokenParams{
		{TokenHash: accessHash, Kind: tokenKindAccess, ExpiresAt: accessEnds},
		{TokenHash: refreshHash, Kind: tokenKindRefresh, ExpiresAt: ends},
	} {
		token.ConnectionID, token.AccountID = connectionID, accountID
		if err := queries.CreateAppConnectionToken(ctx, token); err != nil {
			return ConnectionTokens{}, fmt.Errorf("store token of a connection: %w", err)
		}
	}
	return ConnectionTokens{Access: access, ExpiresIn: accessEnds.Sub(now), Refresh: refresh, Scopes: scopes}, nil
}

func earlier(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// presented returns the token a value is, before its account is known; ErrInvalidGrant if it does not hold.
func (c *Connections) presented(ctx context.Context, value string) (dbgen.AppConnectionToken, error) {
	hash, ok := secret.HashConnectionToken(value)
	if !ok {
		return dbgen.AppConnectionToken{}, ErrInvalidGrant
	}
	var token dbgen.AppConnectionToken
	err := c.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		token, err = queries.PeekAppConnectionToken(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidGrant
		}
		if err != nil {
			return fmt.Errorf("look up token of a connection: %w", err)
		}
		return nil
	})
	return token, err
}

// Lookup returns the connection an access token belongs to; ErrNoToken if the token does not hold, and also for a
// refresh token, which only gets the next pair. It writes nothing. Which Spaces the connection reaches is for the
// transaction to check that works in one (tenant.Application).
func (c *Connections) Lookup(ctx context.Context, value string) (Connection, error) {
	token, err := c.presented(ctx, value)
	if errors.Is(err, ErrInvalidGrant) || (err == nil && token.Kind != tokenKindAccess) {
		return Connection{}, ErrNoToken
	}
	if err != nil {
		return Connection{}, err
	}
	var connection Connection
	err = c.tenants.AsAccount(ctx, token.AccountID, func(work *tenant.Account) error {
		row, err := work.Queries.GetAppConnection(ctx, dbgen.GetAppConnectionParams{AccountID: token.AccountID, ID: token.ConnectionID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNoToken
		}
		if err != nil {
			return fmt.Errorf("load connection: %w", err)
		}
		connection = Connection{
			ID: row.ID, AccountID: row.AccountID, Application: row.Application, Host: row.Host, Scopes: row.Scopes,
			CreatedAt: row.CreatedAt, LastUsedAt: row.LastUsedAt,
		}
		return nil
	})
	return connection, err
}

// Touch notes that the connection was used in this hour, unless that is noted already, and with it that it holds on for
// the next 30 days, up to its last one.
func (c *Connections) Touch(ctx context.Context, connection Connection) error {
	now := c.now()
	hour := now.Truncate(time.Hour)
	if connection.LastUsedAt != nil && !connection.LastUsedAt.Before(hour) {
		return nil
	}
	return c.tenants.AsAccount(ctx, connection.AccountID, func(work *tenant.Account) error {
		err := work.Queries.TouchAppConnection(ctx, dbgen.TouchAppConnectionParams{
			AccountID: connection.AccountID, ID: connection.ID, Hour: hour,
			ExpiresAt: earlier(now.Add(connectionIdle), connection.CreatedAt.Add(connectionMax)),
		})
		if err != nil {
			return fmt.Errorf("note use of connection: %w", err)
		}
		return nil
	})
}

// ConnectedApplication is a connection as the person who allowed it sees it in the settings of their account.
type ConnectedApplication struct {
	Connection
	// Write says that it may write as well as read.
	Write bool
	// ExpiresAt is when it ends if nobody uses it any more.
	ExpiresAt time.Time
	// Renews says that a use moves ExpiresAt on; no more once it has reached the last one of the connection.
	Renews bool
	// Spaces are the ones it was allowed in and the person still belongs to; it reaches those that are open.
	Spaces []ConnectableSpace
}

// List returns the connections of an account that have not ended, the newest first.
func (c *Connections) List(ctx context.Context, accountID uuid.UUID) ([]ConnectedApplication, error) {
	var applications []ConnectedApplication
	err := c.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		applications = []ConnectedApplication{}
		rows, err := work.Queries.ListAppConnections(ctx, accountID)
		if err != nil {
			return fmt.Errorf("list connections: %w", err)
		}
		reached, err := work.Queries.ListSpacesOfAppConnections(ctx, dbgen.ListSpacesOfAppConnectionsParams{AccountID: accountID})
		if err != nil {
			return fmt.Errorf("list spaces of connections: %w", err)
		}
		spaces := map[uuid.UUID][]ConnectableSpace{}
		for _, row := range reached {
			spaces[row.ConnectionID] = append(spaces[row.ConnectionID], connectableSpace(row.Space, row.MemberRole))
		}
		for _, row := range rows {
			applications = append(applications, ConnectedApplication{
				Connection: Connection{
					ID: row.ID, AccountID: accountID, Application: row.Application, Host: row.Host, Scopes: row.Scopes,
					CreatedAt: row.CreatedAt, LastUsedAt: row.LastUsedAt,
				},
				Write: mayWrite(row.Scopes), ExpiresAt: row.ExpiresAt, Renews: row.ExpiresAt.Before(row.CreatedAt.Add(connectionMax)),
				Spaces: spaces[row.ID],
			})
		}
		return nil
	})
	return applications, err
}

// Disconnect ends a connection of an account because the person says so: with the next request, its tokens hold no more.
// ErrNoConnection means that there is none.
func (c *Connections) Disconnect(ctx context.Context, accountID, connectionID uuid.UUID) error {
	return c.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		// One that has run out ended by itself, although its row may still wait for the job that removes it.
		_, err := work.Queries.LockAppConnection(ctx, dbgen.LockAppConnectionParams{AccountID: accountID, ID: connectionID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNoConnection
		}
		if err != nil {
			return fmt.Errorf("lock connection: %w", err)
		}
		return endConnection(ctx, work.Queries, accountID, connectionID, audit.ConnectionDisconnected, true)
	})
}

// Refresh exchanges a refresh token for a new pair. Each holds once: one that comes a second time ends the connection,
// because then somebody else has it as well, and which of the two is the application nobody can tell.
func (c *Connections) Refresh(ctx context.Context, value, clientID, resource, endpoint string) (ConnectionTokens, error) {
	if resource != "" && resource != endpoint {
		return ConnectionTokens{}, ErrInvalidTarget
	}
	token, err := c.presented(ctx, value)
	if err != nil {
		return ConnectionTokens{}, err
	}
	if token.Kind != tokenKindRefresh {
		return ConnectionTokens{}, ErrInvalidGrant
	}
	var tokens ConnectionTokens
	refused := ErrInvalidGrant
	err = c.tenants.AsAccount(ctx, token.AccountID, func(work *tenant.Account) error {
		tokens, refused = ConnectionTokens{}, ErrInvalidGrant
		connection, err := work.Queries.LockAppConnection(ctx, dbgen.LockAppConnectionParams{AccountID: token.AccountID, ID: token.ConnectionID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && connection.ClientID != clientID) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock connection: %w", err)
		}
		used, err := work.Queries.UseRefreshToken(ctx, dbgen.UseRefreshTokenParams{TokenHash: token.TokenHash, AccountID: token.AccountID})
		if err != nil {
			return fmt.Errorf("use refresh token: %w", err)
		}
		if used == 0 {
			return endConnection(ctx, work.Queries, token.AccountID, token.ConnectionID, audit.ConnectionReused, false)
		}
		tokens, err = c.issue(ctx, work.Queries, token.AccountID, token.ConnectionID, connection.CreatedAt, connection.ExpiresAt, connection.Scopes)
		if err != nil {
			return err
		}
		refused = nil
		return nil
	})
	if err != nil {
		return ConnectionTokens{}, err
	}
	return tokens, refused
}

// Revoke takes back what an application gives back: with its refresh token the connection, with an access token that
// token alone. A value that is no token of a connection, or one that no longer holds, has nothing to take back.
func (c *Connections) Revoke(ctx context.Context, value string) error {
	token, err := c.presented(ctx, value)
	if errors.Is(err, ErrInvalidGrant) {
		return nil
	}
	if err != nil {
		return err
	}
	return c.tenants.AsAccount(ctx, token.AccountID, func(work *tenant.Account) error {
		if token.Kind == tokenKindRefresh {
			return endConnection(ctx, work.Queries, token.AccountID, token.ConnectionID, audit.ConnectionRevoked, false)
		}
		err := work.Queries.DeleteAppConnectionToken(ctx, dbgen.DeleteAppConnectionTokenParams{TokenHash: token.TokenHash, AccountID: token.AccountID})
		if err != nil {
			return fmt.Errorf("remove token of a connection: %w", err)
		}
		return nil
	})
}

func endConnection(ctx context.Context, queries *dbgen.Queries, accountID, connectionID uuid.UUID, reason string, byPerson bool) error {
	_, err := queries.EndAppConnection(ctx, dbgen.EndAppConnectionParams{
		AccountID: accountID, ConnectionID: connectionID, Reason: reason, ByPerson: byPerson,
	})
	if err != nil {
		return fmt.Errorf("end connection: %w", err)
	}
	return nil
}

// endConnectionsTx ends the connections of an account in tx, with the codes nobody exchanged yet: what a new password,
// a reset, the end of all sessions and a provider that ends all of the person's do. With provider, only the ones allowed in a sign-in through it.
func endConnectionsTx(ctx context.Context, tx pgx.Tx, accountID uuid.UUID, provider *string, byPerson bool) error {
	_, err := dbgen.New(tx).EndAppConnections(ctx, dbgen.EndAppConnectionsParams{
		AccountID: accountID, Provider: provider, Reason: audit.ConnectionSecured, ByPerson: byPerson,
	})
	if err != nil {
		return fmt.Errorf("end connected applications: %w", err)
	}
	return nil
}
