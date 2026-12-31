# Nacho

Not another chat, obviously: a multi-tenant chat platform. It is open source, can be run on your own server or
Kubernetes cluster, and will also be available as a hosted service. What is built and how is defined in
[docs/specification.md](docs/specification.md); how the code is put together is in
[ARCHITECTURE.md](ARCHITECTURE.md), and the working rules are in [AGENTS.md](AGENTS.md).

Status: milestones M0 to M5 are implemented (specification 9), as is the chart for existing clusters. The
[documentation](https://u-nik.github.io/nacho-chat/) in English and German says how to use Nacho and
[how to install it](https://u-nik.github.io/nacho-chat/en/installation/overview/), with Docker Compose or Helm.

## Structure

| Path | Contents |
|---|---|
| `apps/server/` | Go: one program with the roles `api`, `realtime`, `worker`, and the command `migrate` |
| `apps/web/` | Web client (React, Vite); served by `api` |
| `apps/desktop/` | Desktop client (Tauri, Rust): a window onto an installation's web client, with a number on the icon, notifications and `nacho://` links; [its README](apps/desktop/README.md) |
| `apps/docs/` | Documentation for users and for whoever installs Nacho, in English and German (Astro, Starlight), published to GitHub Pages; the rules for writing are in [its AGENTS.md](apps/docs/AGENTS.md) |
| `.infra/` | Helm chart for every installation: local, hosted, self-hosted; under `compose/`, the installation on a single server with Docker Compose |
| `dev/` | Local only: kind, Traefik, values, manifests (mailbox, development secrets), scripts, and under `dev/install/` what the installations of `task test:install:…` run outside the chart |
| `tests/e2e/` | Browser tests against the running stack; under `docs/`, the screenshots of the user documentation |
| `tests/chart/` | Sets of values the chart checks render (`task chart:check`); under `install/`, what `task test:install:…` changes to install them in kind |
| `docs/` | Specification; an [example of the values](docs/values.example.yaml) of a production installation; [Repository](docs/repository.md), how this repository is set up on GitHub |

## Run locally

Prerequisites: Docker, [kind](https://kind.sigs.k8s.io), kubectl, [Helm](https://helm.sh) 4,
[Task](https://taskfile.dev), [mkcert](https://github.com/FiloSottile/mkcert), Go 1.27, Node 22 (22.18 or later), and
[jq](https://jqlang.org).

```sh
mkcert -install   # once: register the local certificate authority with the system
task up           # create the cluster, build and roll out everything
```

Then:

| Address | What |
|---|---|
| https://app.nacho.localhost:8443 | Nacho |
| https://mail.nacho.localhost:8443 | Mailbox for all email from the cluster (Mailpit) |
| https://files.nacho.localhost:8443 | Object storage; browsers upload and download files there, only with a signed address |

Nacho signs people in on its own pages (specification 5.3). To register: enter an address, open the link from the email
in the mailbox, set a password. Invitations also land in the mailbox.

Sign-in with Google and Microsoft is not part of the local cluster. In their place, a Keycloak in the namespace `sso`
is the identity provider of the browser tests, and the sign-in page shows its buttons. To try it, create a person in
its realm `e2e` in the admin console at https://auth.nacho.localhost:8443/auth/admin/ (login: `nacho-keycloak-admin`
in `dev/manifests/secrets.yaml`; `task urls` lists it).

Every browser resolves `*.localhost` to the local machine; no entry in `/etc/hosts` is needed. The port is 8443
because 443 is often taken on development machines.

| Command | Effect |
|---|---|
| `task deploy` | After changes to server, web client, or chart: build and roll out. Unchanged parts stay as they are |
| `task web` | Vite server with hot reload at https://app.nacho.localhost:5173; API, sign-in, and WebSocket go to the cluster |
| `task status`, `task logs -- api` | Show pods, follow a role's logs |
| `task down` | Delete the cluster including its data |

All tasks work with their own kubeconfig under `dev/.local/` and touch no other cluster, even if a different
`KUBECONFIG` is set in the shell. To look into the cluster yourself:
`kubectl --kubeconfig dev/.local/kubeconfig get pods -n nacho`.

Under `task web`, sign-in goes through the cluster; afterwards the browser is on port 8443. The session is also valid
on port 5173; just open the address there again. From there, too, the browser uploads files directly to the
cluster's object storage; for this, the origin of the Vite server is listed in `dev/values.local.yaml`
(`objectStore.extraUploadOrigins`).

## Verify

| Command | Effect |
|---|---|
| `task check` | Formatting, linting, types, unit tests, generated code, chart (also validated against the oldest and newest supported Kubernetes with `kubeconform` from a container, which fetches each schema from the network once), alert rules with `promtool` and the script of the copy outside the cluster with `rclone`, each from a container, the prompts of the unattended agents with `jq`, actions of the workflows pinned to commits, images to digests, known vulnerabilities in the libraries of server, web client and desktop client, looked up over the network (specification 7.5); without a cluster |
| `task vulnerabilities:image` | Builds the server's image and checks it for known vulnerabilities with Trivy from a container |
| `task test:integration` | Server against real PostgreSQL, NATS, object storage, clamd and OpenSearch in throwaway containers |
| `task test:e2e` | Browser tests against the cluster from `task up` |
| `task test:network` | NetworkPolicies in the cluster from `task up`: short-lived pods per role reach what they should and nothing else |
| `task test:nats` | NATS in the cluster from `task up` refuses a pod without credentials that the network lets through, and allows the roles only their subjects (specification 5.8) |
| `task test:chart` | The chart's own test (`helm test`) against the cluster from `task up`: `api` is ready |
| `task test:restore` | Backup and restore in the cluster from `task up` with the chart's jobs (specification 7.4) |
| `task test:restore:offsite` | The restore from the copy outside the cluster, with a second object storage in the cluster from `task up` as its target (specification 7.4) |
| `task test:rollout` | Rolls out a second build with other client files in the cluster from `task up` while requests for the files of both builds run (specification 5.12), and NATS starts to ask for credentials without refusing a pod (5.8); `api` runs with two pods meanwhile, and afterwards the first build runs again; needs Docker |
| `task test:install:minimal` | The chart's minimal defaults in a kind cluster of their own, without the production profile and with the Secrets from the chart's job: every pod ready and `helm test` (specification 7.6); needs Docker and the cluster from `task up` stopped |
| `task test:install:external`, `task test:install:keycloak`, `task test:install:oldest` | The chart in a kind cluster of its own with every data store outside it, with a Keycloak as the only identity provider, or bundled on the oldest supported Kubernetes, each with the network check and browser tests (specification 7.5); needs Docker and the cluster from `task up` stopped, because they take the same port. After success the cluster is deleted, after a failure it stays: `task test:install:down` deletes them all |
| `task test:install:reinstall` | Uninstalls the chart and installs it again in a kind cluster of its own: an account, a message and a file from before are there again, and the database can be restored from the backup made before (specification 7.1); needs Docker and the cluster from `task up` stopped |
| `task test:load` | Load test against the cluster from `task up`, for example `task test:load -- -members 2000`; needs Docker Desktop, which lets containers reach the machine as `host.docker.internal`; not part of the checks before a PR (specification 4.1) |
| `task test:object-store-failover` | Failure test for RustFS as a distributed setup of four nodes in throwaway containers, without a cluster; not part of the checks before a PR (specification 10, question 2) |
| `task server:generate` | Regenerate Go code from `openapi.yaml` and the SQL queries |

CI runs the tests; running them locally first is not required, only possible. On every pull request it runs `task check`,
`task test:integration` and `task vulnerabilities:image`. Before every pull request, the review skill `nacho-review`
runs. AGENTS.md says which changes need more than that, and what CI does not run and therefore runs locally, such as
`task test:rollout` and `task test:restore:offsite`.

`task test:install:minimal`, `test:network`, `test:nats`, `test:chart`, `test:e2e` and `test:restore` run in CI on
every push to `main` and by hand (Actions → CI → Run workflow, or `gh workflow run ci.yml --ref <branch>`), not on a
pull request: on GitHub's runners, the browser tests split over several of them. A run by hand does not show among the
checks of the pull request, so its description links it. The workflow "CI gap" fails every morning on which the last
passed run on `main` is more than three days old and `main` has moved on since (specification 7.5). The workflow
"Vulnerabilities" checks `main` every Monday for what has become known since the last commit.

## User documentation

| Command | Effect |
|---|---|
| `task docs:dev` | The site with hot reload at http://localhost:4321/nacho-chat/ |
| `task docs:check` | Both languages alike, labels as in the web client, build, links; part of `task check` |
| `task docs:screenshots` | Takes the screenshots again from the cluster from `task up`, in both languages |

A change on `main` under `apps/docs/` publishes the site (`.github/workflows/docs.yml`). Once per repository, Pages must
be switched on with GitHub Actions as the source: Settings → Pages, or
`gh api --method POST repos/<owner>/<repository>/pages --field build_type=workflow`.

## Agentic worker

Agents build the issues on the project board [Nacho Features](https://github.com/users/u-nik/projects/1):
[t3aw](https://github.com/u-nik/t3-code-agentic-worker) watches the board and starts a T3 Code session for every issue
that reaches the ready status of one of its workflows. `agentic-worker.yaml` holds the workflows, their statuses and
their prompts.

![The agentic worker's flow: an issue in Ready is built, its pull request rated by risk, reviewed and merged by the merge workflow; a change to the agents' own rules waits in Needs Info for a person](docs/images/agentic-worker.svg)

| Workflow | Takes | Does | Hands on to |
|---|---|---|---|
| build (`github`) | Ready | Implements the issue and opens the pull request | To Classify |
| classify (`github/classify`) | To Classify | Rates the risk: `risk:low`, `risk:medium` or `risk:high` on the pull request and the issue | In Review |
| review (`github/review`) | In Review | Reviews as deeply as the risk calls for | Approved; Ready with blocking findings |
| merge (`github/merge`) | Approved | Checks the review, the checks and the mergeability again, then squash-merges | Done; Ready with red checks or conflicts; To Classify if the pull request changed after its review |

- Pull requests of every risk level are merged without a person once their review approves them; the level decides how
  deep the review goes. The merge workflow checks everything itself and does not rely on branch protection.
- The repository is public, and only people who may write to it say what the agents do: the prompts read titles,
  descriptions, comments and reviews with commands that leave out everybody else's text. CodeRabbit's findings are hints
  to check against the code. For an issue opened by somebody else, a collaborator writes the requirement in a comment of
  their own; without one, the agent asks for it (Needs Info).
- An objection of anybody holds a merge back. Of what somebody without write access wrote, the merge workflow sees that
  it is there, not what it says: it lists it in the issue (Needs Info), and a person reads it and moves the issue back to
  Approved. A review that asks for changes holds until it is dismissed or its author approves. What the review leaves to
  a person, such as a trial on a real device, holds the merge back as well (Needs Info).
- The agents' own rules are `agentic-worker.yaml`, every `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md`, and everything
  in a `.claude/`. A pull request that changes one is always `risk:high`, and the merge workflow does not merge it: once
  everything else is in order, it sets the issue to Needs Info, and a person merges the pull request.
  What a change adds to know about the code therefore goes into an `ARCHITECTURE.md`, which is none of these.
- Every workflow can ask in the issue (Needs Info) or stop (Blocked). Answer or unblock it, then move the issue back
  to the ready status of that workflow: its thread continues.
- The build and the review share one session at a time, the merge runs one at a time, the classification without a
  limit.
- `t3aw validate` checks the file against the board; `t3aw prompt --tracker github/merge --issue <number>` shows what
  a session of a workflow would get. `task agents:check` (part of `task check`) runs the commands in the prompts against
  answers that carry a stranger's text.

## Release

release-please prepares every release (specification 7.5): each push to `main` updates the pull request
`chore(main): release X.Y.Z` with the next version from the Conventional Commits since the last release, the changelog
in `docs/changelog.md` and the version in `.infra/Chart.yaml` and in `apps/desktop/package.json` with its lock file.
`feat` raises the minor version, `fix`, `perf` and `docs` the patch version, and below 1.0 a breaking change raises the
minor version; commits of other types alone open no release pull request, and neither do commits that touch nothing but
the user documentation (`apps/docs/`, `tests/e2e/docs/`), which is published on its own. Merging that pull request cuts
the release: release-please creates the tag `vX.Y.Z` and a draft release with the changelog, and the tag starts
`release.yml`, which publishes the image and the chart, builds the packages of the desktop client for macOS, Windows and
Linux (`apps/desktop/README.md`) and attaches them, with their cosign signature bundles, `latest.json` for the apps'
updates, the chart's package, the files for Docker Compose and one `SHA256SUMS`, to the draft. Its last job alone writes
to the draft, and adds to its notes that the desktop packages are not signed for the systems yet (#148). The release notes are then written by hand (contract steps and the jobs they rely
on; specification 7.6) before the draft is published.

- The release pull request is merged only once CI has passed on `main`, browser tests included: the tag, and with it
  `release.yml`, follows the merge at once.
- `release.yml` builds nothing before CI has passed for the commit of the tag, browser tests included, a pre-release's
  as well. It waits up to two hours for the run that the merge has started. If that run failed, was cancelled or is
  missing, the release run fails: start CI on the tag with `gh workflow run ci.yml --ref vX.Y.Z` and, once it has
  passed, repeat the release run with "Re-run failed jobs".
- `release.yml` also fails if the image it is about to sign has a known vulnerability with a fix. Repeating the run does
  not help, since the tag keeps its commit: fix it on `main` (or add an exception, specification 7.5) with a title of
  the type `fix`, so that the next release follows, and delete the draft. The image of the failed one stays without a
  signature.
- Pull requests are squash-merged with their title as the commit message, which is all that release-please reads: the
  title is a Conventional Commit (AGENTS.md). This needs the repository's settings to allow only squash merging, with
  "Pull request title" as the default message. The changelog lists `feat`, `fix`, `perf` and `docs`.
- release-please needs a GitHub App, because a tag or pull request created with `GITHUB_TOKEN` starts no workflow: one
  installed on this repository with read and write access to contents, issues and pull requests, whose client ID and
  private key are the repository secrets `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY`. Without them, the
  workflow "Release pull request" fails on every push to `main`.
- Publishing the draft offers the release to the installed desktop apps, which ask GitHub for the latest published
  release (specification 3.16, 5.12); a draft reaches none, and neither does a pre-release that is only published. So a
  pre-release goes first, in this order:
  1. Tag the commit as a pre-release of the version that the open release pull request names (`v1.5.0-rc.1` for 1.5.0),
     so that the release is higher, and publish its draft as a pre-release.
  2. Rehearse it: its packages update an installed app of the release before on each system (`apps/desktop/README.md`,
     "Rehearsing a release").
  3. Offer it to the apps that receive pre-release versions: `task desktop:prerelease -- v1.5.0-rc.1`, with your own
     `gh`. The task copies its `latest.json` onto the release with the fixed tag `desktop-prerelease`, which these apps
     ask, and creates that release the first time. The release and its tag stay: installed apps rely on them.
  4. Merge the release pull request and publish the release, which replaces the pre-release in these apps as well.
- A pre-release that turns out wrong is taken back by offering the one before with the same task, or with `gh release
  delete-asset desktop-prerelease latest.json`: an app that has it ready drops it with its next check that gets an
  answer, and one that installed it waits for the next version. Take it back before you delete its release: as long as
  the file names a version that cannot be downloaded, these apps get no lower one either.
- If a published release turns out wrong all the same, `gh release edit
  <tag> --latest` with the last published release that carries a `latest.json` makes that one the latest again until a
  fixed one follows: the apps find the wrong release no more, and one that has it ready drops it with its next check
  that gets an answer. Apps that receive pre-release versions then take the pre-release that is still on offer, if they
  run an older version: take that one back as well if it has the same error.
- The desktop apps' updates have a key of their own, apart from cosign's: `release.yml` signs the update packages with
  the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` and fails without them,
  and an installed app takes only what the key signed whose public half its release carried (`plugins.updater.pubkey` in
  `apps/desktop/src-tauri/tauri.conf.json`). `apps/desktop/README.md` ("Updates") says how the key is made. If the
  secret is another key's, the run fails at its last job, before anything is attached: correct the secret and re-run the
  job "Sign the desktop updates", which the last job follows. Keep the key and its password in a second place outside
  GitHub, which shows no secret again: without the key, no installed app ever updates itself again, and everybody
  installs anew.
- Only a pre-release such as `v1.2.0-rc.1` is tagged by hand; `release.yml` then creates its draft release itself. A
  version `vX.Y.Z` comes only from release-please, which would otherwise propose the same version again later:
  `release.yml` publishes it only from the commit on `main` that raises `.github/release-please-manifest.json` to it.

## Security

Please report a vulnerability privately, as the [security policy](.github/SECURITY.md) describes. What protects `main`
and the version tags of this public repository is in [Repository](docs/repository.md).

## License

Nacho is licensed under the [Apache License 2.0](LICENSE).
