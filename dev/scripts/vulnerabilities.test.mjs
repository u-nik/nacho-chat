// Tests of vulnerabilities.mjs (task vulnerabilities:check). The reports are cut down from real ones, with IDs that no
// vulnerability has.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exceptionsFrom, judge, Refused, reports } from "./vulnerabilities.mjs";

const script = fileURLToPath(new URL("vulnerabilities.mjs", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "vulnerabilities-"));
after(() => rmSync(folder, { recursive: true }));

function run(args, input) {
  return spawnSync(process.execPath, [script, ...args], { input, encoding: "utf8" });
}

// Judges a report with exceptions of the test's own, not with those of the repository.
function check(kind, report, exceptions = "# none\n") {
  const file = join(folder, "exceptions.txt");
  writeFileSync(file, exceptions);
  return run([kind, file], report);
}

// As govulncheck writes them: one indented object after the other.
const stream = (...messages) => messages.map((message) => `${JSON.stringify(message, null, 2)}\n`).join("");

const config = { config: { scanner_name: "govulncheck", scan_level: "symbol", scan_mode: "source" } };
const idna = { osv: { id: "GO-2026-0000", aliases: ["CVE-2026-0000"], summary: "Excessive CPU consumption in IDNA" } };
const reached = (module, version, fixed) => ({
  finding: {
    osv: "GO-2026-0000",
    fixed_version: fixed,
    trace: [{ module, version, package: `${module}/idna`, function: "ToASCII" }, { module: "nacho", function: "ASCIIHost" }],
  },
});

const npm = (vulnerabilities, prod = 52) => ({ auditReportVersion: 2, vulnerabilities, metadata: { dependencies: { prod } } });
const lodash = (severity) => ({
  name: "lodash",
  url: "https://github.com/advisories/GHSA-0000-0000-0000",
  title: "Command Injection in lodash",
  severity,
});

const cargo = (list, more) => ({
  database: { "advisory-count": 1689 },
  lockfile: { "dependency-count": 473 },
  settings: { severity: "high", ignore: [] },
  vulnerabilities: { found: list.length > 0, count: list.length, list },
  ...more,
});
const smallvec = {
  advisory: { id: "RUSTSEC-2026-0000", aliases: ["CVE-2026-0002"], title: "Buffer overflow in SmallVec::insert_many" },
  versions: { patched: [">=0.6.14, <1.0.0", ">=1.6.1"] },
  package: { name: "smallvec", version: "0.6.9" },
};

const trivy = (system, program) => ({
  SchemaVersion: 2,
  Results: [
    { Target: "/scan/image.tar (debian 12.15)", Class: "os-pkgs", Type: "debian", ...(system && { Vulnerabilities: system }) },
    { Target: "app/nacho", Class: "lang-pkgs", Type: "gobinary", ...(program && { Vulnerabilities: program }) },
  ],
});
const stdlib = {
  VulnerabilityID: "CVE-2026-0000",
  PkgName: "stdlib",
  InstalledVersion: "v1.27.4",
  FixedVersion: "1.26.12, 1.27.5",
  Severity: "HIGH",
  Title: "net/http: Denial of Service",
};

const clean = {
  server: stream(config, { SBOM: { modules: [] } }, idna),
  web: JSON.stringify(npm({})),
  desktop: JSON.stringify(cargo([])),
  image: JSON.stringify(trivy()),
};
const vulnerable = {
  server: stream(config, idna, reached("stdlib", "v1.27.4", "v1.27.5")),
  web: JSON.stringify(npm({ lodash: { via: [lodash("high")], range: "<=4.17.23" } })),
  desktop: JSON.stringify(cargo([smallvec])),
  image: JSON.stringify(trivy(undefined, [stdlib])),
};

for (const [kind, report] of Object.entries(clean)) {
  test(`${kind}: passes a clean report`, () => {
    const result = check(kind, report);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /no known vulnerabilities$/m);
  });
}

for (const [kind, report] of Object.entries(vulnerable)) {
  test(`${kind}: fails on a vulnerability and names it`, () => {
    const result = check(kind, report);
    const [{ ids, package: name }] = reports[kind](report);
    assert.equal(result.status, 1);
    // Under every name, so that an exception can take the one the other checks know as well.
    const names = ids.length > 1 ? `${ids[0]} (${ids.slice(1).join(", ")})` : ids[0];
    assert.ok(result.stderr.includes(`${kind}: ${names} ${name}: `), result.stderr);
    assert.match(result.stderr, /fixed in|high/);
    assert.match(result.stderr, /1 known vulnerability: /);
  });
}

const incomplete = {
  "server: no report": ["server", ""],
  "server: a report cut off": ["server", clean.server.slice(0, -20)],
  "server: a report without its header": ["server", stream(idna)],
  "server: a scan that does not say what is reached": ["server", stream({ config: { scan_level: "module", scan_mode: "source" } })],
  "web: no report": ["web", ""],
  "web: no registry": ["web", JSON.stringify({ message: "connect ECONNREFUSED", error: { summary: "", detail: "" } })],
  "web: no dependencies": ["web", JSON.stringify(npm({}, 0))],
  "desktop: no report": ["desktop", ""],
  "desktop: no crates": ["desktop", JSON.stringify(cargo([], { lockfile: { "dependency-count": 0 } }))],
  "desktop: no advisories": ["desktop", JSON.stringify(cargo([], { database: { "advisory-count": 0 } }))],
  "image: no report": ["image", ""],
  "image: nothing recognized": ["image", JSON.stringify({ SchemaVersion: 2 })],
  "image: no program recognized": ["image", JSON.stringify({ ...trivy(), Results: trivy().Results.slice(0, 1) })],
};
for (const [name, [kind, report]] of Object.entries(incomplete)) {
  test(`fails on ${name}`, () => {
    const result = check(kind, report);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no complete report|not that of a complete scan/);
    assert.equal(result.stdout, "");
  });
}

