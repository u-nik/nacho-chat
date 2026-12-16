package sandbox

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
)

// limitAddressSpace lets the address space of the process grow by at most budget bytes from what it has
// now. The runtime reserves much at its start that it never uses; counted from there, the limit is what
// the process may still map. Memory it cannot map ends it ("out of memory").
func limitAddressSpace(budget int64) error {
	statm, err := os.ReadFile("/proc/self/statm")
	if err != nil {
		return fmt.Errorf("read the size of the address space: %w", err)
	}
	fields := strings.Fields(string(statm))
	if len(fields) == 0 {
		return fmt.Errorf("read the size of the address space: %q", statm)
	}
	pages, err := strconv.ParseInt(fields[0], 10, 64)
	if err != nil {
		return fmt.Errorf("read the size of the address space: %w", err)
	}
	limit := uint64(pages)*uint64(os.Getpagesize()) + uint64(budget)
	return syscall.Setrlimit(syscall.RLIMIT_AS, &syscall.Rlimit{Cur: limit, Max: limit})
}

// yieldToOOMKiller makes the process the first one the kernel ends when memory runs short. The kernel
// otherwise ends the process that holds the most, which may be worker rather than the child. A process
// may always raise its own score, without privileges.
func yieldToOOMKiller() error {
	if err := os.WriteFile("/proc/self/oom_score_adj", []byte("1000"), 0); err != nil {
		return fmt.Errorf("rank the process first for the OOM killer: %w", err)
	}
	return nil
}
