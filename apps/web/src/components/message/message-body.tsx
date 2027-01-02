import { type ComponentProps, memo, useEffect, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import { ProfileTriggersContext } from "@/components/members/use-profile-triggers";
import { type KeywordSet, NO_KEYWORDS } from "@/lib/keywords";
import { isFewEmoji } from "@/lib/large-emoji";
import {
  breakLines,
  drawFormulas,
  keywordMarker,
  linkTarget,
  MARKDOWN_ELEMENTS,
  markMentions,
  matchMarker,
} from "@/lib/markdown";
import { forgetText } from "@/lib/markdown-reader";
import { syntaxPlugins } from "@/lib/markdown-syntax";
import { mentionToken, referencedChannels, splitMentions } from "@/lib/mentions";
import { seesWholeSpace } from "@/lib/permissions";
import { hasFormulas } from "@/lib/spaces";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CodeBlock, PlainCodeBlock } from "./code-block";
import { Mention } from "./mention";
import { MessageFormula, PassingMessageFormula } from "./message-formula";
import { MessageTable } from "./message-table";
import { useMarkdownReading } from "./use-markdown-reading";
import { type MentionScope, MentionScopeContext } from "./use-mention-scope";

// An address that `linkTarget` does not let through arrives empty: then the text stays, without a link.
function MessageLink({ href, children }: ComponentProps<"a">) {
  const messages = useMessages();
  if (href === undefined || href === "") {
    return <span>{children}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-muted">
      {/* A name in the text of a link leads where the link leads: a link holds no button. */}
      <ProfileTriggersContext value={false}>{children}</ProfileTriggersContext>
      <span className="sr-only"> {messages.message.newTab}</span>
    </a>
  );
}

const pluginsFor = (formulas: boolean) => [...syntaxPlugins(formulas), markMentions, breakLines, drawFormulas];
const PLUGINS = { withFormulas: pluginsFor(true), withoutFormulas: pluginsFor(false) };
const ELEMENTS = [...MARKDOWN_ELEMENTS];

// A search match or one of the person's keywords (`keywordMarker`): underlined and bolder, so that color is not the only
// thing marking it.
function Marked({ children, "data-keyword": keyword }: ComponentProps<"mark"> & { "data-keyword"?: string }) {
  return (
    <mark
      className="rounded-control bg-warning/10 px-0.5 font-semibold text-foreground underline decoration-warning underline-offset-2"
      data-testid={keyword === undefined ? "search-match" : "keyword-match"}
    >
      {children}
    </mark>
  );
}

// The headings of a message are parts of a view or a panel, whose own headings take the first two levels. A fourth size
// and beyond look like the third. `data-size`: for copying them into a field (src/lib/rich-text/pasted-html.ts).
function SmallHeading({ children }: ComponentProps<"h5">) {
  return (
    <h5 className="font-semibold" data-size="3">
      {children}
    </h5>
  );
}

// How a column is aligned arrives as a style of each cell.
const ALIGNED: Partial<Record<string, string>> = { center: "text-center", right: "text-right" };
function cellClass(style: ComponentProps<"td">["style"], className: string): string {
  return cn("min-w-16 border-border px-3 py-1.5 align-top", className, ALIGNED[style?.textAlign ?? ""]);
}

const COMPONENTS: Components = {
  a: MessageLink,
  span: Mention,
  mark: Marked,
  code: ({ children }) => (
    <code className="rounded-control border border-border bg-surface-raised px-1 font-mono text-code">{children}</code>
  ),
  pre: CodeBlock,
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-4 border-border pl-3 text-muted">{children}</blockquote>
  ),
  h1: ({ children }) => (
    <h3 className="text-headline" data-size="1">
      {children}
    </h3>
  ),
  h2: ({ children }) => (
    <h4 className="text-heading" data-size="2">
      {children}
    </h4>
  ),
  h3: SmallHeading,
  h4: SmallHeading,
  h5: SmallHeading,
  h6: SmallHeading,
  table: MessageTable,
  th: ({ children, style }) => (
    <th scope="col" className={cellClass(style, "text-left font-semibold")}>
      {children}
    </th>
  ),
  td: ({ children, style }) => <td className={cellClass(style, "border-t")}>{children}</td>,
  var: MessageFormula,
  ul: ({ children }) => <ul className="list-disc pl-6">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal pl-6">
      {children}
    </ol>
  ),
};

