// Package migrations embeds the schema migrations of the application database.
//
// Rolling updates run old and new pods side by side: a migration must not break the previous release (no
// drop, no rename, no NOT NULL without default). The contract step follows one release later.
package migrations

import "embed"

//go:embed *.sql
var Files embed.FS
