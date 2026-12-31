# AGENTS.md

Guide for AI agents that work in this repository.

Status: milestones M0 (foundation), M1 (accounts, Spaces, invitations, tenant isolation), M2 (channels, direct messages,
messages in real time, read state), M3 (threads, reactions, mentions, slash commands, typing indicator, presence), M4
(files, search, notifications, avatar and icon as an image), and M5 (virus scan, rate limits, backup, NetworkPolicies,
export and deletion) are implemented, so all rules here apply, as is the chart for existing clusters; what is still
open is in section 9 of `docs/specification.md`.

## Goal and architecture

Nacho ("Not another chat, obviously") is a multi-tenant chat platform. It is open source under the Apache License 2.0:
anyone can run it in their own cluster, and the maintainer will also run it as a hosted service. What is built and how
is defined in `docs/specification.md`; it is binding. If a change deviates from it, the specification is updated in the
same commit.

The specification describes the current state only. It has no version number and no list of changes, and its text gets
no new "since v0.…": the numbers of that kind still in it are from a numbering of its own, not releases. What a change
brings is said in the title and the description of its pull request. Where the text needs a point in time, as for a
rollout or a contract step, it names the issue or the pull request (`#256`).

In short: one Go program with the roles `api`, `realtime`, and `worker`, a React client, PostgreSQL for everything
persistent, NATS for distributing events, a sign-in of its own with identity providers over OpenID Connect, S3 object
storage for files, and, where an installation wants it, OpenSearch as a second engine of the search. The same Helm
chart runs on Kubernetes locally, in the hosted service, and in self-hosted installations (specification 7.6).

Rules for the web client are in `apps/web/AGENTS.md` and are binding for every change there.

## Directories

The root holds only these folders and the files that operate from there (`Taskfile.yml`, README, LICENSE,
AGENTS.md, CLAUDE.md, `.dockerignore`). New things go into the matching folder, not into the root.

- `apps/`: everything that ships: `server`, `web`, and `desktop`, the desktop client (Tauri, Rust), which shows an
  installation's own web client in a window of its own; and `docs`, the documentation in English and German for users and for
  whoever installs and runs Nacho, published to GitHub Pages. Its rules are in `apps/docs/AGENTS.md`.
- `.infra/`: Helm chart for every installation. ArgoCD expects it at this path; releases publish it from here. Under
  `.infra/compose/`, the installation on a single server with Docker Compose, which is no part of the chart.
- `dev/`: only for local development, never in production: kind configuration, values, manifests (mailbox, development
  secrets), and scripts for the local cluster; under `dev/install/`, what the test installations run outside the chart.
  `dev/.local/` holds what this produces (kubeconfig, certificates) and is not committed.
- `tests/`: tests against the whole running stack; the browser tests are in `tests/e2e/`, the sets of values that the
  chart checks render in `tests/chart/`, and what their installation in kind changes in `tests/chart/install/` (or, for
  `keycloak-provider.yaml`, the sign-in of an installation of its own).
- `docs/`: specification, domain documentation, how the repository on GitHub is set up (`docs/repository.md`) and the
  changelog of the releases. Pictures for a pull request go into `docs/images/`, in a folder named after its issue or
  subject, not after a version.
- `.claude/skills/nacho-review/`: this repository's review skill.
- `.github/`: CI, the release workflows, the configuration of release-please and Dependabot, the exceptions for known
  vulnerabilities and the security policy. Workflows name their actions by commit (`task workflows:check`), and the
  `Dockerfile`, `.infra/files/image-values.yaml` and `.infra/compose/compose.yaml` their images by digest (`task
  images:check`).

## Configuration and secrets

- Never write or output credentials in code, chart, docs, logs, or tests. When checking, report only whether a value
  is set. Local development values in `dev/` are not credentials and apply only in the kind cluster.
