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
			})
		}
	}
	if len(doc.Operations) == 0 {
		t.Fatal("the API description has no operations")
	}
	sort.Slice(doc.Operations, func(i, j int) bool { return doc.Operations[i].ID < doc.Operations[j].ID })
	return doc.Description
}
