import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import { searchQueries } from "@/lib/queries/search";
import { queryProblem, type SearchAddress, type SearchAddressDraft, searchAddress, searchRequest } from "@/lib/search";
import { registerSearchField } from "@/lib/search-focus";

const route = getRouteApi("/_app/s/$slug/search");

interface SearchForm {
  // Was im Suchfeld steht; gesucht wird erst mit dem Absenden.
  text: string;
  setText: (text: string) => void;
  problem: "too_long" | null;
  submit: (event: FormEvent) => void;
  // Die Suche der Adresse; ihr folgen die Treffer.
  address: SearchAddress;
  // Ein Filter wirkt sofort: Er engt die Suche ein, die schon dasteht.
  setFilter: (change: SearchAddressDraft) => void;
  resetFilters: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

// Die Suche eines Space: Der Text geht mit dem Absenden in die Adresse, ein Filter sofort. So übersteht eine Suche das Neuladen, lässt sich teilen, und „zurück“ führt zur vorigen.
export function useSearchForm(spaceId: string): SearchForm {
  const queryClient = useQueryClient();
  const address = route.useSearch();
  const navigate = route.useNavigate();
  const query = address.q ?? "";
  const [text, setText] = useState(query);
  // Ändert sich die Suche der Adresse (zurück, vor, ein Link, /search), folgt ihr das Feld.
  const [seen, setSeen] = useState(query);
  if (query !== seen) {
    setSeen(query);
    setText(query);
  }
  const inputRef = useRef<HTMLInputElement>(null);
  // Das Tastenkürzel zur Suche führt hier ins Feld, mit markiertem Text: Anfrage und Filter bleiben stehen.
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
      // Jedes Absenden ist eine neue Suche, auch dasselbe noch einmal: Die Treffer von vorhin kennen neue Nachrichten nicht.
      const request = searchRequest(next);
      if (request !== null) {
        void queryClient.invalidateQueries({ queryKey: searchQueries.results(spaceId, request).queryKey, exact: true });
      }
    },
    address,
    setFilter: (change) => void navigate({ search: searchAddress({ ...address, ...change }), replace: true }),
    resetFilters: () => void navigate({ search: searchAddress({ q: query }), replace: true }),
    inputRef,
  };
}