- Each role reads its configuration in exactly one place and checks it at startup.
- One image serves every environment; differences live in values files and runtime configuration, never in the build.
- The chart serves installations nobody here knows: every data store can be switched off and replaced by an external
  service, and an installation's own identity provider signs people in next to the password or in its place; every value
  is described in `values.yaml` and in `values.schema.json`, and nothing in the chart assumes the hosted service.
  Resource names come from `nacho.fullname`, never a fixed `nacho-`, and every pod gets the cluster settings through the
  helpers in `_helpers.tpl` (specification 7.1, 7.6).
- A setting that `api`, `realtime` or `worker` cannot start without also goes into `.infra/compose/compose.yaml`: the
  installation with Docker Compose runs the same image.
- Uninstalling the chart, another name or ArgoCD's pruning never deletes data (specification 7.1). The database and what
  it writes its backup with carry `nacho.keepAnnotations`; the claims of a StatefulSet, which Helm leaves anyway, carry
  `nacho.argoKeepAnnotation`. The volume of the search engine is no data in this sense and goes with it: what is on it is
  made from PostgreSQL.

## Development and verification

- `task up` starts the local cluster, `task deploy` builds a change and rolls it out there, `task web` starts the Vite
  server with hot reload against it, `task down` deletes the cluster. `task --list` shows all tasks.
- Tests run in CI, and nobody has to run them locally first: several sessions often work on one machine at the same
  time, and their test runs together are more than it can take. A local run stays allowed wherever it is necessary or
  useful, and needs no approval: a single test while working on it, a failure from CI to reproduce, or what CI does
  not run.
- On every pull request, CI runs `task check`, `task test:integration`, `task vulnerabilities:image` and `task
  test:compose`, and `task desktop:check` where it touches `apps/desktop` or the web client's end of its bridge.
- CI runs the browser tests and the checks of a running cluster (`task test:e2e`, `test:network`, `test:nats`,
  `test:chart`, `test:restore` and `test:install:minimal`) on `main` and by hand, not on a pull request. Whoever
  changes something they cover (the web client, what `api`, `realtime` or `worker` do, the `Dockerfile`, the chart,
  the backup, the local cluster, the browser tests) starts them once the pull request is open: `gh workflow run ci.yml
  --ref <branch>`, about half an hour. That run does not show among the checks of the pull request: whoever starts it
  follows it to the end (`gh run watch <run> --exit-status`), links it in the description, and starts another one after
  a later push that changes something they cover.
- CI does not run the following, so they run locally. Whoever changes how NATS lets the roles in or what it allows
  them, how `api` serves the web client, when it reports ready, or the names of the client's built files runs `task
  test:rollout`. Whoever changes the copy outside the cluster or the way back from it runs `task
  test:restore:offsite`. Whoever changes how the chart uses an external data store, or how an installation signs in
  only through an identity provider, runs `task test:install:external` or `task test:install:keycloak`; these two and
  the bundled installation on the oldest Kubernetes (`task test:install:oldest`) also run by hand before a release is
  cut. Whoever changes what the chart keeps when it goes, or the names, volumes or Secrets of its data stores, runs
  `task test:install:reinstall`.
- All of this is part of the Definition of Done: work is done once these runs have passed. What fails is fixed in the
  same pull request. Where a check names a known vulnerability, the answer is an update; an exception in
  `.github/vulnerability-exceptions.txt` needs a reason and an end (specification 7.5).
- Whoever changes how the app and the web client talk to each other (`apps/web/src/lib/desktop*.ts`,
  `apps/desktop/src-tauri/src/bridge.js`) changes both sides together. Installed apps do not update with the server,
  and an installation meets apps of any earlier release. What they rely on stays as it is: the bridge (version 1),
  `/auth/login` and `/auth/register`, `/auth/app` with its parameters and its redirect without a challenge,
  `/auth/app/session` with its form and its answer, the link back into the app, the `build` of `GET /api/version`, the
  file host in the `img-src` of the page's content security policy, and the paths that are no page. A change adds the
  new way next to the old one (specification 5.12); a comment at each names the app's side.
- The app updates itself from the releases of this repository, and an installed app keeps asking where its release
  taught it to: the address of `latest.json`, the names and the shape of its entries
  (`.github/scripts/latest-json.mjs`) and the key of the updates (`plugins.updater.pubkey` in
  `apps/desktop/src-tauri/tauri.conf.json`) stay as they are. A release signed with another key reaches no installed
  app, and one that needs a newer system than the release before it is installed by apps that cannot start it: an entry
  names no version of the system. Both take a release in between (specification 5.12, 7.6). Apps that receive
  pre-release versions ask the release with the tag `desktop-prerelease` for its `latest.json` as well
  (`.github/scripts/desktop-prerelease.mjs`): under another tag they would get no pre-release any more, and nobody would
  notice.
- Go tests that need PostgreSQL, NATS or OpenSearch carry the build tag `integration` and get them from
  `internal/testenv`; all others run without services with `go test ./...`.
- A rule of a domain package (who may, what counts, what goes with what) is tested in that package, without HTTP:
  `apptest.NewDomain` puts the domain packages together as the role `api` does;
  `internal/chat/unread_integration_test.go` shows how. `internal/api` tests what the routes add: the status and body of
  an answer, the permission of each route, and that another Space gets nothing. A test of a rule that still stands in
  `internal/api` moves when the rule is touched.
- Integration tests run in parallel and begin with `t.Parallel()`; the linter asks for it. So a test shares nothing: its
  database, its people and Spaces are its own, and what NATS, the object storage or the server hold for all is
  addressed by a random ID. A test that changes something of the whole process (an environment variable, the default
  logger) or measures it stays sequential, with `//nolint:paralleltest` and the reason. `NACHO_TEST_PARALLEL` says how
  many run at once per package.
