import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { ApiError, hasErrorCode } from "@/lib/api/errors";
import {
  chosenChannels,
  type ImportDraft,
  type ImportNameProblem,
  importNameProblems,
  refusedNames,
  UNTOUCHED,
  withChosen,
  withName,
} from "@/lib/imports";
import { putImport, reloadImports } from "@/lib/queries/imports";
import { useMessages } from "@/messages";
import type { ImportChannel } from "@/types";

type NameProblems = ReadonlyMap<string, ImportNameProblem>;

const NONE: NameProblems = new Map();

export interface ImportChoice {
  draft: ImportDraft;
  // How many channels are chosen.
  count: number;
  // The names that cannot be, as of the last attempt to start; a name that changed since is no problem any more.
  problems: NameProblems;
  // The channels whose names the last attempt found wrong: only they show, however far down the list they are, also
  // while a name is being put right. null for all channels.
  attended: ReadonlySet<string> | null;
  showAll: () => void;
  // Why the choice as a whole cannot start: nothing or too much is chosen.
  refusal: "none" | "tooMany" | null;
  // The server's error, unless it was about names.
  error: unknown;
  busy: boolean;
  choose: (ids: Iterable<string>, chosen: boolean) => void;
  rename: (channel: ImportChannel, name: string) => void;
  start: () => void;
}

// What the owner chooses of an export (3.34): which channels, and what each will be called. It lives on the page; the
// server gets it once, when the import starts.
export function useImportChoice(spaceId: string, importId: string, channels: readonly ImportChannel[]): ImportChoice {
  const texts = useMessages().imports.preview;
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(UNTOUCHED);
  const [problems, setProblems] = useState(NONE);
  const [attended, setAttended] = useState<ReadonlySet<string> | null>(null);
  const [refusal, setRefusal] = useState<ImportChoice["refusal"]>(null);
  const attend = (found: NameProblems) => {
    setProblems(found);
    if (found.size > 0) {
      setAttended(new Set(found.keys()));
    }
  };
  const selection = $api.useMutation("put", "/api/v1/spaces/{spaceId}/imports/{importId}/selection", {
    onSuccess: (entry) => putImport(queryClient, spaceId, entry),
    onError: (error, variables) => {
      if (error instanceof ApiError) {
        attend(refusedNames(error.fields, variables.body.channels));
      }
      if (hasErrorCode(error, "import_moved_on")) {
        reloadImports(queryClient, spaceId);
      }
    },
  });
  const choices = chosenChannels(channels, draft);
  const dirty = draft.skipped.size > 0 || draft.names.size > 0;
  useUnsavedGuard(dirty && !selection.isPending && !selection.isSuccess, texts.leave);

  // Whatever changes, the last refusal no longer describes the choice.
  const change = (next: ImportDraft) => {
    setDraft(next);
    setRefusal(null);
    selection.reset();
  };

  return {
    draft,
    count: choices.length,
    problems,
    attended,
    showAll: () => setAttended(null),
    refusal,
    error: problems.size === 0 ? selection.error : null,
    busy: selection.isPending || selection.isSuccess,
    choose: (ids, chosen) => change(withChosen(draft, ids, chosen)),
    rename: (channel, name) => {
      change(withName(draft, channel, name));
      if (problems.has(channel.id)) {
        const rest = new Map(problems);
        rest.delete(channel.id);
        setProblems(rest);
      }
    },
    start: () => {
      if (choices.length === 0 || choices.length > LIMITS.channelsPerSpace) {
        setRefusal(choices.length === 0 ? "none" : "tooMany");
        return;
      }
      const found = importNameProblems(choices);
      attend(found);
      if (found.size === 0) {
        selection.mutate({ params: { path: { spaceId, importId } }, body: { channels: choices } });
      }
    },
  };
}
