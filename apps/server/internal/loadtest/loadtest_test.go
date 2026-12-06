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
