import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Notice } from "@/components/layout/notice";
import { useFocusFallback } from "@/components/layout/use-focus-fallback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { describeError, hasErrorCode } from "@/lib/api/errors";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { memberQueries } from "@/lib/queries/members";
import { stillMatching } from "@/lib/suggestions";
import { useSettled } from "@/lib/use-settled";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";

// What the filter says, from the view that uses it.
export interface MemberFilterTexts {
  label: string;
  search: string;
  searchPlaceholder: string;
  any: string;
  unknown: string;
  more: string;
  listFailed: string;
  oneFailed: string;
}

interface MemberFilterProps {
  space: Space;
  // The ID of the selected member, empty for all.
  value: string;
  onChange: (memberId: string) => void;
  texts: MemberFilterTexts;
  // Names the select; the other elements carry it as a prefix.
  testId: string;
}

// A filter by member ("Written by", "Done by"): the select offers the first members by name, and the search field above
// it narrows them down on the server once the typing rests. Whoever is selected stays selectable, even if the search
// does not find them.
export function MemberFilter({ space, value, onChange, texts, testId }: MemberFilterProps) {
  const messages = useMessages();
  // An option holds only text: the Space of somebody of another Space (3.27) follows the name, like the mark of a bot.
  const externalMarkText = (member: Pick<Member, "kind" | "externalSpace">) => {
    const external = externalSpaceOf(member);
    return external === null ? null : ` (${external === "" ? messages.members.external.unnamed : external})`;
  };
  const id = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim();
  const asked = useSettled(query);
  // The typing has not rested yet: the server has not been asked for what is typed.
  const waiting = asked !== query;
  const found = useQuery({ ...memberQueries.authors(space.id, asked), placeholderData: keepPreviousData });
  const loaded = found.data?.items ?? [];
  const members = found.isPlaceholderData || waiting ? stillMatching(loaded, query) : loaded;
  const listed = value === "" || members.some((member) => member.id === value);
  // Whoever the URL names but no page of the select contains is fetched on their own by the select; this includes
  // whoever has left the Space.
  const chosen = useQuery({ ...memberQueries.one(space.id, value), enabled: !listed });
  // Without the list the filter lacks members: it says so instead of only offering "Anybody". Likewise if whoever the
  // URL names could not be loaded; whoever does not exist in the Space stays "Somebody else".
  const chosenFailed = !listed && chosen.isError && !hasErrorCode(chosen.error, "not_found");
  const failed = found.isError ? found : chosenFailed ? chosen : null;
  const error = failed === null ? null : describeError(failed.error, messages.errors);
  // The message's button goes with the message: focus then goes to the select it is about.
  const keepFocus = useFocusFallback(error !== null, found.isFetching || chosen.isFetching, selectRef);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`${id}-by`}>{texts.label}</Label>
      <Input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        aria-label={texts.search}
        aria-controls={`${id}-by`}
        placeholder={texts.searchPlaceholder}
        autoComplete="off"
        data-testid={`${testId}-search`}
      />
      <NativeSelect
        ref={selectRef}
        id={`${id}-by`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-busy={found.isFetching || waiting}
        data-testid={testId}
      >
        <option value="">{texts.any}</option>
        {!listed && (
          <option value={value}>
            {chosen.data === undefined ? texts.unknown : memberLabel(chosen.data, messages.members.deletedAccount)}
            {chosen.data?.kind === "bot" && ` (${messages.members.bot})`}
            {chosen.data !== undefined && externalMarkText(chosen.data)}
          </option>
        )}
        {members.map((member) => (
          <option key={member.id} value={member.id}>
            {memberLabel(member, messages.members.deletedAccount)}
            {/* An option holds only text: the mark of a bot follows its name. */}
            {member.kind === "bot" && ` (${messages.members.bot})`}
            {externalMarkText(member)}
          </option>
        ))}
      </NativeSelect>
      {found.data?.nextCursor !== null && found.data?.nextCursor !== undefined && (
        <p className="text-caption text-muted" data-testid={`${testId}-more`}>
          {texts.more}
        </p>
      )}
      {error !== null && (
        <Notice
          tone="warning"
          role="alert"
          title={found.isError ? texts.listFailed : texts.oneFailed}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                keepFocus();
                void failed?.refetch();
              }}
              data-testid={`${testId}s-retry`}
            >
              {messages.errorView.retry}
            </Button>
          }
          testId={`${testId}s-error`}
        >
          <p>{error.title}</p>
          {error.requestId !== "" && <p>{messages.errorView.reference({ requestId: error.requestId })}</p>}
        </Notice>
      )}
    </div>
  );
}
