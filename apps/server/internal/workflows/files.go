package workflows

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The file of a workflow (docs/specification.md 3.25): one JSON document that a Space exports, imports into this or
// another Space and copies, and in which the server writes its templates. It holds the name, emoji, description, time
// zone, trigger and steps; never the bot, the activations, the secret, the addresses of a trigger webhook, the runs or
// an ID of the workflow and its steps. The members, channels and groups its steps name stay IDs, with the names they
// had: in the same Space they are found again; elsewhere what is not there is left empty and listed as a gap, and a
// mention of it in a text becomes the name it had. One function reads a document into a draft (draftOf): an import,
// a copy and a template all go through it.

const (
	// FileFormat names the format of the file of a workflow; FileVersion is the version this release writes, and the
	// latest it reads.
	FileFormat  = string(openapi.WorkflowFileFormatNacho)
	FileVersion = 1
	// MaxFileBytes bounds the file a new workflow is made from. Clients read it from x-limits of openapi/openapi.yaml.
	MaxFileBytes = 256 << 10

	// maxFileNameLength bounds the name of the file an export is saved under, before its extension.
	maxFileNameLength = 60
)

// What a field of a step names, as the file keeps its names.
type namedKind int

const (
	namedMember namedKind = iota
	namedChannel
	namedGroup
)

// document is a workflow as a file carries it, read but not yet checked as a workflow.
type document struct {
	name, emoji, description, timeZone string
	trigger                            json.RawMessage
	// steps are the steps as JSON objects, numbers as json.Number, so that they are written back as they came.
	steps []any
	// names are what the members, channels and groups the steps name were called, by ID; a name is nil where the
	// document knew none.
	names map[namedKind]map[uuid.UUID]*string
	// mentionChannel is whether the workflow a copy is made of may address everybody; a file never says.
	mentionChannel bool
}

// called returns what the document says something it names was called; nil where it says nothing.
func (d document) called(kind namedKind, id uuid.UUID) *string {
	return d.names[kind][id]
}

// readFile reads the file of a workflow as a request carries it, as far as that goes without the database: at most
// MaxFileBytes bytes of one JSON object of the format FileFormat and a version this release reads. What is wrong it
// notes in fields at the field of the file, at, or behind it (source.file.version); ok is false then.
func readFile(fields *validate.Fields, at, text string) (document, bool) {
	if len(text) > MaxFileBytes {
		fields.Add(at, apierror.FieldTooLong)
		return document{}, false
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &object); err != nil || object == nil {
		fields.Add(at, apierror.FieldInvalid)
		return document{}, false
	}
	found, ok := readDocument(fields, at, object)
	if !ok {
		return found, false
	}
	var whole any
	if err := json.Unmarshal([]byte(text), &whole); err != nil {
		fields.Add(at, apierror.FieldInvalid)
		return document{}, false
	}
	// No workflow nests deeper than this, and walking what does would cost the square of its depth in paths.
	if depthOf(whole) > maxFileDepth {
		fields.Add(at, apierror.FieldInvalid)
		return document{}, false
	}
	return found, spelled(fields, at, whole)
}

// maxFileDepth bounds how deep the values of a file nest. A workflow nests about 15 deep (the file, its steps, a step
// branch's branches and their steps twice over, then the fields of a step); a file deeper than this is no workflow.
const maxFileDepth = 32

// depthOf returns how deep a JSON value nests, counting each object and array; it stops counting past maxFileDepth.
func depthOf(value any) int {
	deepest := 0
	switch given := value.(type) {
	case map[string]any:
		for _, inner := range given {
			deepest = max(deepest, depthOf(inner))
			if deepest > maxFileDepth {
				break
			}
		}
	case []any:
		for _, inner := range given {
			deepest = max(deepest, depthOf(inner))
			if deepest > maxFileDepth {
				break
			}
		}
	default:
		return 0
	}
	return deepest + 1
}

