import { getRouteApi } from "@tanstack/react-router";
import { useCallback } from "react";
import { type AddressSearch, useAddressSearch } from "@/components/form/use-address-search";

const route = getRouteApi("/_app/s/$slug/channels");

// The search under "Browse channels", in the URL.
export function useChannelSearch(): AddressSearch {
  const { query = "" } = route.useSearch();
  const navigate = route.useNavigate();
  const write = useCallback(
    (wanted: string) => void navigate({ search: wanted === "" ? {} : { query: wanted }, replace: true }),
    [navigate],
  );
  return useAddressSearch(query, write);
}
