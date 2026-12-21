import { useQueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";

// The settings asked without a password, as their state said, and the server wants one: another tab set it meanwhile.
// The state reloads, and the form shows the field for it.
export function useStalePasswordState(hasPassword: boolean): (error: unknown) => void {
  const queryClient = useQueryClient();
  return (error) => {
    if (!hasPassword && hasErrorCode(error, "invalid_credentials")) {
      void queryClient.invalidateQueries({ queryKey: accountQueries.security().queryKey });
    }
  };
}
