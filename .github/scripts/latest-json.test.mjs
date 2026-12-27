// Tests of latest-json.mjs (task workflows:test).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { kinds, latest, packages, publicKey, Refused, verify } from "./latest-json.mjs";

// A package and its signature as the Tauri CLI 2.13.1 wrote it, with a key made for this test alone, whose private
// half was thrown away:
//
//   npx tauri signer generate --ci -w test.key
//   npx tauri signer sign -f test.key -p "" --app-version 1.5.0 package.bin
//
// That the script reads what the CLI really writes is the point: the format is minisign's, in two layers of base64.
const fixture = {
  data: Buffer.from("the package of a release\n"),
  version: "1.5.0",
  key: "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDAwMzVCMEZFRTE1RTk1ODgKUldTSWxWN2gvckExQUk5RDNBdi80VkhpdWFGRGxvaHFiUlB1OGJ4UHNDbVpKYWM4RmN1Wk9iT3gK",
  signature:
    "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTSWxWN2gvckExQU4vZWJEbzZUd2ZKZEhCZWJEZEQyNnZNdnhzLzQ4blhOT3BaeXVheVY5aXp4K1QvZmRPQUZBTHdjK281MTN5WkU0bUVSQWhzY1VCL1F0eTAwaDd4K1E4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MzU2NTc4CWZpbGU6cGFja2FnZS5iaW4JdmVyc2lvbjoxLjUuMApjTlFOZW5QcmVKcmVtVkE1VjBnRXA1OGwvdTh1Z0ZkWlQ4YWZZV0dER0RtYWMreWlKSVlDMVNIMXhhZkM2RFdJUElMdTk1djNMQm13dXdoM0I2UW1Cdz09Cg==",
};

// The public key of another pair, made the same way: what tauri.conf.json holds when the secret is not its other half.
const otherKey =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEVENTJGOUY4Rjk5QkVCMDcKUldRSDY1djUrUGxTN1cxRGp6U292L0J3SncvMm1La3VHaGpTaHFtckxSMitUMWFjZUJBT3k5RmgK";

const address = "https://github.com/u-nik/nacho-chat/releases/download/v1.5.0";

// The files of a release as desktop-build.yml collects them: every package holds the fixture's bytes, so that the one
// signature fits each of them.
const updating = [
  "Nacho_1.5.0_universal.app.tar.gz",
  "Nacho_1.5.0_x64-setup.exe",
  "Nacho_1.5.0_amd64.AppImage",
  "Nacho_1.5.0_aarch64.AppImage",
];
const others = [
  "Nacho_1.5.0_universal.dmg",
  "Nacho_1.5.0_x64_en-US.msi",
  "Nacho_1.5.0_amd64.deb",
  "Nacho_1.5.0_arm64.deb",
  "Nacho-1.5.0-1.x86_64.rpm",
  "Nacho-1.5.0-1.aarch64.rpm",
];

function release(change = {}) {
  const files = new Map();
  for (const name of updating) {
    files.set(name, fixture.data);
    files.set(`${name}.sig`, Buffer.from(`${fixture.signature}\n`));
  }
  for (const name of others) files.set(name, Buffer.from("a package of the system"));
  for (const [name, content] of Object.entries(change)) {
    if (content === null) files.delete(name);
    else files.set(name, content);
  }
  return {
    files: [...files.keys()],
    read: (name) => files.get(name),
    version: fixture.version,
    address,
    key: publicKey(fixture.key),
  };
}

function refusal(...patterns) {
  return (error) => {
    assert.ok(error instanceof Refused, error.stack);
    for (const pattern of patterns) assert.match(error.message, pattern);
    return true;
  };
}

test("a signature of the Tauri CLI is one of its key and names the version", () => {
  const signed = verify({ data: fixture.data, signature: fixture.signature, key: publicKey(fixture.key), name: "package.bin" });
  assert.equal(signed, "1.5.0");
});

test("a signature of another key is refused, with what belongs together", () => {
  assert.throws(
    () => verify({ data: fixture.data, signature: fixture.signature, key: publicKey(otherKey), name: "package.bin" }),
    refusal(/package\.bin/, /TAURI_SIGNING_PRIVATE_KEY/, /plugins\.updater\.pubkey/),
  );
});

test("a file that changed after it was signed is refused", () => {
  const data = Buffer.concat([fixture.data, Buffer.from("x")]);
  assert.throws(() => verify({ data, signature: fixture.signature, key: publicKey(fixture.key), name: "package.bin" }), refusal(/package\.bin/));
});

test("a signature whose version was changed afterwards is refused", () => {
  const lines = Buffer.from(fixture.signature, "base64").toString("utf8");
  assert.match(lines, /version:1\.5\.0/);
  const signature = Buffer.from(lines.replace("version:1.5.0", "version:1.6.0")).toString("base64");
  assert.throws(() => verify({ data: fixture.data, signature, key: publicKey(fixture.key), name: "package.bin" }), refusal(/package\.bin/));
});

test("what is no key or no signature is refused, not read", () => {
  for (const key of ["", "no key", Buffer.from("a comment\nAAAA\n").toString("base64")]) {
    assert.throws(() => publicKey(key), refusal(/public key/));
  }
  for (const signature of ["", "no signature", Buffer.from("one line").toString("base64"), Buffer.from("a\nAAAA\ntrusted comment: b\nAAAA\n").toString("base64")]) {
    assert.throws(() => verify({ data: fixture.data, signature, key: publicKey(fixture.key), name: "package.bin" }), refusal(/package\.bin/));
  }
});

