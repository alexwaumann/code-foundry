package terminal

import (
	"fmt"
	"strings"

	ghostty "go.mitchellh.com/libghostty"
)

// continuationMaxBytes bounds the unfinished VT sequence libghostty retains so a snapshot
// taken mid-sequence can end with the bytes needed to resume parsing (see snapshot.go).
// OSC payloads larger than this (e.g. huge OSC 52 clipboard writes) are not replayable
// mid-sequence; that is an acceptable loss for a snapshot.
const continuationMaxBytes = 64 << 10

// vtHooks are the effect callbacks the actor installs. They run synchronously inside
// VTWrite on the actor goroutine and must not call VTWrite.
type vtHooks struct {
	// writePty receives query replies (DA, DSR, mode reports, ...). The slice is only
	// valid during the call.
	writePty func(data []byte)
	// titleChanged is called on OSC 0/2.
	titleChanged func()
	// size reports the current size for XTWINOPS queries.
	size func() (cols, rows uint16)
}

// scrollbackLimits bounds an emulator's scrollback. libghostty applies both limits;
// its default byte limit is only 10,000 bytes (a few hundred rows), so the byte limit
// must always be set explicitly for the line limit to matter.
type scrollbackLimits struct {
	lines uint
	bytes uint
}

const (
	// minScrollbackBytes is the byte cap of any row limit up to ~43,000.
	minScrollbackBytes = 128 << 20
	// scrollbackRowBytes is what a coloured row at 250 columns takes uncompressed
	// (measured 2.8 KiB; a plain one 2.2 KiB, a plain row at 160 columns 1.4 KiB).
	scrollbackRowBytes = 3 << 10
)

// scrollbackByteCap is the byte limit for a row limit, high enough that the row limit
// decides for any ordinary terminal: a fixed cap would undercut the setting's maximum of
// 100,000 rows, which take 132 MiB at 160 columns. Output colouring every cell by itself
// takes 8 KiB a row at 160 columns, so the cap still decides for that. It reserves nothing:
// a terminal only uses what it holds.
func scrollbackByteCap(rows uint) uint {
	return max(minScrollbackBytes, rows*scrollbackRowBytes)
}

// newVT creates a libghostty terminal configured for a PTY-backed program. Call only on
// the goroutine that will own the terminal.
func newVT(cols, rows uint16, sb scrollbackLimits, h vtHooks) (*ghostty.Terminal, error) {
	opts := []ghostty.TerminalOption{
		ghostty.WithSize(cols, rows),
		ghostty.WithMaxScrollbackLines(sb.lines),
		ghostty.WithMaxScrollbackBytes(sb.bytes),
		ghostty.WithContinuationMaxBytes(continuationMaxBytes),
		ghostty.WithDeviceAttributes(deviceAttributes),
	}
	if h.writePty != nil {
		opts = append(opts, ghostty.WithWritePty(func(_ *ghostty.Terminal, data []byte) { h.writePty(data) }))
	}
	if h.titleChanged != nil {
		opts = append(opts, ghostty.WithTitleChanged(func(*ghostty.Terminal) { h.titleChanged() }))
	}
	if h.size != nil {
		opts = append(opts, ghostty.WithSizeReport(func(*ghostty.Terminal) (ghostty.SizeReportSize, bool) {
			c, r := h.size()
			return ghostty.SizeReportSize{Rows: r, Columns: c}, true
		}))
	}
	t, err := ghostty.NewTerminal(opts...)
	if err != nil {
		return nil, fmt.Errorf("new vt %dx%d: %w", cols, rows, err)
	}
	return t, nil
}

// deviceAttributes answers DA1/DA2/DA3 like Ghostty does: a VT220-class terminal with
// ANSI color. Without a handler libghostty ignores DA queries, and programs that send
// DA1 as a "terminal responded" sentinel would stall until their timeout.
func deviceAttributes(*ghostty.Terminal) (ghostty.DeviceAttributes, bool) {
	var da ghostty.DeviceAttributes
	da.Primary.ConformanceLevel = 62
	da.Primary.Features[0] = 22 // ANSI color
	da.Primary.NumFeatures = 1
	da.Secondary.DeviceType = 1
	da.Secondary.FirmwareVersion = 10
	return da, true
}

