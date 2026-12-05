import { type ComponentProps, memo, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { breakLines, linkTarget, MARKDOWN_ELEMENTS, markMentions } from "@/lib/markdown";
import { flattenSyntax, nestsTooDeep, restrictSyntax } from "@/lib/markdown-syntax";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CodeBlock } from "./code-block";
import { Mention } from "./mention";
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

const PLUGINS = [remarkGfm, restrictSyntax, markMentions, breakLines];
// Für einen Text, der tiefer verschachtelt, als sich darstellen lässt: ohne Zitate und Listen.
const FLAT_PLUGINS = [remarkGfm, restrictSyntax, flattenSyntax, markMentions, breakLines];
const ELEMENTS = [...MARKDOWN_ELEMENTS];

const COMPONENTS: Components = {
  a: MessageLink,
  span: Mention,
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

interface MessageBodyProps {
  body: string;
  space: Space;
  // Wen der Text erwähnt (Message.mentions); bei einer Nachricht, die noch unterwegs ist, die Auswahl aus dem Eingabefeld.
  mentions?: MentionScope["mentions"];
  mentionsAll?: boolean;
  className?: string;
}

// Der Text einer Nachricht als Markdown in der erlaubten Teilmenge (src/lib/markdown.ts); HTML darin bleibt Text. Gemerkt je Text: Der Verlauf zeichnet beim Rollen ständig neu.
export const MessageBody = memo(function MessageBody({
  body,
  space,
  mentions = NO_MENTIONS,
  mentionsAll = false,
  className,
}: MessageBodyProps) {
  const spaceId = space.id;
  const slug = space.slug;
  const ownMemberId = space.membership.memberId;
  const scope = useMemo<MentionScope>(
    () => ({ spaceId, slug, ownMemberId, mentions, mentionsAll }),
    [spaceId, slug, ownMemberId, mentions, mentionsAll],
  );
  const flat = useMemo(() => nestsTooDeep(body), [body]);
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2 text-body wrap-anywhere", className)}
      data-testid="message-body"
      data-flat={flat}
    >
      <MentionScopeContext value={scope}>
        <Markdown
          remarkPlugins={flat ? FLAT_PLUGINS : PLUGINS}
          allowedElements={ELEMENTS}
          unwrapDisallowed
          urlTransform={linkTarget}
          components={COMPONENTS}
        >
          {body}
        </Markdown>
      </MentionScopeContext>
    </div>
  );
});