// apiKeys are the keys of a workflow file, its trigger and its steps as the API spells them.
var apiKeys = sync.OnceValue(func() []string {
	found := map[string]bool{}
	// Each type once, whatever its fields are called: a name two types share still leads into both.
	visited := map[reflect.Type]bool{}
	var collect func(of reflect.Type)
	collect = func(of reflect.Type) {
		for of.Kind() == reflect.Pointer || of.Kind() == reflect.Slice || of.Kind() == reflect.Map {
			of = of.Elem()
		}
		if of.Kind() != reflect.Struct || visited[of] {
			return
		}
		visited[of] = true
		for field := range of.Fields() {
			name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			if !field.IsExported() || name == "" || name == "-" {
				continue
			}
			found[name] = true
			collect(field.Type)
		}
	}
	for _, one := range fileTypes {
		collect(reflect.TypeOf(one))
	}
	return slices.Sorted(maps.Keys(found))
})

// fileTypes are what a file of a workflow is made of: the file, every kind of trigger and every type of step. A test
// keeps them in step with the kinds and types the API knows.
var fileTypes = []any{
	openapi.WorkflowFile{}, openapi.WorkflowTriggerManual{}, openapi.WorkflowTriggerMessagePosted{},
	openapi.WorkflowTriggerReactionAdded{}, openapi.WorkflowTriggerMemberJoined{}, openapi.WorkflowTriggerWebhook{},
	openapi.WorkflowTriggerSchedule{}, openapi.WorkflowStepSendMessage{}, openapi.WorkflowStepSendButtons{},
	openapi.WorkflowStepForm{}, openapi.WorkflowStepDelay{}, openapi.WorkflowStepCondition{},
	openapi.WorkflowStepAddReaction{}, openapi.WorkflowStepAddToChannel{}, openapi.WorkflowStepWebRequest{},
	openapi.WorkflowStepBranch{}, openapi.WorkflowBranch{},
}

// spelled refuses a key that the API spells otherwise, at its path behind at (source.file.steps[0].URL), and reports
// whether there was none. The server reads the steps as encoding/json does, which takes a key in any case and the
// last of two such spellings, while the web client's summary of the file before it is created reads keys as they are
// written: a file that wrote "URL" would call a host the summary does not name (docs/specification.md 3.25). It walks
// only under the keys of the API, which are all that any reader of the file takes, and writes a path only for a
// refusal: a long key over a long list costs no more than the file is long.
func spelled(fields *validate.Fields, at string, value any) bool {
	known := map[string]bool{}
	for _, key := range apiKeys() {
		known[key] = true
	}
	walk := keyWalk{fields: fields, at: at, known: known, clean: true}
	walk.value(value)
	return walk.clean
}

// keyWalk is the walk of spelled: the path to where it stands, as parts (steps, [0], to), and whether it refused
// anything.
type keyWalk struct {
	fields *validate.Fields
	at     string
	known  map[string]bool
	path   []string
	clean  bool
}

func (w *keyWalk) value(value any) {
	switch given := value.(type) {
	case map[string]any:
		for _, key := range slices.Sorted(maps.Keys(given)) {
			if !w.known[key] {
				if slices.ContainsFunc(apiKeys(), func(known string) bool { return strings.EqualFold(key, known) }) {
					w.path = append(w.path, key)
					w.fields.Add(w.at+"."+w.joined(), apierror.FieldInvalid)
					w.path = w.path[:len(w.path)-1]
					w.clean = false
				}
				// A key no reader takes, or one refused already: what lies below it reads nobody.
				continue
			}
			w.path = append(w.path, key)
			w.value(given[key])
			w.path = w.path[:len(w.path)-1]
		}
	case []any:
		for i, item := range given {
			w.path = append(w.path, "["+strconv.Itoa(i)+"]")
			w.value(item)
			w.path = w.path[:len(w.path)-1]
		}
	}
}