- `task test:integration` runs the unit tests again, with the race detector, which makes computing about fifteen times
  as long. A unit test that only computes in one goroutine and takes seconds with the detector begins with
  `racetest.SkipCostly(t)`: it runs in `task check` alone.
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

- Finished work always ends with a commit, a push of its branch and a pull request against `main`. This rule is the
  request for it: nobody has to ask for it each time, and nobody asks back first. Work that belongs to an open pull
  request goes into that one. Merging stays a separate step.
- Commit messages follow Conventional Commits (`type(scope): description`). A breaking API change needs the footer
  `BREAKING CHANGE: …` or `!` in the header.
- Pull requests are squash-merged, and their title becomes the commit on `main` from which release-please derives
  version and changelog (README, "Release"). The title therefore is a Conventional Commit as well, with `!` for a
  breaking change, because neither the description nor the branch's commits reach `main`.
- Always commit with `git commit --no-gpg-sign`. Signing happens only at review by a human.
- Documentation in English; code, identifiers, and commit types in English. Code comments in English as well
  (proposed, specification decision 30). User-facing texts live in the language catalogs.
- What the server writes to people (emails, notifications, answers of commands) are ICU messages in
  `apps/server/internal/locale/messages/<language>.json`, with English as the source, in the format and by the rules of
  the web client's (`apps/web/AGENTS.md`, specification 5.12): whole sentences, a new or changed text in `en.json` and
  `de.json`, and one whose placeholders change deleted from the other languages. Code names a text by its key as a
  literal and never compares a language to choose one. Only the templates of workflows are documents per language.
- A change that people using Nacho see (a feature, a label, a limit, a right) also updates the user documentation in
  `apps/docs/`, in both languages, with new screenshots where the picture has changed (`apps/docs/AGENTS.md`).
- Keep the existing structure and versions; new dependencies and new building blocks in the cluster only with a
  decision in the specification (every directly included library is listed with its rationale in section 6 or, for
  the web client, in 5.12). Every such library has a license compatible with the Apache License 2.0 (specification 6):
  permissive, or copyleft limited to its own files such as MPL-2.0; no GPL, AGPL, or SSPL.
- An unattended agent changes no setting and no ruleset of the repository on GitHub, creates no version tag, offers no
  pre-release to the desktop apps (`task desktop:prerelease`), approves no workflow run from outside and registers no
  runner: that is up to the maintainer (`docs/repository.md`).
