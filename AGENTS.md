# AGENTS.md

Guide for AI agents that work in this repository.

Status: milestone M0 (foundation) is implemented. Rules on tenant data, messages, and files take effect with the
milestone that introduces them (`docs/specification.md`, section 9). The chart meets the rules for existing clusters
before M1 is complete. Texts outside the documentation (code comments, the API description, Taskfile, chart messages,
test titles, error texts in the web client) are still partly German; they are translated before the chart work
(specification 9).

## Goal and architecture

Nacho ("Not another chat, obviously") is a multi-tenant chat platform. It is open source under the Apache License
2.0: the maintainer runs it as a hosted service, and anyone can run it in their own cluster. What is built and how is
defined in `docs/specification.md`; it is binding. If a change deviates from it, the specification is updated in the
same commit.

In short: one Go program with the roles `api`, `realtime`, and `worker`, a React client, PostgreSQL for everything
persistent, NATS for distributing events, Keycloak for sign-in, S3 object storage for files. The same Helm chart runs
on Kubernetes locally, in the hosted service, and in self-hosted installations (specification 7.6).

Rules for the web client are in `apps/web/AGENTS.md` and are binding for every change there.

## Directories

The root holds only these folders and the files that operate from there (`Taskfile.yml`, README, LICENSE,
AGENTS.md, CLAUDE.md, `.dockerignore`). New things go into the matching folder, not into the root.

- `apps/`: everything that ships: `server`, `web`, `keycloak`.
- `.infra/`: Helm chart for every installation; releases publish it from this path.
- `dev/`: only for local development, never in production: kind configuration, values, and scripts for the local
  cluster. `dev/.local/` holds what this produces (kubeconfig, certificates) and is not committed.
- `tests/`: tests against the whole running stack; the browser tests are in `tests/e2e/`.
- `docs/`: specification and domain documentation.
- `.claude/skills/nacho-review/`: this repository's review skill.
- `.github/`: CI.

## Configuration and secrets

- Never write or output credentials in code, chart, docs, logs, or tests. When checking, report only whether a value
  is set. Local development values in `dev/` are not credentials and apply only in the kind cluster.
- Each role reads its configuration in exactly one place and checks it at startup.
- One image serves every environment; differences live in values files and runtime configuration, never in the build.
- The chart serves installations nobody here knows. Resource names derive from the release; every component can be
  switched off and replaced by an external service; every value is described in `values.yaml`. Nothing in the chart
  assumes the hosted service, and its values do not belong in this repository.

## Development and verification

- `task up` starts the local cluster, `task deploy` builds a change and rolls it out there, `task web` starts the Vite
  server with hot reload against it, `task down` deletes the cluster. `task --list` shows all tasks.
- Before completing any work, run `task check`; with the cluster running, also `task deploy` and `task test:e2e`.
  Whoever changes Go code that talks to PostgreSQL or NATS also runs `task test:integration` (needs Docker). All of
  this is part of the Definition of Done.
- Go tests that need PostgreSQL or NATS carry the build tag `integration` and get both from `internal/testenv`; all
  others run without services with `go test ./...`.
- If the API changes, `apps/server/openapi/openapi.yaml` is committed along with it and the generated code is
  regenerated on both sides: `task server:generate` and, in `apps/web`, `npm run api:generate`. The same applies to
  SQL under `apps/server/internal/db/`: `task server:generate` generates the Go code for it. `task check` fails if
  generated code does not match its source.
- Cluster operations outside the local kind cluster (`helm`, `kubectl delete`, etc.) only on explicit request.

## Maturity

Backend and web client are built to production standards:

- A change is done when it is tested, type-safe, error-handled, and documented. A change without a test is
  unfinished, not fast.
- Errors are handled, not swallowed: no ignored `err`, no empty `catch`, no `any`.
- Input at the HTTP and WebSocket boundary is checked for format, length, and value range.
- Logs and traces contain no credentials, tokens, message content, or personal data.
- Every bug fix comes with a regression test.
- Every endpoint that reads or writes a Space's data gets a test that attempts access from another Space.

## Review

The skill `nacho-review` (`.claude/skills/nacho-review/SKILL.md`) runs before every PR and after fixing review
findings:

