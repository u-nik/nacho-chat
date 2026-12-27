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
// quote. limit has to leave room for that.
func Split(text string, limit int) []string {
	var parts []string
	for {
		if offsetOf(text, limit) == len(text) {
			return append(parts, text)
		}
		// Room for the end of a block of code.
		most := text[:offsetOf(text, limit-maxBackticks-2)]
		at, begins := cutAt(most)
		head, rest := most[:at], text[begins:]
		if fence := openFence(head); fence != "" {
			head += "\n" + fence
			rest = fence + "\n" + rest
		} else {
			line := head[strings.LastIndexByte(head, '\n')+1:]
			rest = strings.TrimLeft(rest, " \t\n")
			// The line goes on in the next part.
			if strings.HasPrefix(line, "> ") && text[at] != '\n' {
				rest = "> " + rest
			}
		}
		parts = append(parts, strings.TrimRight(head, " \t\n"))
		if strings.TrimSpace(rest) == "" {
			return parts
		}
		text = rest
	}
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
