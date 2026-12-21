// Command nacho is the one binary of the backend. Its first argument selects the role:
//
//	nacho api       REST API, sign-in, delivery of the web client
//	nacho realtime  WebSocket connections
//	nacho worker    jobs of the queue
//	nacho migrate   bring the database to the schema of this build
//	nacho version   print the build
//	nacho probe     ask addresses of the installation for an answer (helm test), then exit
//	nacho secrets   create the Secrets of NACHO_SECRETS that are missing (the chart's job), then exit
//	nacho account   create an account, remove its second factor or end its sessions, then exit (in a pod of api)
package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/sandbox"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
)

const usage = "usage: nacho <api|realtime|worker|migrate|version|secrets> | nacho probe <address>... | nacho account <command> <address>"

func setupLogging(level slog.Level, role string) {
	handler := tracing.LogHandler(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(slog.New(handler).With("role", role, "build", buildinfo.Build))
}

func main() {
	// Not a role: worker starts the binary this way to decode an image in a process of its own.
	if len(os.Args) > 1 && os.Args[1] == "thumbnail" {
		os.Exit(sandbox.Serve(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}
	// The test of an installation (.infra/templates/tests/probe.yaml): no role, no configuration, only addresses.
	if len(os.Args) > 1 && os.Args[1] == "probe" {
		if err := ops.Probe(context.Background(), http.DefaultClient, os.Args[2:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// The chart's job before installing (.infra/templates/secrets.yaml): no role, only the plan and the cluster.
	if len(os.Args) == 2 && os.Args[1] == "secrets" {
		if err := runSecrets(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// What whoever runs the installation does with an account, in a pod of api with its configuration.
	if len(os.Args) > 1 && os.Args[1] == "account" {
		exitAccount(os.Args[2:])
	}
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	role := os.Args[1]
	roles := map[string]func(context.Context) error{
		"api":      runAPI,
		"realtime": runRealtime,
		"worker":   runWorker,
		"migrate":  runMigrate,
	}
	if role == "version" {
		fmt.Println(buildinfo.Build)
		return
	}
	run, ok := roles[role]
	if !ok {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}

	setupLogging(slog.LevelInfo, role)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	err := run(ctx)
	stop()
	if err != nil {
		slog.Error("stopped with error", "error", err)
		os.Exit(1)
	}
	slog.Info("stopped")
}

func runSecrets() error {
	plan, err := ops.ParseSecretPlan(os.Getenv("NACHO_SECRETS"))
	if err != nil {
		return err
	}
	cluster, err := ops.InCluster()
	if err != nil {
		return err
	}
	return ops.EnsureSecrets(context.Background(), cluster, plan, rand.Reader, os.Stdout)
}
