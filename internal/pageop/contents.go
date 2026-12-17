package pageop

import (
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// textOrBytes is what a result has of data: the text when it is text that fits in a result, and
// otherwise the bytes. cut says that the text is shorter than data: it ends between characters
// within its limit. Bytes are never cut here.
func textOrBytes(mime string, data []byte, binary bool) (out pageapi.FileContents, cut bool) {
	out.MIME = mime
	if binary || !utf8.Valid(data) {
		out.Contents = data
		if out.Contents == nil {
			out.Contents = []byte{}
		}
		return out, false
	}
	fitting := fit(data)
	s := string(fitting)
	out.Text = &s
	return out, len(fitting) < len(data)
}

// runeStart is the first place at or after i that begins a character, or the end: a part of a
// text that begins there has none of the character before it.
func runeStart(b []byte, i int) int {
	for end := min(i+utf8.UTFMax, len(b)); i < end && !utf8.RuneStart(b[i]); i++ {
	}
	return min(i, len(b))
}
