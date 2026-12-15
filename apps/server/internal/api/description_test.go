package api

import (
	"os"
	"sort"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// Description is the part of openapi/openapi.yaml the tests compare with the code.
type Description struct {
	ErrorCodes []string       `yaml:"x-error-codes"`
	Limits     map[string]int `yaml:"x-limits"`
	Operations []Operation
	// CursorMaxLength is the longest cursor the description lets a list take.
	CursorMaxLength int
	// AuditActions are the actions of the audit log the description names.
	AuditActions []string
}

// Operation is one route of the API description.
type Operation struct {
	ID     string
	Method string
	Path   string
	// Public is true for `security: []`.
	Public     bool
	ErrorCodes []string
	// Guest is x-guest: what a guest may do with the operation (docs/specification.md 3.3).
	Guest string
	// Scope is what a bot's token needs for the operation (x-scope); Token is "forbidden" for an operation
	// closed to tokens (x-token). An operation that needs a session has exactly one of the two.
	Scope string
	Token string
	// Internal is true for `x-stability: internal`: the operation stays out of the published description.
	Internal bool
	// SessionOnly is true for `security: [{session: []}]`: the operation names only the session cookie, not the
	// token of a bot, in the form tools of third parties understand.
	SessionOnly bool
}

// HandlerName is the name of the operation in the generated interface: the operationId with its first
// letter in upper case.
func (o Operation) HandlerName() string {
	return strings.ToUpper(o.ID[:1]) + o.ID[1:]
}

var methods = map[string]bool{"get": true, "put": true, "post": true, "patch": true, "delete": true, "head": true, "options": true}

// LoadDescription reads the API description. Next to its operations a path may hold parameters they
// share; only the entries named after an HTTP method are operations.
func LoadDescription(t *testing.T) Description {
	t.Helper()
	raw, err := os.ReadFile("../../openapi/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Description `yaml:",inline"`
		Paths       map[string]map[string]yaml.Node `yaml:"paths"`
		Components  struct {
			Parameters struct {
				Cursor struct {
					Schema struct {
						MaxLength int `yaml:"maxLength"`
					} `yaml:"schema"`
				} `yaml:"Cursor"`
			} `yaml:"parameters"`
			Schemas struct {
				AuditAction struct {
					Enum []string `yaml:"enum"`
				} `yaml:"AuditAction"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc.CursorMaxLength = doc.Components.Parameters.Cursor.Schema.MaxLength
	doc.AuditActions = doc.Components.Schemas.AuditAction.Enum
	for path, entries := range doc.Paths {
		for method, node := range entries {
			if !methods[method] {
				continue
			}
			var op struct {
				OperationID string                 `yaml:"operationId"`
				Security    *[]map[string][]string `yaml:"security"`
				ErrorCodes  []string               `yaml:"x-error-codes"`
				Guest       string                 `yaml:"x-guest"`
				Scope       string                 `yaml:"x-scope"`
				Token       string                 `yaml:"x-token"`
				Stability   string                 `yaml:"x-stability"`
			}
			if err := node.Decode(&op); err != nil {
				t.Fatalf("%s %s: %v", method, path, err)
			}
			if op.OperationID == "" {
				t.Fatalf("%s %s has no operationId", method, path)
			}
			doc.Operations = append(doc.Operations, Operation{
				ID:         op.OperationID,
				Method:     strings.ToUpper(method),
				Path:       path,
				Public:     op.Security != nil && len(*op.Security) == 0,
				ErrorCodes: op.ErrorCodes,
				Guest:      op.Guest,
				Scope:      op.Scope,
				Token:      op.Token,
				Internal:   op.Stability == "internal",
				SessionOnly: op.Security != nil && len(*op.Security) == 1 && len((*op.Security)[0]) == 1 &&
					(*op.Security)[0]["session"] != nil,
			})
		}
	}
	if len(doc.Operations) == 0 {
		t.Fatal("the API description has no operations")
	}
	sort.Slice(doc.Operations, func(i, j int) bool { return doc.Operations[i].ID < doc.Operations[j].ID })
	return doc.Description
}
