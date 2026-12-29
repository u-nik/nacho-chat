// Turns the texts of the web client, ICU messages in src/messages/<language>.json, into a typed module per language, and
// one that loads them, below src/messages/generated/ (docs/specification.md 5.12): a text without placeholders is a string, one with them a
// function with named arguments. `npm run messages:generate` writes them, typecheck, build and unit tests do so first,
// and Vite does whenever a file changes; they are not committed, so that a pull request of a translation tool needs
// nothing but its JSON.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type LiteralElement,
  type MessageFormatElement,
  type PoundElement,
  parse,
  TYPE,
} from "@formatjs/icu-messageformat-parser";

export const MESSAGES = fileURLToPath(new URL("../src/messages/", import.meta.url));

const SOURCE = "en";
// Written along with the source. Every other language may be incomplete and shows the English text instead.
const COMPLETE = ["de"];

// What an argument takes: a string, a number, or one of the cases that the English text selects from.
type Kind = "text" | "number" | Set<string>;
type Kinds = Map<string, Kind>;

type Placeholder = Exclude<MessageFormatElement, LiteralElement | PoundElement>;

interface Message {
  elements: MessageFormatElement[];
  // Which formatter of its module it uses: a text that is missing in a language keeps the plural forms of English.
  format: "own" | "source";
}

// Calls `use` for every placeholder of a message, those inside the cases of another one included.
function eachPlaceholder(elements: MessageFormatElement[], use: (element: Placeholder) => void): void {
  for (const element of elements) {
    if (element.type !== TYPE.literal && element.type !== TYPE.pound) {
      use(element);
    }
    if (element.type === TYPE.plural || element.type === TYPE.select) {
      for (const option of Object.values(element.options)) {
        eachPlaceholder(option.value, use);
      }
    }
  }
}

function read(text: string): MessageFormatElement[] {
  // ICU takes an apostrophe right before one of these as the beginning of a quotation and drops both ends of it.
  if (/\p{L}'[{}#]/u.test(text)) {
    throw new Error("has a straight apostrophe right before a placeholder, which quotes it: write ’ instead");
  }
  let elements: MessageFormatElement[];
  try {
    elements = parse(text, { ignoreTag: true });
  } catch (error) {
    throw new Error(`is no valid ICU message (${error instanceof Error ? error.message : error})`);
  }
  eachPlaceholder(elements, (element) => {
    const plain = element.type === TYPE.argument || element.type === TYPE.select;
    const number = element.type === TYPE.number && !element.style;
    const plural = element.type === TYPE.plural && element.offset === 0;
    if (!plain && !number && !plural) {
      throw new Error("uses a date, a time, a tag, an offset or a style, which the generator does not know");
    }
    if (!/^[a-z]\w*$/i.test(element.value)) {
      throw new Error(`needs a name for its placeholder {${element.value}}`);
    }
    if (element.type === TYPE.select && Object.keys(element.options).some((name) => !/^[a-z]\w*$/i.test(name))) {
      throw new Error(`has a case of {${element.value}} whose name is no word`);
    }
  });
  return elements;
}

// The arguments a message takes. `{name}` alone says nothing about a number that stands elsewhere in it.
function kindsOf(elements: MessageFormatElement[]): Kinds {
  const kinds: Kinds = new Map();
  eachPlaceholder(elements, (element) => {
    const name = element.value;
    const known = kinds.get(name) ?? "text";
    let kind: Kind = known;
    if (element.type === TYPE.number || element.type === TYPE.plural) {
      kind = "number";
    } else if (element.type === TYPE.select) {
      kind = new Set([...(known instanceof Set ? known : []), ...Object.keys(element.options)]);
    }
    if (known !== "text" && typeof known !== typeof kind) {
      throw new Error(`uses {${name}} as a number and as a case`);
    }
    kinds.set(name, kind);
  });
  eachPlaceholder(elements, ({ type, value }) => {
    if (type === TYPE.argument && kinds.get(value) instanceof Set) {
      throw new Error(`shows {${value}} itself, which only selects between cases`);
    }
  });
  return kinds;
}

function checkForms(elements: MessageFormatElement[], language: string): void {
  eachPlaceholder(elements, (element) => {
    if (element.type !== TYPE.plural) {
      return;
    }
    const rules = new Intl.PluralRules(language, { type: element.pluralType ?? "cardinal" });
    // Those for fractions and millions may be missing: `other` stands in for them.
    const needed = new Set(Array.from({ length: 200 }, (_, number) => rules.select(number)));
    const missing = [...needed].filter((form) => !(form in element.options));
    if (missing.length > 0) {
      throw new Error(`lacks the plural form "${missing.join('", "')}" of {${element.value}}`);
    }
    const known: string[] = rules.resolvedOptions().pluralCategories;
    const unknown = Object.keys(element.options).filter((form) => !form.startsWith("=") && !known.includes(form));
    if (unknown.length > 0) {
      throw new Error(`has the plural form "${unknown.join('", "')}", which the language does not use ("=0" is for 0)`);
    }
  });
}

