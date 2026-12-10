// Package apidoc turns the API description of the repository into the one that is published with every
// release: /api/v1 is a contract with third parties, except for the operations marked
// `x-stability: internal`, which are there for the web client alone and stay out of it
// (docs/specification.md 5.7).
package apidoc

import (
	"bytes"
	"errors"
	"fmt"

	"go.yaml.in/yaml/v3"
)

// Published returns the description without the operations marked `x-stability: internal`. A path left
// without an operation goes too; everything else stays as it is, components included.
func Published(raw []byte) ([]byte, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("read API description: %w", err)
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return nil, errors.New("the API description is no mapping")
	}
	paths := value(doc.Content[0], "paths")
	if paths == nil || paths.Kind != yaml.MappingNode {
		return nil, errors.New("the API description has no paths")
	}
	var kept []*yaml.Node
	for i := 0; i+1 < len(paths.Content); i += 2 {
		path, entries := paths.Content[i], paths.Content[i+1]
		if entries.Kind != yaml.MappingNode {
			return nil, fmt.Errorf("the path %s is no mapping", path.Value)
		}
		var remaining []*yaml.Node
		operations := 0
		for j := 0; j+1 < len(entries.Content); j += 2 {
			name, entry := entries.Content[j], entries.Content[j+1]
			if methods[name.Value] {
				if stability := value(entry, "x-stability"); stability != nil && stability.Value == "internal" {
					continue
				}
				operations++
			}
			remaining = append(remaining, name, entry)
		}
		if operations == 0 {
			continue
		}
		entries.Content = remaining
		kept = append(kept, path, entries)
	}
	paths.Content = kept
	var out bytes.Buffer
	encoder := yaml.NewEncoder(&out)
	encoder.SetIndent(2)
	if err := encoder.Encode(&doc); err != nil {
		return nil, fmt.Errorf("write API description: %w", err)
	}
	if err := encoder.Close(); err != nil {
		return nil, fmt.Errorf("write API description: %w", err)
	}
	return out.Bytes(), nil
}

// methods are the entries of a path that are operations; the others, such as parameters, they share.
var methods = map[string]bool{"get": true, "put": true, "post": true, "patch": true, "delete": true, "head": true, "options": true}

// value returns the value of key in a mapping, or nil.
func value(mapping *yaml.Node, key string) *yaml.Node {
	if mapping.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value == key {
			return mapping.Content[i+1]
		}
	}
	return nil
}
