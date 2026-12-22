package cleanup

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The grammars that write what the model tagged: spoken numbers, amounts, times, measures,
// e-mail addresses and links (code.go has code). Each is closed: words it does not know as a
// whole are left as they were heard, and it only rewrites the words it is given.

// kind is what a span is, by its label.
type kind int

const (
	kindNumber kind = iota
	kindEmail
	kindURL
	kindCode
	kindUnit
)

func spanKind(label int) kind { return kind((label - 1) / 2) }

func table[V any](pairs ...any) map[string]V {
	m := make(map[string]V, len(pairs)/2)
	for i := 0; i < len(pairs); i += 2 {
		for _, w := range strings.Fields(pairs[i].(string)) {
			m[w] = pairs[i+1].(V)
		}
	}
	return m
}

// inOrder maps the words of list to first, first+step, …
func inOrder(first, step uint64, list string) map[string]uint64 {
	m := map[string]uint64{}
	for i, w := range strings.Fields(list) {
		m[w] = first + uint64(i)*step
	}
	return m
}

var (
	ones = inOrder(0, 1, "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "+
		"fifteen sixteen seventeen eighteen nineteen") // and "oh", see one
	tens     = inOrder(20, 10, "twenty thirty forty fifty sixty seventy eighty ninety")
	scales   = map[string]uint64{"thousand": 1_000, "million": 1_000_000, "billion": 1_000_000_000}
	ordinals = func() map[string]uint64 {
		m := inOrder(1, 1, "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth "+
			"thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth")
		for w, v := range inOrder(20, 10, "twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth") {
			m[w] = v
		}
		return m
	}()
	currencies = table[string]("dollar dollars buck bucks", "$", "euro euros", "€", "pound pounds", "£")
	units      = table[string](
		"millisecond", "millisecond", "milliseconds", "milliseconds", "ms", "ms",
		"second", "second", "seconds", "seconds", "sec secs", "s",
		"minute", "minute", "minutes", "minutes", "min mins", "min",
		"hour", "hour", "hours", "hours", "hr", "hr", "hrs", "hrs",
		"kilogram kilograms kilo kilos", "kg", "gram grams", "g",
		"milligram", "milligram", "milligrams", "milligrams",
		"pound pounds", "lb", "ounce ounces", "oz",
		"kilometer kilometers kilometre kilometres", "km", "meter meters metre metres", "m",
		"centimeter centimeters", "cm", "millimeter millimeters", "mm",
		"mile miles", "mi", "foot feet", "ft", "inch inches", "in",
		"byte bytes", "B", "kilobyte kilobytes", "KB", "megabyte megabytes meg megs", "MB",
		"gigabyte gigabytes gig gigs", "GB", "terabyte terabytes", "TB",
		"hertz", "Hz", "kilohertz", "kHz", "megahertz", "MHz", "gigahertz", "GHz",
		"watt watts", "W", "kilowatt kilowatts", "kW", "volt volts", "V", "amp amps", "A",
		"pixel pixels", "px", "mph", "mph",
	)
	symbols = table[string](
		"at", "@", "dot period point", ".", "slash", "/", "backslash", `\`, "colon", ":", "dash hyphen minus", "-",
		"underscore", "_", "plus", "+", "hash pound", "#", "question", "?", "equals", "=", "ampersand", "&", "tilde", "~",
	)
	webTLDs = setOf("com org net io dev ai co app edu gov ly gg xyz me uk ca de fr jp sh so to")
	bigger  = setOf("hundred thousand million billion trillion")
	// "a second", "every second": not the 2nd.
	beforeSecond = setOf("a another each every one per split")
)

var (
	integerRE = regexp.MustCompile(`^(?:\d{1,3}(?:,\d{3})+|\d+)$`)
	decimalRE = regexp.MustCompile(`^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+$`)
	writtenRE = regexp.MustCompile(`^(?:[$€£]?\d[\d,]*(?:\.\d+)?(?:%|k|st|nd|rd|th)?|\d{1,2}:\d{2}(?:am|pm)?)$`)
	hostTLDRE = regexp.MustCompile(`[a-z0-9]\.([a-z]{2,})$`)
)

// writeSpan is a span as it is written, with the marks around it kept. The words before and
// after it that stay ("" for none) settle what the span alone does not: "at ten thirteen" is
// a time, "the second one" no 2nd.
func writeSpan(k kind, words []string, before, after string) (string, bool) {
	words = slices.Clone(words)
	lead, trail := "", ""
	if rest := strings.TrimLeft(words[0], "([{\"\u201c\u2018—–"); rest != "" {
		lead = words[0][:len(words[0])-len(rest)]
		words[0] = rest
	}
	last := len(words) - 1
	if rest := strings.TrimRight(words[last], ",.?!:;)]}\u201d\u2019\""); rest != "" {
		trail = words[last][len(rest):]
		words[last] = rest
	}
	const marks = ",.?!;:"
	if endsWithAny(strings.TrimRight(before, closers), marks) {
		before = ""
	}
	if strings.ContainsAny(trail, marks) {
		after = ""
	}
	var out string
	var ok bool
	switch k {
	case kindNumber:
		out, ok = writeNumber(words, before, after)
	case kindUnit:
		out, ok = writeMeasure(words)
	case kindEmail:
		out, ok = writeEmail(words)
	case kindURL:
		out, ok = writeURL(words)
	case kindCode:
		out, ok = writeCode(words)
	}
	return lead + out + trail, ok
}

func one(word string) (uint64, bool) {
	if word == "oh" {
		return 0, true
	}
	v, ok := ones[word]
	return v, ok
}

// digitWord is a digit's word: zero to nine, and "oh".
func digitWord(word string) (uint64, bool) {
	v, ok := one(word)
	return v, ok && v < 10
}

// isAmountWord reports a unit's or a currency's name.
func isAmountWord(word string) bool { return units[word] != "" || currencies[word] != "" }

// spelledDigits is a string of two or more digits said one by one: "eight eight four one".
func spelledDigits(words []string) (string, bool) {
	if len(words) < 2 {
		return "", false
	}
	var out strings.Builder
	for _, w := range words {
		if v, ok := digitWord(w); ok {
			out.WriteString(strconv.FormatUint(v, 10))
		} else if len(w) == 1 && allDigits(w) {
			out.WriteString(w)
		} else {
			return "", false
		}
	}
	return out.String(), true
}

// add and mul are ok only without overflow; past 64 bits nothing is written.
func add(a, b uint64) (uint64, bool) { return a + b, a <= math.MaxUint64-b }

func mul(a, b uint64) (uint64, bool) { return a * b, a <= math.MaxUint64/b }

// wholeNumber reads English number words, "twenty four hundred" included. Digits said one
// by one are none: they are a string of digits.
func wholeNumber(words []string) (uint64, bool) {
	if len(words) == 1 && integerRE.MatchString(words[0]) {
		v, err := strconv.ParseUint(strings.ReplaceAll(words[0], ",", ""), 10, 64)
		return v, err == nil
	}
	if _, ok := spelledDigits(words); ok || len(words) == 0 {
		return 0, false
	}
	const (
		nothing = iota
		aOne
		aTeen
		aTen
		aHundred
		aScale
		digits
	)
	var total, current uint64
	last := nothing
	fits := true
	for _, w := range words {
		if w == "and" {
			if last != aHundred && last != aScale {
				return 0, false
			}
			continue
		}
		if allDigits(w) {
			v, err := strconv.ParseUint(w, 10, 64)
			if last != nothing || err != nil {
				return 0, false
			}
			current, last = v, digits
		} else if v, ok := ones[w]; ok {
			if last == aOne || last == aTeen || last == digits || last == aTen && v >= 10 {
				return 0, false
			}
			current, fits = add(current, v)
			last = aOne
			if v >= 10 {
				last = aTeen
			}
		} else if v, ok := tens[w]; ok {
			if last != nothing && last != aHundred && last != aScale {
				return 0, false
			}
			current, fits = add(current, v)
			last = aTen
		} else if w == "hundred" {
			if last == aHundred || current >= 100 {
				return 0, false
			}
			current, last = max(current, 1)*100, aHundred
		} else {
			scale, ok := scales[w]
			if !ok || last == aScale {
				return 0, false
			}
			if current, fits = mul(max(current, 1), scale); fits {
				total, fits = add(total, current)
			}
			current, last = 0, aScale
		}
		if !fits {
			return 0, false
		}
	}
	return add(total, current)
}

// value is a number: written, and what it is when it is whole.
type value struct {
	written string
	whole   uint64
	isWhole bool
}

func readValue(words []string) (value, bool) {
	if len(words) == 1 && decimalRE.MatchString(words[0]) {
		return value{written: strings.ReplaceAll(words[0], ",", "")}, true
	}
	point := slices.Index(words, "point")
	if point < 0 {
		v, ok := wholeNumber(words)
		return value{written: strconv.FormatUint(v, 10), whole: v, isWhole: true}, ok
	}
	var left uint64
	if point > 0 {
		var ok bool
		if left, ok = wholeNumber(words[:point]); !ok {
			return value{}, false
		}
	}
	var fraction strings.Builder
	for _, w := range words[point+1:] {
		if v, ok := digitWord(w); ok {
			fraction.WriteString(strconv.FormatUint(v, 10))
		} else if allDigits(w) {
			fraction.WriteString(w)
		} else {
			return value{}, false
		}
	}
	return value{written: fmt.Sprintf("%d.%s", left, fraction.String())}, fraction.Len() > 0
}

// money is an amount as it stands after its currency sign: 1,234,567 from a thousand on.
func money(v value) string {
	if !v.isWhole || v.whole < 1000 {
		return v.written
	}
	var out strings.Builder
	for i, r := range v.written {
		if i > 0 && (len(v.written)-i)%3 == 0 {
			out.WriteByte(',')
		}
		out.WriteRune(r)
	}
	return out.String()
}

func ordinalSuffix(ordinal uint64) string {
	switch ordinal {
	case 1:
		return "st"
	case 2:
		return "nd"
	case 3:
		return "rd"
	}
	return "th"
}

// writeNumber writes an amount, a percentage, a time, an ordinal, a string of digits or a
// number.
func writeNumber(words []string, before, after string) (string, bool) {
	n := norms(words)
	count := len(n)
	if count == 0 || bigger.has(norm(after)) { // part of a longer number
		return "", false
	}
	if count == 1 && writtenRE.MatchString(n[0]) {
		return words[0], true
	}
	last, rest := n[count-1], n[:count-1]
	if out, ok := writeCents(n); ok {
		return out, true
	}
	if count >= 2 {
		v, ok := readValue(rest)
		switch sign := currencies[last]; {
		case ok && sign != "":
			return sign + money(v), true
		case ok && (last == "percent" || last == "percentage"):
			return v.written + "%", true
		}
	}
	if out, ok := writeTime(n, isTimeLead(before), isTimeFollower(after)); ok {
		return out, true
	}
	if v, ok := ordinals[last]; ok {
		if count == 1 {
			next := norm(after)
			if next == "one" || next == "ones" || last == "second" && beforeSecond.has(norm(before)) {
				return "", false
			}
			return fmt.Sprintf("%d%s", v, ordinalSuffix(v)), true
		}
		if prefix, ok := wholeNumber(rest); ok {
			sum, ok := add(prefix, v)
			return fmt.Sprintf("%d%s", sum, ordinalSuffix(v)), ok
		}
	}
	if last == "k" || last == "grand" {
		if v, ok := wholeNumber(rest); ok {
			return fmt.Sprintf("%dk", v), true
		}
	}
	if digits, ok := spelledDigits(n); ok {
		return digits, true
	}
	// "twelve oh eight" is 1208.
	if count >= 3 && n[count-2] == "oh" {
		digit, isDigit := digitWord(last)
		if !isDigit && len(last) == 1 && allDigits(last) {
			digit, isDigit = uint64(last[0]-'0'), true
		}
		if prefix, ok := wholeNumber(n[:count-2]); ok && isDigit && prefix >= 10 && prefix <= 99 {
			return fmt.Sprintf("%d0%d", prefix, digit), true
		}
	}
	v, ok := readValue(n)
	return v.written, ok
}

// writeCents writes "forty two dollars and fifty cents" as $42.50.
func writeCents(n []string) (string, bool) {
	last := len(n) - 1
	if len(n) < 4 || n[last] != "cent" && n[last] != "cents" {
		return "", false
	}
	at := slices.IndexFunc(n, func(w string) bool { return currencies[w] != "" })
	if at <= 0 {
		return "", false
	}
	small := n[at+1 : last]
	if len(small) > 0 && small[0] == "and" {
		small = small[1:]
	}
	whole, okWhole := readValue(n[:at])
	cents, okCents := wholeNumber(small)
	if !okWhole || !whole.isWhole || !okCents || cents >= 100 {
		return "", false
	}
	return fmt.Sprintf("%s%s.%02d", currencies[n[at]], money(whole), cents), true
}

// writeMeasure writes "two hundred fifty milliseconds" as 250 milliseconds.
func writeMeasure(words []string) (string, bool) {
	n := norms(words)
	count := len(n)
	if count < 2 {
		return "", false
	}
	last := n[count-1]
	if count >= 3 && (n[count-2] == "degree" || n[count-2] == "degrees") && (last == "fahrenheit" || last == "celsius") {
		if v, ok := readValue(n[:count-2]); ok {
			return v.written + " °" + strings.ToUpper(last[:1]), true
		}
	}
	v, ok := readValue(n[:count-1])
	if !ok || units[last] == "" {
		return "", false
	}
	switch last {
	case "second", "minute", "hour", "milligram": // "twenty second" is the 22nd, not 20 seconds
		if v.isWhole && v.whole != 1 {
			return "", false
		}
	}
	return v.written + " " + units[last], true
}

func joinSymbols(n []string) string {
	var out strings.Builder
	for i := 0; i < len(n); i++ {
		if n[i] == "forward" && wordAt(n, i+1) == "slash" {
			continue
		}
		if s, ok := symbols[n[i]]; ok {
			out.WriteString(s)
		} else {
			out.WriteString(n[i])
		}
	}
	return out.String()
}

// writeEmail writes "john at foo dot com" as john@foo.com.
func writeEmail(words []string) (string, bool) {
	n := norms(words)
	if at := slices.Index(n, "at"); at >= 0 {
		// Two plain words before the "at" ("mail ops at example.com"): one is not of the address.
		for i := 1; i < at; i++ {
			if symbols[n[i-1]] == "" && symbols[n[i]] == "" {
				return "", false
			}
		}
	}
	joined := joinSymbols(n)
	local, domain, ok := strings.Cut(joined, "@")
	dot := strings.LastIndexByte(domain, '.')
	if !ok || local == "" || strings.Contains(domain, "@") || dot < 0 {
		return "", false
	}
	tld := domain[dot+1:]
	return joined, len([]rune(tld)) >= 2 && all(tld, isAlpha)
}

// writeURL writes "foo dot com slash docs" as foo.com/docs.
func writeURL(words []string) (string, bool) {
	n := norms(words)
	joined := joinSymbols(n)
	for _, prefix := range []string{"http://", "https://", "www."} {
		if strings.HasPrefix(joined, prefix) {
			return joined, true
		}
	}
	host, _, path := strings.Cut(joined, "/")
	tld := hostTLDRE.FindStringSubmatch(host)
	return joined, tld != nil && webTLDs.has(tld[1]) && (path || slices.Contains(n, "dot"))
}

var timeZones = setOf("hours local utc gmt est pst cet")

// writeTime writes a time of day. Two numbers alone are none ("ten thirteen"): am or pm,
// "o'clock", "hours" or a zone must say so, or a word before them that a time follows
// (lead: "at", "until") or one after them (follower).
func writeTime(n []string, lead, follower bool) (string, bool) {
	half := ""
	switch last := len(n) - 1; {
	case last >= 1 && (n[last] == "am" || n[last] == "pm" || n[last] == "a.m" || n[last] == "p.m"):
		half, n = strings.ReplaceAll(n[last], ".", ""), n[:last]
	case last >= 2 && n[last] == "m" && (n[last-1] == "a" || n[last-1] == "p"):
		half, n = n[last-1]+"m", n[:last-1]
	case last < 1:
		return "", false
	}
	zone := timeZones.has(n[len(n)-1])
	if zone {
		n = n[:len(n)-1]
	}
	suffix := ""
	if half != "" {
		suffix = " " + half
	}
	if len(n) == 0 {
		return "", false
	}
	hour, isHour := wholeNumber(n[:1])
	isHour = isHour && hour >= 1 && hour <= 12
	switch {
	case len(n) == 2 && n[1] == "o'clock":
		return fmt.Sprintf("%d:00%s", hour, suffix), isHour
	case len(n) == 1:
		return fmt.Sprintf("%d%s", hour, suffix), isHour && half != ""
	}
	sure := half != "" || zone || follower
	if !sure && !lead {
		return "", false
	}
	split := 1
	if len(n) >= 3 && n[0] == "twenty" && (n[1] == "one" || n[1] == "two" || n[1] == "three") {
		split = 2
	}
	if half == "" {
		var ok bool
		if hour, ok = wholeNumber(n[:split]); !ok || hour > 23 {
			return "", false
		}
	} else if !isHour {
		return "", false
	}
	if !sure && (hour == 19 || hour == 20) { // "by twenty thirty" is a year
		return "", false
	}
	rest := n[split:]
	if len(rest) == 2 && rest[0] == "oh" {
		// "four oh one" is a string of digits unless am or pm says that it is a time.
		minute, ok := wholeNumber(rest[1:])
		return fmt.Sprintf("%d:%02d%s", hour, minute, suffix), ok && half != "" && minute >= 1 && minute <= 9
	}
	minute, ok := wholeNumber(rest)
	twoDigits := len(rest) == 1 && len(rest[0]) == 2 && allDigits(rest[0])
	return fmt.Sprintf("%d:%02d%s", hour, minute, suffix), ok && minute <= 59 && (minute >= 10 || twoDigits)
}
