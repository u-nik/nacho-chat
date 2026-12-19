import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { workflowQueries } from "@/lib/queries/workflows";
import { labelFor, triggerDetail } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Schema, Space } from "@/types";

interface TemplateCardsProps {
  space: Space;
  chosen: string | null;
  onChoose: (template: Schema<"WorkflowTemplate">) => void;
  // A template must be chosen, after the first attempt to create; or the server no longer offers the chosen one.
  error: string | null;
}

// The templates of the server as cards, in the language of the account: emoji, name, description and what starts it.
// The pressed card is the one chosen.
export function TemplateCards({ space, chosen, onChoose, error }: TemplateCardsProps) {
  const messages = useMessages();
  const texts = messages.workflows;
  const query = useQuery(workflowQueries.templates(space.id));
  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="workflow-templates-pending">
        {texts.form.templatesPending}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="workflow-templates">
      <legend className="pb-1 text-label">{texts.form.templates}</legend>
      <ul className="grid gap-2 sm:grid-cols-2">
        {query.data.items.map((template) => {
          const starts = labelFor(texts.trigger, template.trigger.kind) ?? texts.triggerUnknown;
          const detail = triggerDetail(template.trigger, texts.triggerDetail);
          return (
            <li key={template.key} className="flex">
              <button
                type="button"
                aria-pressed={chosen === template.key}
                onClick={() => onChoose(template)}
                className="flex w-full flex-col items-start gap-1 rounded-surface border border-border p-3 text-start hover:bg-surface-raised aria-pressed:border-accent aria-pressed:bg-surface-raised"
                data-testid="workflow-template"
                data-key={template.key}
              >
                <span className="flex items-center gap-2 text-label">
                  {template.emoji !== "" && <span aria-hidden="true">{template.emoji}</span>}
                  {template.name}
                </span>
                <span className="text-caption text-muted">{template.description}</span>
                <span className="text-caption" data-testid="workflow-template-trigger">
                  {detail ?? starts}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {error !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="workflow-templates-error">
          {error}
        </p>
      )}
      {/* A reload that failed leaves the templates that were read, with the error. */}
      {query.isError && (
        <div className="flex flex-col items-start gap-2">
          <ErrorNote error={query.error} testId="workflow-templates-reload-error" />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            data-testid="workflow-templates-retry"
          >
            {messages.errorView.retry}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
