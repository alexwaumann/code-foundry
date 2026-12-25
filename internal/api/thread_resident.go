package api

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Resident threads and reseeds: the Thread fields.

// residentToProto maps a thread's kind, resident name, epoch and reseed state.
func residentToProto(s thread.Thread, p *v1.Thread) {
	if s.Kind == thread.KindResident {
		p.Kind, p.ResidentName = v1.ThreadKind_THREAD_KIND_RESIDENT, s.ResidentName
	}
	p.Epoch = int32(max(s.Epoch, 1))
	p.ReseedPending, p.SeedPending = s.ReseedPending, s.SeedPrefix != ""
}