// A translation takes what the source takes: what is called with it was checked against the source.
function checkAgainst(kinds: Kinds, elements: MessageFormatElement[]): void {
  const own = kindsOf(elements);
  for (const [name, kind] of own) {
    const expected = kinds.get(name);
    if (expected === undefined) {
      throw new Error(`has the placeholder {${name}}, which the English text does not have`);
    }
    if (kind instanceof Set) {
      const unknown = expected instanceof Set ? [...kind].filter((one) => !expected.has(one)) : [...kind];
      if (unknown.length > 0) {
        throw new Error(`selects {${name}} by "${unknown.join('", "')}", which the English text does not know`);
      }
    } else if (expected instanceof Set) {
      throw new Error(`shows {${name}} itself, which only selects between cases`);
    } else if (kind === "number" && expected !== "number") {
      throw new Error(`uses {${name}} as a number, which it is not in the English text`);
    }
  }
  const missing = [...kinds.keys()].filter((name) => !own.has(name));
  if (missing.length > 0) {
    throw new Error(`lacks the placeholder {${missing.join("}, {")}}`);
  }
}

// A message as an expression in TypeScript. What a translator wrote gets into the code only as a string literal; names
// of placeholders, cases and forms have been compared with the source, or with what a plural can have.
function expression({ elements, format }: Message, kinds: Kinds, counted = ""): string {
  const cases = (options: Record<string, { value: MessageFormatElement[] }>, count: string) =>
    Object.entries(options)
      .map(([name, { value }]) => `${JSON.stringify(name)}: ${expression({ elements: value, format }, kinds, count)}`)
      .join(", ");
  const parts = elements.map((element) => {
    switch (element.type) {
      case TYPE.literal:
        return JSON.stringify(element.value);
      case TYPE.pound:
        return `${format}.number(${counted})`;
      case TYPE.plural: {
        const form = element.pluralType === "ordinal" ? "ordinal" : "plural";
        return `${format}.${form}(v.${element.value}, { ${cases(element.options, `v.${element.value}`)} })`;
      }
      case TYPE.select:
        return `choose(v.${element.value}, { ${cases(element.options, counted)} })`;
      default:
        return kinds.get(element.value) === "number" ? `${format}.number(v.${element.value})` : `v.${element.value}`;
    }
  });
  return parts.join(" + ") || '""';
}

function typeOf(kinds: Kinds): string {
  const type = (kind: Kind) => {
    if (kind === "text") {
      return "string";
    }
    return kind === "number" ? "number" : [...kind].map((one) => JSON.stringify(one)).join(" | ");
  };
  return `{ ${[...kinds].map(([name, kind]) => `${name}: ${type(kind)}`).join("; ")} }`;
}

type Tree = { [key: string]: Tree | string };

// The texts of a file by their path, `saved.dialog.title`.
function flatten(tree: unknown, report: (path: string, problem: string) => void, path = ""): Map<string, string> {
  const texts = new Map<string, string>();
  if (typeof tree !== "object" || tree === null || Array.isArray(tree)) {
    report(path, "is neither a text nor a group of texts");
    return texts;
  }
  for (const [key, value] of Object.entries(tree)) {
    const own = path === "" ? key : `${path}.${key}`;
    if (!/^[a-z]\w*$/i.test(key)) {
      // A translation tool takes a dot as a level.
      report(own, "has a key with something else than letters, digits and underscores");
    } else if (typeof value === "string") {
      texts.set(own, value);
    } else {
      for (const [inner, text] of flatten(value, report, own)) {
        texts.set(inner, text);
      }
    }
  }
  return texts;
}

// Whether a file is named after a language whose plural forms are known here, as BCP 47 writes it.
function isLanguage(name: string): boolean {
  try {
    return Intl.PluralRules.supportedLocalesOf(name)[0] === name;
  } catch {
    return false;
  }
}

