import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Textarea } from "@/components/ui/textarea";
import { LIMITS } from "@/constants/limits";
import type { KeywordEntries } from "@/lib/keywords";
import { summarize } from "@/lib/messages";
import { type Messages, useMessages } from "@/messages";
import type { KeywordList, Space } from "@/types";
import { useKeywordForm } from "./use-keyword-form";

// A pasted paragraph is not repeated as a whole in the message about it.
const ENTRY_LENGTH_MAX = 40;

// Every entry that breaks a rule, by its name and with the rule it breaks.
function describeProblems(texts: Messages["keywords"], { problems, tooMany }: KeywordEntries): string {
  const rules = {
    minLength: LIMITS.keywordMinLength,
    maxLength: LIMITS.keywordLength,
    maxWords: LIMITS.keywordWords,
  };
  return [
    ...(tooMany ? [texts.tooMany({ perMember: LIMITS.keywordsPerMember })] : []),
    ...problems.map(({ entry, problem }) =>
      texts.problems[problem]({ entry: summarize(entry, ENTRY_LENGTH_MAX), ...rules }),
    ),
  ].join(" ");
}

interface KeywordFormProps {
  space: Space;
  list: KeywordList;
}

// The keywords as one field with one per line, saved with the version that was read.
export function KeywordForm({ space, list }: KeywordFormProps) {
  const messages = useMessages();
  const texts = messages.keywords;
  const { form, setText, submit, busy, refused, error } = useKeywordForm(space, list);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="keyword-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy}>
        <FormField
          label={texts.label}
          hint={texts.hint({ perMember: LIMITS.keywordsPerMember, maxWords: LIMITS.keywordWords })}
          error={refused === null ? null : describeProblems(texts, refused)}
          errorCode={refused === null ? null : (refused.problems[0]?.problem ?? "too_many")}
          testId="keywords-input"
        >
          {(control) => (
            <Textarea
              {...control}
              value={form.draft.text}
              onChange={(event) => setText(event.target.value)}
              rows={6}
              placeholder={texts.placeholder}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="keywords-input"
            />
          )}
        </FormField>
      </fieldset>
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {error !== null && <ErrorNote error={error} testId="keywords-error" />}
      <div>
        <SubmitButton
          busy={busy}
          disabled={!form.dirty || form.outdated}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid="keywords-submit"
        />
      </div>
    </form>
  );
}