// joined writes the path where the walk stands as a field error names it: steps[0].to.
func (w *keyWalk) joined() string {
	var out strings.Builder
	for i, part := range w.path {
		if i > 0 && !strings.HasPrefix(part, "[") {
			out.WriteByte('.')
		}
		out.WriteString(part)
	}
	return out.String()
}

// readDocument reads the members of the object of a file. A member that is missing is empty; one of another kind of
// value is invalid at its field.
func readDocument(fields *validate.Fields, at string, object map[string]json.RawMessage) (document, bool) {
	prefix := at + "."
	count := len(fields.Errors())
	member := func(key string, into any) bool {
		raw, ok := object[key]
		if !ok {
			return false
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(into); err != nil {
			fields.Add(prefix+key, apierror.FieldInvalid)
			return false
		}
		return true
	}
	// The format and its version come first: a file of another kind, or of a later release, is read no further.
	var format string
	switch {
	case !member("format", &format):
		if _, given := object["format"]; !given {
			fields.Add(prefix+"format", apierror.FieldRequired)
		}
		return document{}, false
	case format != FileFormat:
		fields.Add(prefix+"format", apierror.FieldInvalid)
		return document{}, false
	}
	// A number, not a text that holds one: json.Number alone would take "1" as well.
	var version any
	switch {
	case !member("version", &version):
		if _, given := object["version"]; !given {
			fields.Add(prefix+"version", apierror.FieldRequired)
		}
		return document{}, false
	default:
		written, ok := version.(json.Number)
		number, err := strconv.Atoi(written.String())
		if !ok || err != nil || number < 1 || number > FileVersion {
			fields.Add(prefix+"version", apierror.FieldInvalid)
			return document{}, false
		}
	}
	found := document{names: map[namedKind]map[uuid.UUID]*string{}}
	member("name", &found.name)
	member("emoji", &found.emoji)
	member("description", &found.description)
	member("timeZone", &found.timeZone)
	found.trigger = object["trigger"]
	member("steps", &found.steps)
	for key, kind := range map[string]namedKind{"members": namedMember, "channels": namedChannel, "groups": namedGroup} {
		var listed []openapi.WorkflowFileName
		member(key, &listed)
		found.names[kind] = map[uuid.UUID]*string{}
		for _, one := range listed {
			found.names[kind][one.Id] = one.Name
		}
	}
	return found, len(fields.Errors()) == count
}

// fileOf writes a stored workflow as a file: its fields, its trigger and its steps without their IDs, with the names of
// the members, channels and groups the steps name as the acting member sees them. A channel they do not see is named
// by its ID alone.
func fileOf(ctx context.Context, scope *tenant.Scope, row dbgen.Workflow) (openapi.WorkflowFile, error) {
	file := openapi.WorkflowFile{
		Format: openapi.WorkflowFileFormatNacho, Version: FileVersion, Name: row.Name, Emoji: row.Emoji,
		Description: row.Description, TimeZone: row.TimeZone, Steps: []map[string]any{},
		Members: []openapi.WorkflowFileName{}, Channels: []openapi.WorkflowFileName{}, Groups: []openapi.WorkflowFileName{},
	}
	if err := file.Trigger.UnmarshalJSON(row.Trigger); err != nil {
		return file, fmt.Errorf("read trigger of workflow: %w", err)
	}
	steps, err := jsonSteps(row.Steps)
	if err != nil {
		return file, err
	}
	named := map[namedKind][]uuid.UUID{}
	stepWalk{
		step: func(object map[string]any) { delete(object, "id") },
		id: func(_ string, kind namedKind, id uuid.UUID) bool {
			named[kind] = append(named[kind], id)
			return true
		},
		text: func(_ string, text string) string {
			for _, mention := range mentionsOf(text) {
				named[mention.kind] = append(named[mention.kind], mention.id)
			}
			return text
		},
	}.list("steps", steps)
	for _, step := range steps {
		if object, ok := step.(map[string]any); ok {
			file.Steps = append(file.Steps, object)
		}
	}
	names, err := namesHere(ctx, scope, named)
	if err != nil {
		return file, err
	}
	for kind, into := range map[namedKind]*[]openapi.WorkflowFileName{namedMember: &file.Members, namedChannel: &file.Channels, namedGroup: &file.Groups} {
		for _, id := range distinct(named[kind]) {
			var name *string
			if found, ok := names[kind][id]; ok {
				name = &found.name
			}
			*into = append(*into, openapi.WorkflowFileName{Id: id, Name: name})
		}
	}
	return file, nil
}

// documentOf reads a file the server wrote itself (fileOf) as a document, for a copy.
func documentOf(file openapi.WorkflowFile) (document, error) {
	trigger, err := json.Marshal(file.Trigger)
	if err != nil {
		return document{}, err
	}
	found := document{
		name: file.Name, emoji: file.Emoji, description: file.Description, timeZone: file.TimeZone, trigger: trigger,
		names: map[namedKind]map[uuid.UUID]*string{},
	}
	for _, step := range file.Steps {
		found.steps = append(found.steps, step)
	}
	for kind, listed := range map[namedKind][]openapi.WorkflowFileName{namedMember: file.Members, namedChannel: file.Channels, namedGroup: file.Groups} {
		found.names[kind] = map[uuid.UUID]*string{}
		for _, one := range listed {
			found.names[kind][one.Id] = one.Name
		}
	}
	return found, nil
}

// known is a member, a channel or a group a step names that is there for the acting member: an active member of the
// space, a channel they see, a group of the space; name is what it is called there.
type known struct {
	name   string
	active bool
}

// namesHere looks up what the steps name in the space of scope, by kind and ID; what is missing is not there for the
// acting member. A member is there whatever their status, which active says.
func namesHere(ctx context.Context, scope *tenant.Scope, named map[namedKind][]uuid.UUID) (map[namedKind]map[uuid.UUID]known, error) {
	found := map[namedKind]map[uuid.UUID]known{namedMember: {}, namedChannel: {}, namedGroup: {}}
	refs, err := chat.MemberRefs(ctx, scope, distinct(named[namedMember]))
	if err != nil {
		return nil, err
	}
	for id, ref := range refs {
		found[namedMember][id] = known{name: ref.Name, active: ref.Status == openapi.MemberStatusActive}
	}
	channels, err := chat.ChannelNames(ctx, scope, distinct(named[namedChannel]))
	if err != nil {
		return nil, err
	}
	for id, name := range channels {
		found[namedChannel][id] = known{name: name, active: true}
	}
	if ids := distinct(named[namedGroup]); len(ids) > 0 {
		groups, err := scope.Queries.ListGroupRefs(ctx, dbgen.ListGroupRefsParams{SpaceID: scope.Space.ID, Ids: ids})
		if err != nil {
			return nil, fmt.Errorf("load groups: %w", err)
		}
		for _, group := range groups {
			found[namedGroup][group.ID] = known{name: group.Handle, active: true}
		}
	}
	return found, nil
}

// distinct returns IDs each once, in their order, and leaves the list it is given as it is (sortedIDs sorts in place).
func distinct(ids []uuid.UUID) []uuid.UUID {
	return sortedIDs(slices.Clone(ids))
}

// jsonSteps reads stored steps as JSON objects, numbers as json.Number.
func jsonSteps(raw []byte) ([]any, error) {
	var steps []any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&steps); err != nil {
		return nil, fmt.Errorf("read steps of workflow: %w", err)
	}
	return steps, nil
}

