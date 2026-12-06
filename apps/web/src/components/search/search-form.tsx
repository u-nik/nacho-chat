import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useId, useRef } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { Notice } from "@/components/layout/notice";
import { useFocusFallback } from "@/components/layout/use-focus-fallback";
import { useAllPages } from "@/components/members/use-all-pages";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { describeError } from "@/lib/api/errors";
import { isChannel } from "@/lib/conversations";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { filterCount } from "@/lib/search";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useDayField } from "./use-day-field";
import { useSearchForm } from "./use-search-form";

// Das Suchfeld eines Space mit seinen Filtern: Konversation, Verfasser, Zeitraum und „hat Datei“.
export function SearchForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.search;
  const { text, setText, problem, submit, address, setFilter, resetFilters, inputRef } = useSearchForm(space.id);
  const since = useDayField(address.since, (day) => setFilter({ since: day }));
  const until = useDayField(address.until, (day) => setFilter({ until: day }));
  const id = useId();
  const authorRef = useRef<HTMLSelectElement>(null);
  // Nur lesen: Die Liste der eigenen Konversationen hält die Seitenleiste.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);
  const memberList = useInfiniteQuery(memberQueries.list(space.id));
  useAllPages(memberList);
  const members = memberList.data?.pages.flatMap((page) => page.items) ?? [];
  // Ohne die Liste fehlen dem Filter Verfasser: Das sagt er, statt nur „Allen“ anzubieten.
  const membersError = memberList.isError ? describeError(memberList.error, messages.errors) : null;
  // Mit der Meldung geht ihre Schaltfläche: Der Fokus geht dann an den Filter, um den es geht.
  const keepFocus = useFocusFallback(membersError !== null, memberList.isFetching, authorRef);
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
            // Wer die Suche öffnet, will schreiben.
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
          <p id={`${id}-hint`} className="text-caption text-muted">
            {texts.hint}
          </p>
        ) : (
          <p id={`${id}-hint`} role="alert" className="text-caption text-danger" data-testid="search-input-error">
            {texts.tooLong(LIMITS.searchQueryLength)}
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
              {/* Was die Adresse nennt, bleibt gewählt, auch wenn die Liste es nicht kennt. */}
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
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${id}-by`}>{texts.filters.author}</Label>
            <NativeSelect
              ref={authorRef}
              id={`${id}-by`}
              value={authorId}
              onChange={(event) => setFilter({ by: event.target.value })}
              data-testid="search-author"
            >
              <option value="">{texts.filters.anyAuthor}</option>
              {authorId !== "" && !members.some((member) => member.id === authorId) && (
                <option value={authorId}>{texts.filters.unknownAuthor}</option>
              )}
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {memberLabel(member, messages.members.deletedAccount)}
                </option>
              ))}
            </NativeSelect>
            {membersError !== null && (
              <Notice
                tone="warning"
                role="alert"
                title={texts.filters.authorsFailed}
                actions={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      keepFocus();
                      void (memberList.isFetchNextPageError ? memberList.fetchNextPage() : memberList.refetch());
                    }}
                    data-testid="search-authors-retry"
                  >
                    {messages.errorView.retry}
                  </Button>
                }
                testId="search-authors-error"
              >
                <p>{membersError.title}</p>
                {membersError.requestId !== "" && <p>{messages.errorView.reference(membersError.requestId)}</p>}
              </Notice>
            )}
          </div>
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
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-files`}
              checked={address.files === true}
              onCheckedChange={(checked) => setFilter({ files: checked === true })}
              data-testid="search-has-file"
            />
            <Label htmlFor={`${id}-files`}>{texts.filters.hasFile}</Label>
          </div>
          {filterCount(address) > 0 && (
            <Button variant="secondary" size="sm" onClick={resetFilters} data-testid="search-reset">
              {texts.filters.reset}
            </Button>
          )}
        </div>
      </fieldset>
    </search>
  );
}
