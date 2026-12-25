// Tests of ci-run.mjs (task workflows:test).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gap, Refused, release, retrying } from "./ci-run.mjs";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const start = Date.parse("2026-12-23T04:00:00Z");
const commit = "a".repeat(40);
const other = "b".repeat(40);

function run(fields) {
  const status = fields.conclusion ? "completed" : "in_progress";
  return { event: "push", head_branch: "main", head_sha: commit, status, conclusion: null, created_at: "", html_url: "url", ...fields };
}

// GitHub as the script asks it: `runs(time)` returns every run there is at that time, the newest first, and the query
// filters them. The clock moves only when somebody sleeps.
function setup({ runs, head = commit }) {
  let now = start;
  const clock = {
    now: () => now,
    sleep: async (time) => {
      now += time;
    },
  };
  const api = async (path) => {
    if (path === "commits/main") return { sha: head };
    const [route, query] = path.split("?");
    assert.equal(route, "actions/workflows/ci.yml/runs");
    const wanted = Object.fromEntries(new URLSearchParams(query));
    const found = runs(now - start).filter(
      (one) =>
        (!wanted.head_sha || one.head_sha === wanted.head_sha) &&
        (!wanted.branch || one.head_branch === wanted.branch) &&
        (!wanted.event || one.event === wanted.event) &&
        (!wanted.status || one.conclusion === wanted.status),
    );
    return { workflow_runs: found.slice(0, Number(wanted.per_page)) };
  };
  const logged = [];
  return { api, clock, log: (line) => logged.push(line), logged, elapsed: () => now - start };
}

function releasing(runs) {
  const world = setup({ runs });
  return { ...world, result: release({ ...world, commit, tag: "v1.2.0" }) };
}

function refusal(...patterns) {
  return (error) => {
    assert.ok(error instanceof Refused, error.stack);
    for (const pattern of patterns) assert.match(error.message, pattern);
    return true;
  };
}

for (const event of ["push", "workflow_dispatch"]) {
  test(`release: passes at once for a passed run of ${event}`, async () => {
    const { result, elapsed } = releasing(() => [run({ event, conclusion: "success" })]);
    assert.match(await result, /has passed/);
    assert.equal(elapsed(), 0);
  });
}

for (const conclusion of ["failure", "cancelled", "timed_out", "startup_failure"]) {
  test(`release: refuses a run that ended as ${conclusion}, and says how to go on`, async () => {
    const { result, elapsed } = releasing(() => [run({ conclusion })]);
    await assert.rejects(result, refusal(new RegExp(conclusion), /gh workflow run ci\.yml --ref v1\.2\.0/, /Re-run failed jobs/));
    assert.equal(elapsed(), 0);
  });
}

test("release: a passed run counts next to one that was cancelled", async () => {
  const { result } = releasing(() => [
    run({ event: "workflow_dispatch", conclusion: "success" }),
    run({ conclusion: "cancelled" }),
  ]);
  assert.match(await result, /has passed/);
});

test("release: a run started by hand is waited for after the first one was cancelled", async () => {
  const { result, elapsed } = releasing((time) => [
    run({ event: "workflow_dispatch", conclusion: time >= hour ? "success" : null }),
    run({ conclusion: "cancelled" }),
  ]);
  assert.match(await result, /has passed/);
  assert.equal(elapsed(), hour);
});

test("release: waits for a run in progress and refuses it once it fails", async () => {
  const { result, elapsed, logged } = releasing((time) => [run({ conclusion: time >= 40 * minute ? "failure" : null })]);
  await assert.rejects(result, refusal(/failure/));
  assert.equal(elapsed(), 40 * minute);
  assert.equal(logged.length, 1, "says once what it waits for");
});

test("release: gives up after two hours", async () => {
  const { result, elapsed } = releasing(() => [run({ status: "queued" })]);
  await assert.rejects(result, refusal(/still queued after 2 hours/, /Re-run failed jobs/));
  assert.equal(elapsed(), 2 * hour);
});

test("release: waits for a run that shows up only after the tag", async () => {
  const { result } = releasing((time) => (time >= 2 * minute ? [run({ conclusion: "success" })] : []));
  assert.match(await result, /has passed/);
});