const PASSING_COMPONENTS: Components = { ...COMPONENTS, pre: PlainCodeBlock, var: PassingMessageFormula };

const NO_MENTIONS: MentionScope["mentions"] = [];
const NO_GROUPS: MentionScope["groupMentions"] = [];
const NO_EMOJI: MentionScope["customEmoji"] = [];
const NO_MATCHES: readonly string[] = [];

// A text that cannot be rendered as Markdown or is still being read (useMarkdownReading): it appears as it was typed,
// with its lines. IDs in it stay mentions.
function PlainText({ body }: { body: string }) {
  return (
    <p className="whitespace-pre-wrap">
      {splitMentions(body).map((part, index) => {
        if (part.kind === "text") {
          return part.text;
        }
        // The pieces of a text are fixed: their position names them.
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
  // Whom the text mentions (Message.mentions); for a message that is still on its way, the picks from the composer.
  mentions?: MentionScope["mentions"];
  mentionsAll?: boolean;
  // Which groups the text mentions (Message.groupMentions); for a message on its way, the picks from the composer.
  groupMentions?: MentionScope["groupMentions"];
  // The emoji of the Space the text shows (Message.customEmoji); for a message on its way, those of the Space's list.
  customEmoji?: MentionScope["customEmoji"] | undefined;
  // Words that the rendering highlights: the matches of a search (SearchResult.matches).
  matches?: readonly string[];
  // The person's keywords, which the rendering highlights in the messages of others.
  keywords?: KeywordSet;
  // The text continues a line (`/me`): its emoji keep the size of the text, even if there is nothing else.
  inSentence?: boolean;
  // The text must not outlast this component (a self-deleting message, specification 3.7): no query learns of it, and the
  // reader of the Markdown forgets it.
  passing?: boolean;
  className?: string;
}

// A message's text as Markdown in the allowed subset (src/lib/markdown.ts); HTML in it stays text. Memoized per text:
// the history re-renders constantly while scrolling.
export const MessageBody = memo(function MessageBody({
  body,
  space,
  mentions = NO_MENTIONS,
  mentionsAll = false,
  groupMentions = NO_GROUPS,
  customEmoji = NO_EMOJI,
  matches = NO_MATCHES,
  keywords = NO_KEYWORDS,
  inSentence = false,
  passing = false,
  className,
}: MessageBodyProps) {
  const spaceId = space.id;
  const slug = space.slug;
  const ownMemberId = space.membership.memberId;
  const wholeSpace = seesWholeSpace(space.membership.role);
  const formulas = hasFormulas(space);
  const channels = useMemo(() => referencedChannels(body), [body]);
  const largeEmoji = useMemo(() => !inSentence && isFewEmoji(body, customEmoji), [inSentence, body, customEmoji]);
  const scope = useMemo<MentionScope>(
    () => ({
      spaceId,
      slug,
      ownMemberId,
      mentions,
      mentionsAll,
      seesWholeSpace: wholeSpace,
      channels,
      groupMentions,
      customEmoji,
      largeEmoji,
    }),
    [spaceId, slug, ownMemberId, mentions, mentionsAll, wholeSpace, channels, groupMentions, customEmoji, largeEmoji],
  );
  const plugins = useMemo(() => {
    if (matches.length === 0 && keywords.size === 0) {
      return formulas ? PLUGINS.withFormulas : PLUGINS.withoutFormulas;
    }
    return [
      ...syntaxPlugins(formulas),
      markMentions,
      matchMarker(matches),
      keywordMarker(keywords),
      breakLines,
      drawFormulas,
    ];
  }, [matches, keywords, formulas]);
  // Read first, then render: rendering works recursively and would fail on a text nested too deeply; a long one is read
  // by a worker with a time limit. Until then it appears as text.
  const markdown = useMarkdownReading(body, formulas);
  useEffect(() => (passing ? () => forgetText(body) : undefined), [passing, body]);
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2 wrap-anywhere", largeEmoji ? "text-emoji" : "text-body", className)}
      data-testid="message-body"
      data-large-emoji={largeEmoji}
      data-markdown={markdown ?? "pending"}
    >
      <MentionScopeContext value={scope}>
        {markdown === true ? (
          <Markdown
            remarkPlugins={plugins}
            allowedElements={ELEMENTS}
            unwrapDisallowed
            urlTransform={linkTarget}
            components={passing ? PASSING_COMPONENTS : COMPONENTS}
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
