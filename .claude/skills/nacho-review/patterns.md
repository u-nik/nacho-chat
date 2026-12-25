# Patterns

What reviewers have flagged repeatedly, despite a rule in `AGENTS.md`. The initial entries were taken over from an
earlier project, without PR references. If a human flags something new in this repository, a line is added, with the
PR in parentheses.

## Everywhere

- Check and write not in one transaction under a lock; not re-read after waiting; notification or event before the
  commit
- New route, field, header, or event used by the web client in the same release; stored format not backward-readable
- Migration version not above the latest on `main`, or the same in two open PRs
- Error, `null`, or unknown treated as "empty" or "OK"; submitted value neither stored nor rejected
- Permission and pre-checks after the first side effect (writing a row, enqueuing a job, sending an event)
- Only the normal case: the same key twice, empty, volumes at the target values instead of test data
- Test does not fail without the change, can pass vacuously, uses old code as its oracle
- Concurrency test that prepares its next attempt while an earlier one runs already: it fails at random (#219)
- Docs, comment, or PR text promises more than the code does
- Merge with `main`: a new path misses a rule `main` gained meanwhile (`integrations_off`), or an override is lost in
  code `main` moved (a label passed to the old place, not to the new component); a mechanical merge compiles (#134)
- Cost or duration in the docs estimated instead of measured: an option of a tool sends a request per object
  (rclone's `--min-age` against S3), and latency or size changes the picture (#218)
- Test searches a whole response for a fixed date: on that day the timestamps in it match (#218)

## Backend

- Write route of a settings form without `If-Match`
- `openapi.yaml` not read: nullable parameter treated as required, error code missing from `x-error-codes`
- Job without a timeout, a log line per tick, run data without a retention period
- Long-running work done synchronously in the API pod instead of as a job with status
- Writer with a size cap that embeds `bytes.Buffer`: `io.Copy` takes the promoted `ReadFrom` and never calls the
  capped `Write` (#130)

## Frontend

- One fixed-size page used as the whole list and filtered in the browser, instead of loading all pages or filtering
  on the server
- Draft from the cache, ETag from a fresh fetch; `If-Match` without a value after a failed load
- Dialog or sheet without protection for unsaved input; delete without confirmation
- Action disabled only while `isPending`, not until after the invalidation; keyboard shortcut not disabled with it
- `Number()` without a check: NaN becomes `null`, and `null` has a meaning at the route
- Invalidation forgets what the action changes as a side effect (counters, conversation list, thread)
- State remains after closing or a context switch; sheet without reset
- A query's initial error not shown, `?? []` in front of it
- Pure logic or domain type in `use-*.ts`; area-specific knowledge in the generic client; data hook with UI setters
- UI tied to the wrong permission; permission-related `null` interpreted as empty and deleted
- `AbortController` made inside `mutationFn`: an attempt that waits for the connection has none to call off (#219)
- Row that can lose its last button without `tabIndex={-1}`; link below 44 px on a touch screen (#219)
- JSDoc and multi-line comments

## Operations

- New variable not passed through to the right role in the chart and into the local values
- Old and new worker at the same time; a wait time depends on another one that has changed
- Missing test for another Space, 412, 409, and 201 with `Location`
- Runbook deletes after a step whose failure its command does not show (`kubectl wait --for=condition=complete`), or
  while new data can still arrive (#218)
