// Package upgrade is the one place for what an update does once: a step changes what an
// earlier version left in the home into what this one reads. The database's migrations are
// not steps (internal/db), and neither are the tables of retired models, settings and names,
// which are looked up at each read.
//
// Steps are kept for good. They cost little in a place of their own, and a user may update from
// any version to any later one, which must not break anything.
//
// # How to add a step
//
// Steps are in one file for each version that they lead to: to_1_0_0.go has what a home from
// before 1.0.0 needs. Write a Step there. For a new version, add the file and its list to all.
//
//	{
//		To: "1.0.0", Name: "default-model",
//		Does: "Threads start on Opus 5.5 where the settings still name an older default",
//		Run:  defaultModel,
//	}
//
// Run gets the home on disk and its database, and no store, since the stores open after the
// steps and read what these leave.
//
// A step to 1.0.0 also runs in 1.6, on a home that comes straight from 0.29. So it depends on
// nothing that later versions change freely: it reads the old shape by itself, with the names of
// files, keys and tables written out, and not through a store's types, constants or functions.
// Those follow today's shape, and the step would quietly find nothing. The database is the
// exception, because all of today's migrations have run on it before the first step. The test of
// a step that uses it opens it the same way (oldHome), so a migration that changes a table under
// a step fails there, and adapts the step.
//
// A step is safe when it
//   - does nothing, without an error, on a home that has nothing to change;
//   - can start over after it was killed at any line: one atomic change (a rename, a
//     transaction) is best, and with several, each looks whether it is already made;
//   - leaves a home that the version before can run on, and copes with what that one then
//     changed. A user can go back as long as the update brought no new migration, since the
//     database refuses a build that does not know one;
//   - leaves things as they were when it returns an error. Home.Backup does that for files.
//
// # What happens when
//
// Steps run in the order of their versions (all), each until it has succeeded once; the home's
// record (Paths.Upgrades) has the ones that have. A new home has nothing to upgrade, and gets
// them all recorded. The app's version is not looked at, so a tip build runs the steps to the release
// that it leads to.
//
// A step that fails is logged and tried again at the next start, and the app starts without it:
// most steps bring a convenience along, and threads that cannot be reached are worse than an
// old default. A Required one stops the start, because a store would otherwise take the old
// state for an empty one and write over it. The steps after a failed one still run, so a step
// must not count on an earlier one unless that is Required: make it so when a later step builds
// on it.
package upgrade

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// Step is one thing that an update does once.
type Step struct {
	// To is the version whose file the step is in: "1.0.0" for to_1_0_0.go.
	To string
	// Name is recorded with To when the step is done, so it is not changed once merged.
	Name string
	// Does says in one sentence, without a full stop, what the user gets. It is in the log, and
	// in the message of a start that the step stops.
	Does string
	// Required stops the start when the step fails: for what a store cannot live without.
	Required bool
	Run      func(ctx context.Context, h *Home) error
}

func (s Step) id() string { return s.To + "/" + s.Name }

// Home is what a step works on.
type Home struct {
	Paths paths.Paths
	// DB is the open database, with today's migrations done.
	DB  *sql.DB
	Log *slog.Logger

	backups backups
}

// IsNew reports whether no daemon has run on this home yet: each makes the database as it
// starts. Ask before the database is opened.
func IsNew(p paths.Paths) bool {
	_, err := os.Stat(p.DB())
	return errors.Is(err, fs.ErrNotExist)
}

// Run runs the steps that the home has not had, or records them all when it isNew. Call it
// before the stores open. An error means that the daemon must not start.
func Run(ctx context.Context, h Home, isNew bool) error { return run(ctx, h, isNew, all()) }

func run(ctx context.Context, h Home, isNew bool, steps []Step) error {
	rec, err := readRecord(h.Paths)
	if err != nil {
		// Without it every step would run again, over what the user has chosen since.
		return err
	}
	if isNew {
		var ids []string
		for _, s := range steps {
			ids = append(ids, s.id())
		}
		if err := rec.add(ids...); err != nil {
			h.Log.Warn("upgrade: could not record that a new home has nothing to upgrade", "err", err)
		}
		return nil
	}
	for _, s := range steps {
		if rec.done[s.id()] {
			continue
		}
		log := h.Log.With("step", s.id(), "does", s.Does)
		started := time.Now()
		err := attempt(ctx, Home{Paths: h.Paths, DB: h.DB, Log: log}, s)
		switch {
		case err == nil:
			log.Info("upgrade: step done", "took", time.Since(started).Round(time.Millisecond).String())
			if err := rec.add(s.id()); err != nil {
				log.Warn("upgrade: could not record a step as done; it runs again at the next start", "err", err)
			}
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(err, errNotPutBack):
			return fmt.Errorf("the update to %s failed half way: %w", s.To, err)
		case s.Required:
			return fmt.Errorf("the update to %s could not finish a step that Code Foundry needs (%s): %w; everything is as it was before, and the next start tries again",
				s.To, s.Does, err)
		default:
			log.Error("upgrade: a step failed; everything is as it was before, and the next start tries again", "err", err)
		}
	}
	return nil
}

// attempt runs s, and puts the files back that it had backed up when it fails. A panic is a
// failure too: the daemon would otherwise crash at every start.
func attempt(ctx context.Context, h Home, s Step) (err error) {
	h.backups.name = s.To + "-" + s.Name
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v\n%s", r, debug.Stack())
		}
		if err != nil {
			// Also when the daemon was told to stop, which is what ended the step.
			err = errors.Join(err, h.backups.putBack(context.WithoutCancel(ctx)))
		}
	}()
	return s.Run(ctx, &h)
}

// record is which steps a home has had, one id for each line. Those of steps that this
// version does not know stay: a newer one has run.
type record struct {
	path string
	ids  []string
	done map[string]bool
}

func readRecord(p paths.Paths) (*record, error) {
	r := &record{path: filepath.Join(p.Upgrades(), "done"), done: map[string]bool{}}
	data, err := os.ReadFile(r.path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("upgrade: read which steps are done: %w", err)
	}
	r.keep(strings.Fields(string(data)))
	return r, nil
}

func (r *record) keep(ids []string) {
	for _, id := range ids {
		if !r.done[id] {
			r.done[id] = true
			r.ids = append(r.ids, id)
		}
	}
}

func (r *record) add(ids ...string) error {
	r.keep(ids)
	if err := os.MkdirAll(filepath.Dir(r.path), 0o700); err != nil {
		return err
	}
	return pagestorage.WriteAtomic(r.path, []byte(strings.Join(r.ids, "\n")+"\n"))
}
