package loadtest

import "testing"

func TestEveryReaderGoesThroughAllCalls(t *testing.T) {
	for _, readers := range []int{1, 3, 4, 20} {
		const calls = 4
		seen := make([]map[int]int, readers)
		for i := range seen {
			seen[i] = map[int]int{}
		}
		for n := range readers * calls * 3 {
			reader, call := readTurn(n, readers, calls)
			seen[reader][call]++
		}
		for reader, made := range seen {
			for call := range calls {
				if made[call] != 3 {
					t.Errorf("%d readers: reader %d made call %d %d times, want 3", readers, reader, call, made[call])
				}
			}
		}
	}
}

// Of the calls that read, one in four is a search, whichever order it asks for: a reader that searches more often runs
// into the limit of the search. Both orders come equally often.
func TestOneReadInFourIsASearchInEitherOrder(t *testing.T) {
	made := map[string]int{}
	for _, call := range readCalls {
		made[call.name]++
	}
	if made["search"] == 0 || made["search"] != made["ranked search"] || (made["search"]+made["ranked search"])*4 != len(readCalls) {
		t.Errorf("the calls that read are %v", made)
	}
}

// A run switches on a workflow that matches no message or every one, or none at all.
func TestAWorkflowOfTheLoadIsQuietOrAnswers(t *testing.T) {
	base := Config{Members: 10, Senders: 2, Readers: 2, Rate: 1, Duration: 1, Concurrency: 1}
	for workflow, valid := range map[string]bool{"": true, WorkflowQuiet: true, WorkflowAnswer: true, "loud": false} {
		cfg := base
		cfg.Workflow = workflow
		if err := cfg.validate(); (err == nil) != valid {
			t.Errorf("workflow %q: validate = %v", workflow, err)
		}
	}
}
