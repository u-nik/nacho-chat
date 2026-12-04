// Package buildinfo holds the identifier of the running build.
package buildinfo

// Build is set at link time (-ldflags "-X …/buildinfo.Build=…"). Server and web client of one image carry
// the same value; the client reloads itself when it sees another one.
var Build = "dev"
