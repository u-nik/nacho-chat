import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE, LOCALES, SITE } from "../src/lib/site.ts";
import { PAGES } from "../src/structure.ts";

// Reads the built site and follows every link within it: pages, headings, pictures and the Markdown files. Part of
// `npm run build`, so nothing is published with a link that leads nowhere.
const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

const pages = new Map(
  globSync("**/*.html", { cwd: DIST }).map((file) => {
    const html = readFileSync(join(DIST, file), "utf8");
    return [file, { html, ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id)) }];
  }),
);

// The file an address of the site is served from.
function fileOf(path: string): string {
  const below = decodeURIComponent(path.slice(BASE.length)).replace(/^\//, "");
  return below === "" || below.endsWith("/") ? `${below}index.html` : below;
}

const problems: string[] = [];

// An empty folder would have no broken links either.
for (const locale of LOCALES) {
  for (const slug of PAGES) {
    const file = slug === "index" ? `${locale}/index.html` : `${locale}/${slug}/index.html`;
    if (!pages.has(file)) {
      problems.push(`${file} was not built`);
    }
  }
}

function follow(source: string, address: string, base: string) {
  const url = new URL(address.replaceAll("&amp;", "&"), base);
  if (url.origin !== SITE) {
    return;
  }
  const file = fileOf(url.pathname);
  if (!url.pathname.startsWith(`${BASE}/`) || !existsSync(join(DIST, file))) {
    problems.push(`${source}: ${address} leads nowhere`);
    return;
  }
  const anchor = decodeURIComponent(url.hash.slice(1));
  if (anchor && !(pages.get(file)?.ids.has(anchor) ?? true)) {
    problems.push(`${source}: ${address} names a heading that does not exist`);
  }
}

for (const [file, { html }] of pages) {
  // The page for a missing address announces addresses of its own in every language, which nobody serves.
  const tags = file === "404.html" ? "a|img|script" : "a|img|link|script";
  const base = `${SITE}${BASE}/${file.replace(/index\.html$/, "")}`;
  for (const [, address = ""] of html.matchAll(new RegExp(`<(?:${tags})\\s[^>]*?(?:href|src)="([^"]+)"`, "g"))) {
    follow(file, address, base);
  }
}

for (const file of globSync(["**/*.md", "**/*.txt"], { cwd: DIST })) {
  // A heading in a link to Markdown is checked on the page itself, which holds the same link.
  for (const [, address = ""] of readFileSync(join(DIST, file), "utf8").matchAll(/\]\(([^)\s]+)\)/g)) {
    follow(file, address, `${SITE}${BASE}/${file}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(`${[...new Set(problems)].join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`${pages.size} pages, every link within the site leads somewhere.\n`);