test("latest.json names the version and every kind that installs itself, with its address and signature", () => {
  const manifest = latest(release());
  assert.deepEqual(manifest, {
    version: "1.5.0",
    platforms: {
      "darwin-aarch64-app": { url: `${address}/Nacho_1.5.0_universal.app.tar.gz`, signature: fixture.signature },
      "darwin-x86_64-app": { url: `${address}/Nacho_1.5.0_universal.app.tar.gz`, signature: fixture.signature },
      "windows-x86_64-nsis": { url: `${address}/Nacho_1.5.0_x64-setup.exe`, signature: fixture.signature },
      "linux-x86_64-appimage": { url: `${address}/Nacho_1.5.0_amd64.AppImage`, signature: fixture.signature },
      "linux-aarch64-appimage": { url: `${address}/Nacho_1.5.0_aarch64.AppImage`, signature: fixture.signature },
    },
  });
  // The packages of the system get no entry, and no entry without a kind either: an app installed from one of them
  // would otherwise fall back to it and install a package that is not its own.
  assert.deepEqual(Object.keys(manifest.platforms).sort(), kinds.flatMap((kind) => kind.targets).sort());
});

test("the packages to sign are those that install their update themselves, one of each kind", () => {
  // As the build leaves them: without a signature of the key of the updates.
  const built = release().files.filter((name) => !name.endsWith(".sig"));
  assert.deepEqual(
    packages(built).map(({ name }) => name),
    updating,
  );
  assert.throws(() => packages(built.filter((name) => !name.endsWith(".app.tar.gz"))), refusal(/macOS app/, /found 0/));
});

test("a release that lacks a package, has two of a kind or lacks a signature gets no latest.json", () => {
  assert.throws(() => latest(release({ "Nacho_1.5.0_x64-setup.exe": null })), refusal(/NSIS/, /found 0/));
  assert.throws(
    () => latest(release({ "Nacho_1.4.0_amd64.AppImage": fixture.data })),
    refusal(/AppImage for x64/, /found 2/, /Nacho_1\.4\.0_amd64\.AppImage/),
  );
  assert.throws(() => latest(release({ "Nacho_1.5.0_universal.app.tar.gz.sig": null })), refusal(/Nacho_1\.5\.0_universal\.app\.tar\.gz\.sig/));
});

test("a package signed for another version, by another key or changed afterwards gets no latest.json", () => {
  assert.throws(() => latest({ ...release(), version: "1.6.0" }), refusal(/signed for version 1\.5\.0, not 1\.6\.0/));
  assert.throws(() => latest({ ...release(), key: publicKey(otherKey) }), refusal(/TAURI_SIGNING_PRIVATE_KEY/));
  assert.throws(() => latest(release({ "Nacho_1.5.0_aarch64.AppImage": Buffer.from("another package") })), refusal(/Nacho_1\.5\.0_aarch64\.AppImage/));
  assert.throws(() => latest({ ...release(), version: "v1.5.0" }), refusal(/no version/));
});

// The script as the release calls it.
function call(change, { key = fixture.key, version = fixture.version, to = address, command = "write" } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "latest-json-"));
  try {
    const { files, read } = release(change);
    for (const name of files) writeFileSync(join(folder, name), read(name));
    const config = join(folder, "tauri.conf.json");
    writeFileSync(config, JSON.stringify({ plugins: { updater: { pubkey: key } } }));
    const script = fileURLToPath(new URL("./latest-json.mjs", import.meta.url));
    const options = command === "write" ? [version, to, config] : [];
    const result = spawnSync(process.execPath, [script, command, folder, ...options], { encoding: "utf8" });
    const written = join(folder, "latest.json");
    return { ...result, manifest: existsSync(written) ? JSON.parse(readFileSync(written, "utf8")) : undefined };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("the script writes latest.json next to the packages", () => {
  const { status, stdout, manifest } = call();
  assert.equal(status, 0, stdout);
  assert.match(stdout, /latest\.json: 1\.5\.0 for darwin-aarch64-app, /);
  assert.deepEqual(manifest, latest(release()));
});

test("the script names the packages to sign, one in a line", () => {
  const { status, stdout } = call({}, { command: "packages" });
  assert.equal(status, 0);
  assert.deepEqual(stdout.trim().split("\n"), updating);
  const missing = call({ "Nacho_1.5.0_x64-setup.exe": null }, { command: "packages" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^::error::Expected one package of the NSIS installer/m);
  assert.equal(missing.stdout, "");
});

test("the script says how it is called when it is called otherwise", () => {
  const script = fileURLToPath(new URL("./latest-json.mjs", import.meta.url));
  for (const options of [[], ["write", "dist"], ["dist", "1.5.0", address, "tauri.conf.json"]]) {
    const { status, stderr } = spawnSync(process.execPath, [script, ...options], { encoding: "utf8" });
    assert.equal(status, 2);
    assert.match(stderr, /^usage: /);
  }
});

test("the script fails with an annotation and writes nothing when the release would not update anybody", () => {
  for (const [options, pattern] of [
    [{ key: otherKey }, /^::error::The signature of .* is not one of the key in tauri\.conf\.json/m],
    [{ key: "" }, /^::error::.* names no key of the updates/m],
    [{ version: "1.6.0" }, /^::error::.* is signed for version 1\.5\.0, not 1\.6\.0/m],
    [{ to: "http://example.org/releases" }, /^::error::.* is no https address/m],
  ]) {
    const { status, stderr, manifest } = call({}, options);
    assert.equal(status, 1, stderr);
    assert.match(stderr, pattern);
    assert.equal(manifest, undefined);
  }
});