// apiSteps reads steps as JSON objects into the steps of the API, as a request carries them.
func apiSteps(steps []any) ([]openapi.WorkflowStep, error) {
	raw, err := json.Marshal(steps)
	if err != nil {
		return nil, err
	}
	list := []openapi.WorkflowStep{}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, fmt.Errorf("read steps of document: %w", err)
	}
	return list, nil
}

// draftOf reads a document into the trigger and the steps of a draft in the space of scope, for a file, a copy and a
// template alike, as a save of a draft reads them: every step gets a new ID; a member who is no active member of the
// space, a channel the acting member does not see and a group that is not there are left out of the fields that name
// them, and a mention of one in a text becomes the name it had. It returns what it left out and what still needs a
// choice before the workflow can be published, as gaps in the order of the steps. What the document does not allow
// it notes in fields behind at; the definition is then of no use.
func (s *Service) draftOf(ctx context.Context, scope *tenant.Scope, doc document, fields *validate.Fields, at string) (definition, []openapi.WorkflowGap, error) {
	var trigger openapi.WorkflowTrigger
	if len(doc.trigger) > 0 {
		if err := trigger.UnmarshalJSON(doc.trigger); err != nil {
			return definition{}, nil, err
		}
	}
	// The document stays as it is: a template serves every draft made from it.
	copied, err := json.Marshal(doc.steps)
	if err != nil {
		return definition{}, nil, err
	}
	raw, err := jsonSteps(copied)
	if err != nil {
		return definition{}, nil, err
	}
	// New IDs first: a step is found by its ID, and a document has none of its own.
	for _, step := range allObjects(raw) {
		id, err := uuid.NewV7()
		if err != nil {
			return definition{}, nil, err
		}
		step["id"] = id.String()
	}
	// The steps of the API take any JSON value; what is no step of a known type readDefinition refuses at its place.
	given, err := apiSteps(raw)
	if err != nil {
		return definition{}, nil, err
	}
	checked := &validate.Fields{}
	made := readDefinition(checked, trigger, given, false, s.guard())
	if fields.Within(at, checked) {
		return made, nil, nil
	}
	// From here on the steps are as a save stores them: only what their types know, each in its place.
	_, stored, err := made.stored()
	if err != nil {
		return made, nil, err
	}
	steps, err := jsonSteps(stored)
	if err != nil {
		return made, nil, err
	}
	named := map[namedKind][]uuid.UUID{}
	stepWalk{
		id: func(_ string, kind namedKind, id uuid.UUID) bool {
			named[kind] = append(named[kind], id)
			return true
		},
		text: func(_ string, text string) string {
			for _, mention := range mentionsOf(text) {
				named[mention.kind] = append(named[mention.kind], mention.id)
			}
			return text
		},
	}.list("steps", steps)
	here, err := namesHere(ctx, scope, named)
	if err != nil {
		return made, nil, err
	}
	there := func(kind namedKind, id uuid.UUID) bool {
		found, ok := here[kind][id]
		return ok && found.active
	}
	var gaps []openapi.WorkflowGap
	stepWalk{
		id: func(path string, kind namedKind, id uuid.UUID) bool {
			if there(kind, id) {
				return true
			}
			gaps = append(gaps, openapi.WorkflowGap{Field: path, Name: doc.called(kind, id)})
			return false
		},
		text: func(path string, text string) string {
			return relink(text, func(mention mention) (string, bool) {
				if there(mention.kind, mention.id) {
					return "", false
				}
				name := doc.called(mention.kind, mention.id)
				gaps = append(gaps, openapi.WorkflowGap{Field: path, Name: name})
				if name == nil {
					return "", false
				}
				return mention.written(*name), true
			})
		},
	}.list("steps", steps)
	if given, err = apiSteps(steps); err != nil {
		return made, nil, err
	}
	checked = &validate.Fields{}
	made = readDefinition(checked, trigger, given, false, s.guard())
	if fields.Within(at, checked) {
		return made, nil, nil
	}
	gaps, err = withOpenPlaces(gaps, made)
	return made, gaps, err
}

