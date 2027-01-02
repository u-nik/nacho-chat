# AGENTS.md

Rules for agents that work in this repository. `apps/web/AGENTS.md` and `apps/docs/AGENTS.md` add those for their
folder.

This file holds only what every change has to keep to, as short as possible. How something is built goes into
`ARCHITECTURE.md`, what it does into the specification. A feature or a fix therefore changes no `AGENTS.md`: only a new
or changed rule does, and a person merges that. An `ARCHITECTURE.md` names an exception only to a rule that points to it
for that.

## Where to read

| File | Contents |
|---|---|
| `docs/specification.md` | What is built and why; binding |
| `ARCHITECTURE.md` | How the server, the chart, the desktop client and the tests are put together, what goes with which change, which function does it |
| `apps/web/ARCHITECTURE.md`, `apps/web/DESIGN.md` | The same for the web client, and its design system |
| `docs/repository.md` | How the repository on GitHub is set up |

- Read the sections your change touches before you write code, not the whole file. A change that deviates from one of
  these files, or adds what the next one has to know, updates it in the same pull request.
- They describe the current state only: no list of changes, no new "since v0.…" (the numbers of that kind in the
  specification are a numbering of its own, not releases). What a change brings is said in its pull request. Where a
  point in time matters, as for a rollout, name the issue or the pull request (`#256`).

## The project in short

Nacho is a multi-tenant chat platform. Anyone can run it, and the maintainer will also host it.

- `apps/server`: one Go program with the roles `api` (HTTP, also serves the web client), `realtime` (WebSocket) and
  `worker` (jobs). PostgreSQL holds everything persistent, NATS distributes events, S3 object storage holds files,
  OpenSearch is an optional engine of the search.
- `apps/web`: the React client. `apps/desktop`: a window onto it (Tauri, Rust). `apps/docs`: the user documentation.
- `.infra/`: the Helm chart for every installation; `.infra/compose/`: a single server with Docker Compose.
- `dev/`: local development only. `tests/`: tests against the running stack. `docs/`: specification and repository.

New files go into the matching folder, not into the root; pictures for a pull request into `docs/images/<issue or
subject>/`.

## Working rules

- Finished work ends with a commit, a push of its branch and a pull request against `main`. This rule is the request for
  it: nobody asks back first. Work that belongs to an open pull request goes into that one. Merging stays a separate
  step.
- Before every pull request and after fixing review findings, the skill `nacho-review` runs: in a subagent with fresh
  context that gets the skill and the base, not the author's own assessment. If a human flags something new, a line goes
  into its `patterns.md`.
- Commit messages and the titles of pull requests are Conventional Commits (`type(scope): description`). Pull requests
  are squash-merged, and only the title reaches `main`, where release-please derives version and changelog from it: a
  breaking change has its `!` there.
- Always commit with `git commit --no-gpg-sign`.
- No destructive Git commands and no operations on a cluster other than the local one (`helm`, `kubectl delete`, etc.)
  without explicit request. The local kind cluster and its data are disposable.
- An unattended agent changes no setting and no ruleset of the repository on GitHub, creates no version tag, offers no
  pre-release to the desktop apps (`task desktop:prerelease`), approves no workflow run from outside and registers no
  runner: that is up to the maintainer.
- Documentation, code, comments and commits are in English; other languages only in the language catalogs and in
  `apps/docs`.
- A change that people using Nacho see (a feature, a label, a limit, a right) also updates `apps/docs/` in both
  languages. A visible change to the web client shows before and after screenshots in its pull request.
- Keep the existing structure and versions. A new dependency or a new building block in the cluster needs a decision in
  the specification (section 6, for the web client 5.12) and a license compatible with the Apache License 2.0:
  permissive, or copyleft limited to its own files such as MPL-2.0; no GPL, AGPL, or SSPL.

## Development and verification

A change is done when it is tested, type-safe, error-handled and documented, and the runs below have passed. What fails
is fixed in the same pull request.

- Every bug fix comes with a regression test. Every endpoint that reads or writes a Space's data gets a test that
  attempts access from another Space.
- `task up` starts the local cluster, `task deploy` rolls a change out there, `task web` starts the Vite server against
  it, `task down` deletes the cluster. `task --list` shows all tasks.
- What CI runs, nobody has to run locally first, because several sessions often share one machine. A local run stays
  allowed wherever it helps.
