package workspace

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// foldLetters spells the Latin letters that carry no combining mark, so NFD leaves
// them whole, in ASCII.
var foldLetters = strings.NewReplacer(
	"ß", "ss", "ẞ", "SS",
	"æ", "ae", "Æ", "AE",
	"œ", "oe", "Œ", "OE",
	"ø", "o", "Ø", "O",
	"đ", "d", "Đ", "D",
	"ð", "d", "Ð", "D",
	"þ", "th", "Þ", "TH",
	"ł", "l", "Ł", "L",
	"ı", "i",
)

// Fold spells accented Latin letters without their accents ("café" → "cafe",
// "Größe" → "Grosse"), so a slug keeps them. Letters with no ASCII spelling (Cyrillic,
// CJK, ...) and everything else pass through unchanged.
func Fold(s string) string {
	d := norm.NFD.String(s)
	var b strings.Builder
	b.Grow(len(d))
	for _, r := range d {
		if !unicode.Is(unicode.Mn, r) {
			b.WriteRune(r)
		}
	}
	return foldLetters.Replace(b.String())
}
