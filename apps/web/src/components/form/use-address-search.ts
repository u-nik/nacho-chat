import { useEffect, useState } from "react";
import { ADDRESS_SEARCH_DELAY_MS } from "@/constants/chat";
import { trimSpace } from "@/lib/text";

export interface AddressSearch {
  // What is in the search field.
  text: string;
  setText: (text: string) => void;
  // The search in the URL; the list follows it.
  query: string;
}

// A search that lives in the URL: the field writes it there with some delay, so that not every keystroke asks the
// server. `write` puts a search into the URL and keeps its identity.
export function useAddressSearch(query: string, write: (query: string) => void): AddressSearch {
  const [text, setText] = useState(query);
  // What the field last wrote into the URL. If the URL changes in another way (back, forward, a link), the field
  // follows it.
  const [written, setWritten] = useState(query);
  const [seen, setSeen] = useState(query);
  if (query !== seen) {
    setSeen(query);
    if (query !== written) {
      setWritten(query);
      setText(query);
    }
  }

  const wanted = trimSpace(text);
  useEffect(() => {
    if (wanted === query) {
      return;
    }
    const timer = window.setTimeout(() => {
      setWritten(wanted);
      write(wanted);
    }, ADDRESS_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, query, write]);

  return { text, setText, query };
}
