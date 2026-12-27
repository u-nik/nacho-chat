import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES, type Locale } from "../src/lib/site.ts";
import { PAGES } from "../src/structure.ts";

// Checks the pages against what the build does not know: that all languages have the same pages and the same
// pictures, and that every label a page names in bold stands in the interface of that language, word for word. Part of
// `npm run lint`, so a renamed button fails here and not at the reader.
const DOCS = fileURLToPath(new URL("../src/content/docs/", import.meta.url));
const MESSAGES = new URL("../../web/src/messages/", import.meta.url);

type Catalog = { [key: string]: Catalog | string | ((...values: never[]) => string) };

// The texts in the source of a function that puts a value into one: what stands in quotation marks as a whole, and of
// a template the parts around its values, without the punctuation that leads to them.
function parts(source: string): string[] {
  const quoted = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map(([, text = ""]) => text);
  const templates = [...source.matchAll(/`((?:[^`\\]|\\.)*)`/g)].flatMap(([, text = ""]) => text.split(/\$\{[^}]*\}/));
  return [...quoted, ...trimmed(templates)].filter((text) => text !== "");
}

function trimmed(texts: string[]): string[] {
  return texts.map((text) => text.replace(/^[\s:]+|[\s:]+$/g, ""));
}

// Every label a page may name.
function texts(catalog: Catalog): Set<string> {
  const labels = new Set<string>();
  const walk = (part: Catalog) => {
    for (const value of Object.values(part)) {
      if (typeof value === "string") {
        // Of an ICU message also what stands around its placeholders and in its cases, without their names.
        const pieces = value.replace(/\{\w+(, \w+)?\}/g, "{}").split(/\{\w+, \w+,|=?\w+ \{(?!\})|[{}]/);
        for (const label of [value, ...trimmed(pieces)]) {
          labels.add(label);
        }
      } else if (typeof value === "function") {
        for (const part of parts(String(value))) {
          labels.add(part);
        }
      } else {
        walk(value);
      }
    }
  };
  walk(catalog);
  return labels;
}

const problems: string[] = [];

interface Content {
  body: string;
  images: string[];
  headings: string;
}

function read(locale: Locale, slug: string, labels: Set<string>): Content | null {
  const file = resolve(DOCS, locale, `${slug}.md`);
  const name = `${locale}/${slug}.md`;
  if (!existsSync(file)) {
    problems.push(`${name} is missing`);
    return null;
  }
  const [, front = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8")) ?? [];
  for (const field of ["title", "description"]) {
    const value = new RegExp(`^${field}: (.+)$`, "m").exec(front)?.[1]?.trim();
    if (!value) {
      problems.push(`${name} has no ${field}`);
    } else if (!/^["']/.test(value) && value.includes(" #")) {
      problems.push(`${name} needs quotation marks around its ${field}: YAML ends it at " #"`);
    }
  }
  const prose = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  // A label may go over the end of a line, not over the end of a paragraph.
  for (const [, wrapped = ""] of prose.matchAll(/\*\*((?:(?!\n\n)[\s\S])+?)\*\*/g)) {
    const label = wrapped.replace(/\s+/g, " ");
    if (!labels.has(label)) {
      problems.push(`${name} names **${label}**, which the interface does not have`);
    }
  }
  const images = [...body.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)].map(([, text = "", path = ""]) => {
    if (text === "") {
      problems.push(`${name} shows ${path} without a description`);
    }
    if (!existsSync(resolve(dirname(file), path))) {
      problems.push(`${name} shows ${path}, which does not exist`);
    }
    if (!path.includes(`/screenshots/${locale}/`)) {
      problems.push(`${name} shows ${path}, a picture in another language`);
    }
    return path.replace(`/screenshots/${locale}/`, "/screenshots/");
  });
  const headings = [...prose.matchAll(/^(#{2,}) /gm)].map(([, marks = ""]) => marks.length).join("");
  return { body, images, headings };
}

const contents = new Map<Locale, Map<string, Content | null>>();
for (const locale of LOCALES) {
  const catalog: Record<string, Catalog> = await import(new URL(`${locale}.ts`, MESSAGES).href);
  // The sections that have moved to JSON, and those that have not (issue 316).
  const moved: Catalog = JSON.parse(readFileSync(new URL(`${locale}.json`, MESSAGES), "utf8"));
  const labels = texts({ ...catalog[locale], ...moved });
  contents.set(locale, new Map(PAGES.map((slug) => [slug, read(locale, slug, labels)])));
}

// Every other language against the first one.
const [first, ...others] = LOCALES;
for (const locale of others) {
  for (const slug of PAGES) {
    const [original, translated] = [contents.get(first)?.get(slug), contents.get(locale)?.get(slug)];
    if (!original || !translated) {
      continue;
    }
    if (original.images.join() !== translated.images.join()) {
      problems.push(`${locale}/${slug} shows other pictures than ${first}/${slug}`);
    }
    if (original.headings !== translated.headings) {
      problems.push(
        `${locale}/${slug} has other sections (${translated.headings}) than ${first}/${slug} (${original.headings})`,
      );
    }
  }
}

for (const locale of LOCALES) {
  for (const file of globSync("**/*.{md,mdx}", { cwd: resolve(DOCS, locale) })) {
    if (!PAGES.includes(file.replace(/\.mdx?$/, ""))) {
      problems.push(`${locale}/${file} is not in src/structure.ts`);
    }
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`${PAGES.length} pages in ${LOCALES.length} languages, every label stands in the interface.\n`);
