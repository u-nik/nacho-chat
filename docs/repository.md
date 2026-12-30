# The repository on GitHub

`u-nik/nacho-chat` is public: anybody can open a pull request, and with it propose a workflow of their own. This page
says how the repository is set up so that what reaches `main` or a version tag has been let through on purpose.

## Settings

Only the maintainer changes them (Settings of the repository), never an unattended agent (AGENTS.md). Each command shows
the current state. They need `gh` signed in as an account that administers the repository, and once:

```sh
repo=repos/u-nik/nacho-chat
```

| Setting | Command | Prints once it is set |
|---|---|---|
| Actions → General: a pull request from a fork runs a workflow only once the maintainer approves it ("all external contributors") | `gh api $repo/actions/permissions/fork-pr-contributor-approval --jq .approval_policy` | `all_external_contributors` |
| Actions → General: `GITHUB_TOKEN` only reads, unless a workflow asks for more | `gh api $repo/actions/permissions/workflow --jq .default_workflow_permissions` | `read` |
| Actions → Runners: none (below) | `gh api $repo/actions/runners --jq .total_count` | `0` |
| Advanced Security: private vulnerability reporting, where `.github/SECURITY.md` leads | `gh api $repo/private-vulnerability-reporting --jq .enabled` | `true` |
| Advanced Security: secret scanning | `gh api $repo --jq .security_and_analysis.secret_scanning.status` | `enabled` |
| Advanced Security: push protection, which refuses a push with a credential | `gh api $repo --jq .security_and_analysis.secret_scanning_push_protection.status` | `enabled` |
| Advanced Security: Dependabot alerts | `gh api $repo/vulnerability-alerts --silent && echo enabled` | `enabled`, otherwise a 404 |
| Rules → Rulesets | Below | The three rulesets below |

### Rulesets

All three are active.

| Applies to | Rules | Who may bypass it |
|---|---|---|
| The default branch, `~DEFAULT_BRANCH` | `pull_request` with 0 approvals, squash only; `required_status_checks` with "Checks without a cluster" and "Integration tests", both from GitHub Actions (15368), not strict; `non_fast_forward`; `deletion` | Nobody |
| The tags `refs/tags/v*` | `creation`; any other rule in it counts only for those who may not bypass it | release-please's app (`Integration`) and the maintainer (`RepositoryRole 5`, or 2, which lets the administrator through as well) |
| The tags `refs/tags/v*` | `update`, `deletion` | Nobody |

The tags need two rulesets, because a bypass applies to every rule of its ruleset: in one, whoever creates a tag could
move it as well. This shows them as they are:

```sh
gh api $repo/rulesets --jq '.[].id' | while read -r id; do
  gh api "$repo/rulesets/$id" --jq '{name, enforcement, target,
    refs: .conditions.ref_name.include,
    bypass: [.bypass_actors[] | "\(.actor_type) \(.actor_id)"],
    rules: [.rules[] |
      if .type == "required_status_checks" then {(.type): (.parameters | {
        checks: [.required_status_checks[] | "\(.context) (\(.integration_id))"],
        strict: .strict_required_status_checks_policy})}
      elif .type == "pull_request" then {(.type): (.parameters | {
        approvals: .required_approving_review_count, threads: .required_review_thread_resolution})}
      else .type end]}'
done
```

GitHub does not tell the maintainer from the agents, which work with the maintainer's account. The rulesets keep an
agent from pushing to `main`, but only AGENTS.md keeps it from creating a version tag, changing a setting or approving a
run from outside.

### What has to keep working

- **release-please** pushes only to its own branch `release-please--branches--main`, and its app opens the release pull
  request, so CI runs there and the required checks arrive. After the merge it creates the tag with the app's token:
  without the app in the bypass list, the merge would release nothing.
- **A pre-release** is tagged by hand (README, "Release"), which is why the administrator may create tags too.
- **The release with the tag `desktop-prerelease`** says which pre-release the desktop apps get that receive them
  (README, "Release"). Its one file changes with every pre-release on offer, which GitHub refuses in an immutable
  release: release immutability (Settings → General) stays off. No ruleset covers its tag, and none has to: the apps
  read the file, not the tag's commit, and take only packages signed with the key of the updates.