function moduleOf(language: string, source: Tree, messages: Map<string, Message>, kinds: Map<string, Kinds>): string {
  const isSource = language === SOURCE;
  const write = (tree: Tree, path: string): string =>
    `{\n${Object.entries(tree)
      .map(([key, value]) => {
        const own = path === "" ? key : `${path}.${key}`;
        if (typeof value !== "string") {
          return `${key}: ${write(value, own)},\n`;
        }
        const taken: Kinds = kinds.get(own) ?? new Map();
        const text = expression(messages.get(own) ?? { elements: [], format: "source" }, taken);
        return `${key}: ${taken.size === 0 ? text : `(v${isSource ? `: ${typeOf(taken)}` : ""}) => ${text}`},\n`;
      })
      .join("")}}`;
  return [
    `// Written by scripts/messages.ts from ${language}.json; do not edit.`,
    `import { choose, formatOf } from "../format.ts";`,
    isSource ? "" : `import type { Messages } from "./${SOURCE}.ts";`,
    `const own = formatOf(${JSON.stringify(language)});`,
    isSource ? "" : `const source = formatOf(${JSON.stringify(SOURCE)});`,
    `export const messages${isSource ? "" : ": Messages"} = ${write(source, "")};`,
    isSource ? "export type Messages = typeof messages;" : "",
    "",
  ].join("\n");
}

// The module of every language, from the content of its file. Throws with every problem there is.
export function compileMessages(files: Record<string, unknown>): Record<string, string> {
  const problems: string[] = [];
  const attempt = (language: string, path: string, check: () => void) => {
    try {
      check();
    } catch (error) {
      problems.push(`${language}.json: ${path} ${error instanceof Error ? error.message : error}`);
    }
  };
  const textsOf = (language: string) =>
    flatten(files[language], (path, problem) => problems.push(`${language}.json: ${path} ${problem}`));

  const kinds = new Map<string, Kinds>();
  const sources = new Map<string, Message>();
  for (const [path, text] of textsOf(SOURCE)) {
    // Known even if its text is broken, so that no translation is reported for it.
    kinds.set(path, new Map());
    attempt(SOURCE, path, () => {
      const elements = read(text);
      if (elements.length === 0) {
        throw new Error("is empty");
      }
      checkForms(elements, SOURCE);
      kinds.set(path, kindsOf(elements));
      sources.set(path, { elements, format: "own" });
    });
  }

  const translated = new Map<string, Map<string, Message>>();
  for (const language of Object.keys(files)) {
    if (!isLanguage(language)) {
      problems.push(`${language}.json: is not named after a language, such as "pl" or "zh-Hant"`);
      continue;
    }
    const messages = new Map(sources);
    if (language !== SOURCE) {
      const texts = textsOf(language);
      for (const [path, source] of sources) {
        const text = texts.get(path) ?? "";
        messages.set(path, { ...source, format: "source" });
        if (text !== "") {
          attempt(language, path, () => {
            const elements = read(text);
            checkAgainst(kinds.get(path) ?? new Map(), elements);
            checkForms(elements, language);
            messages.set(path, { elements, format: "own" });
          });
        } else if (COMPLETE.includes(language)) {
          problems.push(`${language}.json: ${path} is missing`);
        }
      }
      if (COMPLETE.includes(language)) {
        for (const path of texts.keys()) {
          if (!kinds.has(path)) {
            problems.push(`${language}.json: ${path} is not in ${SOURCE}.json`);
          }
        }
      }
    }
    translated.set(language, messages);
  }
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
  const source = files[SOURCE] as Tree;
  return Object.fromEntries(
    [...translated].map(([language, messages]) => [language, moduleOf(language, source, messages, kinds)]),
  );
}

// Loads the texts of a language when somebody asks for them: Vite makes each `import()` a chunk of its own.
function loadersOf(languages: string[]): string {
  return [
    "// Written by scripts/messages.ts; do not edit.",
    "export const loaders = {",
    ...languages.map(
      (language) => `${JSON.stringify(language)}: () => import("./${language}.ts").then((module) => module.messages),`,
    ),
    "};",
    "",
  ].join("\n");
}

// Reads the files and writes the modules that have changed: Vite reloads what is written. The module of a language that
// is gone goes too, or `tsc` would go on checking it.
export function writeMessages(): void {
  const files: Record<string, unknown> = {};
  for (const file of readdirSync(MESSAGES).filter((name) => name.endsWith(".json"))) {
    try {
      files[basename(file, ".json")] = JSON.parse(readFileSync(`${MESSAGES}${file}`, "utf8"));
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : error}`);
    }
  }
  const target = `${MESSAGES}generated/`;
  mkdirSync(target, { recursive: true });
  const modules = new Map(Object.entries(compileMessages(files)).map(([language, code]) => [`${language}.ts`, code]));
  modules.set("index.ts", loadersOf(Object.keys(files)));
  const before = new Set(readdirSync(target));
  for (const file of before) {
    if (!modules.has(file)) {
      rmSync(`${target}${file}`);
    }
  }
  for (const [file, code] of modules) {
    if (!before.has(file) || readFileSync(`${target}${file}`, "utf8") !== code) {
      writeFileSync(`${target}${file}`, code);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    writeMessages();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
