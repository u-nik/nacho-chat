package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// accountUsage is what `nacho account` takes. It runs in a pod of api, with its configuration
// (`kubectl exec deploy/<prefix>-api -c api -- /app/nacho account …`), and names the account in its output by its ID.
const accountUsage = `usage: nacho account create <address>                create an account that gets a link to set its password
       nacho account remove-second-factor <address>  remove the one-time codes, passkeys and recovery codes of an
                                                     account
       nacho account end-sessions <address>          end every session of an account, and the access of the
                                                     applications connected to it`

// runAccount runs what whoever runs the installation does with an account (docs/specification.md 5.3) and returns the
// exit code.
func runAccount(ctx context.Context, args []string, out, errOut io.Writer) int {
	if len(args) != 2 {
		_, _ = fmt.Fprintln(errOut, accountUsage)
		return 2
	}
	command, address := args[0], args[1]
	if command != "create" && command != "remove-second-factor" && command != "end-sessions" {
		_, _ = fmt.Fprintln(errOut, accountUsage)
		return 2
	}
	builtIn, closeAll, err := accountTools(ctx)
	if err != nil {
		_, _ = fmt.Fprintln(errOut, err)
		return 1
	}
	defer closeAll()
	switch command {
	case "create":
		if !builtIn.PasswordSignIn() {
			_, _ = fmt.Fprintln(errOut, "only identity providers sign people in here; their accounts come from them")
			return 1
		}
		id, err := builtIn.CreateAccount(ctx, address, "")
		if errors.Is(err, auth.ErrAccountExists) {
			_, _ = fmt.Fprintln(errOut, "an account carries this address already")
			return 1
		}
		if err != nil {
			_, _ = fmt.Fprintln(errOut, err)
			return 1
		}
		_, _ = fmt.Fprintf(out, "account %s created; a link to set its password is on its way\n", id)
	case "remove-second-factor":
		id, had, err := builtIn.RemoveSecondFactor(ctx, address)
		if err != nil {
			return accountFailed(errOut, err)
		}
		if !had {
			_, _ = fmt.Fprintf(out, "account %s had no one-time codes and no passkeys; nothing removed\n", id)
			break
		}
		_, _ = fmt.Fprintf(out, "account %s: one-time codes, passkeys and recovery codes removed\n", id)
	case "end-sessions":
		id, ended, err := builtIn.EndSessions(ctx, address)
		if err != nil {
			return accountFailed(errOut, err)
		}
		_, _ = fmt.Fprintf(out, "account %s: %d sessions ended\n", id, ended)
	}
	return 0
}

func accountFailed(errOut io.Writer, err error) int {
	if errors.Is(err, auth.ErrNoAccount) {
		_, _ = fmt.Fprintln(errOut, "no account carries this address")
	} else {
		_, _ = fmt.Fprintln(errOut, err)
	}
	return 1
}

// accountTools connects as api does and returns its built-in sign-in, and what closes the connections.
func accountTools(ctx context.Context) (*auth.BuiltIn, func(), error) {
	cfg, err := config.LoadAPI()
	if err != nil {
		return nil, nil, err
	}
	pool, err := openDatabase(ctx, cfg.Database, "nacho-account")
	if err != nil {
		return nil, nil, err
	}
	nats, err := events.Connect(cfg.NATSURL, "nacho-account", ops.NewRegistry())
	if err != nil {
		pool.Close()
		return nil, nil, err
	}
	closeAll := func() {
		nats.Close()
		pool.Close()
	}
	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		closeAll()
		return nil, nil, err
	}
	jobs, err := worker.NewInserter(pool)
	if err != nil {
		closeAll()
		return nil, nil, err
	}
	sessions := auth.NewManager(pool, box, nats, jobs)
	passwords, err := auth.NewPasswords(auth.DefaultPasswordParams)
	if err != nil {
		closeAll()
		return nil, nil, err
	}
	builtIn := auth.NewBuiltIn(pool, sessions, passwords, nil, box, jobs, cfg.Installation.Registration)
	return builtIn.WithProviders(nil, cfg.SignIn.Password), closeAll, nil
}

// exitAccount runs `nacho account …` and exits.
func exitAccount(args []string) {
	os.Exit(runAccount(context.Background(), args, os.Stdout, os.Stderr))
}
