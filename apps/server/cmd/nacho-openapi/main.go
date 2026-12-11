// Command nacho-openapi writes the API description that is published with every release: the one of the
// repository without the operations marked `x-stability: internal` (internal/apidoc). `task
// server:openapi:published` runs it.
package main

import (
	"fmt"
	"os"

	"github.com/u-nik/nacho-chat/apps/server/internal/apidoc"
)

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: nacho-openapi <openapi.yaml> <published.yaml>")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(source, target string) error {
	raw, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	published, err := apidoc.Published(raw)
	if err != nil {
		return err
	}
	return os.WriteFile(target, published, 0o644)
}