- On every pull request, CI runs `task check`, `task test:integration`, `task vulnerabilities:image` and `task
  test:compose`, and `task desktop:check` where it touches `apps/desktop` or the web client's end of its bridge.
- The browser tests and the checks of a running cluster (`task test:e2e`, `test:network`, `test:nats`, `test:chart`,
  `test:restore`, `test:install:minimal`) run on `main` and by hand. Whoever changes something they cover (the web
  client, what `api`, `realtime` or `worker` do, the `Dockerfile`, the chart, the backup, the local cluster, the browser
  tests) starts them once the pull request is open: `gh workflow run ci.yml --ref <branch>`, about half an hour. That
  run does not show among the checks: follow it to the end (`gh run watch <run> --exit-status`), link it in the
  description, and start another one after a later push that changes something they cover.
- CI never runs these, so they run locally:

  | Whoever changes | runs |
  |---|---|
  | how NATS lets the roles in or what it allows them, how `api` serves the web client, when it reports ready, the names of the client's built files | `task test:rollout` |
  | the copy outside the cluster or the way back from it | `task test:restore:offsite` |
  | how the chart uses an external data store | `task test:install:external` |
  | how an installation signs in only through an identity provider | `task test:install:keycloak` |
  | what the chart keeps when it goes, or the names, volumes or Secrets of its data stores | `task test:install:reinstall` |

- `task server:generate` regenerates the Go code after a change to `apps/server/openapi/openapi.yaml` or to the SQL
  under `apps/server/internal/db/`, `npm run api:generate` in `apps/web` the client's. Generated code is committed
  along.
- The answer to a known vulnerability is an update; an exception in `.github/vulnerability-exceptions.txt` needs a
  reason and an end.
- Integration tests begin with `t.Parallel()` and share nothing (exceptions in `ARCHITECTURE.md`, "Tests"). A rule of a
  domain package is tested in that package, without HTTP.

## Security

- Never write or output credentials in code, chart, docs, logs, or tests. When checking, report only whether a value is
  set. The development values in `dev/` are no credentials.
- Logs and traces contain no credentials, tokens, message content, or personal data.
- Input at the HTTP and WebSocket boundary is checked for format, length, and value range. SQL uses parameters: user
  input and token contents never appear in SQL strings.
- Tenant data is read and written only in a transaction of `internal/tenant` that sets the Space and the account:
  `InSpace` for what a member does, `AsAccount` for what an account sees across Spaces. Every door that checks less is
  on a list that a test keeps; a new caller needs a line there and a justification in the review. A query that reads a
  private channel for somebody who does not belong to it is on such a list too: its caller checks the right and leaves
  out what the reader may not see, above all what was said and by whom. The application's database user never bypasses
  Row-Level Security. Every tenant-scoped table carries `space_id` in its keys and foreign keys.
- A connected application works only through the tools of `internal/mcpserver`, and a tool only through operations of
  the API; what answers across Spaces leaves out what the connection does not reach (`Account.Reaches`).
- An event that carries data goes only to subjects whose listeners may read it anyway. Presence is the one exception: it
  says whether the notifications of a member are paused, and the rules and times behind that reach no browser. An event
  about a message is built for everybody in the conversation, never from what a guest gets back.
- Who may read what the search engine finds is asked of PostgreSQL, and what somebody typed reaches the engine as a
  value, never as a query.
- An address that a member or an application names is called through `internal/outbound` and nothing else; only Web Push
  keeps its own, stricter list of push services.
- Objects in object storage are never overwritten and never permanently deleted right away, except the exports of Slack
  workspaces under `imports/` once their import has ended. Only `api` issues download URLs, only for cleared files,
  after a permission check. The prefix `web/` belongs to `internal/web` alone: `api` serves what lies there as scripts.
  A picture shown as an avatar, an icon or an emoji is rewritten before it is stored (`internal/imaging`).

## Server

- Errors are handled, not swallowed: no ignored `err`, no empty `catch`, no `any`.
- The domain packages check permissions and input; the handlers in `internal/api` only translate. A built-in slash
  command calls the same entry point as the route and checks nothing else; one that a Space made calls an address.
- Every transaction locks its rows in the order of `internal/lockorder`, several of one kind by primary key, and no more
  than it takes. What changes members, roles, invitations, groups, workflows, bots or emoji, who belongs to a
  conversation or what kind of channel it is, or deletes a Space calls `Scope.Lock` first and checks permissions after
  that. A change that locks rows brings a test for each path that does.
