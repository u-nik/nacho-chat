// Judges the report of a vulnerability scanner (task vulnerabilities:check and vulnerabilities:image,
// docs/specification.md 7.5) and fails on every vulnerability in it that has no exception:
//
//   <scanner, report as JSON> | node vulnerabilities.mjs <server|web|desktop|image> [<file of exceptions>]
//
//   server    govulncheck: what the server's code reaches, whatever its severity
//   web       npm audit: high and critical, and whatever names no severity
//   desktop   cargo audit: high and critical, and whatever names no severity (apps/desktop/src-tauri/.cargo/audit.toml)
//   image     Trivy: high and critical with a fix (image-vulnerabilities.sh)
//
// An exception is a line in .github/vulnerability-exceptions.txt, with its last day and a reason; the tests name a file
// of their own.
//
// The scanners' exit codes say little: some also fail on what an exception covers, some never. What counts is the
// report, and one that is missing, cut off or from a scan that saw nothing fails like a vulnerability.
import { readFileSync, realpathSync } from "node:fs";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const exceptionsFile = ".github/vulnerability-exceptions.txt";

// What the check fails with, as opposed to an error of this script.
export class Refused extends Error {}

function parse(json) {
  try {
    return JSON.parse(json);
  } catch {
    throw new Refused("The scanner wrote no complete report: what it says is above");
  }
}

function demand(holds, what) {
  if (!holds) throw new Refused(`The report is not that of a complete scan: ${what}`);
}