test("release: refuses a commit without a run", async () => {
  const { result, elapsed } = releasing(() => [run({ head_sha: other, conclusion: "success" })]);
  await assert.rejects(result, refusal(/no CI run/, /gh workflow run ci\.yml --ref v1\.2\.0/));
  assert.equal(elapsed(), 5 * minute);
});

test("release: a pull request's run, which skips the browser tests, does not count", async () => {
  const { result } = releasing(() => [run({ event: "pull_request", conclusion: "success" })]);
  await assert.rejects(result, refusal(/no CI run/));
});

const at = (age) => new Date(start - age).toISOString();
const checking = (runs, head = other) => gap(setup({ runs: () => runs, head }));

test("gap: passes with a run of the last three days", async () => {
  assert.match(await checking([run({ conclusion: "success", created_at: at(3 * day) })]), /last passed/);
});

test("gap: refuses once the last passed run is older and main has moved on", async () => {
  await assert.rejects(
    checking([run({ created_at: at(0) }), run({ conclusion: "success", created_at: at(3 * day + minute) })]),
    refusal(/2026-12-20T03:59:00/, new RegExp(other), /what the last runs say/),
  );
});

test("gap: passes with an old run as long as main is still at its commit", async () => {
  assert.match(await checking([run({ conclusion: "success", created_at: at(30 * day) })], commit), /no commits since/);
});

test("gap: takes the newest passed run, started by hand or not", async () => {
  const old = run({ conclusion: "success", created_at: at(9 * day) });
  const recent = run({ event: "workflow_dispatch", conclusion: "success", created_at: at(day) });
  assert.match(await checking([recent, old]), /last passed/);
  assert.match(await checking([{ ...recent, event: "push" }, { ...old, event: "workflow_dispatch" }]), /last passed/);
});

test("gap: neither a cancelled run, a fork's pull request from its main nor a run on a branch counts", async () => {
  await assert.rejects(
    checking([
      run({ conclusion: "cancelled", created_at: at(day) }),
      run({ event: "pull_request", conclusion: "success", created_at: at(day) }),
      run({ event: "workflow_dispatch", head_branch: "feature", conclusion: "success", created_at: at(day) }),
    ]),
    refusal(/No CI run on main has passed/),
  );
});

test("a request that fails is tried again, up to five times", async () => {
  const { clock, elapsed } = setup({ runs: () => [] });
  let calls = 0;
  const flaky = retrying(async () => {
    calls += 1;
    if (calls < 5) throw new Error("HTTP 502");
    return "answer";
  }, clock);
  assert.equal(await flaky("path"), "answer");
  assert.equal(elapsed(), 100_000);

  calls = -10;
  await assert.rejects(flaky("path"), /HTTP 502/);
  assert.equal(calls, -5);
});

// The command as the workflows call it, with a gh that notes its arguments.
function command(args, answer) {
  const folder = mkdtempSync(join(tmpdir(), "ci-run-"));
  try {
    writeFileSync(join(folder, "answer"), JSON.stringify(answer));
    writeFileSync(join(folder, "gh"), `#!/bin/sh\necho "$@" >> "${folder}/calls"\ncat "${folder}/answer"\n`);
    chmodSync(join(folder, "gh"), 0o755);
    const script = fileURLToPath(new URL("ci-run.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: "owner/name" },
    });
    return { ...result, calls: result.status === 2 ? "" : readFileSync(join(folder, "calls"), "utf8") };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test("the command asks gh for the repository of the workflow and succeeds for a passed run", () => {
  const { status, stdout, calls } = command(["release", commit, "v1.2.0"], { workflow_runs: [run({ conclusion: "success" })] });
  assert.equal(status, 0, stdout);
  assert.equal(calls, `api repos/owner/name/actions/workflows/ci.yml/runs?head_sha=${commit}&per_page=100\n`);
});

test("the command fails with an annotation for a run that was cancelled", () => {
  const { status, stdout } = command(["release", commit, "v1.2.0"], { workflow_runs: [run({ conclusion: "cancelled" })] });
  assert.equal(status, 1);
  assert.match(stdout, /^::error::Nothing is published: .*cancelled/m);
});

test("the command refuses arguments it does not know", () => {
  for (const args of [[], ["release"], ["release", commit], ["release", commit, ""], ["gap", "main"], ["other"]]) {
    assert.equal(command(args, {}).status, 2, args.join(" "));
  }
});
