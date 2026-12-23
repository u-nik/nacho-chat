// Looks up the runs of CI (ci.yml) for the workflows that depend on them (docs/specification.md 7.5):
//
//   node ci-run.mjs release <commit> <tag>   release.yml: passes once CI has passed for the commit of the tag
//   node ci-run.mjs gap                      ci-gap.yml: fails when main has gone without a passed run for too long
//
// Only a run of a push or one started by hand counts. A pull request's run succeeds without the browser tests, and a
// fork can name its branch main as well. Needs gh, with GH_TOKEN, and GITHUB_REPOSITORY.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const runs = "actions/workflows/ci.yml/runs";
const complete = ["push", "workflow_dispatch"];

const poll = minute;
// How long a run may take to show up: a tag can be pushed along with its commit.
const appears = 5 * minute;
// release.yml gives the job more time than that, so that it ends with the message from here.
const patience = 2 * hour;
const longestGap = 3 * day;

// What the workflow fails with, as opposed to an error of this script.
export class Refused extends Error {}

export async function release({ commit, tag, api, clock, log }) {
  const again =
    `Start one with \`gh workflow run ci.yml --ref ${tag}\` (Actions → CI → Run workflow, on the tag); ` +
    "once it has passed, repeat this release run with \"Re-run failed jobs\"";
  const start = clock.now();
  let reported;
  for (;;) {
    const found = (await api(`${runs}?head_sha=${commit}&per_page=100`)).workflow_runs.filter((run) =>
      complete.includes(run.event),
    );
    const passed = found.find((run) => run.conclusion === "success");
    if (passed) return `CI has passed for ${commit}: ${passed.html_url}`;

    const waited = clock.now() - start;
    const open = found.find((run) => !run.conclusion);
    if (!open && found.length > 0) {
      // The newest first.
      const [last] = found;
      throw new Refused(
        `Nothing is published: CI has not passed for ${commit}, its last run ended as ${last.conclusion} (${last.html_url}). ${again}`,
      );
    }
    if (!open && waited >= appears) {
      throw new Refused(`Nothing is published: there is no CI run for ${commit} with the browser tests. ${again}`);
    }
    if (open && waited >= patience) {
      throw new Refused(
        `Nothing is published: CI for ${commit} is still ${open.status} after ${patience / hour} hours (${open.html_url}). ` +
          "Once it has passed, repeat this release run with \"Re-run failed jobs\"",
      );
    }
    const state = open ? `Waiting for CI, which is ${open.status}: ${open.html_url}` : `Waiting for a CI run for ${commit}`;
    if (state !== reported) log(state);
    reported = state;
    await clock.sleep(poll);
  }
}

export async function gap({ api, clock }) {
  const found = await Promise.all(
    complete.map((event) => api(`${runs}?branch=main&status=success&event=${event}&per_page=1`)),
  );
  // By the time it was created: repeating an old run says nothing about what main has become since.
  const [last] = found
    .flatMap((page) => page.workflow_runs)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const { sha: head } = await api("commits/main");
  const known = last && `The last passed CI run on main is from ${last.created_at}, for ${last.head_sha} (${last.html_url})`;
  if (last?.head_sha === head) return `${known}; there have been no commits since`;
  if (last && clock.now() - Date.parse(last.created_at) <= longestGap) return known;
  throw new Refused(
    `${known ?? "No CI run on main has passed"}, and main is at ${head} by now. ` +
      "The browser tests need the self-hosted runner: see whether one is registered and what the last runs say (Actions → CI)",
  );
}

// Tries again, so that one failed request does not end a wait of two hours.
export function retrying(call, clock, attempts = 5) {
  return async (path) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await call(path);
      } catch (error) {
        if (attempt === attempts) throw error;
        await clock.sleep(attempt * 10_000);
      }
    }
  };
}

async function main([command, ...rest]) {
  const [commit, tag] = rest;
  if (!(command === "release" && commit && tag && rest.length === 2) && !(command === "gap" && rest.length === 0)) {
    console.error("usage: node ci-run.mjs release <commit> <tag> | gap");
    return 2;
  }
  const clock = { now: Date.now, sleep };
  const gh = async (path) => {
    const { stdout } = await promisify(execFile)("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/${path}`], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: minute,
    });
    return JSON.parse(stdout);
  };
  const options = { api: retrying(gh, clock), clock, log: console.log };
  try {
    console.log(await (command === "release" ? release({ ...options, commit, tag }) : gap(options)));
    return 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.log(`::error::${error.message}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
