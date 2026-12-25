//go:build integration

package db

// AssertRestricted is AssertRestrictedRole for a login other than AppRole.
var AssertRestricted = assertRestrictedRole

// Occupy holds the connection of the probe as a Ping that is under way does, until free is called.
func (p *Probe) Occupy() (free func()) {
	p.turn <- struct{}{}
	return func() { <-p.turn }
}