- No destructive Git commands without explicit request. The local kind cluster and its data are disposable.
- SQL uses parameters. User input and token contents never appear in SQL strings.
- Every database access to tenant data runs in a transaction that sets the Space and the account. Only
  `internal/tenant` opens such transactions: `InSpace` for everything a member does in a Space (checks the
  membership; a person through their account, a bot through its member ID, `tenant.Principal`, and a bot's
  transaction knows no account; a person through an application they connected only where the connection reaches),
  `AsAccount` for what an account sees across Spaces, which leaves out what a connection does not reach
  (`Account.Reaches`) where an application can call it. The other doors (`Enter`, `InSpaceAsSystem`,
  `Unbound`, `PresentInvitationToken`) check no membership; a test keeps the list of their callers, and a new caller
  needs a line there and a justification in the review. Likewise, the test keeps a list (`openings`) of the callers of
  `InSpace` with `tenant.OwnPart`, which lets every member into a deleted Space read-only: what is read there must
  belong to the member. A third list (`glimpses`) holds the callers of the queries of the owners' cleanup of private
  channels and of the warning before a member goes (specification 3.5), which read a private channel for somebody who
  does not belong to it: they return numbers and the columns of that list, never what was said there or by whom, and
  each caller checks the right itself. It also holds the queries of the activations and runs of a workflow
  (specification 3.25), which say whether the reader sees the channel; their callers leave it out where not; and the
  candidates of a search (specification 5.11), IDs of messages from every conversation, of which the caller hands on only
  what a query under Row-Level Security leaves. The application's database user must not bypass Row-Level Security; migrations
  run under a separate user.
- Every statement and every wait for a lock has a limit per role (specification 5.5). A job or an export that takes longer
  for a good reason calls `db.AllowLonger` at the start of its transaction. Whoever gives a queue more workers, or adds
  one, checks `worker.PoolSize` and the pool in the chart (specification 5.9).
- Every job stands being cancelled and repeated (specification 5.9). One that notes a failure for good at its last attempt
  asks `queue.LastAttempt`, so that the stop of its pod does not count; one that notes what it has sent outside uses
  `queue.Lasting`. A job that cleans up goes into `queue.Maintenance`. One that may take longer than two minutes works
  in batches, or is named in `longJobs` in `internal/worker/jobset_test.go`.
- Messages go by their period (specification 3.35), so sequence numbers have gaps: nothing counts messages by the
  difference of two numbers without `expired_seq`, or takes a missing number for a message that is still to come. Whatever
  a new table or column holds of a message goes with it, also when only its placeholder stays (specification 5.9).
- Anything that changes members, roles, invitations, user groups and who belongs to them, or the deletion of a Space
  calls `Scope.Lock` first and checks permissions only after that. The same applies to everything that changes who
  belongs to a conversation or what kind of channel it is, to a job that changes members (`guest_expiry`), and to
  workflows, bots and emoji, which count toward limits.
- Two transactions never wait for each other, because every transaction locks its rows in the same order. The order is a
  table in `apps/server/internal/lockorder` (`Order`): each kind of row with its place, and the exceptions with the
  reason why no circle can close. In short:

  | Place | Rows |
  |---|---|
  | 1 | advisory locks, under which a limit is counted |
  | 2 | the account, then what it signs in with |
  | 3 | the Space, with its domains, groups and roles |
  | 4 | slash commands and their answer addresses |
  | 5 | imports from Slack; conversations, with the links below their header and those to other Spaces; then calls and invitations |
  | 6 | sessions, then connected applications |
  | 7 | messages, with what belongs to one: reactions, mentions, pins, what it forwards, buttons, previews |
  | 8 | workflows, then their runs |
  | 9 | members, then bots and what belongs to them |
  | 10 | scheduled messages, files, followed threads, saved messages, notifications, drafts, who belongs to a conversation |
  | 11 | event subscriptions, then the budget of their calls; then jobs |

  The integration tests hold every transaction to it (`testenv.Database`): they fail when one locks against the order,
  when a statement locks several rows of a kind in no order, and when a query locks a table that has no place yet. An
  exception needs a reason that holds for every other transaction, not only for the one it is for, and names the lock it
  rests on (`Behind`); more often the fix is to lock earlier. The check sees only what a test runs: a change that locks
  rows brings a test for each path that does. It does not see what a foreign key locks when a row is inserted, and what
  goes with a deleted row (`on delete cascade`).
