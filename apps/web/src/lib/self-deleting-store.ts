import { create } from "zustand";
import type { ReadableSeconds } from "@/constants/self-deleting";

interface SelfDeletingStore {
  // Per composer (`placeKey`), for how long its next message is readable; a composer without an entry sends an ordinary
  // one.
  places: Record<string, ReadableSeconds>;
  choose: (key: string, seconds: ReadableSeconds | null) => void;
}

// Which composers send a message that deletes itself. In the memory of the tab, not of the composer: whoever looks at
// another conversation finds the text they began there again as a draft, and it must not go out in the open then.
export const useSelfDeletingStore = create<SelfDeletingStore>((set) => ({
  places: {},
  choose: (key, seconds) =>
    set(({ places }) => {
      const { [key]: _before, ...rest } = places;
      return { places: seconds === null ? rest : { ...rest, [key]: seconds } };
    }),
}));
