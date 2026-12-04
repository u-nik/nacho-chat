//go:build integration

package db

// AssertRestricted is AssertRestrictedRole for a login other than AppRole.
var AssertRestricted = assertRestrictedRole
