package api

import (
	"os"
	"slices"
	"sort"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
)

// description is the part of openapi/openapi.yaml these tests compare with the code.
type description struct {
	ErrorCodes []string                        `yaml:"x-error-codes"`
	Paths      map[string]map[string]operation `yaml:"paths"`
}

type operation struct {
	OperationID string                 `yaml:"operationId"`
	Security    *[]map[string][]string `yaml:"security"`
	ErrorCodes  []string               `yaml:"x-error-codes"`
}

func load(t *testing.T) (description, []operation) {
	t.Helper()
	raw, err := os.ReadFile("../../openapi/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var doc description
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	var operations []operation
	for _, methods := range doc.Paths {
		for _, op := range methods {
			operations = append(operations, op)
		}
	}
	if len(operations) == 0 {
		t.Fatal("the API description has no operations")
	}
	return doc, operations
}

// The generated interface names an operation after its operationId with the first letter in upper case.
func handlerName(operationID string) string {
	return strings.ToUpper(operationID[:1]) + operationID[1:]
}

// An operation is open exactly when the description says `security: []`. A mismatch in either direction
// is a hole or a broken route.
func TestPublicOperationsMatchTheDescription(t *testing.T) {
	_, operations := load(t)
	described := map[string]bool{}
	for _, op := range operations {
		if op.Security != nil && len(*op.Security) == 0 {
			described[handlerName(op.OperationID)] = true
		}
	}
	for name := range publicOperations {
		if !described[name] {
			t.Errorf("%s is open in the code, but the description demands a session", name)
		}
	}
	for name := range described {
		if !publicOperations[name] {
			t.Errorf("%s is `security: []` in the description, but the code demands a session", name)
		}
	}
}

// Clients generate their error catalogue from x-error-codes; a code the backend can answer with must be
// listed there, and every operation may only name known codes.
func TestErrorCodesMatchTheDescription(t *testing.T) {
	doc, operations := load(t)
	known := map[string]bool{}
	var inCode []string
	for _, code := range apierror.Codes {
		known[string(code)] = true
		inCode = append(inCode, string(code))
	}

	inDescription := append([]string(nil), doc.ErrorCodes...)
	for _, op := range operations {
		if len(op.ErrorCodes) == 0 {
			t.Errorf("%s lists no x-error-codes", op.OperationID)
		}
		if !slices.Contains(op.ErrorCodes, string(apierror.CodeInternal)) {
			t.Errorf("%s does not list %q, which every operation can answer with", op.OperationID, apierror.CodeInternal)
		}
		for _, code := range op.ErrorCodes {
			if !known[code] {
				t.Errorf("%s lists the unknown code %q", op.OperationID, code)
			}
		}
		inDescription = append(inDescription, op.ErrorCodes...)
	}
	sort.Strings(inCode)
	sort.Strings(inDescription)
	inDescription = slices.Compact(inDescription)
	if !slices.Equal(inCode, inDescription) {
		t.Errorf("codes in apierror %v differ from x-error-codes in the description %v", inCode, inDescription)
	}
}