// withOpenPlaces adds to gaps what still needs a choice before a definition can be published, as far as a person
// chooses it: a channel, a member or an address that publishing would ask for (a template leaves them empty). It
// returns them in the order of the steps, each field once with the name a gap of it has.
func withOpenPlaces(gaps []openapi.WorkflowGap, made definition) ([]openapi.WorkflowGap, error) {
	trigger, err := made.trigger.api()
	if err != nil {
		return nil, err
	}
	steps, err := listAPI(made.steps)
	if err != nil {
		return nil, err
	}
	complete := &validate.Fields{}
	readDefinition(complete, trigger, steps, true, nil)
	listed := map[string]bool{}
	for _, gap := range gaps {
		listed[gap.Field] = true
	}
	for _, refused := range complete.Errors() {
		chosen := slices.ContainsFunc([]string{".conversationId", ".memberId", ".memberIds", ".url"}, func(end string) bool {
			return strings.HasSuffix(refused.Field, end)
		})
		if refused.Code == apierror.FieldRequired && chosen && !listed[refused.Field] {
			gaps = append(gaps, openapi.WorkflowGap{Field: refused.Field})
			listed[refused.Field] = true
		}
	}
	slices.SortStableFunc(gaps, func(a, b openapi.WorkflowGap) int { return comparePaths(a.Field, b.Field) })
	if gaps == nil {
		gaps = []openapi.WorkflowGap{}
	}
	return gaps, nil
}