- Several rows of one kind are locked in the order of their primary key: by single calls, or in one statement that locks
  before it writes (`… where id in (select id … order by id for update)`). That needs the right to change the table and
  a policy for it, also for a delete. Unique jobs (`UniqueOpts`) are rows as well: a transaction enqueues them sorted by
  what they are given, in one statement (`InsertManyTx`). A job that cleans up across all Spaces locks no Space: it skips
  rows that someone holds (`for update skip locked`) and checks its condition on the locked row.
- Lock no more than it takes. Sending, editing and deleting a message lock the conversation and not the Space, so that a
  busy channel does not hold up the rest. A reaction and the choice of a button lock only their message and read
  membership and archive state without a lock: they can outlive a concurrent archiving or removal by a moment, no more.
  A member is locked with `for no key update`: whoever is writing references the member's row and must not wait for it.
  Whoever only needs a row to stay holds it with `for key share` (a job that notifies about a message), or with `for
  share` if it has to stay as it is. The reasons case by case are in the specification (5.5).
- A transaction that ends in a deadlock all the same runs once more (`db.Repeat`), so what is given to `InSpace`,
  `AsAccount`, `Unbound` or `db.InTx` may run twice: it sets every variable of the function around it at its beginning,
  and does nothing in there that a rollback does not take back. A test looks for such variables
  (`internal/tenant/repeat_test.go`), another one for transactions that begin in any other way.
- Reactions are compared by their key (`validate.EmojiKey`, the emoji without variation selectors), never by the stored
  emoji, in every query that shows, counts or exports them, and a new one takes the spelling its message already carries
  for the key (specification 3.9, 5.6).
- Whatever ends a session deletes it first and then calls `chat.LeaveCallsOfSessions` in the same transaction, so that
  the person leaves the calls joined with it (specification 3.29); a new way to end a session does the same.
- Whatever sets a new password or ends every session of an account also removes the browsers it is known in
  (`account_browsers`, specification 5.3), after the account and its password.
- Whatever may end the sharing of a channel with another Space locks the channel with `lockEnding` first
  (`internal/chat/shared.go`), before any member: the direct messages shared along may end with it. Whatever may delete a
  channel uses `lockDiscarding`, which locks its running call as well.
- Whatever calls an address that a member wrote (the link of a message, a custom slash command, an event
  subscription, the web request step of a workflow) or an application names (the document about itself) goes through `internal/outbound` and nothing else: it refuses everything inside the cluster and private networks when it
  connects. Logs and errors name only host and status. Web Push keeps its own, stricter list of push services
  (specification 3.20, 5.9).
- `api.New` and `realtime.New` put their roles together from a `Dependencies`, and nothing else does: `cmd/nacho` fills
  it from the configuration, the integration tests with stand-ins for what lies outside the process
  (`internal/apptest`). What a role cannot do without is missing with an error (`check`); what an installation may leave
  out says at its field what the zero value means. A new option has a test that fails without the line that switches it
  on, and `everythingOn` in the tests of `internal/api` and `cmd/nacho` switches it on.
