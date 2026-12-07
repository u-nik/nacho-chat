import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Notice } from "@/components/layout/notice";
import { useFocusFallback } from "@/components/layout/use-focus-fallback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { describeError, hasErrorCode } from "@/lib/api/errors";
import { memberLabel } from "@/lib/members";
import { memberQueries } from "@/lib/queries/members";
import { stillMatching } from "@/lib/suggestions";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface AuthorFilterProps {
  space: Space;
  // Die Kennung des gewählten Mitglieds, leer für alle.
  value: string;
  onChange: (memberId: string) => void;
}

// Der Filter „Geschrieben von“: Die Auswahl bietet die ersten Mitglieder nach Namen an, das Suchfeld darüber grenzt sie auf dem Server ein. Wer gewählt ist, bleibt wählbar, auch wenn die Suche ihn nicht findet.
export function AuthorFilter({ space, value, onChange }: AuthorFilterProps) {
  const messages = useMessages();
  const texts = messages.search.filters;
  const id = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim();
  const found = useQuery({ ...memberQueries.authors(space.id, query), placeholderData: keepPreviousData });
  const loaded = found.data?.items ?? [];
  const members = found.isPlaceholderData ? stillMatching(loaded, query) : loaded;
  const listed = value === "" || members.some((member) => member.id === value);
  // Wen die Adresse nennt, aber keine Seite der Auswahl, holt die Auswahl einzeln; auch wer den Space verlassen hat.
  const chosen = useQuery({ ...memberQueries.one(space.id, value), enabled: !listed });
  // Ohne die Liste fehlen dem Filter Verfasser: Das sagt er, statt nur „Allen“ anzubieten. Ebenso, wenn sich nicht laden ließ, wen die Adresse nennt; wen es im Space nicht gibt, der bleibt „Jemand anderem“.
  const chosenFailed = !listed && chosen.isError && !hasErrorCode(chosen.error, "not_found");
  const failed = found.isError ? found : chosenFailed ? chosen : null;
  const error = failed === null ? null : describeError(failed.error, messages.errors);
  // Mit der Meldung geht ihre Schaltfläche: Der Fokus geht dann an die Auswahl, um die es geht.
  const keepFocus = useFocusFallback(error !== null, found.isFetching || chosen.isFetching, selectRef);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`${id}-by`}>{texts.author}</Label>
      <Input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        aria-label={texts.authorSearch}
        aria-controls={`${id}-by`}
        placeholder={texts.authorSearchPlaceholder}
        autoComplete="off"
        data-testid="search-author-search"
      />
      <NativeSelect
        ref={selectRef}
        id={`${id}-by`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-busy={found.isFetching}
        data-testid="search-author"
      >
        <option value="">{texts.anyAuthor}</option>
        {!listed && (
          <option value={value}>
            {chosen.data === undefined
              ? texts.unknownAuthor
              : memberLabel(chosen.data, messages.members.deletedAccount)}
          </option>
        )}
        {members.map((member) => (
          <option key={member.id} value={member.id}>
            {memberLabel(member, messages.members.deletedAccount)}
          </option>
        ))}
      </NativeSelect>
      {found.data?.nextCursor !== null && found.data?.nextCursor !== undefined && (
        <p className="text-caption text-muted" data-testid="search-author-more">
          {texts.authorsMore}
        </p>
      )}
      {error !== null && (
        <Notice
          tone="warning"
          role="alert"
          title={found.isError ? texts.authorsFailed : texts.authorFailed}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                keepFocus();
                void failed?.refetch();
              }}
              data-testid="search-authors-retry"
            >
              {messages.errorView.retry}
            </Button>
          }
          testId="search-authors-error"
        >
          <p>{error.title}</p>
          {error.requestId !== "" && <p>{messages.errorView.reference(error.requestId)}</p>}
        </Notice>
      )}
    </div>
  );
}