// pathPart splits a path into its words and its numbers, so that steps[10] comes after steps[9].
var pathPart = regexp.MustCompile(`\d+|\D+`)

// comparePaths orders the paths of fields as the steps stand: by their names, a position by its number.
func comparePaths(a, b string) int {
	left, right := pathPart.FindAllString(a, -1), pathPart.FindAllString(b, -1)
	for i := 0; i < len(left) && i < len(right); i++ {
		x, errX := strconv.Atoi(left[i])
		y, errY := strconv.Atoi(right[i])
		switch {
		case errX == nil && errY == nil && x != y:
			return x - y
		case (errX != nil || errY != nil) && left[i] != right[i]:
			return strings.Compare(left[i], right[i])
		}
	}
	return len(left) - len(right)
}

// allObjects returns the steps of a list as JSON objects and those in the lists of each step, a step before the steps it
// holds.
func allObjects(steps []any) []map[string]any {
	var found []map[string]any
	// Only along the lists of steps, without paths: it runs on a file before anything else bounds what it holds.
	var list func(items any)
	list = func(items any) {
		given, ok := items.([]any)
		if !ok {
			return
		}
		for _, item := range given {
			object, ok := item.(map[string]any)
			if !ok {
				continue
			}
			found = append(found, object)
			if branches, ok := object["branches"].([]any); ok {
				for _, branch := range branches {
					if held, ok := branch.(map[string]any); ok {
						list(held["steps"])
					}
				}
			}
			list(object["otherwise"])
		}
	}
	list(steps)
	return found
}

// stepWalk visits the steps of a document as JSON objects: every step of every list, a step branch's lists inside it,
// and in each step every value. step sees each step before its values; id each field that names a member or a channel
// (memberId, conversationId, an entry of memberIds) and drops it where it returns false; text each other string and
// keeps what it returns. Each gets the path of the field as a field error names it (steps[2].to.conversationId).
type stepWalk struct {
	step func(object map[string]any)
	id   func(path string, kind namedKind, id uuid.UUID) bool
	text func(path, text string) string
}

// list visits the steps of a list at its path.
func (w stepWalk) list(path string, steps any) {
	items, ok := steps.([]any)
	if !ok {
		return
	}
	for i, item := range items {
		object, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if w.step != nil {
			w.step(object)
		}
		w.object(path+"["+strconv.Itoa(i)+"]", object)
	}
}

