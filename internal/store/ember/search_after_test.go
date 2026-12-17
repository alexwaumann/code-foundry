package ember

import (
	"errors"
	"slices"
	"testing"
	"time"
)

func TestMessagesAfter(t *testing.T) {
	chat := []RequestMessage{{ItemID: "i-1"}, {ItemID: "i-2"}, {ItemID: "i-3"}}
	for _, tc := range []struct {
		name, after string
		want        []string
		err         error
	}{
		{"all without after", "", []string{"i-1", "i-2", "i-3"}, nil},
		{"those older than the message", "i-3", []string{"i-1", "i-2"}, nil},
		{"none older than the first", "i-1", []string{}, nil},
		{"a message that is gone", "i-9", nil, ErrGoneAfter},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := MessagesAfter(chat, tc.after)
			if !errors.Is(err, tc.err) {
				t.Fatalf("err = %v, want %v", err, tc.err)
			}
			ids := []string{}
			for _, m := range got {
				ids = append(ids, m.ItemID)
			}
			if tc.err == nil && !slices.Equal(ids, tc.want) {
				t.Errorf("got %v, want %v", ids, tc.want)
			}
		})
	}
}

func TestEvidenceAfter(t *testing.T) {
	at := func(min int) time.Time { return time.Date(2026, 12, 1, 10, min, 0, 0, time.UTC) }
	// Newest first, as Recall gives them; two of the same time differ by what they are.
	all := []Evidence{
		{At: at(5), Kind: "message", ItemID: "i-5"},
		{At: at(4), Kind: "task", TaskID: "t-1"},
		{At: at(4), Kind: "version", TaskID: "t-1", Version: 2},
		{At: at(2), Kind: "message", ItemID: "i-2"},
	}
	// A task that changed since the page was read is at a newer time now; the page goes on with
	// those older than it was.
	moved := slices.Clone(all)
	moved[1].At = at(6)
	for _, tc := range []struct {
		name  string
		all   []Evidence
		after string
		want  []string
	}{
		{"all without after", all, "", []string{"i-5", "t-1", "t-1", "i-2"}},
		{"after the first", all, all[0].Next(), []string{"t-1", "t-1", "i-2"}},
		{"after one of the same time", all, all[1].Next(), []string{"t-1", "i-2"}},
		{"after the last", all, all[3].Next(), []string{}},
		{"after one that moved", moved, all[1].Next(), []string{"i-2"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := EvidenceAfter(tc.all, tc.after)
			if err != nil {
				t.Fatal(err)
			}
			ids := []string{}
			for _, e := range got {
				ids = append(ids, e.ItemID+e.TaskID)
			}
			if !slices.Equal(ids, tc.want) {
				t.Errorf("got %v, want %v", ids, tc.want)
			}
		})
	}
	for _, bad := range []string{"x", "aGVsbG8"} { // not base64 of a time and a key; "hello"
		if _, err := EvidenceAfter(all, bad); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%q: err = %v, want an invalid argument", bad, err)
		}
	}
}
