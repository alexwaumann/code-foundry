package dictate

import (
	"bytes"
	"os"
	"strings"
)

// wordListFile is macOS's list of English words, one on each line in the order of the alphabet.
const wordListFile = "/usr/share/dict/words"

// wordList is such a file. It is searched as it is: a set of its 236,000 words would take ten
// times its 2.5 MB.
type wordList []byte

func readWordList(path string) wordList {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return b
}

// has reports whether word, in lower case, is on the list.
func (l wordList) has(word string) bool {
	low, high := 0, len(l) // of the lines that may be it: low is where one starts
	for low < high {
		mid := low + (high-low)/2
		start := bytes.LastIndexByte(l[low:mid], '\n') + 1 + low
		end := len(l)
		if i := bytes.IndexByte(l[start:], '\n'); i >= 0 {
			end = start + i
		}
		switch c := strings.Compare(strings.ToLower(string(l[start:end])), word); {
		case c == 0:
			return true
		case c < 0:
			low = end + 1
		default:
			high = start
		}
	}
	return false
}
