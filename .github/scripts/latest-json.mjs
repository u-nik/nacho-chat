// Writes latest.json, the file an installed desktop app asks for a newer release (docs/specification.md 3.16, 5.12,
// 7.6, apps/desktop/src-tauri/src/update.rs):
//
//   node latest-json.mjs packages <folder>
//   node latest-json.mjs write <folder> <version> <address of the release's files> <tauri.conf.json>
//
// The folder holds what desktop-build.yml collected for a release. For every kind of installation that installs its
// update itself there is exactly one package: `packages` prints their names, one in a line, for release.yml to sign.
// `write` expects next to each `<package>.sig`, the signature of the Tauri CLI with the key of the updates.
// latest.json names the version and, per kind, the address of the package in the release and that signature; the
// updater plugin reads the entry `<system>-<architecture>-<kind>`. The packages of the systems (.msi, .deb, .rpm) get
// no entry: an app installed from one only says that a new version exists.
//
// Nothing is written unless every signature is one of the key in tauri.conf.json, which installed apps trust, over the
// package as it lies there, for this version. The Tauri CLI only warns when the private key it signed with belongs to
// another public key, and an app would refuse such a release without anybody noticing.
//
// The address of the file, its format and the key are contracts with installed apps (5.12): they keep asking there.
import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// What the workflow fails with, as opposed to an error of this script.
export class Refused extends Error {}

// The kinds of installation that install their update themselves, with the name of their package as the bundlers
// write it (desktop-build.yml gives the macOS archive the name of the .dmg). One archive serves both Macs.
export const kinds = [
  { targets: ["darwin-aarch64-app", "darwin-x86_64-app"], name: /_universal\.app\.tar\.gz$/, what: "the macOS app" },
  { targets: ["windows-x86_64-nsis"], name: /_x64-setup\.exe$/, what: "the NSIS installer for Windows x64" },
  { targets: ["linux-x86_64-appimage"], name: /_amd64\.AppImage$/, what: "the AppImage for x64" },
  { targets: ["linux-aarch64-appimage"], name: /_aarch64\.AppImage$/, what: "the AppImage for arm64" },
];

const base64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decode(text, what) {
  const compact = text.trim();
  if (!base64.test(compact)) throw new Refused(`${what} is not base64`);
  return Buffer.from(compact, "base64");
}

// minisign's public key as `tauri signer generate` prints it: base64 of two lines, a comment and the key, which is
// two bytes for the algorithm (Ed25519), eight for the key's ID and the key itself.
export function publicKey(text) {
  const lines = decode(text, "The public key").toString("utf8").split("\n");
  const blob = decode(lines[1] ?? "", "The public key's second line");
  if (blob.length !== 42 || blob.subarray(0, 2).toString("latin1") !== "Ed") {
    throw new Refused("The public key is no Ed25519 key of minisign");
  }
  // The key as Node reads it: the fixed header of an Ed25519 key in DER, then its 32 bytes.
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), blob.subarray(10)]);
  return { id: blob.subarray(2, 10), key: createPublicKey({ key: der, format: "der", type: "spki" }) };
}

// Checks a signature of the Tauri CLI (the content of a `.sig` file) over `data` and returns the version it names.
// The signature is base64 of minisign's four lines: a comment, the signature (algorithm, the key's ID, 64 bytes), the
// trusted comment and a signature over the first signature and that comment.
export function verify({ data, signature, key, name }) {
  const lines = decode(signature, `The signature of ${name}`).toString("utf8").split("\n");
  const prefix = "trusted comment: ";
  if (lines.length < 4 || !lines[2].startsWith(prefix)) throw new Refused(`The signature of ${name} is no signature of minisign`);
  const blob = decode(lines[1], `The signature of ${name}`);
  const global = decode(lines[3], `The signature of ${name}`);
  if (blob.length !== 74 || global.length !== 64) throw new Refused(`The signature of ${name} is no signature of minisign`);
  const algorithm = blob.subarray(0, 2).toString("latin1");
  const signed = blob.subarray(10);
  // "ED" signs the BLAKE2b hash of the file, which is what the CLI does; "Ed" signs the file itself.
  if (algorithm !== "ED" && algorithm !== "Ed") throw new Refused(`The signature of ${name} uses an unknown algorithm`);
  const message = algorithm === "ED" ? createHash("blake2b512").update(data).digest() : data;
  const comment = lines[2].slice(prefix.length);
  const ok =
    blob.subarray(2, 10).equals(key.id) &&
    verifyEd25519(null, message, key.key, signed) &&
    verifyEd25519(null, Buffer.concat([signed, Buffer.from(comment, "utf8")]), key.key, global);
  if (!ok) {
    throw new Refused(
      `The signature of ${name} is not one of the key in tauri.conf.json over this file: installed apps would refuse ` +
        "the update. The secret TAURI_SIGNING_PRIVATE_KEY and plugins.updater.pubkey belong together (README, \"Release\"). " +
        'With the right secret, re-run the job "Sign the desktop updates": this job alone finds the same signatures again',
    );
  }
  // Tab-separated fields; the app refuses a package whose signature names another version than latest.json
  // (requireSignedVersion in tauri.conf.json).
  return comment
    .split("\t")
    .find((field) => field.startsWith("version:"))
    ?.slice("version:".length);
}

// The package of every kind among the files of a folder: exactly one each.
export function packages(files) {
  return kinds.map((kind) => {
    const found = files.filter((file) => kind.name.test(file));
    if (found.length !== 1) {
      throw new Refused(`Expected one package of ${kind.what} (${kind.name}), found ${found.length}: ${found.join(", ")}`);
    }
    return { kind, name: found[0] };
  });
}

// What latest.json says for the files of a folder.
export function latest({ files, read, version, address, key }) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Refused(`${version} is no version`);
  const platforms = {};
  for (const { kind, name } of packages(files)) {
    if (!files.includes(`${name}.sig`)) throw new Refused(`${name} has no signature of the updater (${name}.sig)`);
    const signature = read(`${name}.sig`).toString("utf8").trim();
    const signedFor = verify({ data: read(name), signature, key, name });
    if (signedFor !== version) {
      throw new Refused(`${name} is signed for version ${signedFor ?? "none"}, not ${version}: installed apps would refuse it`);
    }
    for (const target of kind.targets) {
      platforms[target] = { url: `${address.replace(/\/+$/, "")}/${encodeURIComponent(name)}`, signature };
    }
  }
  return { version, platforms };
}

async function main([command, folder, version, address, config]) {
  const complete = command === "packages" ? folder : command === "write" && folder && version && address && config;
  if (!complete) {
    console.error("usage: node latest-json.mjs packages <folder>");
    console.error("       node latest-json.mjs write <folder> <version> <address of the release's files> <tauri.conf.json>");
    return 2;
  }
  try {
    if (command === "packages") {
      for (const { name } of packages(readdirSync(folder))) console.log(name);
      return 0;
    }
    const configured = JSON.parse(readFileSync(config, "utf8")).plugins?.updater?.pubkey;
    if (!configured) throw new Refused(`${config} names no key of the updates (plugins.updater.pubkey)`);
    if (!/^https:\/\//.test(address)) throw new Refused(`${address} is no https address`);
    const manifest = latest({
      files: readdirSync(folder),
      read: (name) => readFileSync(join(folder, name)),
      version,
      address,
      key: publicKey(configured),
    });
    writeFileSync(join(folder, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`latest.json: ${version} for ${Object.keys(manifest.platforms).join(", ")}`);
    return 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`::error::${error.message}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
