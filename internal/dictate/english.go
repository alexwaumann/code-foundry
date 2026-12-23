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
	common, proper := l.spelled(word)
	return common || proper
}

// spelled reports how word, given in lower case, is on the list: in small letters, with a capital
// (a name), or both.
func (l wordList) spelled(word string) (common, proper bool) {
	for at := l.search(word); at < len(l); {
		line := l[at:]
		if i := bytes.IndexByte(line, '\n'); i >= 0 {
			line = line[:i]
		}
		at += len(line) + 1
		if strings.ToLower(string(line)) != word {
			break
		}
		if string(line) == word {
			common = true
		} else {
			proper = true
		}
	}
	return common, proper
}

// search is where the first line that is not before word starts, in any case.
func (l wordList) search(word string) int {
	low, high := 0, len(l) // of the lines that may be it: each is where one starts
	for low < high {
		mid := low + (high-low)/2
		start := bytes.LastIndexByte(l[low:mid], '\n') + 1 + low
		end := len(l)
		if i := bytes.IndexByte(l[start:], '\n'); i >= 0 {
			end = start + i
		}
		if strings.Compare(strings.ToLower(string(l[start:end])), word) < 0 {
			low = min(end+1, len(l))
		} else {
			high = start
		}
	}
	return low
}