test("server: only what the code reaches counts, once per module", () => {
  const imported = { finding: { osv: "GO-2026-0000", trace: [{ module: "stdlib", version: "v1.27.4", package: "net/http" }] } };
  const net = reached("golang.org/x/net", "v0.63.0", "v0.64.0");
  assert.deepEqual(reports.server(stream(config, idna, imported)), []);
  assert.deepEqual(
    reports.server(stream(config, idna, imported, net, net, reached("stdlib", "v1.27.4", "v1.27.5"))).map((one) => one.package),
    ["golang.org/x/net v0.63.0", "stdlib v1.27.4"],
  );
});

test("web: from high on, an unknown severity included, and not once more for what depends on it", () => {
  const found = (severity) =>
    reports.web(JSON.stringify(npm({ lodash: { via: [lodash(severity)], range: "*" }, async: { via: ["lodash"], range: "*" } })));
  for (const severity of ["info", "low", "moderate"]) assert.equal(found(severity).length, 0, severity);
  for (const severity of ["high", "critical", undefined]) assert.equal(found(severity).length, 1, String(severity));
});

test("desktop: refuses exceptions in audit.toml", () => {
  const report = cargo([], { settings: { severity: "high", ignore: ["RUSTSEC-2026-0000"] } });
  assert.throws(() => reports.desktop(JSON.stringify(report)), /audit\.toml ignores advisories/);
});

test("image: counts the system and the program", () => {
  const openssl = { ...stdlib, VulnerabilityID: "CVE-2026-0001", PkgName: "libssl3", InstalledVersion: "3.0.1" };
  assert.deepEqual(
    reports.image(JSON.stringify(trivy([openssl], [stdlib]))).map((one) => one.package),
    ["libssl3 3.0.1 in debian", "stdlib v1.27.4 in app/nacho"],
  );
});

test("an exception holds until its last day, under any name of the vulnerability", () => {
  const found = reports.server(vulnerable.server);
  for (const id of ["GO-2026-0000", "CVE-2026-0000"]) {
    const exceptions = exceptionsFrom(`# a comment\n\n${id} 2027-01-31 waits for x/net\n`);
    for (const today of ["2026-12-23", "2027-01-31"]) {
      const { refused, excepted } = judge(found, exceptions, today);
      assert.equal(refused.length, 0);
      assert.equal(excepted[0].exception.reason, "waits for x/net");
    }
    const { refused, excepted } = judge(found, exceptions, "2027-02-01");
    assert.equal(excepted.length, 0);
    assert.equal(refused[0].ended, "2027-01-31");
  }
});

test("passes what an exception covers and names it, and fails on one that ended", () => {
  const covered = check("server", vulnerable.server, "GO-2026-0000 9999-12-31 waits for x/net");
  assert.equal(covered.status, 0, covered.stderr);
  assert.match(covered.stdout, /server: excepted until 9999-12-31: GO-2026-0000 \(CVE-2026-0000\) stdlib v1\.27\.4: .*\(waits for x\/net\)/);
  const ended = check("server", vulnerable.server, "GO-2026-0000 2026-01-01 waits for x/net");
  assert.equal(ended.status, 1);
  assert.match(ended.stderr, /GO-2026-0000 \(CVE-2026-0000\) stdlib .*; its exception ended on 2026-01-01/);
  const broken = check("server", clean.server, "GO-2026-0000 soon waits for x/net");
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /vulnerability-exceptions\.txt:1: not "<ID>/);
});

test("an exception covers only its own vulnerability", () => {
  const { refused } = judge(reports.server(vulnerable.server), exceptionsFrom("GO-2026-0001 2027-01-31 another"), "2026-12-23");
  assert.equal(refused.length, 1);
  assert.equal(refused[0].ended, undefined);
});

for (const line of [
  "GO-2026-0000",
  "GO-2026-0000 2027-01-31",
  "GO-2026-0000 2027-01-31   ",
  "GO-2026-0000 until we have time",
  "GO-2026-0000 31.01.2027 waits for x/net",
  "GO-2026-0000 2027-02-30 waits for x/net",
  "GO-2026-0000 2027-13-01 waits for x/net",
]) {
  test(`refuses the exception "${line}"`, () => {
    assert.throws(
      () => exceptionsFrom(`# a comment\n${line}\n`),
      (error) => error instanceof Refused && error.message.includes("vulnerability-exceptions.txt:2: "),
    );
  });
}

test("names how it is called", () => {
  for (const args of [[], ["client"], ["constructor"], ["server", "a", "b"]]) {
    const result = run(args, "");
    assert.equal(result.status, 2);
    assert.match(result.stderr, /usage: .*<server\|web\|desktop\|image> /);
  }
});
