import { getRouteApi } from "@tanstack/react-router";
import { type AuditAddress, auditAddress } from "@/lib/audit";

const route = getRouteApi("/_app/s/$slug/audit-log");

interface AuditFilters {
  // The filters in the URL; the log follows them.
  address: AuditAddress;
  setFilter: (change: AuditAddress) => void;
  reset: () => void;
}

// The filters of the audit log live in the URL: they survive a reload and can be shared. A filter takes effect
// immediately.
export function useAuditFilters(): AuditFilters {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const address = auditAddress(search);
  return {
    address,
    setFilter: (change) => void navigate({ search: auditAddress({ ...address, ...change }), replace: true }),
    reset: () => void navigate({ search: {}, replace: true }),
  };
}