- **The agents** open and merge pull requests with the same account, which cannot approve its own: hence 0 approvals.
  The merge workflow squash-merges only a pull request that GitHub reports as `CLEAN`. If the checks were strict, every
  merge would put the other open pull requests behind `main` (`BEHIND`), and it would stop at each of them. Required
  conversation resolution would stop it at every open comment.
- **The names of the checks** are those of the jobs in `ci.yml`. Whoever renames a job changes the ruleset with it.
  "Browser tests in the cluster" and the desktop client's jobs are not required: neither runs on every pull request.
  "Known vulnerabilities in the image" and "Installation with Docker Compose" run on every one and are not required
  either; the maintainer can add them.
- **A push straight to `main`** is refused, the maintainer's included. In an emergency the maintainer disables the
  ruleset and enables it again.

## Pull requests from outside

A pull request runs the workflows as it contains them, changes to them included. From a fork it gets no secrets and a
`GITHUB_TOKEN` that only reads. No workflow here uses `pull_request_target`, which would run without approval and with
the secrets of the repository.

Before approving a run, read what the pull request changes in `.github/`, in `Taskfile.yml` and in the scripts they
call. Approve it only if every job it adds or changes runs on a hosted runner, by a label such as `ubuntu-24.04`. A job
with any other label waits for a runner that does not exist, for up to 24 hours.

## Actions

Every workflow names its actions by commit, with the version as a comment, because a tag can be moved.
`task workflows:check`, part of `task check`, refuses any other. A pull request can change that check along with the
workflow. GitHub's own setting, which no pull request changes, is optional here (Actions → General, "Require actions to
be pinned to a full-length commit SHA"); it leaves out reusable workflows of other repositories.

Dependabot raises no alerts for actions pinned this way, but proposes new versions of them (below), commit and comment
together. The commit of a version, for an action added by hand:

```sh
gh api repos/actions/checkout/commits/v5.1.0 --jq .sha
```

## Updates and known vulnerabilities

Once a week, Dependabot opens pull requests for what `.github/dependabot.yml` lists, for the images on Friday and for
everything else on Monday, and the workflow "Vulnerabilities" checks `main` every Monday (specification 7.5). Neither
needs a setting or a secret: Dependabot reads its file from `main`. Its first run comes right after the file reaches
`main`, with pull requests for everything that is behind by then.

- **A pull request of Dependabot** comes from a branch of this repository, so it runs without the approval of the
  maintainer, with a `GITHUB_TOKEN` that only reads and without the repository's secrets. A person reads and merges it;
  its title already is the Conventional Commit that release-please expects.
- **It starts no agent.** t3aw takes only issues from the board and skips every other item, and nothing puts pull
  requests on the board: of the 96 opened until 2026-12-23, among them release-please's, none is on it. The agents look
  for pull requests of their own account only. If the board's workflow "Auto-add to project" ever takes pull requests
  too, that does not change.
- **When the check fails**, on a pull request or on a Monday, update what it names. Dependabot may propose it already,
  but only if the project names it itself: a library that only another one brings along (`go get`, `npm audit fix`,
  `cargo update --package`) is up to you. If there is no fix yet, or it has to wait, add a line to
  `.github/vulnerability-exceptions.txt` with a reason and the last day on which it holds.
- **By hand** remain the versions of the tools in `Taskfile.yml`, `dev/scripts/` and the workflows, Trivy and
  cargo-audit among them, the images only the local cluster and the test installations use (`dev/manifests/`,
  `dev/install/`, `dev/kind-config.yaml`), the chart of NATS in `.infra/Chart.yaml`, and Go's in `apps/server/go.mod`,
  which CI builds and checks with. Dependabot raises only the last number of the Go version in the `Dockerfile`; a new
  minor version goes into both files at once.

## No self-hosted runner

Every job runs on a runner of GitHub. GitHub advises against self-hosted runners in public repositories, because a pull
request can ask for one with a workflow of its own, whatever the workflows on `main` say, and in a personal repository a
runner cannot be limited to a branch or a workflow. Until 2026-12-24, the browser tests needed one: a Mac
of the maintainer, registered by hand for one run at a time.

GitHub's runners cost a public repository nothing. One of them has four processors and 16 GB of memory, half of that in a
private repository: whoever makes this one private again has to see whether the browser tests still fit.
