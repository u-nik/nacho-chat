import { getRouteApi } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CHANNEL_SEARCH_DELAY_MS } from "@/constants/chat";
import { trimSpace } from "@/lib/text";

const route = getRouteApi("/_app/s/$slug/channels");

interface ChannelSearch {
  // Was im Suchfeld steht.
  text: string;
  setText: (text: string) => void;
  // Die Suche der Adresse; ihr folgt die Liste.
  query: string;
}

// Die Suche unter „Channels durchstöbern“: Das Feld schreibt sie mit etwas Verzug in die Adresse, damit nicht jeder Tastendruck den Server fragt.
export function useChannelSearch(): ChannelSearch {
  const { query = "" } = route.useSearch();
  const navigate = route.useNavigate();
  const [text, setText] = useState(query);
  // Was das Feld zuletzt in die Adresse geschrieben hat. Ändert sie sich anders (zurück, vor, ein Link), folgt ihr das Feld.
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
      void navigate({ search: wanted === "" ? {} : { query: wanted }, replace: true });
    }, CHANNEL_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, query, navigate]);

  return { text, setText, query };
}
