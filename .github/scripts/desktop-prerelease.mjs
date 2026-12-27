// Offers a pre-release to the desktop apps whose person receives pre-release versions (docs/specification.md 3.16, 5.12,
// 7.6, README "Release"). The maintainer runs it with their own gh, once the pre-release has been rehearsed:
//
//   task desktop:prerelease -- v1.5.0-rc.1
//
// GitHub has no address for "the latest pre-release", so these apps ask a release with a fixed tag, which carries
// nothing but a `latest.json`: the copy of that of the pre-release on offer. The script copies the file there and changes
// nothing else; the first time it creates that release. An app that finds a version there downloads its package from the
// release of the version itself, so the script refuses what the apps could not download or would refuse.
//
// The tag is a contract with installed apps (5.12), which keep asking there.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// apps/desktop/src-tauri/src/update.rs (PRERELEASES) repeats it; a test compares them.
export const fixed = "desktop-prerelease";
const file = "latest.json";

const title = "Pre-release of the desktop app on offer";
const notes = `Nothing to download here. \`${file}\` tells the installed desktop apps with "Receive pre-release versions" turned on
which pre-release is on offer, and they download it by themselves. The packages are in the release of that version.

This release keeps its tag and stays a pre-release: the apps ask here.
`;

// A version as the apps read it (semantic versioning, without build metadata), with the "v" of a tag.
const number = "(?:0|[1-9]\\d*)";
const part = `(?:${number}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const versionTag = new RegExp(`^v${number}\\.${number}\\.${number}(?:-${part}(?:\\.${part})*)?$`);

// What the task fails with, as opposed to an error of this script.
export class Refused extends Error {}

// What gh says went wrong, for example without a sign-in or a network.
const reason = (error) => (error.stderr || error.message).trim();

// What GitHub says about a release, or undefined if there is none with this tag.
async function look(gh, tag) {
  try {
    return JSON.parse(await gh("release", "view", tag, "--json", "isDraft,isPrerelease,assets"));
  } catch (error) {
    if (String(error.stderr).includes("release not found")) return undefined;
    throw error;
  }
}

// `gh` runs the GitHub CLI with these arguments and returns its output; `folder` is an empty one to download into.
export async function offer({ tag, gh, folder }) {
  if (!versionTag.test(tag)) throw new Refused(`${tag} is no tag of a version, such as v1.5.0-rc.1`);
  const release = await look(gh, tag);
  if (!release) throw new Refused(`There is no release ${tag}`);
  if (release.isDraft) {
    throw new Refused(
      `The release ${tag} is a draft, whose files are not public: the apps would find the version and fail to download ` +
        "it. Publish it as a pre-release and rehearse it first (apps/desktop/README.md)",
    );
  }
  if (!release.assets.some((asset) => asset.name === file)) {
    throw new Refused(`The release ${tag} has no ${file}: its packages update no app`);
  }

  // All of it before anything changes.
  const target = await look(gh, fixed);
  if (target?.isDraft) {
    throw new Refused(`The release ${fixed} is a draft, which no app can read: publish it as a pre-release, then repeat this`);
  }
  if (target && !target.isPrerelease) {
    throw new Refused(
      `The release ${fixed} is not marked as a pre-release. GitHub could take it for the latest release, and every app ` +
        `would get what it offers: \`gh release edit ${fixed} --prerelease\`, then repeat this`,
    );
  }

  await gh("release", "download", tag, "--pattern", file, "--dir", folder);
  const path = join(folder, file);
  let version;
  try {
    version = JSON.parse(readFileSync(path, "utf8"))?.version;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Refused(`The ${file} of ${tag} is no JSON`);
  }
  if (version !== tag.slice(1)) {
    throw new Refused(`The ${file} of ${tag} names the version ${version ?? "none"}, not ${tag.slice(1)}`);
  }

  if (target) {
    try {
      await gh("release", "upload", fixed, path, "--clobber");
    } catch (error) {
      // gh removes the file that is there before it uploads the new one.
      throw new Refused(`${reason(error)}\nThe pre-release before it may be on offer no more either: repeat this`);
    }
  } else {
    await gh("release", "create", fixed, path, "--prerelease", "--latest=false", "--title", title, "--notes", notes);
  }
  return `${tag} is on offer to the desktop apps that receive pre-release versions. To take it back, offer the one before or run
  gh release delete-asset ${fixed} ${file}`;
}

async function main(options) {
  const [tag] = options;
  if (!tag || options.length !== 1) {
    console.error("usage: task desktop:prerelease -- <tag of a published pre-release, such as v1.5.0-rc.1>");
    return 2;
  }
  const gh = async (...args) => (await promisify(execFile)("gh", args, { timeout: 60_000 })).stdout;
  const folder = mkdtempSync(join(tmpdir(), "desktop-prerelease-"));
  try {
    console.log(await offer({ tag, gh, folder }));
    return 0;
  } catch (error) {
    if (!(error instanceof Refused) && error.stderr === undefined) throw error;
    console.error(`Not offered: ${reason(error)}`);
    return 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
