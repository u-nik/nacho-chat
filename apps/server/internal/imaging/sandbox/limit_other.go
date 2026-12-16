//go:build !linux

package sandbox

// limitAddressSpace limits nothing outside Linux, where the server runs only for development: the child
// keeps the runtime's memory limit and the time limit.
func limitAddressSpace(int64) error {
	return nil
}

// yieldToOOMKiller does nothing outside Linux, which has no OOM killer to rank the process for.
func yieldToOOMKiller() error {
	return nil
}
