import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import { searchQueries } from "@/lib/queries/search";
import { queryProblem, type SearchAddress, type SearchAddressDraft, searchAddress, searchRequest } from "@/lib/search";
import { registerSearchField } from "@/lib/search-focus";
import type { SearchSort } from "@/types";

const route = getRouteApi("/_app/s/$slug/search");

interface SearchForm {
  // What is in the search field; the search runs only on submit.
  text: string;
  setText: (text: string) => void;
  problem: "too_long" | null;
  submit: (event: FormEvent) => void;
  // The search in the URL; the matches follow it.
  address: SearchAddress;
  // A filter takes effect immediately: it narrows the search that is already there.
  setFilter: (change: SearchAddressDraft) => void;
  // So does the order.
  setSort: (sort: SearchSort) => void;
  // The order stays.
  resetFilters: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

// A Space's search: the text goes into the URL on submit, a filter and the order immediately. That way a search survives
// a reload, can be shared, and "back" leads to the previous one.
export function useSearchForm(spaceId: string): SearchForm {
  const queryClient = useQueryClient();
  const address = route.useSearch();
  const navigate = route.useNavigate();
  const query = address.q ?? "";
  const [text, setText] = useState(query);
  // If the search in the URL changes (back, forward, a link, /search), the field follows it.
  const [seen, setSeen] = useState(query);
  if (query !== seen) {
    setSeen(query);
    setText(query);
  }
  const inputRef = useRef<HTMLInputElement>(null);
  // Here the keyboard shortcut for the search leads into the field, with the text selected: query and filters stay.
  useEffect(
    () =>
      registerSearchField(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }),
    [],
  );
  const problem = queryProblem(text);
  return {
    text,
    setText,
    problem,
    submit: (event) => {
      event.preventDefault();
      if (problem !== null) {
        return;
      }
      const next = searchAddress({ ...address, q: text });
      void navigate({ search: next });
      // Every submit is a new search, even the same one again: the earlier matches do not know about new messages.
      const request = searchRequest(next);
      if (request !== null) {
        void queryClient.invalidateQueries({ queryKey: searchQueries.results(spaceId, request).queryKey, exact: true });
      }
    },
    address,
    setFilter: (change) => void navigate({ search: searchAddress({ ...address, ...change }), replace: true }),
    setSort: (sort) => void navigate({ search: searchAddress({ ...address, sort }), replace: true }),
    resetFilters: () => void navigate({ search: searchAddress({ q: query, sort: address.sort }), replace: true }),
    inputRef,
  };
}
