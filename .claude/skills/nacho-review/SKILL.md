---
name: nacho-review
description: Reviews a change before the PR in three passes (logic, context, scope) against the error patterns that reviewers in this repository have flagged so far. Use before every PR and after fixing review findings. Invoke with /nacho-review [base branch | PR number | path]
---

# nacho-review

Whoever wrote the code does not review it themselves: a subagent with fresh context gets this skill and
the base, not the author's own assessment. The three passes one after another, in this order; for large
changes, one subagent per pass.

```sh
git fetch -q origin
BASE=$(git merge-base origin/main HEAD)
git diff --stat "$BASE"
```

## 1. Logic

No checklist. Read the whole diff and walk through every new or changed function:

- Every variant of the input through every branch. Which one runs over zero rows and reports success,
  which one returns silently?
- Every piece of state that is set, up to the place that resets it. Is that place missing on error,
  cancellation, a second call, a keyboard shortcut during a running action, a switch of Space or
  conversation?
- Every value read before a lock or an `await`: is it still valid afterwards?
- Every event duplicated, delayed, out of order, or not at all: is the state correct afterwards, and does
  the reconnect catch it up?
- What does the user see on error, and can they keep working?

## 2. Context

For each changed unit (route, service method, query, job, event, hook, component):

- **Neighbor.** Open the code that does the same for another resource, another entry point (route, slash
  command, job), or the same record. List what it does: Space transaction, lock and ordering, permissions,
  validation, error codes, `If-Match`, rate limit, event after the commit, audit entry, confirmation
  prompt, invalidation, test from another Space. Whatever is missing in the new code is a candidate.
- **Existing code.** Do the new function, constant, or parser already exist? Search for the concept.
- **Consumers.** Who else uses the changed symbol or format: tests, docs, web client, pods of the previous
  release, open tabs with an old client?
- **Specification.** Read the sections of `docs/specification.md` and the `ARCHITECTURE.md` that the change
  touches, and the `AGENTS.md`; do not infer from the name. Does the change deviate without changing them in the
  same pull request? Does it write into an `AGENTS.md` what is no rule for every change (it belongs in the
  `ARCHITECTURE.md`), or does an `ARCHITECTURE.md` name an exception to a rule that
  does not point to it for that?

Then check the diff against `patterns.md`.

## 3. Scope

First list what the PR permanently introduces (table, job, route, event, subject, permission, dependency,
state, coupling, convention). For each entry: who already holds this today, what does it cost in
operation, how small would the solution be without it? Then:

- Does it belong in `api`, `realtime`, or `worker`? In the application, in Keycloak, or in the chart? In
  the server or in the client?
- Root cause fixed, or logic built around a bug?
- Does an existing building block solve the same thing (job queue, permission layer, Space transaction,
  `lib/realtime/`, error catalog)?
- Bigger than the task? New language, new binary, new dependency, new data store without a decision?
- Is something fundamental decided in passing (permissions, tenant isolation, data storage, new
  convention)?
- Shared file (common Go packages, `lib/api/`, `lib/realtime/`, `components/ui/`): what does it now know
  about a single domain? Does every new field fit the name of its type? Has a value (`null`, empty)
  acquired a second meaning?
- Does the PR mix fix, refactoring, and new feature? Are things named as in the database, API, and
  specification?

## Output

A finding stays only with location (`file:line`), scenario (concrete input, wrong result), and evidence
(lines, neighboring code, rule, or counter-check). Scope first, then by severity:

```
[blocking | should | note] file:line — summary
Scenario: …
Evidence: …
```

Not a finding: tests for code that was only moved, expand/contract for something that has not been in any
release yet, performance claims without measurement, style without consequence. At the end, "Not checked: …".

After fixing, run the diff of the fix through 1 and 2 again and look for the same pattern at the sibling
sites. Dismiss only with a counter-check.