- The domain packages (`internal/spaces`, `internal/accounts`, `internal/chat`, `internal/workflows`, `internal/imports`)
  check permissions and input and return the types of the API description; the handlers in `internal/api` only translate
  between HTTP and these calls. `internal/spaces` calls `internal/chat` for what joining or leaving entails for conversations, never
  the other way around. `internal/workflows` calls `internal/chat` to send, react and add people to channels as the bot
  of a workflow and to let the bot into channels, and `internal/spaces` for the bots themselves; neither calls it. For the buttons of a message
  (specification 3.25) it also asks `internal/chat` what became of them, holds their message while the run begins to
  wait, and closes them when their run is cancelled;
  what becomes of them reaches a waiting run through a job that `internal/chat` queues and `internal/workflows` works
  (`chat.ActionsSettledArgs`). `internal/accounts` calls `internal/chat` for three jobs only: it
  queues the one that shows a new name or picture of an account in the copies of shared channels
  (`chat.SharedMemberShownArgs`, specification 5.14), and the two for what waited for the end of a quiet time that a
  person ends early, the e-mail and the reminders of saved messages (`chat.DigestArgs`, `chat.SavedReminderArgs`, 3.14).
  So does `internal/auth`: the end of a session takes the person out
  of the calls joined with it (`chat.LeaveCallsOfSessions`, specification 3.29). `internal/imports` brings a Slack
  workspace into a Space (specification 3.34, 5.16): `internal/slack` reads the export for it and touches nothing of
  Nacho, and `internal/chat` writes the channels and messages (`chat.StoreImported`), which is the only way past the
  entry point of sending. `internal/spaces` turns the stand-in of an import into the membership of whoever joins with its
  address, without calling `internal/imports`.
  `internal/spaces` calls `internal/accounts` for one thing: the pause of the notifications that a status of one's own
  begins and ends (`accounts.PauseWithStatus`, specification 3.13).
- Whether the notifications of an account are paused at a moment, and until when, only `internal/quiet` answers
  (specification 3.14): the rules and the time zone go in with the moment as a parameter, and nothing else compares a
  pause or working hours with a clock. Whatever tells somebody something on their device asks it right before it does so;
  a new way to notify asks it too. What a person writes as a day and a time on the clocks of a zone becomes a moment in
  `internal/wallclock` alone, which knows what happens when the clocks change.
- Whether a member has a status of their own at a moment, and what it says, only `internal/customstatus` answers
  (specification 3.13), with the moment as a parameter. Whatever returns a status reads its columns and goes through
  `Row.View`: a status whose end has come is never returned, whether or not its job has run. A `MemberRef` goes without
  one unless `chat.withStatus` adds it, for the places that show it; what goes to an address outside carries none.
- A slash command is a second path to an action that already exists: for this, `internal/commands` calls the entry
  point of the domain package that owns the action and does not touch the database itself. A command checks nothing
  that the corresponding route does not also check, and bypasses none of it. One exception: anything that changes a
  channel (`/topic`, `/rename`, `/archive`) or the account (`/pause`, `/resume`) reads its version itself and passes
  it on as `If-Match`. A command states what should apply, not what changes relative to a version it has seen; the
  last word wins. A Space's own command (specification 3.10) is no second path but a call: `internal/commands` asks
  `internal/spaces` for what the call needs, calls the address outside every transaction and hands what the answer
  posts back to the entry point of sending, with the checks of the person who ran it. No transaction stays open while
  an address is called.
- Every tenant-scoped table carries `space_id` as part of its keys and foreign keys.
- Events are published only after the commit: the transaction collects them (`Scope.Emit`), `internal/tenant` then
  hands them to NATS, and only this package holds the publisher. Follow-up actions are jobs that are enqueued in the
  same transaction as the change. Next to the event of a message, a reaction, or somebody joining or leaving a
  conversation, `internal/chat` notes what happened (`Outbox.Occur`); right before the commit, `internal/tenant` hands
  that to the listeners of the one hook: the calls of event subscriptions and the start of workflows by their triggers
  (specification 3.25, 3.26, 5.5). A new way to change one of these notes it too, or bots hear nothing of it and no
  workflow starts on it; 3.26 lists the few that bots deliberately do not hear, such as everybody joining a channel at
  once, which only workflows hear (`EveryoneJoined`).
- Ephemeral data belongs to no transaction and takes a path of its own: `internal/realtime` itself publishes typing
  signals and the members' status (presence) via `events.Listener.Publish`, on subjects that nobody else writes to
  (`typ.`, `pres.`). It is stored nowhere except in the NATS key-value store, which lives in memory and forgets after
  one minute; `realtime` never writes to the database. What a browser reports over the connection (`…Signal` in the
  API description) changes no data, is never answered with an error, and applies only as far as the connection may,
  as of the last reconciliation with the database: typing and listening only in conversations it listens to, status
  only of members of its own Spaces. A new signal needs a limit on size and frequency; if it triggers work outside
  the pod (queries to the store, a signal to others), it needs its own limit, tighter than the connection's. A failure
  of the store holds up only what needs the store, and a canceled call is not a failure of the store.
