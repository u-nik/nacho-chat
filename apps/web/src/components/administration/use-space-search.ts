import { getRouteApi } from "@tanstack/react-router";
import { useCallback } from "react";
import { type AddressSearch, useAddressSearch } from "@/components/form/use-address-search";

const route = getRouteApi("/_app/administration/");

// The search among the Spaces of the installation, in the URL.
export function useSpaceSearch(): AddressSearch {
  const { query = "" } = route.useSearch();
  const navigate = route.useNavigate();
  const write = useCallback(
    (wanted: string) => void navigate({ search: wanted === "" ? {} : { query: wanted }, replace: true }),
    [navigate],
  );
  return useAddressSearch(query, write);
}
