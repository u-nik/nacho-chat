package commonpasswords

import "testing"

// The search halves a sorted list: one entry out of order hides others.
func TestTheListIsCompleteAndInOrder(t *testing.T) {
	if len(list) != Entries*KeySize {
		t.Fatalf("the list has %d bytes, want %d", len(list), Entries*KeySize)
	}
	for i := 1; i < size(); i++ {
		if at(i-1) >= at(i) {
			t.Fatalf("entry %d is not after the one before it", i)
		}
	}
	for _, i := range []int{0, 1, size() / 2, size() - 1} {
		key := at(i)
		if found := search(key); found != i {
			t.Errorf("entry %d is found at %d", i, found)
		}
	}
}

func TestCommonPasswordsAreFoundWithoutRegardToCase(t *testing.T) {
	for _, password := range []string{
		"1234567890", "qwertyuiop", "password123", "Password123", "PASSWORD123", " password123 ", "iloveyou123",
		"passwort1234", "administrator", "1q2w3e4r5t",
	} {
		if !Contains(password) {
			t.Errorf("%q is not on the list", password)
		}
	}
	for _, password := range []string{"", "correct horse battery", "nacho-e2e-7f3k", "Zugvogel über dem Watt", "password"} {
		if Contains(password) {
			t.Errorf("%q is on the list", password)
		}
	}
}
