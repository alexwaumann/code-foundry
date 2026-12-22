package cleanup

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// A time of day the recogniser wrote with a dot, or with nothing, gets its colon where the
// words around it say that it is one: "at 2.30" is at 2:30 and "at 1800" at 18:00, while
// "version 2.30", "2.30 meters", "trading at 2.30" and "port 1800" stay.

var (
	dottedTimeRE = regexp.MustCompile(`(?i)^([("'\[]*)(\d{1,2})\.([0-5]\d)(am|pm)?([,.?!;:)"'\]]*)$`)

	timeLeads = setOf("at by around until till til before after from between")
	meridiems = setOf("am pm a.m p.m")
	// Before "at": a price, a measurement or a version.
	amountLeads = setOf("priced trading trades traded valued sold selling costs cost rated capped pegged peaked " +
		"pinned locked measured clocked benchmarked stayed")
	// After a number: an amount.
	amountFollowers = setOf("percent percentage per times x a an each apiece points point gb mb kb tb ms ns us ghz mhz " +
		"khz hz fps db px rem em people words lines items requests records users files rows columns ports years dollars")
	noTimeAfter = setOf("in since year port rfc iso over under")
)

// clockClosers are the marks to look behind for the end of a sentence.
const clockClosers = `"'()[]}”’`

func endsClockSentence(word string) bool {
	return endsWithAny(strings.TrimRight(word, clockClosers), ".?!")
}

// isTimeLead reports a word that a time follows: "at", "until", with no mark after it.
func isTimeLead(word string) bool {
	return timeLeads.has(norm(word)) && !endsWithAny(strings.TrimRight(word, clockClosers), ",.?!;:")
}

// isTimeFollower reports a word that follows a time.
func isTimeFollower(word string) bool {
	n := norm(word)
	return meridiems.has(n) || n == "o'clock" || timeZones.has(n)
}

func isAmount(word string) bool {
	n := norm(word)
	return isAmountWord(n) || amountFollowers.has(n)
}

// dottedTime is 2.30 as 2:30, given the two words before it and the next one.
func dottedTime(word, before, lead, next string) (string, bool) {
	m := dottedTimeRE.FindStringSubmatch(word)
	if m == nil {
		return "", false
	}
	if hour, err := strconv.Atoi(m[2]); err != nil || hour < 1 || hour > 23 {
		return "", false
	}
	if m[5] != "" {
		next = "" // another clause
	}
	if isAmount(next) {
		return "", false
	}
	n := norm(next)
	timed := m[4] != "" || meridiems.has(n) || n == "o'clock"
	if !timed && (!timeLeads.has(norm(lead)) || amountLeads.has(norm(before))) {
		return "", false
	}
	return m[1] + m[2] + ":" + m[3] + m[4] + m[5], true
}

func anchorsTime(next, following string) bool {
	switch n := norm(next); n {
	case "your", "my", "our":
		return norm(following) == "time"
	default:
		return timeZones.has(n)
	}
}

func inTimeContext(before, lead, next, following string) bool {
	return !noTimeAfter.has(norm(lead)) && !noTimeAfter.has(norm(before)) && !amountLeads.has(norm(before)) &&
		!isAmount(next) && (timeLeads.has(norm(lead)) || anchorsTime(next, following))
}

// militaryTime is 1800 as 18:00. A number that could be a year of 19xx or 20xx is one unless
// it is anchored.
func militaryTime(word string, anchored bool) (string, bool) {
	digits := strings.TrimRight(word, ",.?!;:")
	if len(digits) != 4 || !allDigits(digits) {
		return "", false
	}
	hour, minute := digits[:2], digits[2:]
	if hour > "23" || minute > "59" || !anchored && (hour == "19" || hour == "20") {
		return "", false
	}
	return hour + ":" + minute + word[4:], true
}

// writeClocks writes a line's times of day, leaving all other text and white space alone.
func writeClocks(line string) string {
	words := strings.Fields(line)
	out := make([]string, len(words))
	for i, w := range words {
		before, lead := wordAt(words, i-2), wordAt(words, i-1)
		if endsClockSentence(lead) {
			before, lead = "", ""
		}
		next, following := wordAt(words, i+1), wordAt(words, i+2)
		out[i] = w
		if inTimeContext(before, lead, next, following) {
			if t, ok := militaryTime(w, anchorsTime(next, following)); ok {
				out[i] = t
				continue
			}
		}
		if t, ok := dottedTime(w, before, lead, next); ok {
			out[i] = t
		}
	}
	for i := 0; i+3 < len(words); i++ {
		if from, to, ok := timeRange(words, i); ok {
			out[i], out[i+2], out[i+3] = from, to, ""
			i += 3
		}
	}
	var b strings.Builder
	rest := line
	for i, w := range words {
		at := strings.IndexFunc(rest, func(r rune) bool { return !unicode.IsSpace(r) })
		if out[i] != "" { // "" is the minutes of a range, written with its hour
			b.WriteString(rest[:at])
			b.WriteString(out[i])
		}
		rest = rest[at+len(w):]
	}
	b.WriteString(rest)
	return b.String()
}

// timeRange reads "18 to 20, 30" at word i as 18:00 to 20:30.
func timeRange(words []string, i int) (from, to string, ok bool) {
	hour := func(s string) bool {
		v, err := strconv.Atoi(s)
		return allDigits(s) && err == nil && v <= 23
	}
	end, comma := strings.CutSuffix(words[i+2], ",")
	minute := strings.TrimRight(words[i+3], ",.?!;:")
	switch words[i+1] {
	case "to", "until", "through":
	default:
		return "", "", false
	}
	if !hour(words[i]) || !comma || !hour(end) || len(minute) != 2 || !allDigits(minute) || minute > "55" ||
		minute[1] != '0' && minute[1] != '5' {
		return "", "", false
	}
	lead := wordAt(words, i-1)
	if endsClockSentence(lead) || !inTimeContext(wordAt(words, i-2), lead, wordAt(words, i+4), wordAt(words, i+5)) {
		return "", "", false
	}
	return words[i] + ":00", fmt.Sprintf("%s:%s%s", end, minute, words[i+3][2:]), true
}
