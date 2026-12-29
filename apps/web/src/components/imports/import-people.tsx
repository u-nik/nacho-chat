import { useInfiniteQuery } from "@tanstack/react-query";
import { Avatar } from "@/components/account/avatar";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Section } from "@/components/layout/section";
import { ImportedMark } from "@/components/members/imported-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dotted } from "@/components/ui/dotted";
import { memberLabel } from "@/lib/members";
import { importQueries } from "@/lib/queries/imports";
import { useMessages } from "@/messages";

// Who wrote something in the export and who that is here: a member with the same address, or somebody who only stays on
// their messages. Only owners get these addresses.
export function ImportPeople({ spaceId, importId }: { spaceId: string; importId: string }) {
  const messages = useMessages();
  const texts = messages.imports.preview.people;
  const list = useInfiniteQuery(importQueries.people(spaceId, importId));
  const people = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Section title={texts.title} description={texts.text} testId="import-people-section">
      {list.isPending ? (
        <p role="status" className="text-muted">
          {messages.loading}
        </p>
      ) : list.data === undefined ? (
        <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />
      ) : people.length === 0 ? (
        <p className="text-muted" data-testid="import-no-people">
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.title}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="import-people-list"
        >
          {people.map((person) => (
            <li
              key={person.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
              data-testid="import-person"
              data-name={person.name}
              data-member-id={person.member?.id ?? ""}
            >
              <div className="flex min-w-0 flex-1 basis-56 flex-col">
                <span className="truncate text-label">{person.name}</span>
                <span className="text-caption text-muted wrap-anywhere">
                  <Dotted
                    parts={[
                      person.bot ? texts.bot : (person.email ?? texts.noEmail),
                      texts.messages({ count: person.messages }),
                    ]}
                  />
                </span>
              </div>
              {person.member === null ? (
                <ImportedMark kind="imported" />
              ) : (
                <Badge variant="neutral" className="max-w-full min-w-0" data-testid="import-person-member">
                  <Avatar id={person.member.id} name={person.member.name} src={person.member.avatarUrl} size="2xs" />
                  <span className="truncate">
                    {texts.is({ name: memberLabel(person.member, messages.members.deletedAccount) })}
                  </span>
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.data !== undefined && list.isError && <ErrorNote error={list.error} testId="import-people-error" />}
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="import-more-people"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </Section>
  );
}
