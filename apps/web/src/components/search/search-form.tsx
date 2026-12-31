import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useId } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { MemberFilter } from "@/components/members/member-filter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { isChannel } from "@/lib/conversations";
import { publicConfig } from "@/lib/public-config";
import { conversationQueries } from "@/lib/queries/conversations";
import { filterCount } from "@/lib/search";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useDayField } from "./use-day-field";
import { useSearchForm } from "./use-search-form";

// A Space's search field with its filters (conversation, author, period, "has file", "has link", "only in threads") and
// the order of the hits.
export function SearchForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.search;
  const { text, setText, problem, submit, address, setFilter, setSort, resetFilters, inputRef } = useSearchForm(
    space.id,
  );
  const since = useDayField(address.since, (day) => setFilter({ since: day }));
  const until = useDayField(address.until, (day) => setFilter({ until: day }));
  const id = useId();
  // Read only: the sidebar holds the list of the person's conversations.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);
  const own = conversations?.items ?? [];
  const conversationId = address.in ?? "";
  const authorId = address.by ?? "";
  return (
    <search className="flex flex-col gap-4">
      <form onSubmit={submit} noValidate className="flex flex-col gap-2" data-testid="search-form">
        <Label htmlFor={`${id}-query`}>{texts.label}</Label>
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            id={`${id}-query`}
            type="search"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={texts.placeholder}
            maxLength={LIMITS.searchQueryLength * 2}
            autoComplete="off"
            // Whoever opens the search wants to type.
            autoFocus
            aria-invalid={problem === null ? undefined : true}
            aria-describedby={`${id}-hint`}
            className="min-w-0 flex-1"
            data-testid="search-input"
          />
          <Button type="submit" disabled={problem !== null} data-testid="search-submit">
            <Search aria-hidden="true" />
            {texts.submit}
          </Button>
        </div>
        {problem === null ? (
          <p id={`${id}-hint`} className="text-caption text-muted" data-testid="search-hint">
            {publicConfig.partsOfWords ? texts.hintWithParts : texts.hint({ min: LIMITS.searchBeginningLength })}
          </p>
        ) : (
          <p id={`${id}-hint`} role="alert" className="text-caption text-danger" data-testid="search-input-error">
            {texts.tooLong({ max: LIMITS.searchQueryLength })}
          </p>
        )}
      </form>
      <fieldset className="flex flex-col gap-3" data-testid="search-filters" data-count={filterCount(address)}>
        <legend className="mb-2 text-label">{texts.filters.title}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${id}-in`}>{texts.filters.conversation}</Label>
            <NativeSelect
              id={`${id}-in`}
              value={conversationId}
              onChange={(event) => setFilter({ in: event.target.value })}
              data-testid="search-conversation"
            >
              <option value="">{texts.filters.anyConversation}</option>
              {/* Whatever the URL names stays selected, even if the list does not know it. */}
              {conversationId !== "" && !own.some((entry) => entry.id === conversationId) && (
                <option value={conversationId}>{texts.filters.unknownConversation}</option>
              )}
              {own.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {isChannel(entry) ? `#${nameOf(entry)}` : nameOf(entry)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <MemberFilter
            space={space}
            value={authorId}
            onChange={(by) => setFilter({ by })}
            texts={{
              label: texts.filters.author,
              search: texts.filters.authorSearch,
              searchPlaceholder: texts.filters.authorSearchPlaceholder,
              any: texts.filters.anyAuthor,
              unknown: texts.filters.unknownAuthor,
              more: texts.filters.authorsMore,
              listFailed: texts.filters.authorsFailed,
              oneFailed: texts.filters.authorFailed,
            }}
            testId="search-author"
          />
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${id}-since`}>{texts.filters.since}</Label>
            <Input
              id={`${id}-since`}
              type="date"
              value={since.value}
              max={address.until}
              onChange={since.onChange}
              onBlur={since.onBlur}
              data-testid="search-since"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${id}-until`}>{texts.filters.until}</Label>
            <Input
              id={`${id}-until`}
              type="date"
              value={until.value}
              min={address.since}
              onChange={until.onChange}
              onBlur={until.onBlur}
              data-testid="search-until"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* On a touch screen each row is a touch target high, so that the areas of two wrapped rows do not overlap. */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pointer-coarse:gap-y-0">
            <div className="flex items-center gap-2 pointer-coarse:min-h-touch">
              <Checkbox
                id={`${id}-files`}
                checked={address.files === true}
                onCheckedChange={(checked) => setFilter({ files: checked === true })}
                data-testid="search-has-file"
              />
              <Label htmlFor={`${id}-files`}>{texts.filters.hasFile}</Label>
            </div>
            <div className="flex items-center gap-2 pointer-coarse:min-h-touch">
              <Checkbox
                id={`${id}-links`}
                checked={address.links === true}
                onCheckedChange={(checked) => setFilter({ links: checked === true })}
                data-testid="search-has-link"
              />
              <Label htmlFor={`${id}-links`}>{texts.filters.hasLink}</Label>
            </div>
            <div className="flex items-center gap-2 pointer-coarse:min-h-touch">
              <Checkbox
                id={`${id}-threads`}
                checked={address.threads === true}
                onCheckedChange={(checked) => setFilter({ threads: checked === true })}
                data-testid="search-in-threads"
              />
              <Label htmlFor={`${id}-threads`}>{texts.filters.inThreads}</Label>
            </div>
          </div>
          {filterCount(address) > 0 && (
            <Button variant="secondary" size="sm" onClick={resetFilters} data-testid="search-reset">
              {texts.filters.reset}
            </Button>
          )}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={`${id}-sort`}>{texts.sort.label}</Label>
          <NativeSelect
            id={`${id}-sort`}
            value={address.sort ?? "newest"}
            onChange={(event) => setSort(event.target.value === "relevance" ? "relevance" : "newest")}
            data-testid="search-sort"
          >
            <option value="newest">{texts.sort.newest}</option>
            <option value="relevance">{texts.sort.relevance}</option>
          </NativeSelect>
        </div>
      </div>
    </search>
  );
}
