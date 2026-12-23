# The repository on GitHub

`u-nik/nacho-chat` is public: anybody can open a pull request, and with it propose a workflow of their own. This page
says how the repository is set up so that what reaches `main`, a version tag or a machine of the maintainer has been let
through on purpose.

## Settings

Only the maintainer changes them (Settings of the repository), never an unattended agent. Each command shows the
current state; the comment says what it prints once the setting is on. They need `gh` signed in as an account that
administers the repository.

```sh
repo=repos/u-nik/nacho-chat

# Actions → General: a pull request from a fork runs a workflow only once the maintainer approves it.
gh api $repo/actions/permissions/fork-pr-contributor-approval --jq .approval_policy    # all_external_contributors

# Actions → General: GITHUB_TOKEN only reads, unless a workflow asks for more.
gh api $repo/actions/permissions/workflow --jq .default_workflow_permissions           # read

# Advanced Security: private vulnerability reporting (.github/SECURITY.md leads there).
gh api $repo/private-vulnerability-reporting --jq .enabled                             # true

# Advanced Security: secret scanning, and push protection, which refuses a push with a credential.
gh api $repo --jq '.security_and_analysis | .secret_scanning.status, .secret_scanning_push_protection.status'
                                                                                       # enabled, enabled

# Advanced Security: Dependabot alerts.
gh api $repo/vulnerability-alerts --silent && echo enabled                             # enabled; otherwise a 404

# Actions → Runners: none, except while a run needs one (below).
gh api $repo/actions/runners --jq '.runners[].name'                                    # nothing

# Rules → Rulesets: the three below.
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

### Rulesets

All three are active.

| Applies to | Rules | Who may bypass it |
|---|---|---|
| The default branch, `~DEFAULT_BRANCH` | `pull_request` with 0 approvals; `required_status_checks` with "Checks without a cluster" and "Integration tests", both from GitHub Actions (15368), not strict; `non_fast_forward`; `deletion` | Nobody |
| The tags `refs/tags/v*` | `creation` | release-please's app (`Integration`) and the repository's administrator (`RepositoryRole 5`) |
| The tags `refs/tags/v*` | `update`, `deletion` | Nobody |

The tags need two rulesets, because a bypass applies to every rule of its ruleset: in one, whoever creates a tag could
move it as well.

The rulesets do not tell the maintainer from the agents, which work with the maintainer's account. They keep an agent
from pushing to `main`, but not from creating a tag or from changing the rulesets: that is up to its instructions
(`agentic-worker.yaml`).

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
- **A push straight to `main`** is refused, the maintainer's included. In an emergency the maintainer disables the
  ruleset and enables it again.

## Pull requests from outside

A pull request runs the workflows as it contains them, changes to them included. From a fork it gets no secrets and a
`GITHUB_TOKEN` that only reads. No workflow here uses `pull_request_target`, which would run without approval and with
the secrets of the repository.

Before approving a run, read what the pull request changes in `.github/`, in `Taskfile.yml` and in the scripts they
call. Never approve one that sends another job to `self-hosted`: it would wait for the runner, for up to 24 hours, and
get the machine.

## Actions

Every workflow names its actions by commit, with the version as a comment, because a tag can be moved.
`task workflows:check`, part of `task check`, refuses any other. Dependabot raises no alerts for actions pinned this
way, so whoever maintains the workflows looks for new versions by hand. The commit of a version:

```sh
gh api repos/actions/checkout/commits/v5.1.0 --jq .sha
```

## The self-hosted runner

One job needs it, "Browser tests in the cluster" in `ci.yml`: on `main`, and when the maintainer starts it by hand.
GitHub advises against self-hosted runners in public repositories, because a pull request can ask for one with a
workflow of its own. The condition in `ci.yml` does not prevent that, since the pull request brings its own `ci.yml`,
and in a personal repository a runner cannot be limited to a branch or a workflow. What protects the machine is that no
runner is there to take such a job:

- Every workflow run from outside waits for the maintainer's approval (above).
- The runner is registered for one job (`--ephemeral`), only when that job is the only one waiting, and never installed
  as a service.
- The job finds nothing worth taking, because the runner has a machine, or at least an account, of its own.

A script in `ACTIONS_RUNNER_HOOK_JOB_STARTED` that refuses other jobs is no substitute: the runner treats it as a step,
and steps with `if: always()` run even after it has failed.

### The machine

Best is a Mac that holds nothing else and is erased when in doubt. On the maintainer's own Mac, it is at least a separate
account:

- a standard account without administrator rights, not signed in to iCloud, `gh`, a registry or a cloud, with no SSH
  key and nothing in its keychain;
- the home folders of the other accounts closed to it (`chmod 700`): macOS may let every account read them;
- Docker Desktop started in this account and no other Docker within reach, because whoever controls a Docker mounts
  whatever its account can read;
- `mkcert -install` once, as the job requires (`ci.yml`). The whole machine then trusts this certificate authority,
  whose key the job can read: one more reason for a Mac of its own.

A virtual machine that is reset after each run would be stronger, but does not fit the job as it is: it needs macOS and
Docker, Docker Desktop needs virtualization, and Apple's framework offers that only to Linux guests. In a Linux machine,
Docker would run directly; the job would then need other labels, other downloads of kind and mkcert and another check of
the certificate authority.

### A run

1. Start the run, or wait for the push to `main`. Right before the next step, list the jobs that wait for the runner:
   it has to be this one alone, with the event `push` or `workflow_dispatch`.

   ```sh
   repo=repos/u-nik/nacho-chat
   for status in queued in_progress; do
     gh api "$repo/actions/runs?status=$status" --jq '.workflow_runs[] | "\(.id) \(.event) \(.head_branch)"'
   done | while read -r id event branch; do
     gh api "$repo/actions/runs/$id/jobs" --jq '.jobs[]
       | select(.status == "queued" and (.labels | index("self-hosted"))) | .name' | sed "s|^|$event $branch $id: |"
   done
   ```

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
   would stay, and so would changes it made to the runner itself.

Without a runner, the job waits and ends after 24 hours. The required checks of a pull request do not depend on it.