// formatActivePlain returns the active area of t (cols x rows, no scrollback) as plain
// text, one line per row, trailing whitespace trimmed. Call only on t's owning goroutine.
func formatActivePlain(t *ghostty.Terminal, cols, rows uint16) (string, error) {
	if cols == 0 || rows == 0 {
		return "", nil
	}
	start, err := t.GridRef(ghostty.Point{Tag: ghostty.PointTagActive})
	if err != nil {
		return "", fmt.Errorf("screen text start: %w", err)
	}
	end, err := t.GridRef(ghostty.Point{Tag: ghostty.PointTagActive, X: cols - 1, Y: uint32(rows - 1)})
	if err != nil {
		return "", fmt.Errorf("screen text end: %w", err)
	}
	sel := ghostty.Selection{Start: *start, End: *end}
	var b strings.Builder
	err = formatTo(&b, t,
		ghostty.WithFormatterSelection(&sel),
		ghostty.WithFormatterFormat(ghostty.FormatterFormatPlain),
		ghostty.WithFormatterTrim(true),
	)
	if err != nil {
		return "", fmt.Errorf("screen text: %w", err)
	}
	text := b.String()
	return text, nil
}

// formatScrollbackPlain returns the active screen with its scrollback above it as plain
// text, oldest line first: soft-wrapped rows joined into one line, trailing whitespace
// trimmed, trailing blank rows dropped. On the alternate screen (a full-screen program)
// that is the alternate screen alone, which has no scrollback. Call only on t's owning
// goroutine.
func formatScrollbackPlain(t *ghostty.Terminal) (string, error) {
	var b strings.Builder
	err := formatTo(&b, t,
		ghostty.WithFormatterFormat(ghostty.FormatterFormatPlain),
		ghostty.WithFormatterUnwrap(true),
		ghostty.WithFormatterTrim(true),
	)
	if err != nil {
		return "", fmt.Errorf("scrollback text: %w", err)
	}
	return b.String(), nil
}

// maxTextCells bounds one read of rows: 5,000 rows at 100 columns. It keeps the actor's
// work for a read in the low milliseconds, and the text under what a reader is given at once.
const maxTextCells = 1 << 19

// textWindow is the rows [start, end) that a read gives, of total: the newest ones, or those
// before row before. rows 0 asks for as many as the screen has.
func textWindow(total, cols, screen int, o TextOptions) (start, end int) {
	end = total
	if o.Before > 0 {
		end = min(o.Before, total)
	}
	rows := o.Rows
	if rows <= 0 {
		rows = screen
	}
	rows = min(rows, max(maxTextCells/max(cols, 1), 1))
	return max(end-rows, 0), end
}

// formatRows returns rows of t, its scrollback among them, as plain text. Call only on t's
// owning goroutine.
func formatRows(t *ghostty.Terminal, cols, screen uint16, o TextOptions) (Text, error) {
	total, err := t.TotalRows()
	if err != nil {
		return Text{}, fmt.Errorf("total rows: %w", err)
	}
	out := Text{Total: int(total)}
	out.Start, out.End = textWindow(out.Total, int(cols), int(screen), o)
	if out.Start >= out.End || cols == 0 {
		return out, nil
	}
	start, err := t.GridRef(ghostty.Point{Tag: ghostty.PointTagScreen, Y: uint32(out.Start)})
	if err != nil {
		return Text{}, fmt.Errorf("text start: %w", err)
	}
	end, err := t.GridRef(ghostty.Point{Tag: ghostty.PointTagScreen, X: cols - 1, Y: uint32(out.End - 1)})
	if err != nil {
		return Text{}, fmt.Errorf("text end: %w", err)
	}
	sel := ghostty.Selection{Start: *start, End: *end}
	var b strings.Builder
	err = formatTo(&b, t,
		ghostty.WithFormatterSelection(&sel),
		ghostty.WithFormatterFormat(ghostty.FormatterFormatPlain),
		ghostty.WithFormatterUnwrap(o.Unwrap),
		ghostty.WithFormatterTrim(true),
	)
	if err != nil {
		return Text{}, fmt.Errorf("text: %w", err)
	}
	out.Text = strings.TrimRight(b.String(), "\n")
	return out, nil
}
