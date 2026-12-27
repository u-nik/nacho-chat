// Tests of desktop-prerelease.mjs (task workflows:test). A stand-in takes the place of gh: nothing here reaches GitHub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixed, offer, Refused } from "./desktop-prerelease.mjs";

const manifest = (version) => `${JSON.stringify({ version, platforms: { "darwin-aarch64-app": { url: "https://x", signature: "s" } } }, null, 2)}\n`;
const prerelease = (version, change = {}) => ({
  isDraft: false,
  isPrerelease: true,
  assets: { "latest.json": manifest(version), [`Nacho_${version}_amd64.AppImage`]: "package" },
  ...change,
});

// GitHub as the script asks it, with these releases by their tag. Every command but the ones it needs fails the test.
function github(releases) {
  const world = structuredClone(releases);
  const changes = [];
  const gh = async (...args) => {
    const [area, command, tag, ...rest] = args;
    assert.equal(area, "release");
    if (command === "create") {
      const [path, ...options] = rest;
      assert.equal(world[tag], undefined, "gh creates no release twice");
      changes.push(`create ${tag}`);
      world[tag] = {
        isDraft: options.includes("--draft"),
        isPrerelease: options.includes("--prerelease"),
        latest: !options.includes("--latest=false"),
        notes: options[options.indexOf("--notes") + 1],
        assets: { "latest.json": readFileSync(path, "utf8") },
      };
      return "";
    }
    const release = world[tag];
    if (!release) throw Object.assign(new Error("Command failed"), { stderr: "release not found\n" });
    if (command === "view") {
      assert.deepEqual(rest, ["--json", "isDraft,isPrerelease,assets"]);
      const { isDraft, isPrerelease, assets } = release;
      return JSON.stringify({ isDraft, isPrerelease, assets: Object.keys(assets).map((name) => ({ name })) });
    }
    if (command === "download") {
      const [pattern, name, dir, folder] = rest;
      assert.deepEqual([pattern, dir], ["--pattern", "--dir"]);
      writeFileSync(join(folder, name), release.assets[name]);
      return "";
    }
    assert.equal(command, "upload", `an unexpected command: gh ${args.join(" ")}`);
    const [path, ...options] = rest;
    assert.deepEqual(options, ["--clobber"]);
    changes.push(`upload ${tag}`);
    release.assets["latest.json"] = readFileSync(path, "utf8");
    return "";
  };
  return { gh, world, changes };
}

