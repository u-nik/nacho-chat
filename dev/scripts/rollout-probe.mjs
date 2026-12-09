// The browsers of the rollout test (dev/scripts/rollout.sh, docs/specification.md 5.12). Round after round, it
// asks the Ingress for the document and for every file of build A, as a tab of A that loads its chunks, and,
// once a document of build B has come, for every file of B as well, as a browser that got that document. After
// every round it writes the number of rounds to <progress>; on SIGTERM it ends after the round in progress and
// exits with 1 if a single answer was not the file, byte for byte, under a type a browser accepts for it.
// Usage: node rollout-probe.mjs <origin> <ca> <entry script of A> <entry script of B> <assets/ of A> <assets/ of B>
//        <progress>
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import https from "node:https";
import { extname, join } from "node:path";

const [origin, caFile, entryA, entryB, dirA, dirB, progress] = process.argv.slice(2);
const target = new URL(origin);
const ca = readFileSync(caFile);
const digest = (data) => createHash("sha256").update(data).digest("hex");
// The digest of every file of both builds, from their images: a name is the same file in both.
const expected = new Map();
const names = (dir) =>
  readdirSync(dir).map((name) => {
    expected.set(name, digest(readFileSync(join(dir, name))));
    return name;
  });
const assetsA = names(dirA);
const assetsB = names(dirB);
// What a browser takes a script or a stylesheet as. Under any other type it refuses a module script, and with
// nosniff, as api answers, every script and stylesheet: the right bytes alone would still be a blank page.
const types = {
  ".js": new Set([
    "application/ecmascript",
    "application/javascript",
    "application/x-ecmascript",
    "application/x-javascript",
    "text/ecmascript",
    "text/javascript",
    "text/javascript1.0",
    "text/javascript1.1",
    "text/javascript1.2",
    "text/javascript1.3",
    "text/javascript1.4",
    "text/javascript1.5",
    "text/jscript",
    "text/livescript",
    "text/x-ecmascript",
    "text/x-javascript",
  ]),
  ".css": new Set(["text/css"]),
};
// The type without its parameters, as a browser compares it.
const essence = (type) => type.split(";")[0].trim().toLowerCase();
// The hostname resolves to 127.0.0.1 in a browser, but not everywhere in Node: the probe connects to the address
// and names the host for TLS and HTTP, as vite.config.ts does.
const agent = new https.Agent({ keepAlive: true, maxSockets: 16 });
const concurrency = 16;

function get(path) {
  return new Promise((resolve) => {
    const request = https.request(
      {
        host: "127.0.0.1",
        port: target.port || 443,
        path,
        agent,
        ca,
        servername: target.hostname,
        headers: { host: target.host },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", (error) => resolve({ status: 0, type: "", body: String(error) }));
        response.on("end", () => {
          const raw = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            type: response.headers["content-type"] ?? "",
            raw,
            body: raw.toString("utf8"),
          });
        });
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("no answer within 10 s")));
    request.on("error", (error) => resolve({ status: 0, type: "", body: String(error) }));
    request.end();
  });
}

let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});

const failures = [];
let rounds = 0;
let requests = 0;
let documentsA = 0;
let documentsB = 0;
let seenB = false;

function fail(path, answer, reason = "") {
  failures.push(`${new Date().toISOString()} ${answer.status || answer.body} ${answer.type} ${path} ${reason}`.trim());
}

async function fetchAll(paths) {
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const path = paths[next++];
      const answer = await get(path);
      requests++;
      const accepted = types[extname(path)];
      // A file under assets/ must never be answered with the document: a script tag would load HTML.
      if (answer.status !== 200 || essence(answer.type) === "text/html") {
        fail(path, answer);
      } else if (accepted && !accepted.has(essence(answer.type))) {
        fail(path, answer, "type a browser refuses");
      } else if (digest(answer.raw) !== expected.get(path.slice("/assets/".length))) {
        fail(path, answer, "other content");
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

while (!stopping) {
  const document = await get("/");
  requests++;
  if (document.status !== 200 || essence(document.type) !== "text/html") {
    fail("/", document);
  } else if (document.body.includes(`/assets/${entryB}`)) {
    documentsB++;
    seenB = true;
  } else if (document.body.includes(`/assets/${entryA}`)) {
    documentsA++;
  } else {
    // An empty page, or that of some other build: a browser would show nothing of either.
    fail("/", document, "document of neither build");
  }
  await fetchAll([...assetsA, ...(seenB ? assetsB : [])].map((name) => `/assets/${name}`));
  rounds++;
  // Whole or not at all: rollout.sh reads it at any moment.
  writeFileSync(`${progress}.tmp`, `${rounds}\n`);
  renameSync(`${progress}.tmp`, progress);
}

console.log(
  `${rounds} rounds, ${requests} requests, documents of A: ${documentsA}, of B: ${documentsB}, failed: ${failures.length}`,
);
for (const failure of failures.slice(0, 50)) {
  console.log(`  ${failure}`);
}
process.exit(failures.length > 0 || documentsB === 0 ? 1 : 0);
