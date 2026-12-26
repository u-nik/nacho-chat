import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { SwitcherEntry } from "@/components/switcher/switcher-entry";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { switcherKey } from "@/lib/switcher";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useForwardTargets } from "./use-forward-targets";

const GROUPS = ["conversations", "people"] as const;

interface ForwardTargetProps {
  space: Space;
  onPick: (conversation: Conversation) => void;
}

// The choice of where a message goes, searched and picked like a destination of the quick switcher.
export function ForwardTarget({ space, onPick }: ForwardTargetProps) {
  const texts = useMessages().forward.target;
  const [query, setQuery] = useState("");
  const targets = useForwardTargets(space, query, onPick);
  const inputRef = useRef<HTMLInputElement>(null);
  // The dialog focuses the search when it opens; coming back to it, the button that led here is gone.
  useEffect(() => inputRef.current?.focus(), []);
  return (
    // `switcherGroups` and, for people, the server decide what matches, not the list.
    <Command
      shouldFilter={false}
      label={texts.label}
      className="rounded-control border border-control"
      data-testid="forward-targets"
    >
      <CommandInput
        ref={inputRef}
        value={query}
        onValueChange={setQuery}
        placeholder={texts.placeholder}
        readOnly={targets.busy}
        className="pointer-coarse:h-touch"
        data-autofocus
        data-testid="forward-search"
      />
      <CommandList label={texts.results} aria-busy={targets.busy || targets.searching} data-testid="forward-list">
        {targets.error != null && (
          <div className="p-1">
            <ErrorNote error={targets.error} testId="forward-search-error" />
          </div>
        )}
        {targets.error == null && (
          <CommandEmpty data-testid="forward-empty" data-searching={targets.searching}>
            {targets.searching ? texts.searching : texts.empty}
          </CommandEmpty>
        )}
        {GROUPS.map(
          (group) =>
            targets[group].length > 0 && (
              <CommandGroup key={group} heading={texts.groups[group]}>
                {targets[group].map((item) => (
                  <CommandItem
                    key={switcherKey(item)}
                    value={switcherKey(item)}
                    disabled={targets.busy}
                    onSelect={() => targets.pick(item)}
                    data-testid="forward-target"
                    data-kind={item.kind}
                    data-id={item.id}
                    data-name={item.name}
                  >
                    <SwitcherEntry item={item} />
                  </CommandItem>
                ))}
              </CommandGroup>
            ),
        )}
      </CommandList>
    </Command>
  );
}