async function offering(tag, releases) {
  const { gh, world, changes } = github(releases);
  const folder = mkdtempSync(join(tmpdir(), "desktop-prerelease-test-"));
  try {
    const said = await offer({ tag, gh, folder }).catch((error) => error);
    return { said, world, changes };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

async function refuses(tag, releases, pattern) {
  const { said, world, changes } = await offering(tag, releases);
  assert.ok(said instanceof Refused, `${tag}: ${said.stack ?? said}`);
  assert.match(said.message, pattern);
  assert.deepEqual(changes, []);
  assert.deepEqual(world, releases);
}

// The release with the fixed tag, with this version on offer.
const offered = (version, change = {}) => ({ isDraft: false, isPrerelease: true, assets: { "latest.json": manifest(version) }, ...change });

test("the first pre-release creates the release with the fixed tag, which is never the latest one", async () => {
  const before = { "v1.4.0": prerelease("1.4.0", { isPrerelease: false }), "v1.5.0-rc.1": prerelease("1.5.0-rc.1") };
  const { said, world, changes } = await offering("v1.5.0-rc.1", before);
  assert.match(said, /^v1\.5\.0-rc\.1 is on offer/);
  assert.deepEqual(changes, [`create ${fixed}`]);
  const { notes, ...release } = world[fixed];
  assert.deepEqual(release, { isDraft: false, isPrerelease: true, latest: false, assets: { "latest.json": manifest("1.5.0-rc.1") } });
  assert.match(notes, /Nothing to download here/);
  delete world[fixed];
  assert.deepEqual(world, before);
});

test("a later pre-release replaces the one file and nothing else, and so does the one before", async () => {
  const before = {
    "v1.5.0-rc.1": prerelease("1.5.0-rc.1"),
    "v1.5.0-rc.2": prerelease("1.5.0-rc.2"),
    [fixed]: offered("1.5.0-rc.1"),
  };
  const next = await offering("v1.5.0-rc.2", before);
  assert.deepEqual(next.changes, [`upload ${fixed}`]);
  assert.deepEqual(next.world, { ...before, [fixed]: offered("1.5.0-rc.2") });
  // Taking a pre-release back.
  const back = await offering("v1.5.0-rc.1", next.world);
  assert.deepEqual(back.changes, [`upload ${fixed}`]);
  assert.deepEqual(back.world, before);
});

test("a pre-release is offered again after the file was removed", async () => {
  const { world } = await offering("v1.5.0-rc.1", { "v1.5.0-rc.1": prerelease("1.5.0-rc.1"), [fixed]: offered("", { assets: {} }) });
  assert.deepEqual(world[fixed], offered("1.5.0-rc.1"));
});

test("what is no tag of a version is refused before anybody is asked", async () => {
  const gh = () => assert.fail("gh was called");
  for (const tag of [fixed, "latest", "1.5.0-rc.1", "v1.5", "v1.5.0-", "v1.5.0-rc..1", "v1.5.0-rc.01", "v01.5.0", "v1.5.0+build", "v1.5.0 ", "--help", "v1.5.0/x"]) {
    await assert.rejects(offer({ tag, gh, folder: "" }), (error) => error instanceof Refused && /is no tag of a version/.test(error.message), tag);
  }
  for (const version of ["1.5.0-rc.1", "1.5.0-rc-2.10", "1.5.0-0", "1.10.0-beta", "1.5.0"]) {
    const { said } = await offering(`v${version}`, { [`v${version}`]: prerelease(version) });
    assert.match(String(said), /is on offer/);
  }
});

test("a release that is missing, a draft or without latest.json is refused", async () => {
  await refuses("v1.5.0-rc.1", {}, /There is no release v1\.5\.0-rc\.1/);
  await refuses("v1.5.0-rc.1", { "v1.5.0-rc.1": prerelease("1.5.0-rc.1", { isDraft: true }) }, /is a draft/);
  await refuses("v1.5.0-rc.1", { "v1.5.0-rc.1": prerelease("1.5.0-rc.1", { assets: { "a.dmg": "" } }) }, /has no latest\.json/);
});

test("a latest.json of another version, or that is none, is refused", async () => {
  const having = (content) => ({ "v1.5.0-rc.2": prerelease("1.5.0-rc.2", { assets: { "latest.json": content } }), [fixed]: offered("1.5.0-rc.1") });
  await refuses("v1.5.0-rc.2", having(manifest("1.5.0-rc.1")), /names the version 1\.5\.0-rc\.1, not 1\.5\.0-rc\.2/);
  await refuses("v1.5.0-rc.2", having("{}"), /names the version none/);
  await refuses("v1.5.0-rc.2", having("null"), /names the version none/);
  await refuses("v1.5.0-rc.2", having("Not Found"), /is no JSON/);
});

test("a release with the fixed tag that no app or every app would read is refused", async () => {
  const having = (change) => ({ "v1.5.0-rc.1": prerelease("1.5.0-rc.1"), [fixed]: offered("1.4.0-rc.1", change) });
  await refuses("v1.5.0-rc.1", having({ isDraft: true }), /desktop-prerelease is a draft/);
  await refuses("v1.5.0-rc.1", having({ isPrerelease: false }), /not marked as a pre-release/);
});

test("an error of gh is no missing release: nothing is created", async () => {
  const failure = Object.assign(new Error("Command failed"), { stderr: "HTTP 502\n" });
  const calls = [];
  const gh = async (...args) => {
    calls.push(args[1]);
    if (args[2] === fixed) throw failure;
    return JSON.stringify({ isDraft: false, isPrerelease: true, assets: [{ name: "latest.json" }] });
  };
  await assert.rejects(offer({ tag: "v1.5.0-rc.1", gh, folder: "" }), failure);
  assert.deepEqual(calls, ["view", "view"]);
});

test("an upload that fails says that the pre-release before may be gone as well", async () => {
  const { gh } = github({ "v1.5.0-rc.2": prerelease("1.5.0-rc.2"), [fixed]: offered("1.5.0-rc.1") });
  const failing = async (...args) => {
    if (args[1] === "upload") throw Object.assign(new Error("Command failed"), { stderr: "HTTP 502\n" });
    return gh(...args);
  };
  const folder = mkdtempSync(join(tmpdir(), "desktop-prerelease-test-"));
  try {
    await assert.rejects(offer({ tag: "v1.5.0-rc.2", gh: failing, folder }), (error) => {
      assert.ok(error instanceof Refused, error.stack);
      assert.match(error.message, /^HTTP 502\nThe pre-release before it may be on offer no more either/);
      return true;
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
});

// The desktop app asks under the same tag; one of the two alone would offer to nobody.
test("the app asks for the release with this tag", () => {
  const source = readFileSync(new URL("../../apps/desktop/src-tauri/src/update.rs", import.meta.url), "utf8");
  assert.equal(source.match(/^const PRERELEASES: &str = "([^"]*)";$/m)?.[1], fixed);
});

// release.yml starts with the tags of versions only, and refuses what is none; release-please reads versions out of tags
// with TAG_PATTERN (src/util/tag-name.ts, v17) and passes over a release whose tag has none.
test("neither the release workflow nor release-please takes the tag for a version", () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /^on:\n {2}push:\n {4}tags: \["v\*\.\*\.\*"\]\n/m);
  assert.doesNotMatch(fixed, /^v.*\..*\..*$/);
  assert.doesNotMatch(fixed, /^((?<component>.*)(?<separator>[^a-zA-Z0-9]))?(?<v>v)?(?<version>\d+\.\d+\.\d+.*)$/);
});

// The script as the task calls it, with a stand-in for the command gh in front of the path.
function command(args, answers) {
  const folder = mkdtempSync(join(tmpdir(), "desktop-prerelease-test-"));
  try {
    writeFileSync(join(folder, "answers.json"), JSON.stringify(answers));
    writeFileSync(
      join(folder, "gh"),
      `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(folder, "calls"))}, args.slice(0, 3).join(" ") + "\\n");
const answer = JSON.parse(readFileSync(${JSON.stringify(join(folder, "answers.json"))}, "utf8"))[args.slice(1, 3).join(" ")] ?? "";
if (args[1] === "download") writeFileSync(args[args.indexOf("--dir") + 1] + "/latest.json", answer);
else if (answer.error) { console.error(answer.error); process.exit(1); }
else console.log(answer);
`,
    );
    chmodSync(join(folder, "gh"), 0o755);
    const script = fileURLToPath(new URL("./desktop-prerelease.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}` },
    });
    const calls = join(folder, "calls");
    return { ...result, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const published = JSON.stringify({ isDraft: false, isPrerelease: true, assets: [{ name: "latest.json" }] });

test("the command offers a pre-release with gh and says how to take it back", () => {
  const { status, stdout, stderr, calls } = command(["v1.5.0-rc.1"], {
    "view v1.5.0-rc.1": published,
    [`view ${fixed}`]: { error: "release not found" },
    "download v1.5.0-rc.1": manifest("1.5.0-rc.1"),
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^v1\.5\.0-rc\.1 is on offer/);
  assert.match(stdout, /gh release delete-asset desktop-prerelease latest\.json/);
  assert.deepEqual(calls, [
    "release view v1.5.0-rc.1",
    `release view ${fixed}`,
    "release download v1.5.0-rc.1",
    `release create ${fixed}`,
  ]);
});

test("the command fails with the reason, its own or that of gh", () => {
  const refused = command(["v1.5.0-rc.1"], { "view v1.5.0-rc.1": JSON.stringify({ isDraft: true, isPrerelease: true, assets: [] }) });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Not offered: The release v1\.5\.0-rc\.1 is a draft/);
  const failed = command(["v1.5.0-rc.1"], { "view v1.5.0-rc.1": { error: "To get started with GitHub CLI, please run: gh auth login" } });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^Not offered: .*gh auth login/);
  assert.deepEqual(failed.calls, ["release view v1.5.0-rc.1"]);
});

test("the command says how it is called when it is called otherwise", () => {
  for (const args of [[], ["v1.5.0-rc.1", "v1.5.0-rc.2"]]) {
    const { status, stderr, calls } = command(args, {});
    assert.equal(status, 2);
    assert.match(stderr, /^usage: /);
    assert.deepEqual(calls, []);
  }
});
