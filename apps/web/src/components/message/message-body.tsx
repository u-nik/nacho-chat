import { type ComponentProps, memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { breakLines, linkTarget, MARKDOWN_ELEMENTS, restrictSyntax } from "@/lib/markdown";
import { useMessages } from "@/messages";

// Eine Adresse, die `linkTarget` nicht durchlässt, kommt leer an: Dann bleibt der Text, ohne Link.
function MessageLink({ href, children }: ComponentProps<"a">) {
  const messages = useMessages();
  if (href === undefined || href === "") {
    return <span>{children}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-muted">
      {children}
      <span className="sr-only"> {messages.message.newTab}</span>
    </a>
  );
}

const PLUGINS = [remarkGfm, restrictSyntax, breakLines];
const ELEMENTS = [...MARKDOWN_ELEMENTS];

const COMPONENTS: Components = {
  a: MessageLink,
  code: ({ children }) => (
    <code className="rounded-control bg-surface-raised px-1 font-mono text-code">{children}</code>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-control border border-border bg-surface-raised p-3 [&>code]:bg-transparent [&>code]:p-0">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-2 border-control pl-3 text-muted">{children}</blockquote>
  ),
  ul: ({ children }) => <ul className="list-disc pl-6">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal pl-6">
      {children}
    </ol>
  ),
};

// Der Text einer Nachricht als Markdown in der erlaubten Teilmenge (src/lib/markdown.ts); HTML darin bleibt Text. Gemerkt je Text: Der Verlauf zeichnet beim Rollen ständig neu.
export const MessageBody = memo(function MessageBody({ body }: { body: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 text-body wrap-anywhere" data-testid="message-body">
      <Markdown
        remarkPlugins={PLUGINS}
        allowedElements={ELEMENTS}
        unwrapDisallowed
        urlTransform={linkTarget}
        components={COMPONENTS}
      >
        {body}
      </Markdown>
    </div>
  );
});
