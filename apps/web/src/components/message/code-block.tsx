import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, useRef } from "react";
import type { ExtraProps } from "react-markdown";
import { codeBlock } from "@/lib/markdown";
import { highlightQueries } from "@/lib/queries/highlight";
import { useSeen } from "./use-seen";

// Ein Codeblock im Text einer Nachricht. Nennt er hinter den Backticks eine Sprache, bekommt er Farben; das Werkzeug dafür lädt erst, wenn der Block sichtbar ist. Bis dahin, ohne Sprache und wenn das Laden scheitert, steht der Code einfarbig da.
export function CodeBlock({ node }: ComponentProps<"pre"> & ExtraProps) {
  const ref = useRef<HTMLPreElement>(null);
  const { text, language } = codeBlock(node);
  const seen = useSeen(ref, language !== null);
  const { data } = useQuery({
    // Ohne Sprache ruht die Abfrage; ihr Schlüssel braucht trotzdem eine.
    ...highlightQueries.code(language ?? "bash", text),
    enabled: seen && language !== null,
  });
  // Auch eine ruhende Abfrage liest den Cache: Ohne Sprache bekäme der Block sonst die Farben eines gleichlautenden in dieser.
  const lines = language === null ? undefined : data;
  return (
    <pre
      ref={ref}
      className="overflow-x-auto rounded-control border border-border bg-surface-raised p-3"
      data-testid="code-block"
      data-language={language ?? ""}
      data-highlighted={lines !== undefined}
    >
      <code className="font-mono text-code">
        {lines === undefined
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
