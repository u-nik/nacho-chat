package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Settings of the web client that a person keeps with their account for all of their devices, such as their own
// keyboard shortcuts once they sync them (docs/specification.md 3.16). The server stores a value without reading it:
// it only checks that it is JSON and how large it is.

const (
	// MaxClientSettingBytes bounds the value of one key, written without spaces.
	MaxClientSettingBytes = 16 << 10
	// MaxClientSettingsPerAccount bounds the keys of one account.
	MaxClientSettingsPerAccount = 20
)

// clientSettingKey is what the API description allows as a key (ClientSettingKey).
var clientSettingKey = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

func checkClientSettingKey(key string) error {
	if !clientSettingKey.MatchString(key) {
		return apierror.InvalidRequest("key is invalid")
	}
	return nil
}

func clientSettingView(key string, value []byte, version int32, updatedAt time.Time) openapi.ClientSetting {
	tag := etag.Of(version)
	return openapi.ClientSetting{Key: key, Value: json.RawMessage(value), Etag: &tag, UpdatedAt: &updatedAt}
}

// ClientSetting returns what the account keeps under key; a key under which nothing is stored has neither a value
// nor an ETag.
func (s *Service) ClientSetting(ctx context.Context, accountID uuid.UUID, key string) (openapi.ClientSetting, error) {
	if err := checkClientSettingKey(key); err != nil {
		return openapi.ClientSetting{}, err
	}
	row, err := s.queries.GetClientSetting(ctx, dbgen.GetClientSettingParams{AccountID: accountID, Key: key})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.ClientSetting{Key: key, Value: json.RawMessage("null")}, nil
	}
	if err != nil {
		return openapi.ClientSetting{}, fmt.Errorf("load client setting: %w", err)
	}
	return clientSettingView(row.Key, row.Value, row.Version, row.UpdatedAt), nil
}

// PutClientSetting stores value under key. The first value of a key comes without If-Match; every later one needs
// the ETag that was read, as a form that saves a whole record does.
func (s *Service) PutClientSetting(ctx context.Context, accountID uuid.UUID, key string, ifMatch *string, body openapi.ClientSettingUpdate) (openapi.ClientSetting, error) {
	if err := checkClientSettingKey(key); err != nil {
		return openapi.ClientSetting{}, err
	}
	fields := &validate.Fields{}
	var value bytes.Buffer
	switch {
	case len(body.Value) == 0:
		fields.Add("value", apierror.FieldRequired)
	case !utf8.Valid(body.Value):
		// The decoder lets bytes through that are no UTF-8; PostgreSQL would refuse them.
		fields.Add("value", apierror.FieldInvalid)
	case json.Compact(&value, body.Value) != nil:
		// The body was read as JSON already; this cannot happen to a value that came through it.
		fields.Add("value", apierror.FieldInvalid)
	case value.Len() > MaxClientSettingBytes:
		fields.Add("value", apierror.FieldTooLong)
	}
	if err := fields.Err(); err != nil {
		return openapi.ClientSetting{}, err
	}
	if ifMatch == nil {
		return s.insertClientSetting(ctx, accountID, key, value.Bytes())
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.ClientSetting{}, err
	}
	var setting openapi.ClientSetting
	err = s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		current, err := work.Queries.GetClientSetting(ctx, dbgen.GetClientSettingParams{AccountID: accountID, Key: key})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("load client setting: %w", err)
		}
		if current.Version != version {
			return apierror.PreconditionFailed()
		}
		// A change that changes nothing keeps the version (docs/specification.md 5.7): another device that read it
		// can still write. Both values are written without spaces, so their bytes compare.
		if bytes.Equal(current.Value, value.Bytes()) {
			setting = clientSettingView(current.Key, current.Value, current.Version, current.UpdatedAt)
			return nil
		}
		row, err := work.Queries.UpdateClientSetting(ctx, dbgen.UpdateClientSettingParams{
			AccountID: accountID, Key: key, Value: value.Bytes(), Version: version,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.PreconditionFailed()
		}
		if err != nil {
			return fmt.Errorf("update client setting: %w", err)
		}
		setting = clientSettingView(row.Key, row.Value, row.Version, row.UpdatedAt)
		return nil
	})
	return setting, err
}

// insertClientSetting stores the first value of a key. A key that has one already wants the ETag that was read.
func (s *Service) insertClientSetting(ctx context.Context, accountID uuid.UUID, key string, value []byte) (openapi.ClientSetting, error) {
	var setting openapi.ClientSetting
	err := s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		// The lock also keeps a second request for the same key out until this one has stored it.
		if _, err := work.Queries.LockAccountSettings(ctx, accountID); errors.Is(err, pgx.ErrNoRows) {
			// Its deletion has begun: the account is signed out.
			return apierror.Unauthenticated()
		} else if err != nil {
			return fmt.Errorf("lock account: %w", err)
		}
		if _, err := work.Queries.GetClientSetting(ctx, dbgen.GetClientSettingParams{AccountID: accountID, Key: key}); err == nil {
			return apierror.PreconditionRequired()
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("load client setting: %w", err)
		}
		count, err := work.Queries.CountClientSettings(ctx, accountID)
		if err != nil {
			return fmt.Errorf("count client settings: %w", err)
		}
		if count >= MaxClientSettingsPerAccount {
			return apierror.LimitReached("too many client settings")
		}
		row, err := work.Queries.InsertClientSetting(ctx, dbgen.InsertClientSettingParams{AccountID: accountID, Key: key, Value: value})
		if err != nil {
			return fmt.Errorf("insert client setting: %w", err)
		}
		setting = clientSettingView(row.Key, row.Value, row.Version, row.UpdatedAt)
		return nil
	})
	return setting, err
}
