package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// The report is independent of device scale. An author can compare renders
// or check the extents in CI without reading the surface's model or PNG.
type designShot struct {
	File          string `json:"file"`
	Scheme        string `json:"scheme"`
	Version       uint64 `json:"version"`
	Width         int32  `json:"width"`
	Height        int32  `json:"height"`
	ContentHeight int32  `json:"contentHeight"`
	OverflowX     int32  `json:"overflowX"`
}

// writeDesign runs against one surface instance. Keep only the current PNG
// in memory. Each run owns a new directory so results cannot mix across runs.
func writeDesign(dir string, take func(string, int32, int32) (*v1.ShotSurfaceResponse, error), out io.Writer) error {
	if err := os.Mkdir(dir, 0o700); err != nil {
		return fmt.Errorf("choose a new output directory: %w", err)
	}
	var written []string
	done := false
	defer func() {
		if done {
			return
		}
		for _, path := range written {
			_ = os.Remove(path)
		}
		_ = os.Remove(dir)
	}()
	write := func(name string, data []byte) error {
		path := filepath.Join(dir, name)
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		written = append(written, path)
		_, err = f.Write(data)
		closed := f.Close()
		if err != nil {
			return err
		}
		return closed
	}
	var shots []designShot
	for _, width := range []int32{320, 840} {
		for _, scheme := range []string{"light", "dark"} {
			const height = 720
			file := fmt.Sprintf("%s-%d.png", scheme, width)
			res, err := take(scheme, width, height)
			if err != nil {
				return fmt.Errorf("%s: %w", file, err)
			}
			// An older daemon or GUI may ignore the new request fields.
			m := res.GetMetrics()
			if m == nil || m.Scheme != scheme || res.Width != width || res.Height != height || m.Version == 0 || m.OverflowX < 0 {
				return fmt.Errorf("%s: missing or mismatched layout measurements. Update and restart Code Foundry", file)
			}
			if err := write(file, res.Png); err != nil {
				return err
			}
			shots = append(shots, designShot{File: file, Scheme: scheme, Version: m.Version, Width: width, Height: height, ContentHeight: res.ContentHeight, OverflowX: m.OverflowX})
		}
	}
	report, err := json.MarshalIndent(shots, "", "  ")
	if err != nil {
		return err
	}
	if err := write("report.json", append(report, '\n')); err != nil {
		return err
	}
	done = true
	fmt.Fprintf(out, "Design check in %s (CSS pixels)\n", dir)
	for _, s := range shots {
		fmt.Fprintf(out, "  %s  %d × %d  view %d", s.File, s.Width, s.Height, s.Version)
		if s.OverflowX > 0 {
			fmt.Fprintf(out, "  horizontal overflow: %d px", s.OverflowX)
		}
		if s.ContentHeight > s.Height {
			fmt.Fprintf(out, "  scrolls to %d px", s.ContentHeight)
		}
		fmt.Fprintln(out)
	}
	fmt.Fprintln(out, "Open the four PNGs to review layout and contrast. Measurements are in report.json.")
	return nil
}
