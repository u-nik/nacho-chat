import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { DEFAULT_SCOPES, DEFAULT_TOKEN_LIFETIME } from "@/constants/bots";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { type TokenDraft, tokenBody, tokenDraftChanged, tokenNameProblem } from "@/lib/bots";
import { botQueries } from "@/lib/queries/bots";
import { trimSpace } from "@/lib/text";
import type { Bot, CreatedBotToken, Space } from "@/types";

const FIELDS = ["name", "scopes", "expiresAt"];

const EMPTY: TokenDraft = { name: "", scopes: DEFAULT_SCOPES, lifetime: DEFAULT_TOKEN_LIFETIME };

interface TokenForm {
  draft: TokenDraft;
  setField: <K extends keyof TokenDraft>(field: K, value: TokenDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  // `required`: no scope is ticked.
  scopesError: FieldErrorCode | null;
  error: unknown;
  // The token just created, with its secret: shown once, until the dialog closes.
  created: CreatedBotToken | null;
}

// State and flow of "Create token". The secret is only in the answer; the dialog shows it until it is closed, and
// asks before it closes as long as the secret has not been confirmed (`dirty`).
export function useTokenForm(space: Space, bot: Bot, confirmed: boolean): TokenForm {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(EMPTY);
  const [checked, setChecked] = useState(false);
  const tokensKey = botQueries.tokens(space.id, bot.id).queryKey;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/bots/{botId}/tokens", {
    onSuccess: (created) => {
      queryClient.setQueryData(tokensKey, (list) =>
        list === undefined ? list : { items: [created.token, ...list.items] },
      );
      void queryClient.invalidateQueries({ queryKey: tokensKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: tokensKey }),
  });

  const created = mutation.data ?? null;
  const dirty = created === null ? tokenDraftChanged(draft, EMPTY) : !confirmed;
  const busy = mutation.isPending;
  useFormDialogGuard({ dirty, busy });

  const local = {
    name: tokenNameProblem(trimSpace(draft.name)),
    scopes: draft.scopes.length === 0 ? ("required" as const) : null,
  };
  const server = { name: fieldErrorCode(mutation.error, "name"), scopes: fieldErrorCode(mutation.error, "scopes") };
  const fieldOnly = (server.name !== null || server.scopes !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);

  return {
    draft,
    setField: (field, value) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || created !== null || local.name !== null || local.scopes !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, botId: bot.id } },
        body: tokenBody(draft, new Date()),
      });
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    scopesError: checked ? (local.scopes ?? server.scopes) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
    created,
  };
}
