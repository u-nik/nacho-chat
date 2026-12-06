import { type ComponentProps, memo, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import { breakLines, linkTarget, MARKDOWN_ELEMENTS, markMentions, matchMarker } from "@/lib/markdown";
import { SYNTAX_PLUGINS } from "@/lib/markdown-syntax";
import { mentionToken, splitMentions } from "@/lib/mentions";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CodeBlock } from "./code-block";
import { Mention } from "./mention";
import { useMarkdownReading } from "./use-markdown-reading";
import { type MentionScope, MentionScopeContext } from "./use-mention-scope";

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

const PLUGINS = [...SYNTAX_PLUGINS, markMentions, breakLines];
const ELEMENTS = [...MARKDOWN_ELEMENTS];

const COMPONENTS: Components = {
  a: MessageLink,
  span: Mention,
  // Ein Treffer der Suche: unterstrichen und kräftiger, damit ihn nicht nur die Farbe trägt.
  mark: ({ children }) => (
    <mark
      className="rounded-control bg-warning/10 px-0.5 font-semibold text-foreground underline decoration-warning underline-offset-2"
      data-testid="search-match"
    >
      {children}
    </mark>
  ),
  code: ({ children }) => (
    <code className="rounded-control bg-surface-raised px-1 font-mono text-code">{children}</code>
  ),
  pre: CodeBlock,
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

const NO_MENTIONS: MentionScope["mentions"] = [];
const NO_MATCHES: readonly string[] = [];

// Ein Text, der sich nicht als Markdown darstellen lässt oder noch gelesen wird (useMarkdownReading): Er steht da, wie er getippt wurde, mit seinen Zeilen. Kennungen darin bleiben Mentions.
function PlainText({ body }: { body: string }) {
  return (
    <p className="whitespace-pre-wrap">
      {splitMentions(body).map((part, index) => {
        if (part.kind === "text") {
          return part.text;
        }
        // Die Stücke eines Textes stehen fest: Ihre Stelle benennt sie.
        const key = `${index}`;
        return part.kind === "all" ? (
          <Mention key={key} data-mention={part.scope}>
            {mentionToken(part)}
          </Mention>
        ) : (
          <Mention key={key} data-mention={part.kind} data-id={part.id}>
            {mentionToken(part)}
          </Mention>
        );
      })}
    </p>
  );
}

interface MessageBodyProps {
  body: string;
  space: Space;
  // Wen der Text erwähnt (Message.mentions); bei einer Nachricht, die noch unterwegs ist, die Auswahl aus dem Eingabefeld.
  mentions?: MentionScope["mentions"];
  mentionsAll?: boolean;
  // Wörter, die die Darstellung hervorhebt: die Treffer einer Suche (SearchResult.matches).
  matches?: readonly string[];
  className?: string;
}

// Der Text einer Nachricht als Markdown in der erlaubten Teilmenge (src/lib/markdown.ts); HTML darin bleibt Text. Gemerkt je Text: Der Verlauf zeichnet beim Rollen ständig neu.
export const MessageBody = memo(function MessageBody({
  body,
  space,
  mentions = NO_MENTIONS,
  mentionsAll = false,
  matches = NO_MATCHES,
  className,
}: MessageBodyProps) {
  const spaceId = space.id;
  const slug = space.slug;
  const ownMemberId = space.membership.memberId;
  const scope = useMemo<MentionScope>(
    () => ({ spaceId, slug, ownMemberId, mentions, mentionsAll }),
    [spaceId, slug, ownMemberId, mentions, mentionsAll],
  );
  const plugins = useMemo(
    () => (matches.length === 0 ? PLUGINS : [...SYNTAX_PLUGINS, markMentions, matchMarker(matches), breakLines]),
    [matches],
  );
  // Erst lesen, dann darstellen: Die Darstellung arbeitet rekursiv und scheiterte an einem Text, der zu tief verschachtelt; einen langen liest ein Worker mit Zeitgrenze. Bis dahin steht er als Text da.
  const reading = useMarkdownReading(body);
  const markdown = reading?.markdown ?? false;
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2 text-body wrap-anywhere", className)}
      data-testid="message-body"
      data-markdown={reading === undefined ? "pending" : markdown}
    >
      <MentionScopeContext value={scope}>
        {markdown ? (
          <Markdown
            remarkPlugins={plugins}
            allowedElements={ELEMENTS}
            unwrapDisallowed
            urlTransform={linkTarget}
            components={COMPONENTS}
          >
            {body}
          </Markdown>
        ) : (
          <PlainText body={body} />
        )}
      </MentionScopeContext>
    </div>
  );
});
