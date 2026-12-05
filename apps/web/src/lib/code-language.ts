// Die Sprachen, deren Codeblöcke Farben bekommen. Jede ist eine eigene Datei des Builds und lädt erst, wenn ein sichtbarer Block sie braucht (src/lib/highlight.ts); die Liste hält den Build klein.
export const CODE_LANGUAGES = [
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "dart",
  "diff",
  "docker",
  "elixir",
  "go",
  "graphql",
  "hcl",
  "html",
  "ini",
  "java",
  "javascript",
  "json",
  "jsx",
  "kotlin",
  "lua",
  "makefile",
  "markdown",
  "nginx",
  "php",
  "powershell",
  "protobuf",
  "python",
  "r",
  "ruby",
  "rust",
  "scala",
  "scss",
  "sql",
  "swift",
  "toml",
  "tsx",
  "typescript",
  "xml",
  "yaml",
  "zig",
] as const;

export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

// Wie eine Sprache hinter den drei Backticks sonst noch heißt.
const ALIASES: Readonly<Record<string, CodeLanguage>> = {
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  zsh: "bash",
  "c++": "cpp",
  cs: "csharp",
  "c#": "csharp",
  dockerfile: "docker",
  golang: "go",
  gql: "graphql",
  tf: "hcl",
  terraform: "hcl",
  htm: "html",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  kt: "kotlin",
  make: "makefile",
  md: "markdown",
  ps1: "powershell",
  proto: "protobuf",
  py: "python",
  rb: "ruby",
  rs: "rust",
  ts: "typescript",
  yml: "yaml",
};

function isCodeLanguage(name: string): name is CodeLanguage {
  return CODE_LANGUAGES.some((language) => language === name);
}

// Die Sprache eines Codeblocks aus dem, was hinter den drei Backticks steht; Markdown reicht es als Klasse `language-…` weiter. null: keine Angabe oder keine Sprache mit Farben, der Block bleibt dann einfarbig.
export function codeLanguage(info: string | null | undefined): CodeLanguage | null {
  const name = (info ?? "").replace(/^language-/, "").toLowerCase();
  if (isCodeLanguage(name)) {
    return name;
  }
  return Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? null) : null;
}
