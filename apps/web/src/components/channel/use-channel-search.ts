import { getRouteApi } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CHANNEL_SEARCH_DELAY_MS } from "@/constants/chat";
import { trimSpace } from "@/lib/text";

const route = getRouteApi("/_app/s/$slug/channels");

interface ChannelSearch {
  // What is in the search field.
  text: string;
  setText: (text: string) => void;
  // The search in the URL; the list follows it.
  query: string;
}

// The search under "Browse channels": the field writes it into the URL with some delay, so that not every keystroke
// asks the server.
export function useChannelSearch(): ChannelSearch {
  const { query = "" } = route.useSearch();
  const navigate = route.useNavigate();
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
      void navigate({ search: wanted === "" ? {} : { query: wanted }, replace: true });
    }, CHANNEL_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, query, navigate]);

  return { text, setText, query };
}