// One entry per vulnerability and package. `ids` holds every name an exception may use, the first is shown.
export const reports = {
  server(report) {
    // JSON objects one after the other, indented: only the first line of one is a lone brace.
    const messages = report.trim().split(/\n(?=\{\n)/).map(parse);
    const config = messages.find((message) => message.config)?.config;
    demand(config?.scan_mode === "source" && config.scan_level === "symbol", "it does not say what the code reaches");
    const advisories = new Map(messages.filter((message) => message.osv).map(({ osv }) => [osv.id, osv]));
    const found = new Map();
    for (const { finding } of messages) {
      // The first frame names a function only if the code reaches it; otherwise it ends at the package or module.
      const [vulnerable] = finding?.trace ?? [];
      if (!vulnerable?.function) continue;
      const advisory = advisories.get(finding.osv);
      found.set(`${finding.osv} ${vulnerable.module}`, {
        ids: [finding.osv, ...(advisory?.aliases ?? [])],
        package: `${vulnerable.module} ${vulnerable.version}`,
        fixed: finding.fixed_version,
        title: advisory?.summary,
      });
    }
    return [...found.values()];
  },

  web(report) {
    const { auditReportVersion, vulnerabilities, metadata, message } = parse(report);
    // Without the registry, npm writes only a message.
    demand(
      auditReportVersion === 2 && vulnerabilities && metadata?.dependencies?.prod > 0,
      message ?? "npm audit names no dependencies",
    );
    const found = new Map();
    for (const { via, range } of Object.values(vulnerabilities)) {
      for (const advisory of via) {
        // A name stands for a dependency with an entry of its own.
        if (typeof advisory === "string" || ["info", "low", "moderate"].includes(advisory.severity)) continue;
        found.set(`${advisory.url} ${advisory.name}`, {
          ids: [advisory.url.split("/").pop()],
          package: `${advisory.name} ${range}`,
          title: `${advisory.title} (${advisory.severity})`,
        });
      }
    }
    return [...found.values()];
  },

  desktop(report) {
    const { database, lockfile, settings, vulnerabilities } = parse(report);
    demand(database?.["advisory-count"] > 0 && lockfile?.["dependency-count"] > 0, "cargo audit names no advisories or no crates");
    demand(settings.ignore.length === 0, `audit.toml ignores advisories; exceptions belong in ${exceptionsFile}`);
    return vulnerabilities.list.map((entry) => ({
      ids: [entry.advisory.id, ...entry.advisory.aliases],
      package: `${entry.package.name} ${entry.package.version}`,
      fixed: entry.versions.patched.join(" or "),
      title: entry.advisory.title,
    }));
  },

  image(report) {
    const { SchemaVersion, Results } = parse(report);
    // Trivy lists what it recognized, clean or not.
    demand(
      SchemaVersion === 2 && ["os-pkgs", "lang-pkgs"].every((kind) => Results?.some(({ Class }) => Class === kind)),
      "Trivy did not find both a system and a program in the image",
    );
    return Results.flatMap(({ Class, Target, Type, Vulnerabilities }) =>
      (Vulnerabilities ?? []).map((entry) => ({
        ids: [entry.VulnerabilityID, ...(entry.VendorIDs ?? [])],
        package: `${entry.PkgName} ${entry.InstalledVersion} in ${Class === "os-pkgs" ? Type : Target}`,
        fixed: entry.FixedVersion,
        title: `${entry.Title ?? "no title"} (${entry.Severity.toLowerCase()})`,
      })),
    );
  },
};

export function exceptionsFrom(content) {
  return content.split("\n").flatMap((line, index) => {
    if (/^\s*(#|$)/.test(line)) return [];
    const [, id, until, reason] = /^(\S+)\s+(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(line) ?? [];
    const day = new Date(`${until}T00:00:00Z`);
    // Also not the 30th of February, which Date takes for a day in March.
    if (!id || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== until) {
      throw new Refused(`${exceptionsFile}:${index + 1}: not "<ID> <last day, YYYY-MM-DD> <reason>": ${line}`);
    }
    return [{ id, until, reason: reason.trim() }];
  });
}

// Sorts what was found into what fails the check and what an exception still covers on `today` (YYYY-MM-DD).
export function judge(found, exceptions, today) {
  const refused = [];
  const excepted = [];
  for (const vulnerability of found) {
    const named = exceptions.filter(({ id }) => vulnerability.ids.includes(id));
    const valid = named.find(({ until }) => until >= today);
    if (valid) excepted.push({ ...vulnerability, exception: valid });
    else refused.push({ ...vulnerability, ended: named.map(({ until }) => until).sort().pop() });
  }
  return { refused, excepted };
}

function describe({ ids: [id, ...aliases], package: name, title, fixed }) {
  const names = aliases.length > 0 ? `${id} (${aliases.join(", ")})` : id;
  return `${names} ${name}: ${title ?? "no title"}${fixed ? `; fixed in ${fixed}` : ""}`;
}

async function main(args) {
  const [kind, file = new URL(`../../${exceptionsFile}`, import.meta.url)] = args;
  if (args.length < 1 || args.length > 2 || !Object.hasOwn(reports, kind)) {
    console.error(`usage: <scanner> | node vulnerabilities.mjs <${Object.keys(reports).join("|")}> [<file of exceptions>]`);
    return 2;
  }
  try {
    // The report first: a scanner whose output nobody reads adds an error of its own.
    const report = await text(process.stdin);
    const exceptions = exceptionsFrom(readFileSync(file, "utf8"));
    const found = reports[kind](report);
    const { refused, excepted } = judge(found, exceptions, new Date().toISOString().slice(0, 10));
    for (const one of excepted) {
      console.log(`${kind}: excepted until ${one.exception.until}: ${describe(one)} (${one.exception.reason})`);
    }
    for (const one of refused) {
      console.error(`${kind}: ${describe(one)}${one.ended ? `; its exception ended on ${one.ended}` : ""}`);
    }
    if (refused.length > 0) {
      throw new Refused(
        `${refused.length} known ${refused.length === 1 ? "vulnerability" : "vulnerabilities"}: update what is affected; ` +
          `if that is not possible yet, ${exceptionsFile} takes an exception with a reason and an end`,
      );
    }
    console.log(`${kind}: no known vulnerabilities${excepted.length > 0 ? " without an exception" : ""}`);
    return 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`${kind}: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
