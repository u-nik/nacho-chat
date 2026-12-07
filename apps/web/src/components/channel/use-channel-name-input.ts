import { type ChangeEvent, useLayoutEffect, useRef } from "react";
import { normalizeChannelName } from "@/lib/channels";

interface Caret {
  input: HTMLInputElement;
  position: number;
}

// The typing aid on the field for a channel's name. When it rewrites the input, the caret stays where the person is
// typing instead of jumping to the end.
export function useChannelNameInput(onChange: (name: string) => void): (event: ChangeEvent<HTMLInputElement>) => void {
  const pending = useRef<Caret | null>(null);

  // Right after rendering, the rewritten value is in the field: the caret comes back before the next key arrives.
  useLayoutEffect(() => {
    const caret = pending.current;
    if (caret !== null) {
      pending.current = null;
      caret.input.setSelectionRange(caret.position, caret.position);
    }
  });

  return (event) => {
    const input = event.target;
    const typed = input.value;
    const name = normalizeChannelName(typed);
    const caret = input.selectionStart;
    if (name !== typed && caret !== null) {
      pending.current = { input, position: normalizeChannelName(typed.slice(0, caret)).length };
    }
    onChange(name);
  };
}
