import { useEffect, useState } from "react";
import { SEARCH_SETTLE_MS } from "@/constants/chat";
import { settler } from "@/lib/settle";

// What a picker asks the server for: `value` once the typing has rested for SEARCH_SETTLE_MS, so that a burst of
// typing is one call. The call for the previous value, if it is still on its way, ends with it: React Query aborts a
// query that nobody observes any more, because every query function passes its `signal` on. Until the new answer is
// there, a list shows of the previous matches only what still matches what is typed (`stillMatching`). `value` keeps
// its identity as long as it means the same: a primitive or something memoized.
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  const [settling] = useState(() => settler(value, SEARCH_SETTLE_MS, setSettled));
  useEffect(() => {
    settling.type(value);
  }, [settling, value]);
  useEffect(() => settling.stop, [settling]);
  return settled;
}
