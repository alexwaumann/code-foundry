package daemon

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// openArtifacts opens the artifact store, which needs the threads and the pages, and has the
// threads tell it what they do with files. What a page stored goes with the folder that the page
// is in: the thread it is named after may be gone long before.
func openArtifacts(ctx context.Context, log *slog.Logger, p paths.Paths, st *stores, files *fsx.Reader, pages *page.Store, events *bus.Bus) (*artifact.Store, error) {
	s, err := artifact.New(ctx, artifact.Options{
		DB: st.db, Root: p.Artifacts(), Versions: p.ArtifactVersions(), Files: files, Bus: events, Log: log.With("store", "artifact"),
		CheckPage: func(path string) error {
			_, err := pages.Resolve(path)
			return pageError(err)
		},
		Thread: func(id string) (artifact.Thread, bool) {
			t, ok := st.thread.Snapshot().Thread(id)
			return artifact.Thread{
				CreatedBy: t.CreatedBy, ProjectIDs: t.Projects(),
				InTurn: t.Status == thread.StatusBusy || t.PendingRequestID != "", TurnStartedAt: t.TurnStartedAt,
				Resident: t.Kind == thread.KindResident,
			}, ok
		},
		FolderRemoved: pages.ThreadRemoved,
	})
	if err != nil {
		return nil, err
	}
	st.thread.SetArtifacts(s)
	// Before a checkout goes, a saved artifact in it is kept as it is; once it is gone, its file is
	// written to the artifacts folder (internal/store/artifact missing.go).
	st.project.SetRemoving(s.CheckoutRemoving)
	sub := bus.Subscribe[project.Event](events, 64)
	go func() {
		defer sub.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case ev, open := <-sub.C():
				if !open {
					return
				}
				switch ev.(type) {
				case project.WorktreeRemoved, project.ProjectRemoved:
					s.CheckFiles(ctx)
				}
			}
		}
	}()
	return s, nil
}

// pageError is an error of the page store as the artifact store gives it.
func pageError(err error) error {
	for from, to := range map[error]error{
		page.ErrNotFound: artifact.ErrNotFound, page.ErrInvalidArgument: artifact.ErrInvalidArgument, page.ErrGuarded: artifact.ErrGuarded,
	} {
		if errors.Is(err, from) {
			return fmt.Errorf("%w%s", to, err.Error()[len(from.Error()):])
		}
	}
	return err
}
