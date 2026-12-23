// The languages whose code blocks get colors. Each is its own file of the build and loads only when a visible block
// needs it (src/lib/highlight-languages.ts); the list keeps the build small.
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

// Other names of a language after the three backticks.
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

export function isCodeLanguage(name: string): name is CodeLanguage {
  return CODE_LANGUAGES.some((language) => language === name);
}

// The language of a code block from what follows the three backticks; Markdown passes it on as the class `language-…`.
// null: nothing given or no language with colors; the block then stays in one color.
export function codeLanguage(info: string | null | undefined): CodeLanguage | null {
  const name = (info ?? "").replace(/^language-/, "").toLowerCase();
  if (isCodeLanguage(name)) {
    return name;
  }
  return Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? null) : null;
}
