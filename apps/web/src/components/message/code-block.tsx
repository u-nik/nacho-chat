import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, type Ref, useRef } from "react";
import type { ExtraProps } from "react-markdown";
import type { CodeLine } from "@/lib/highlight";
import { codeBlock } from "@/lib/markdown";
import { highlightQueries } from "@/lib/queries/highlight";
import { useSeen } from "./use-seen";

interface CodeFrameProps {
  ref?: Ref<HTMLPreElement>;
  text: string;
  language: string | null;
  // The code with its colors; null while it has none.
  lines: readonly CodeLine[] | null;
}

function CodeFrame({ ref, text, language, lines }: CodeFrameProps) {
  return (
    <pre
      ref={ref}
      // The role sits on the block itself: every line is 13/20, the block's own line height included.
      className="overflow-x-auto rounded-control border border-border bg-surface-raised px-3 py-2 font-mono text-code"
      data-testid="code-block"
      data-language={language ?? ""}
      data-highlighted={lines !== null}
    >
      <code>
        {lines === null
          ? text
          : lines.map((line) => (
              <span key={line.start}>
                {line.tokens.map((token) => (
                  <span
                    key={token.start}
                    {...(token.color === null ? {} : { style: { color: token.color } })}
                    data-testid="code-token"
                  >
                    {token.text}
                  </span>
                ))}
                {"\n"}
              </span>
            ))}
      </code>
    </pre>
  );
}

// A code block in a message's text. If it names a language after the backticks, it gets colors; the tool for that loads
// only once the block is visible. Until then, without a language, if loading fails and if the block is too expensive to
// color (src/lib/highlight-runner.ts), the code appears in a single color.
export function CodeBlock({ node }: ComponentProps<"pre"> & ExtraProps) {
  const ref = useRef<HTMLPreElement>(null);
  const { text, language } = codeBlock(node);
  const seen = useSeen(ref, language !== null);
  const { data } = useQuery({
    // Without a language the query is paused; its key still needs one.
    ...highlightQueries.code(language ?? "bash", text),
    enabled: seen && language !== null,
  });
  // A paused query reads the cache too: without a language, the block would otherwise get the colors of an identical
  // block in that language.
  const lines = language === null ? null : (data ?? null);
  return <CodeFrame ref={ref} text={text} language={language} lines={lines} />;
}

// The same block without colors, for a text that must not outlast the component that shows it: the colors come from a
// query, whose key is the code.
export function PlainCodeBlock({ node }: ComponentProps<"pre"> & ExtraProps) {
  return <CodeFrame {...codeBlock(node)} lines={null} />;
}