- An event carries no data, only the hint of what the client reloads; the data comes via REST with its permission
  check. Exceptions are a message, the number of pins that comes with a pinned or unpinned message, one's own read
  state, up to where retention has removed messages, with the pins that are left (`messages.expired`), and how many have
  opened the author's self-deleting message (`message.opened`): they go only to subjects whose listeners may read them
  anyway. Also excepted is ephemeral data, for which there is nothing to load
  (`typing`, `presence`): it names only
  member, name, status, and whether the notifications of the member are paused. That last one is stored data, which no
  route gives for somebody else; the rules it follows from pass between the pods of `realtime` only and reach no
  browser. Anything that goes to an entire Space makes every one of its browsers reload: only what concerns the
  entire Space belongs there, not what moves within a conversation. Only `internal/events` builds
  subjects; NATS lets the roles use only those that the chart allows (`.infra/templates/_nats.tpl`), and a new one is
  allowed there and named in the documentation (`installation/production`) one release before the first pod uses it (specification 5.8). What
  attaches connections to other subjects (`conversations.changed`, `memberships.changed`) is the last event of a change
  when someone joins and the first when someone leaves: whoever joins is already listening when their browser reloads;
  whoever leaves no longer hears anything of what their departure triggers. Who hears an event is stated in the API
  description at the event's schema and in the specification (5.8).