- Three passes in sequence: logic, context, scope.
- Whoever wrote the code does not review it themselves: a subagent with fresh context gets the skill and the base,
  not the author's own assessment.
- A finding counts only with location, scenario, and evidence.
- If a human flags something new, a line goes into `.claude/skills/nacho-review/patterns.md`.

## Working rules

- Commit messages follow Conventional Commits (`type(scope): description`). A breaking API change needs the footer
  `BREAKING CHANGE: …` or `!` in the header.
- Always commit with `git commit --no-gpg-sign`. Signing happens only at review by a human.
- Everything in the repository is in English: documentation, comments, code, identifiers, and commit messages.
  User-facing texts live in the language catalogs.
- Keep the existing structure and versions; new dependencies and new building blocks in the cluster only with a
  decision in the specification (every directly included library is listed with its rationale in section 6 or, for
  the web client, in 5.12). Every such library has a license compatible with the Apache License 2.0 (specification 6):
  permissive, or copyleft limited to its own files such as MPL-2.0; no GPL, AGPL, or SSPL.
- No destructive Git commands without explicit request. The local kind cluster and its data are disposable.
- SQL uses parameters. User input and token contents never appear in SQL strings.
- Every database access to tenant data runs in a transaction that sets the Space and the account. The application's
  database user must not bypass Row-Level Security; migrations run under a separate user.
- Every tenant-scoped table carries `space_id` as part of its keys and foreign keys.
- Events are published only after the commit. Follow-up actions are jobs that are enqueued in the same transaction as
  the change.
- Keycloak gets no User Storage SPI and no custom Java code. Third-party extensions in the image only with a decision
  in the specification. Realm changes belong in the chart and are applied by keycloak-config-cli. Only Keycloak holds
  email address, password, and second factors; of these, the application stores only the copy of the email address.
  Whatever Nacho needs from Keycloak also works with an existing Keycloak of the minimum version in specification 5.3.
- Exactly one function in the server determines a request's Space, exactly one function builds URLs for emails and
  notifications, exactly one function returns the allowed origins. No code assembles hostnames or `/s/<slug>` by
  hand. The session cookie applies to exactly one hostname, never to a domain (specification 5.13).
- Objects in object storage are never overwritten and never permanently deleted right away. Only `api` issues
  download URLs, only for cleared files, and only after a permission check (specification 5.10, 7.4).
- Of PostgreSQL and object storage, the application uses only what a managed service also offers: no extensions and
  no features of a specific S3 server without prior agreement.
- Migrations stay short: while one is running, no pod starts. Anything that can take minutes runs as a job.
- Rolling updates run old and new pods side by side. Schema and format changes therefore follow expand/contract: the
  release that first uses a new shape must not break the old one (no DROP, no NOT NULL without a default, no rename);
  only the next release does the contract step. This also applies to REST contracts, WebSocket events, NATS subjects
  and their messages, job arguments, and the session cookie: every format stays readable one version back.
- Installations may skip releases (specification 7.6); seamless and lossless is only the step to the next release.
  The release notes name every contract step.
- A PR with a visible change to the web client shows before and after screenshots in its description.

## API conventions

- Every resource has dedicated endpoints; no catch-all route with the resource type as a parameter.
- Routes are nouns. Anything that creates something is a `POST` to the collection of the new item (`…/messages`,
  `…/invitations`, `…/commands`), not a verb.
- If a call creates a readable resource, it responds with 201, `Location` pointing to its `GET` route, and its
  representation.
- State lives under the route of its owner; the ID goes in the path, not in the body. `DELETE` removes the resource
  that `GET` returns under the same route; partial states such as membership or muting are separate subresources.
- What the domain logic cannot do gets no route.
- Errors leave the backend only in the uniform format (`code`, `error`, `requestId`, `fields`). The codes per
  operation are listed as `x-error-codes` in the API description. Internal messages from the database, NATS, or
  Keycloak appear only in the log under the `requestId`, never in a response.
- Lists paginate via cursors; there are no unbounded result sets.
- Forms that save an entire record (Space, channel, and profile settings) send the version they read as `If-Match`;
  the server rejects outdated versions.
- The web client uses new or repurposed routes and events only in the next release: during a rollout, it still
  reaches pods of the previous release.