// object visits the values of an object in the order of their keys. A step branch holds lists of steps: the steps of
// each branch and otherwise.
func (w stepWalk) object(path string, object map[string]any) {
	for _, key := range slices.Sorted(maps.Keys(object)) {
		at := path + "." + key
		switch value := object[key]; key {
		case "id":
		case "steps", "otherwise":
			w.list(at, value)
		case "memberId", "conversationId":
			kind := namedMember
			if key == "conversationId" {
				kind = namedChannel
			}
			if id, ok := idOf(value); ok && w.id != nil && !w.id(at, kind, id) {
				delete(object, key)
			}
		case "memberIds":
			items, ok := value.([]any)
			if !ok || w.id == nil {
				continue
			}
			kept := []any{}
			for _, item := range items {
				if id, ok := idOf(item); !ok || w.id(at, namedMember, id) {
					kept = append(kept, item)
				}
			}
			object[key] = kept
		default:
			object[key] = w.value(at, value)
		}
	}
}

// value visits a value of a step that is no ID and no list of steps.
func (w stepWalk) value(path string, value any) any {
	switch given := value.(type) {
	case map[string]any:
		w.object(path, given)
	case []any:
		for i, item := range given {
			given[i] = w.value(path+"["+strconv.Itoa(i)+"]", item)
		}
	case string:
		if w.text != nil {
			return w.text(path, given)
		}
	}
	return value
}

// idOf reads an ID from a JSON value.
func idOf(value any) (uuid.UUID, bool) {
	text, ok := value.(string)
	if !ok {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(text)
	return id, err == nil && id != uuid.Nil
}

// mention is a token in a text that names a member, a channel or a group (chat.Tokens); <@channel> and <@here> name
// nobody in particular and are none.
type mention struct {
	kind       namedKind
	id         uuid.UUID
	start, end int
}

// written is how a text writes what a mention named, without naming it: @Ada, #general, @design.
func (m mention) written(name string) string {
	if m.kind == namedChannel {
		return "#" + name
	}
	return "@" + name
}

// mentionsOf returns the mentions in a text, in the order they stand.
func mentionsOf(text string) []mention {
	var found []mention
	for _, at := range chat.Tokens(text) {
		token := text[at[0]:at[1]]
		var kind namedKind
		var inner string
		switch {
		case strings.HasPrefix(token, "<@&"):
			kind, inner = namedGroup, token[3:len(token)-1]
		case strings.HasPrefix(token, "<#"):
			kind, inner = namedChannel, token[2:len(token)-1]
		default:
			kind, inner = namedMember, token[2:len(token)-1]
		}
		if id, err := uuid.Parse(inner); err == nil {
			found = append(found, mention{kind: kind, id: id, start: at[0], end: at[1]})
		}
	}
	return found
}

// relink writes the mentions in a text that replace says to write otherwise, and keeps the rest of the text as it is.
func relink(text string, replace func(mention mention) (string, bool)) string {
	found := mentionsOf(text)
	if len(found) == 0 {
		return text
	}
	var out strings.Builder
	last := 0
	for _, one := range found {
		written, ok := replace(one)
		if !ok {
			continue
		}
		out.WriteString(text[last:one.start])
		out.WriteString(written)
		last = one.end
	}
	out.WriteString(text[last:])
	return out.String()
}

// fileName is the name the file of a workflow is saved under: its name in lower-case letters and digits, joined by
// dashes, workflow if nothing is left.
func fileName(name string) string {
	var out strings.Builder
	dash := false
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			if dash && out.Len() > 0 {
				out.WriteByte('-')
			}
			out.WriteRune(r)
			dash = false
			continue
		}
		dash = true
	}
	base := out.String()
	if len(base) > maxFileNameLength {
		base = strings.TrimRight(base[:maxFileNameLength], "-")
	}
	if base == "" {
		base = "workflow"
	}
	return base + ".json"
}

// Export returns a workflow as a file, for whoever may manage bots, and the name it is saved under. An export is not
// audited: whoever manages workflows reads them anyway.
func (s *Service) Export(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) (openapi.WorkflowFile, string, error) {
	var file openapi.WorkflowFile
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		found, err := load(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		file, err = fileOf(ctx, scope, found.row)
		return err
	})
	if err != nil {
		return openapi.WorkflowFile{}, "", err
	}
	return file, fileName(file.Name), nil
}
