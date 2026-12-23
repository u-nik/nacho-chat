import { addLanguage, type CodeLine, highlightCode, narrowed } from "./highlight.ts";
import { type HighlightReply, parseHighlightRequest } from "./highlight-protocol.ts";

// The worker that highlights code (src/lib/highlight-runner.ts). If it gets stuck on a block, the page terminates it:
// the page itself never waits for it. It loads nothing on its own: the page hands it the rules of every language.

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: HighlightReply) => void;
}

const scope = globalThis as unknown as WorkerScope;

// The first code in a language is far slower, because its regular expressions are compiled only when they are needed:
// for C++ longer than a block may take. That should not cost any real code its colors. A little of what languages have
// in common, and of the languages in one another; every line on its own, so that none of them opens a string or a comment for the others.
const WARMUP = [
  "// one two",
  "/** one */",
  "# one",
  "-- one",
  "<!-- one -->",
  "#include <one>",
  'import { a, B } from "./c";',
  "import a.b.C;",
  "package one",
  "using namespace one;",
  `const a: number = b(1, 'two', \`three \${d}\`) + 0x1f;`,
  "let a: B | null = null;",
  "static const int a = 1.5;",
  "std::vector<int> a = {1, 2};",
  "export function a(b: readonly C[], d = 2): E | undefined { return b?.f ?? d[0]; }",
  "export type A<T> = { b: string; c?: T[] } | undefined;",
  "public static void a(String[] b) throws C { this.d = new E<>(); }",
  "class A : public B { virtual ~A() = default; };",
  "class A extends B implements C { private d = 1; }",
  "template <typename T> T a(const T& b) noexcept { return b->c; }",
  "if (a === b && !c) { d += e.f(g); } else { return true; }",
  "for (int i = 0; i < 9; ++i) { a[i] = b; }",
  "for (const a of b) {",
  "  return { ...a, b: c.d, e: (f) => !g };",
  'switch (a) { case 1: break; default: throw new B("c"); }',
  "def a(self, b=1) -> C:",
  "@a.b(c=1)",
  "    return [b for b in self.c if b is not None]",
  "func (a *A) B(c int) (string, error) { return nil, d }",
  "pub fn a(b: &str) -> Option<u8> { let mut c = d!(b); Some(1) }",
  "SELECT a, count(*) FROM b WHERE c = 'd' GROUP BY a;",
  ".a > b:hover, #c { color: red; margin: 0 1px; }",
  "@media (min-width: 1px) { a { b: var(--c); } }",
  "<a href=\"b\" class='c'>d &amp; e</a>",
  '<a onclick="b(1)" style="color: red">c</a>',
  '<script>const a = b("c"); function d() { return !e; }</script>',
  "<style>.a > b { color: red; margin: 0 1px; }</style>",
  "<?php echo $a->b('c'); ?>",
  'return (<A b="c" d={() => e(1)} {...f}>{g} h</A>);',
  "key: value",
  '  - "item"',
  "[section]",
  'name = "value"',
  '{ "a": [1, true, null] }',
  `a="\${b}"; echo $a | grep -v 'c' > /dev/null`,
  "**bold** `code` [a](b)",
  "+ added",
  "- removed",
];
// Browsers store text in one byte per character, or in two if one of them is outside Latin-1, and compile a regular
// expression for each of the two on its own. This makes a line one of the second kind.
const WIDE_END = " \u2014";

scope.onmessage = (event) => {
  const request = parseHighlightRequest(event.data);
  if (request === null) {
    return;
  }
  if (request.type === "language") {
    addLanguage(request.language, request.rules);
    for (const line of WARMUP) {
      highlightCode(request.wide ? line + WIDE_END : line, request.language);
    }
    scope.postMessage({ type: "ready" });
    return;
  }
  let lines: CodeLine[] | null;
  try {
    lines = highlightCode(narrowed(request.code), request.language);
  } catch {
    // The rules fail on this code: it stays plain.
    lines = null;
  }
  scope.postMessage({ type: "highlighted", id: request.id, lines });
};
scope.postMessage({ type: "ready" });