- Nacho signs people in itself (decision 3, specification 5.3, built in the phases of #155): it holds email address,
  password hash and second factors in PostgreSQL. Identity providers connect over OpenID Connect next to the password
  or in its place (`signIn`), Google, Microsoft and an organization's own Keycloak among them. What the application
  needs of a provider is OpenID Connect and nothing particular to one product: Keycloak is a provider like any other,
  and the chart brings no Keycloak and applies no realm, theme or extension to one. The identity provider of the
  browser tests is a Keycloak in the namespace `sso` of the local cluster (`dev/install/keycloak.yaml`,
  `dev/scripts/provider-keycloak.sh`), outside the chart.
- Exactly one function in the server determines a request's Space, exactly one function builds URLs for emails and
  notifications, exactly one function returns the allowed origins. No code assembles hostnames or `/s/<slug>` by
  hand. The session cookie applies to exactly one hostname, never to a domain (specification 5.13).
- Objects in object storage are never overwritten and never permanently deleted right away, except the exports of Slack
  workspaces under `imports/`: they go for good once their import has ended, and no backup has them. Only `api` issues
  download URLs, only for cleared files, and only after a permission check (specification 5.10, 7.4). The prefix
  `web/` in the bucket belongs to `internal/web` alone: what lies there, `api` serves as scripts of the application
  (specification 4.2, 5.12). No upload URL and no other key is built under it.
- The server rewrites an image that a request brings along (avatar, a member's picture in a Space, a Space's icon, the
  picture of an emoji of a Space) before storing it (`imaging.MakeSquare`, for the emoji `imaging.MakeFittedPNG` and, if
  it moves, `imaging.MakeAnimation`); what arrived is never stored or served (specification 5.10).
- The search engine (OpenSearch, off by default) is never the source of anything (specification 5.11): what is in its index
  is made from PostgreSQL and may be lost at any time, who may read a hit is asked of PostgreSQL, and PostgreSQL answers
  while the engine does not. Whatever changes what the search finds of a message (its text, its files, the original it
  forwards, whether it is deleted) calls `queueForIndex` in the same transaction. Only `internal/searchengine` speaks to
  it, no request to it holds a transaction open, and what somebody typed reaches it as a value, never as a query. Both
  engines pass the same table of cases (`internal/chat/search_engine_integration_test.go`); whoever changes what the
  index holds or how it reads it raises `searchengine.Layout`.
- Of PostgreSQL and object storage, the application uses only what a managed service also offers: no extensions and
  no features of a specific S3 server without prior agreement.
- Migrations stay short: while one is running, no pod starts. Anything that can take minutes runs as a job.
- Rolling updates run old and new pods side by side. Schema and format changes therefore follow expand/contract: the
  release that first uses a new shape must not break the old one (no DROP, no NOT NULL without a default, no rename);
  only the next release does the contract step. This also applies to REST contracts, WebSocket events, NATS subjects
  and their messages, job arguments, and the session cookie: every format stays readable one version back.
- A stored workflow stays readable for good, not only one version back (specification 3.25): `readStored` in
  `internal/workflows` asks only for what running needs and never for a limit; a new limit goes into `readDefinition`.
  Whoever changes the stored format, by a kind of trigger or step or within one, adds an example of it as this release
  stores it to `apps/server/internal/workflows/testdata/stored/<version>/`, where the version is that of the next
  release (after `.github/release-please-manifest.json`), and changes none that is there: a test reads all of them.
  Whatever changes what a trigger or a step does gets a kind or a value of its own, never only a new field in a kind
  there is: the release before does not notice that field, runs the workflow without it and drops it when it saves.
- Installations may skip releases (specification 7.6); seamless and lossless is only the step to the next release.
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
- Every operation that needs a session declares what a bot's token may do with it: `x-scope` with the scope it
  needs, or `x-token: forbidden` for what only a signed-in person may do. `operationScopes` in
  `internal/api/scopes.go` applies it, and a test keeps both in step; a new operation stays closed to tokens until
  both name its scope. `/api/v1` is a contract with third parties; what only the web client uses is marked
  `x-stability: internal` and stays out of the published description (specification 3.22, 5.7).
- A connected application (specification 3.30) works through the tools of `internal/mcpserver`, and a tool only through
  the operations of the API (`api.Connected`): no query, no check of permissions, no text of a message in a log or a
  metric. `connectionOperations` in `internal/api/scopes.go` lists what tools may call; tests pin that list and the
  tools with their operations and scopes. An operation that enters the list takes its Space through `InSpace`, and one
  that answers across Spaces leaves out what the connection does not reach. The isolation test knows every tool.
- Every operation declares with `x-guest` what a guest may do with it: `allowed` (as a member of the conversation),
  `filtered` (answered, with only what the guest sees) or `forbidden`. No handler asks for the role: `internal/authz`
  answers, and whom a guest sees follows one rule, whoever shares a conversation with them (`chat.SeesMember`, and the
  queries in `memberships.sql` that spell it out for lists). A test goes through every operation as a guest, so a new
  operation is decided when it enters the description; what the Space has built for itself (groups, roles, bots, webhooks,
  its own commands, workflows) is closed to guests; its emoji are the exception, which guests use like everybody but add
  and remove none. An event about a message is built for everybody in the conversation, never from what a guest gets back
  (specification 3.3, 5.4, 5.8).
- Every operation bound to a Space declares with `x-permission` what it needs: one or more permissions of
  `internal/authz`, `owner`, `none`, or `conditional` where it depends on what it is aimed at. The description fails the
  build without it, and tests go through every operation as somebody who has it and as somebody who has not; a
  conditional one needs a case in `permissions_integration_test.go`. A new right is a permission there and in the API
  description, never a comparison with a role: `Member.As` resolves what a role allows. A query that looks for whoever
  has a permission gets the built-in roles from `authz.RolesWith` and the permission itself, which it asks of whoever has
  a role of the Space (`ListInvitingMembers`): `role` alone is `member` for them (specification 3.3, 5.4).
- Errors leave the backend only in the uniform format (`code`, `error`, `requestId`, `fields`). The codes per
  operation are listed as `x-error-codes` in the API description. Internal messages from the database, NATS, or an
  identity provider appear only in the log under the `requestId`, never in a response.
- Lists paginate via cursors; there are no unbounded result sets.
- Forms that save an entire record (Space, channel, and profile settings) send the version they read as `If-Match`;
  the server rejects outdated versions.
- The web client uses new or repurposed routes and events only in the next release: during a rollout, it still
  reaches pods of the previous release.