- The function given to a transaction may run twice: it does nothing that a rollback does not take back. No transaction
  stays open while an address is called.
- The events of a change are published only after its commit (`Scope.Emit`) and carry no data, only what the client
  reloads (`ARCHITECTURE.md`, "Events", lists the exceptions, and what belongs to no transaction); follow-up actions are
  jobs enqueued in the same transaction. Every job stands being cancelled and repeated.
- Exactly one function each determines a request's Space, builds URLs for emails and notifications, and returns the
  allowed origins. No code assembles hostnames or `/s/<slug>` by hand; the session cookie applies to one hostname, never
  to a domain.
- Before you add another way to end a session, set a password, delete or unshare a channel, add somebody to a
  conversation or remove them, change, delete, store, count or compare messages, their files or reactions, show a
  status, or notify somebody, read "What goes with a change", "Events" and "Search" in `ARCHITECTURE.md`: each has steps
  that go along.
- Texts the server writes to people are ICU messages in `apps/server/internal/locale/messages/<language>.json`, by the
  rules of the web client's (`apps/web/AGENTS.md`, "Texts"): a new or changed one is written in English, German and,
  until translators maintain it in Weblate (#319), French. Code names a text by its key as a literal and never compares
  a language to choose one; only the templates of workflows are documents per language.

## Rollouts

Old and new pods run side by side, tabs stay open for days, and installed desktop apps do not update with the server.

- Schema, REST contracts, WebSocket events, NATS subjects and messages, job arguments and the session cookie follow
  expand/contract: the release that first uses a new shape does not break the one before it (no DROP, no NOT NULL
  without a default, no rename), and the contract step waits for the next release.
- The web client uses new or repurposed routes and events only in the next release.
- A stored workflow stays readable for good: the examples in `apps/server/internal/workflows/testdata/stored/` are added
  to, never changed. What changes what a trigger or a step does gets a kind or a value of its own, never only a new
  field, which the release before drops when it saves.
- A new NATS subject is allowed in the chart one release before the first pod uses it.
- What installed desktop apps rely on (`ARCHITECTURE.md`, "Desktop client") stays as it is, for apps of any earlier
  release; something new comes next to it. Another key for the updates or a newer minimum system takes a release in
  between.
- Migrations stay short: while one is running, no pod starts. What can take minutes is a job.

## Chart and configuration

- One image serves every environment; differences live in values files and runtime configuration, never in the build.
  Each role reads its configuration in exactly one place and checks it at startup.
- The chart serves installations nobody here knows: nothing in it assumes the hosted service, every data store can be
  replaced by an external one, and every value is described in `values.yaml` and `values.schema.json`. A setting that a
  role cannot start without also goes into `.infra/compose/compose.yaml`.
- Uninstalling or renaming never deletes data; the index of the search engine is none, it is made from PostgreSQL.
- Of PostgreSQL and object storage, only what a managed service also offers: no extensions and no features of a specific
  S3 server without prior agreement.

## API conventions

- Every resource has dedicated endpoints; no catch-all route with the resource type as a parameter. What the domain
  logic cannot do gets no route.
- Routes are nouns. What creates something is a `POST` to the collection of the new item (`…/messages`,
  `…/invitations`), not a verb, and responds with 201, `Location` and the representation if the resource can be read.
- State lives under the route of its owner; the ID goes in the path, not in the body. `DELETE` removes the resource that
  `GET` returns under the same route; partial states such as membership or muting are separate subresources.
- Every operation declares who may call it: `x-scope` or `x-token: forbidden` for a bot's token (also what needs no
  session; only `GET /api/version` has neither), `x-guest` for guests, `x-permission` for what it needs in a Space. What
  only the web client uses is marked `x-stability: internal`; the rest of `/api/v1` is a contract with third parties.
- A right is a permission of `internal/authz`, never a comparison with a role.
- Errors leave the backend only in the uniform format (`code`, `error`, `requestId`, `fields`), with the codes of an
  operation as `x-error-codes` in the API description. Internal messages appear only in the log under the `requestId`.
- Lists paginate via cursors; there are no unbounded result sets.
- Forms that save an entire record send the version they read as `If-Match`; the server rejects outdated versions.
