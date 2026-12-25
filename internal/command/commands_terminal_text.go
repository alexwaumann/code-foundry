package command

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// terminal.text --to-file: all that a terminal keeps, its screen and the rows that scrolled off
// it, in a file for the thread's own tools to search, where a read gives 4,000 characters. It is
// read as the read is, part by part, so that what keeps a caller from the terminal keeps it from
// this too, and written by file.write as the same caller, under the same rules. A thread that
// has to ask first is asked as for a read (asks_read.go); the user's yes wakes it with the end
// and a file of all of it (request/output.go), so --to-file is not carried over.

// toFileArg is terminal.text's --to-file.
var toFileArg = notForPages(ArgSpec{Name: "to-file", Type: Path,
	Description: "Write all that the terminal keeps to this new file instead, the rows that scrolled off included, at most 1 MiB, the newest: " +
		"for your own tools to search. Refused where file.write refuses, and if anything is at the path. Not with --rows or --before"})

// withToFile is the terminal.text command c with --to-file.
func (r *Registry) withToFile(c Command) Command {
	c.Args = append(slices.Clone(c.Args), toFileArg)
	read := c.Run
	c.Run = func(ctx context.Context, uctx Context, a Args) (Result, error) {
		to := a.Path("to-file")
		if to == "" {
			return read(ctx, uctx, a)
		}
		if a.Given("rows") || a.Given("before") {
			return Result{}, InvalidArg("to-file", "writes all of it: leave out --rows and --before")
		}
		var parts []string
		var all pageapi.TerminalRows
		size, before, ask := 0, 0, 5000
		for {
			more := map[string]any{"rows": ask}
			if before > 0 {
				more["before"] = before
			}
			rows, err := readOnce[pageapi.TerminalRows](ctx, r, uctx, c.Name, a, more)
			if err != nil {
				return Result{}, err
			}
			if before == 0 {
				all = rows
			}
			if size += len(rows.Text) + 1; size > MaxWriteBytes {
				break // the newest MiB
			}
			parts, all.Start, before = append(parts, rows.Text), rows.Start, rows.Before
			// A read gives as many rows as 4,000 characters hold: the next asks for about as many,
			// so that the terminal does not lay out 5000 each time.
			ask = min(5000, 2*(rows.End-rows.Start)+10)
			if before == 0 || rows.End <= rows.Start {
				break
			}
		}
		slices.Reverse(parts)
		text := strings.Join(parts, "\n")
		if text != "" {
			text += "\n"
		}
		res, err := r.Invoke(ctx, uctx, "file.write", map[string]string{"path": to, "text": text, "create": "true"})
		if err != nil {
			return Result{}, err
		}
		written, _ := res.JSON.(pageapi.FileWritten)
		all.Text, all.Before = "", all.Start
		return Result{
			Message: fmt.Sprintf("wrote rows %d to %d of terminal %s, %s, to %s", all.Start, all.End, a.String("terminal"), byteSize(written.Size), written.Path),
			JSON:    all,
		}, nil
	}
	return c
}

// readMore are what a command made from a read has beside the read's own arguments.
var readMore = map[string]func(*Registry, Command) Command{pageapi.TerminalText.Name: (*Registry).withToFile}
