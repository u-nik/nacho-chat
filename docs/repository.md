# The repository on GitHub

`u-nik/nacho-chat` is public: anybody can open a pull request, and with it propose a workflow of their own. This page
says how the repository is set up so that what reaches `main`, a version tag or a machine of the maintainer has been let
through on purpose.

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
| Actions → Runners: none, except while a run needs one (below) | `gh api $repo/actions/runners --jq .total_count` | `0` |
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
- **The agents** open and merge pull requests with the same account, which cannot approve its own: hence 0 approvals.
  The merge workflow squash-merges only a pull request that GitHub reports as `CLEAN`. If the checks were strict, every
  merge would put the other open pull requests behind `main` (`BEHIND`), and it would stop at each of them. Required
  conversation resolution would stop it at every open comment.
- **The names of the checks** are those of the jobs in `ci.yml`. Whoever renames a job changes the ruleset with it.
  "Browser tests in the cluster" and the desktop client's jobs are not required: neither runs on every pull request.
  "Known vulnerabilities in the image" runs on every one and is not required either; the maintainer can add it.
- **A push straight to `main`** is refused, the maintainer's included. In an emergency the maintainer disables the
  ruleset and enables it again.

## Pull requests from outside

A pull request runs the workflows as it contains them, changes to them included. From a fork it gets no secrets and a
`GITHUB_TOKEN` that only reads. No workflow here uses `pull_request_target`, which would run without approval and with
the secrets of the repository.

Before approving a run, read what the pull request changes in `.github/`, in `Taskfile.yml` and in the scripts they
call. Approve it only if every job it adds or changes runs on a hosted runner, by a label such as `ubuntu-24.04`. Any
other label can mean the self-hosted runner, which also takes a job that asks for `[macOS, ARM64]` and never mentions
`self-hosted`. Such a job would wait for it, for up to 24 hours.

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

## The self-hosted runner

One job needs it, "Browser tests in the cluster" in `ci.yml`: on `main`, and when the maintainer starts it by hand.
GitHub advises against self-hosted runners in public repositories, because a pull request can ask for one with a
workflow of its own. The condition in `ci.yml` does not prevent that, since the pull request brings its own `ci.yml`,
and in a personal repository a runner cannot be limited to a branch or a workflow. What protects the machine is that no
runner is there to take such a job:

- Every workflow run from outside waits for the maintainer's approval (above).
- The runner is registered for one job (`--ephemeral`), only when that job is waiting and no pull request has a run that
  could take its place, and never installed as a service.
- The job finds nothing worth taking, because the runner has a machine, or at least an account, of its own.

A script in `ACTIONS_RUNNER_HOOK_JOB_STARTED` that refuses other jobs is no substitute: the runner treats it as a step,
and steps with `if: always()` run even after it has failed.

### The machine

Best is a Mac that holds nothing else and is erased when in doubt. On the maintainer's own Mac, it is at least a
separate account, which still shares the machine's network with the others, `localhost` included:

- a standard account without administrator rights, not signed in to iCloud, `gh`, a registry or a cloud, with no SSH
  key and nothing in its keychain;
- the home folders of the other accounts closed to it (`chmod 700`): macOS may let every account read them;
- Docker Desktop started in this account and no other Docker within reach, because whoever controls a Docker mounts
  whatever its account can read;
- the certificate authority of mkcert that the job checks (`ci.yml`), created in this account and trusted in the system
  keychain (below).

`mkcert -install` needs an administrator, and in another account it would create another authority. In the runner's
account, `mkcert localhost` creates it, and the two files it writes can go; an administrator then has the system trust
the `rootCA.pem` in the folder that `mkcert -CAROOT` names there, and keeps a copy of it:

```sh
sudo security add-trusted-cert -d -k /Library/Keychains/System.keychain rootCA.pem
```

The whole machine then trusts an authority whose key the job can read: one more reason for a Mac of its own. The trust
outlives the account, so whoever deletes the account takes it back first, with that copy:

```sh
sudo security remove-trusted-cert -d rootCA.pem
```

A virtual machine that is reset after each run would be stronger, but does not fit the job as it is: it needs macOS and
Docker, Docker Desktop needs virtualization, and Apple's framework offers that only to Linux guests. In a Linux machine,
Docker would run directly; the job would then need other labels, other downloads of kind and mkcert and another check of
the certificate authority.

### A run

1. Start the run, or wait for the push to `main`, until "Browser tests in the cluster" is waiting for a runner. Then
   list every run that has not finished:

   ```sh
   for state in queued in_progress requested waiting pending; do
     gh api --paginate "repos/u-nik/nacho-chat/actions/runs?status=$state&per_page=100" \
       --jq '.workflow_runs[] | [.event, .head_branch, .name, .html_url] | @tsv'
   done
   ```

   Go on only if every line begins with `push` or `workflow_dispatch`. Wait for any other run to finish, or cancel it,
   whatever labels its jobs show: one of them may only be queued later.

2. Create a registration token in the maintainer's account; it is valid for one hour. The runner's account gets only
   this token, never a login.

   ```sh
   gh api --method POST repos/u-nik/nacho-chat/actions/runners/registration-token --jq .token
   ```

3. In the runner's account, unpack the [runner](https://github.com/actions/runner/releases) into a new folder and start
   it there. It takes one job, is then removed from the repository and ends.

   ```sh
   ./config.sh --unattended --ephemeral --url https://github.com/u-nik/nacho-chat --token <token>
   ./run.sh
   ```

4. Delete the folder and log the account out. `--ephemeral` ends only the registration: files and processes of the job
   would stay, and so would changes it made to the runner itself. What a job left to start with the account, such as a
   launch agent or a line in `~/.zshenv`, goes only with the account. Whenever a run is in doubt, erase the Mac, or take
   back the trust in the authority of mkcert (above), delete the account and set it up again.

Without a runner, the job waits and ends after 24 hours. The required checks of a pull request do not depend on it.
