package workflows

import (
	"context"
	"embed"
	"fmt"
	"slices"
	"sync"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The templates of workflows (docs/specification.md 3.25): a small set of files in the format of a workflow file, one
// per language the application speaks, in templates/<language>/<key>.json. A draft is made from one like an import
// (draftOf); what a template cannot know (a channel, a person, an address) it leaves empty, and the draft lists it as
// a gap. A test publishes each one after filling its gaps, in every language, so that a change to a step that breaks
// a template fails the build.

//go:embed templates/*/*.json
var templateFiles embed.FS

// templateKeys are the templates the server brings, in the order the list shows them.
var templateKeys = []string{
	"welcome-new-members",
	"weekly-check-in",
	"answer-a-keyword",
	"report-from-a-system",
	"collect-with-a-reaction",
	"request-with-approval",
}

// templateLanguages are the languages a template is written in. A template is a document and no text, so a further
// language of the application (locale.Languages) brings none: whoever reads it gets the English ones.
var templateLanguages = []string{locale.English, locale.German}

// workflowTemplate is a template as the server keeps it: its document, with what its list shows and whether it calls
// a system outside.
type workflowTemplate struct {
	key     string
	doc     document
	trigger openapi.WorkflowTrigger
	calls   bool
}

// loadTemplates reads every template in every language from the files the binary embeds.
var loadTemplates = sync.OnceValues(func() (map[string][]workflowTemplate, error) {
	found := map[string][]workflowTemplate{}
	for _, language := range templateLanguages {
		for _, key := range templateKeys {
			raw, err := templateFiles.ReadFile("templates/" + language + "/" + key + ".json")
			if err != nil {
				return nil, fmt.Errorf("workflows: template %s in %s: %w", key, language, err)
			}
			fields := &validate.Fields{}
			doc, ok := readFile(fields, "template", string(raw))
			if !ok {
				return nil, fmt.Errorf("workflows: template %s in %s: %w", key, language, fields.Err())
			}
			one := workflowTemplate{key: key, doc: doc}
			if err := one.trigger.UnmarshalJSON(doc.trigger); err != nil {
				return nil, fmt.Errorf("workflows: trigger of template %s in %s: %w", key, language, err)
			}
			steps, err := apiSteps(doc.steps)
			if err != nil {
				return nil, fmt.Errorf("workflows: template %s in %s: %w", key, language, err)
			}
			one.calls = len(requestsIn(steps)) > 0
			found[language] = append(found[language], one)
		}
	}
	return found, nil
})

// offeredTemplates returns the templates in a language that the installation runs: one that calls a system outside
// only where outbound integrations are on.
func (s *Service) offeredTemplates(language string) ([]workflowTemplate, error) {
	all, err := loadTemplates()
	if err != nil {
		return nil, err
	}
	written, ok := all[language]
	if !ok {
		written = all[locale.Fallback]
	}
	return runnable(written, s.requests.enabled), nil
}

// runnable returns the templates the installation runs: one that calls a system outside only where outbound
// integrations are on (enabled).
func runnable(written []workflowTemplate, enabled bool) []workflowTemplate {
	return slices.DeleteFunc(slices.Clone(written), func(one workflowTemplate) bool { return one.calls && !enabled })
}

// offeredTemplate returns the template with this key in a language, if the installation offers it.
func (s *Service) offeredTemplate(language, key string) (workflowTemplate, bool, error) {
	offered, err := s.offeredTemplates(language)
	if err != nil {
		return workflowTemplate{}, false, err
	}
	at := slices.IndexFunc(offered, func(one workflowTemplate) bool { return one.key == key })
	if at < 0 {
		return workflowTemplate{}, false, nil
	}
	return offered[at], true, nil
}

// readerLanguage is the language the acting person reads: what their account has chosen, otherwise what their browser
// prefers (language).
func readerLanguage(ctx context.Context, scope *tenant.Scope, who tenant.Principal, language string) (string, error) {
	if who.IsBot() {
		return locale.Resolve("", language), nil
	}
	account, err := scope.Queries.GetAccount(ctx, who.AccountID)
	if err != nil {
		return "", fmt.Errorf("load language of account: %w", err)
	}
	return locale.Resolve(account.Locale, language), nil
}

// Templates returns the templates of workflows the installation offers, for whoever may manage bots, each with its
// name, description and trigger in the language of the account, as the list of commands. language is what the
// browser prefers; it applies unless the account has chosen one.
func (s *Service) Templates(ctx context.Context, who tenant.Principal, language string, spaceID uuid.UUID) (openapi.WorkflowTemplateList, error) {
	var list openapi.WorkflowTemplateList
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.WorkflowTemplateList{Items: []openapi.WorkflowTemplate{}}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		reads, err := readerLanguage(ctx, scope, who, language)
		if err != nil {
			return err
		}
		offered, err := s.offeredTemplates(reads)
		if err != nil {
			return err
		}
		for _, one := range offered {
			list.Items = append(list.Items, openapi.WorkflowTemplate{
				Key: one.key, Name: one.doc.name, Description: one.doc.description, Emoji: one.doc.emoji, Trigger: one.trigger,
			})
		}
		return nil
	})
	return list, err
}
