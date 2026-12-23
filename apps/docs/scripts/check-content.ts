import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES, type Locale } from "../src/lib/site.ts";
import { PAGES } from "../src/structure.ts";

// Checks the pages against what the build does not know: that both languages have the same pages and the same
// pictures, and that every label a page names in bold stands in the interface of that language, word for word. Part of
// `npm run lint`, so a renamed button fails here and not at the reader.
const DOCS = fileURLToPath(new URL("../src/content/docs/", import.meta.url));
const MESSAGES = new URL("../../web/src/messages/", import.meta.url);

type Catalog = { [key: string]: Catalog | string | ((...values: never[]) => string) };

// Every text of the interface. A text with a value in it is a function: its source holds the fixed parts.
function texts(catalog: Catalog): { fixed: Set<string>; composed: string[] } {
  const fixed = new Set<string>();
  const composed: string[] = [];
  const walk = (part: Catalog) => {
    for (const value of Object.values(part)) {
      if (typeof value === "string") {
        fixed.add(value);
      } else if (typeof value === "function") {
        composed.push(String(value));
      } else {
        walk(value);
      }
    }
  };
  walk(catalog);
  return { fixed, composed };
}

const problems: string[] = [];

interface Content {
  body: string;
  images: string[];
  headings: string;
}

function read(locale: Locale, slug: string, labels: ReturnType<typeof texts>): Content | null {
  const file = resolve(DOCS, locale, `${slug}.md`);
  const name = `${locale}/${slug}.md`;
  if (!existsSync(file)) {
    problems.push(`${name} is missing`);
    return null;
  }
  const [, front = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8")) ?? [];
  for (const field of ["title", "description"]) {
    if (!new RegExp(`^${field}: \\S`, "m").test(front)) {
      problems.push(`${name} has no ${field}`);
    }
  }
  const prose = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const [, label = ""] of prose.matchAll(/\*\*(.+?)\*\*/g)) {
    if (!labels.fixed.has(label) && !labels.composed.some((text) => text.includes(label))) {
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

const catalogs: Record<Locale, ReturnType<typeof texts>> = {
  en: texts((await import(new URL("en.ts", MESSAGES).href)).en),
  de: texts((await import(new URL("de.ts", MESSAGES).href)).de),
};

for (const slug of PAGES) {
  const [en, de] = LOCALES.map((locale) => read(locale, slug, catalogs[locale]));
  if (!en || !de) {
    continue;
  }
  if (en.images.join() !== de.images.join()) {
    problems.push(`${slug} shows other pictures in German than in English`);
  }
  if (en.headings !== de.headings) {
    problems.push(`${slug} has other sections in German (${de.headings}) than in English (${en.headings})`);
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
