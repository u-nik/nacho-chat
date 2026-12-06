import { getRouteApi } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { queryProblem, type SearchAddress, type SearchAddressDraft, searchAddress } from "@/lib/search";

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
}

// Die Suche eines Space: Der Text geht mit dem Absenden in die Adresse, ein Filter sofort. So übersteht eine Suche das Neuladen, lässt sich teilen, und „zurück“ führt zur vorigen.
export function useSearchForm(): SearchForm {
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
      void navigate({ search: searchAddress({ ...address, q: text }) });
    },
    address,
    setFilter: (change) => void navigate({ search: searchAddress({ ...address, ...change }), replace: true }),
    resetFilters: () => void navigate({ search: searchAddress({ q: query }), replace: true }),
  };
}
