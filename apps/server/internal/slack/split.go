package slack

import (
	"regexp"
	"strconv"
	"strings"
)

// fenceLine is a line that begins or ends a block of code. A longer row than this package writes is none: with it at the
// beginning of each, the parts would never come to an end.
var fenceLine = regexp.MustCompile("^`{3," + strconv.Itoa(maxBackticks+1) + "}$")

// longestToken is how far a cut may move back to keep a mention in one piece.
const longestToken = 64

// Split divides text into parts of at most limit characters each, at the end of a line where it can, or else between
// two words. A block of code that goes on is closed at the end of a part and opened again in the next, and so is a
// quote. limit has to leave room for that. A text that needs more than most parts is too long, and not divided any
// further.
func Split(text string, limit, most int) []string {
	var parts []string
	// mark is what a part begins with so that the code or the quote of the one before goes on. It stays apart from what is
	// left of the text: together they would be a new text, as long as the rest, for every part.
	mark := ""
	for len(parts) <= most {
		if offsetOf(text, limit-len(mark)) == len(text) {
			return append(parts, mark+text)
		}
		// Room for the end of a block of code.
		part := mark + text[:offsetOf(text, limit-len(mark)-maxBackticks-2)]
		at, begins := cutAt(part)
		head, broken := part[:at], text[at-len(mark)] != '\n'
		text = text[begins-len(mark):]
		if fence := openFence(head); fence != "" {
			head += "\n" + fence
			mark = fence + "\n"
		} else {
			mark = ""
			// The line goes on in the next part.
			if line := head[strings.LastIndexByte(head, '\n')+1:]; broken && strings.HasPrefix(line, "> ") {
				mark = "> "
			}
			text = strings.TrimLeft(text, " \t\n")
		}
		parts = append(parts, strings.TrimRight(head, " \t\n"))
		if mark == "" && strings.TrimSpace(text) == "" {
			break
		}
	}
	return parts
}

func offsetOf(text string, characters int) int {
	count := 0
	for at := range text {
		if count == characters {
			return at
		}
		count++
	}
	return len(text)
}

// cutAt returns where the part ends that text allows, and where the next one begins.
func cutAt(text string) (end, begins int) {
	if at := strings.LastIndexByte(text, '\n'); at > len(text)/2 {
		return at, at + 1
	}
	if at := strings.LastIndexByte(text, ' '); at > len(text)/2 {
		return at, at + 1
	}
	at := len(text)
	if open := strings.LastIndexByte(text, '<'); open > at-longestToken && open > strings.LastIndexByte(text, '>') {
		at = open
	}
	if escaped := strings.TrimRight(text[:at], `\`); (at-len(escaped))%2 == 1 {
		at--
	}
	return at, at
}

// openFence returns the fence of the block of code that text ends in, empty if it ends outside of one.
func openFence(text string) string {
	open := ""
	for line := range strings.Lines(text) {
		line = strings.TrimSuffix(line, "\n")
		switch {
		case !fenceLine.MatchString(line):
		case open == "":
			open = line
		case line == open:
			open = ""
		}
	}
	return open
}
